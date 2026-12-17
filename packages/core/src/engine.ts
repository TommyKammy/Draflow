import {
  ExecutionCanceledError,
  ExecutionLimitError,
  ExecutionTimeoutError,
  NodeNotFoundError,
  NodeTypeNotFoundError,
  WorkflowValidationError,
  serializeError,
} from './errors.js';
import { ExpressionEngine } from './expression/index.js';
import type { ExpressionContext } from './expression/context.js';
import { buildGraph, downstreamOf, hasPath, upstreamOf, type WorkflowGraph } from './graph.js';
import type {
  CredentialReader,
  EvidenceKind,
  FetchLike,
  Logger,
  NodeContext,
  NodeHelpers,
  NodeType,
  ItemContext,
  JournalItem,
  SuspensionRequest,
  WaitResult,
  PortDef,
} from './node.js';
import { NodeRegistry, resolveNodeSettings } from './registry.js';
import type {
  Connection,
  ExecutionMode,
  Item,
  JsonObject,
  JsonValue,
  ParamValue,
  PortData,
  RunData,
  RunOptions,
  RunResult,
  RunStatus,
  SerializedError,
  SourceRef,
  TaskData,
  TaskHint,
  Workflow,
  WorkflowNode,
} from './types.js';
import { MAX_TASK_HINTS } from './types.js';
import { assertValidWorkflow, pinDataIssues } from './validate.js';
import { cloneJson, createId, isPlainObject, sleep as defaultSleep } from './utils.js';

export interface CredentialProvider {
  get(id: string): Promise<Record<string, string> | null>;
}

export interface CredentialBinding {
  workflowId: string;
  nodeId: string;
  type: string;
  typeVersion: number;
  slot: string;
  id?: string;
}

export type CredentialFetch = (binding: CredentialBinding, url: string, init?: RequestInit) => Promise<Response>;

export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export interface ExecutionLimits {
  maxNodeExecutions: number;
  maxItemsPerNode: number;
  executionTimeout: number;
}

export interface Checkpoint {
  version: 1;
  runId: string;
  startedAt: number;
  elapsed: number;
  stack: ExecEntry[];
  waiting: ExecEntry[];
  nextIndices: [string, number][];
  currentIndices: [string, number][];
  sources: [string, ItemSources][];
  runData: RunData;
  executions: number;
}

export interface ExecutionPersistence {
  /** Optional private evidence sink. Never part of task output or execution history. */
  recordEvidence?(nodeId: string, runIndex: number, kind: EvidenceKind, evidence: unknown): void;
  checkpoint?: Checkpoint;
  resume?: WaitResult;
  beginJournal?(state: Checkpoint, mode: 'keyed' | 'manual'): JournalItem;
  /** Drop the replay point immediately before entering an untracked node. */
  leaveCheckpoint?(): void;
  endJournal?(): 'complete' | 'review';
  suspend(state: Checkpoint, request: SuspensionRequest): void;
}

export interface ExecutionEngineOptions {
  persistence?: ExecutionPersistence;
  registry: NodeRegistry;
  expression?: ExpressionEngine;
  /** Keep expression contexts available while the editor retains a task. */
  preview?: boolean;
  fetch?: FetchLike;
  clock?: Clock;
  random?: () => number;
  uuid?: () => string;
  credentials?: CredentialProvider;
  credentialFetch?: CredentialFetch;
  logger?: Logger;
  vars?: Record<string, JsonValue>;
  env?: Record<string, string>;
  /** Explicit limits are ceilings. Workflows can override only the built-in defaults. */
  limits?: Partial<ExecutionLimits>;
}

export interface EngineEvents {
  'run:start': {
    runId: string;
    workflowId: string;
    mode: ExecutionMode;
    startedAt: number;
  };
  'node:start': {
    runId: string;
    nodeId: string;
    nodeName: string;
    runIndex: number;
    itemCount: number;
    readonly input: PortData;
    totalInputCount: number;
    reused: boolean;
  };
  'node:finish': {
    runId: string;
    nodeId: string;
    nodeName: string;
    runIndex: number;
    task: TaskData;
  };
  'run:finish': {
    runId: string;
    result: RunResult;
  };
}

export interface RunHandle {
  id: string;
  done: Promise<RunResult>;
  cancel(): void;
  on<K extends keyof EngineEvents>(event: K, handler: (payload: EngineEvents[K]) => void): () => void;
}

interface ExecEntry {
  nodeId: string;
  input: PortData;
  source: Array<SourceRef | null>;
  itemSources?: ItemSources;
  runIndex: number;
}

interface ItemSource {
  source: SourceRef;
  itemIndex: number;
}

type ItemSources = Record<string, Array<Array<ItemSource | null>>>;

const DEFAULT_LIMITS: ExecutionLimits = {
  maxNodeExecutions: 10_000,
  maxItemsPerNode: 10_000,
  executionTimeout: 300_000,
};

export function executionLimits(settings: Workflow['settings'], limits: Partial<ExecutionLimits> = {}): ExecutionLimits {
  return {
    executionTimeout: effectiveLimit(settings.executionTimeout, limits.executionTimeout, DEFAULT_LIMITS.executionTimeout),
    maxItemsPerNode: effectiveLimit(settings.maxItemsPerNode, limits.maxItemsPerNode, DEFAULT_LIMITS.maxItemsPerNode),
    maxNodeExecutions: limits.maxNodeExecutions ?? DEFAULT_LIMITS.maxNodeExecutions,
  };
}

function effectiveLimit(requested: number | undefined, ceiling: number | undefined, fallback: number) {
  if (requested === undefined) return ceiling ?? fallback;
  return ceiling === undefined ? requested : Math.min(requested, ceiling);
}

export class ExecutionEngine {
  readonly registry: NodeRegistry;
  readonly expression: ExpressionEngine;
  readonly #fetch: FetchLike;
  readonly #clock: Clock;
  readonly #persistence: ExecutionPersistence | undefined;
  readonly #random: () => number;
  readonly #uuid: () => string;
  readonly #credentialFetch: CredentialFetch | undefined;
  readonly #credentials: CredentialProvider | undefined;
  readonly #logger: Logger;
  readonly #vars: Record<string, JsonValue>;
  readonly #env: Record<string, string>;
  readonly #limits: Partial<ExecutionLimits>;

  readonly #hints = new WeakMap<NodeContext, TaskHint[]>();
  readonly #previews?: WeakMap<Pick<TaskData, 'input'>, (itemIndex: number, port: string, slot: number) => ExpressionContext>;
  readonly #destinations = new WeakMap<RunResult, Pick<TaskData, 'input' | 'runIndex'>[]>();

  /** Routed inputs of an exclusive preview. These are not executions or reusable outputs. */
  destinationInputs(result: RunResult): Pick<TaskData, 'input' | 'runIndex'>[] {
    return this.#destinations.get(result) ?? [];
  }

  preview(task: Pick<TaskData, 'input'>, value: JsonValue, itemIndex = 0, params?: WorkflowNode['parameters'], port = 'main', slot = 0): unknown {
    const context = this.#previews?.get(task)?.(itemIndex, port, slot);
    if (!context || !task.input?.[port]?.[slot]?.[itemIndex]) throw new Error('No preview input');
    if (params) context.params = params;
    return this.expression.resolve(value, context);
  }

  previewAncestor(task: Pick<TaskData, 'input'>, name: string, itemIndex: number, port = 'main', slot = 0): Item | undefined {
    if (!task.input?.[port]?.[slot]?.[itemIndex]) return undefined;
    const item = this.#previews?.get(task)?.(itemIndex, port, slot).resolveItem?.(name);
    return item && structuredClone(item);
  }

  constructor(options: ExecutionEngineOptions) {
    if (options.preview) this.#previews = new WeakMap();
    this.#persistence = options.persistence;
    this.registry = options.registry;
    this.expression = options.expression ?? new ExpressionEngine();
    this.#fetch =
      options.fetch ??
      ((input, init) => {
        if (typeof fetch !== 'function') {
          return Promise.reject(new Error('No fetch implementation is available'));
        }
        return fetch(input, init);
      });
    this.#clock = options.clock ?? {
      now: () => Date.now(),
      sleep: (ms, signal) => defaultSleep(ms, signal),
    };
    this.#random = options.random ?? (() => Math.random());
    this.#uuid = options.uuid ?? (() => createId('run'));
    this.#credentialFetch = options.credentialFetch;
    this.#credentials = options.credentials;
    this.#logger = options.logger ?? noopLogger;
    this.#vars = options.vars ?? {};
    this.#env = options.env ?? {};
    this.#limits = { ...options.limits };
    for (const [name, value] of Object.entries(this.#limits)) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
        throw new RangeError(`Invalid execution limit: ${name}`);
      }
    }
  }

  run(workflow: Workflow, options: RunOptions = {}): RunHandle {
    assertValidWorkflow(workflow, this.registry);
    const refusedPins = pinDataIssues(workflow, options.pinData, this.registry);
    if (refusedPins.length > 0) throw new WorkflowValidationError(refusedPins.map((issue) => issue.message).join('; '));
    const graph = buildGraph(workflow);
    const runId = options.runId ?? this.#uuid();
    const saved = this.#persistence?.checkpoint;
    if (saved && (saved.version !== 1 || saved.runId !== runId)) throw new Error('Invalid execution checkpoint');
    const startedAt = saved?.startedAt ?? this.#clock.now();
    const bus = new EventBus();
    const controller = new AbortController();
    const mode: ExecutionMode = options.mode ?? 'manual';
    const externalSignal = options.signal;
    let removeExternalAbort: (() => void) | undefined;

    if (externalSignal !== undefined) {
      if (externalSignal.aborted) {
        controller.abort(new ExecutionCanceledError());
      } else {
        const onAbort = (): void => controller.abort(new ExecutionCanceledError());
        externalSignal.addEventListener('abort', onAbort, { once: true });
        removeExternalAbort = () => externalSignal.removeEventListener('abort', onAbort);
      }
    }

    const done = this.#execute(workflow, graph, options, {
      runId,
      startedAt,
      mode,
      controller,
      bus,
    });

    if (removeExternalAbort !== undefined) {
      const cleanup = removeExternalAbort;
      void done.then(
        () => cleanup(),
        () => cleanup(),
      );
    }

    return {
      id: runId,
      done,
      cancel: () => controller.abort(new ExecutionCanceledError()),
      on: <K extends keyof EngineEvents>(event: K, handler: (payload: EngineEvents[K]) => void) =>
        bus.on(event, handler as (payload: unknown) => void),
    };
  }

  async #execute(
    workflow: Workflow,
    graph: WorkflowGraph,
    options: RunOptions,
    run: {
      runId: string;
      startedAt: number;
      mode: ExecutionMode;
      controller: AbortController;
      bus: EventBus;
    },
  ): Promise<RunResult> {
    // Let callers attach event listeners before execution starts.
    await Promise.resolve();

    // Older publications may predate normalization at the host boundary.
    const settings = workflow.settings ?? {};
    const timezone = settings.timezone ?? 'UTC';
    const { executionTimeout: timeout, maxItemsPerNode: maxItems, maxNodeExecutions: maxExecutions } =
      executionLimits(settings, this.#limits);
    const pinData = options.pinData ?? workflow.pinData ?? {};
    const persistence = this.#persistence;
    const saved = persistence?.checkpoint;
    const segmentStart = this.#clock.now();
    const elapsed = () => (saved?.elapsed ?? 0) + this.#clock.now() - segmentStart;
    const runData: RunData = Object.assign(Object.create(null), saved?.runData);
    const dirty = computeDirtySet(graph, options, this.registry);
    const destination = options.destinationNodeId;
    const allowed =
      destination === undefined
        ? undefined
        : upstreamOf(graph, destination, {
            includeSelf: options.destinationMode !== 'exclusive',
          });

    if (destination !== undefined && !graph.nodes.has(destination)) {
      throw new NodeNotFoundError(destination);
    }

    const stack = saved?.stack.slice() ?? buildStartStack(workflow, graph, options, allowed, this.registry);
    // Route through the normal fan-in and item pairing logic, without starting the destination.
    const inputs: Pick<TaskData, 'input' | 'runIndex'>[] = [];
    if (this.#previews && destination !== undefined && options.destinationMode === 'exclusive') allowed?.add(destination);
    const waiting = new Map<string, ExecEntry>();
    const queued = new Set<ExecEntry>();
    // JSON loses shared identity between the ready queue and the pending fan-in.
    const pendingByKey = new Map(saved && stack.map(entry => [JSON.stringify([entry.nodeId, entry.runIndex]), entry]));
    for (const entry of saved?.waiting ?? []) {
      const ready = pendingByKey.get(JSON.stringify([entry.nodeId, entry.runIndex]));
      waiting.set(entry.nodeId, ready ?? entry);
      if (ready) queued.add(ready);
    }
    const nextRunIndices = new Map(saved?.nextIndices);
    const currentRunIndices = new Map(saved?.currentIndices);
    const runItemSources = new Map(saved?.sources);
    if (!saved) for (const entry of stack) nextRunIndices.set(entry.nodeId, 1);
    let resume = persistence?.resume;
    let replayable = Boolean(saved);
    const rememberPreview = (task: Pick<TaskData, 'input'>, node: WorkflowNode, entry: ExecEntry) => {
      this.#previews?.set(task, (index, port, slot) => this.#expressionContext({
        node, entry, workflow, graph, runData, currentRunIndices, itemSourcesByRun: runItemSources,
        runId: run.runId, mode: run.mode, timezone,
      }, index, task.input, port, slot));
    };
    let lastKey = '';
    let status: RunStatus = 'success';
    let error: SerializedError | undefined;
    let failedNodeId: string | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;

    run.bus.emit('run:start', {
      runId: run.runId,
      workflowId: workflow.id,
      mode: run.mode,
      startedAt: run.startedAt,
    });

    if (timeout > 0 && Number.isFinite(timeout)) {
      timeoutTimer = setTimeout(() => {
        run.controller.abort(new ExecutionTimeoutError(timeout));
      }, Math.max(0, timeout - elapsed()));
    }

    try {
      for (const [nodeId, tasks] of Object.entries(options.runData ?? {})) {
        if (dirty.has(nodeId)) continue;
        for (const task of tasks) {
          const limitError = outputLimitError(graph.nodes.get(nodeId)?.name ?? nodeId, task.output, maxItems);
          if (limitError !== undefined) throw limitError;
        }
        runData[nodeId] = deepClone(tasks);
      }
      let executionIndex = nextExecutionIndex(runData);
      let executions = saved?.executions ?? 0;

      while (true) {
        if (run.controller.signal.aborted) {
          status = 'canceled';
          error = serializeError(abortReason(run.controller.signal));
          break;
        }

        if (elapsed() > timeout) {
          run.controller.abort(new ExecutionTimeoutError(timeout));
          status = 'canceled';
          error = serializeError(new ExecutionTimeoutError(timeout));
          break;
        }

        if (stack.length === 0) {
          if (!promoteWaiting(waiting, queued, graph, this.registry, stack, currentRunIndices)) break;
        }

        const entry = stack.shift();
        if (entry === undefined) break;

        if (waiting.get(entry.nodeId) === entry) waiting.delete(entry.nodeId);
        queued.delete(entry);

        if (allowed !== undefined && !allowed.has(entry.nodeId)) continue;
        if (
          destination !== undefined &&
          options.destinationMode === 'exclusive' &&
          entry.nodeId === destination
        ) {
          const preview = { input: entry.input, runIndex: entry.runIndex };
          rememberPreview(preview, graph.nodes.get(destination)!, entry);
          inputs.push(preview);
          continue;
        }

        const node = graph.nodes.get(entry.nodeId);
        if (node === undefined) throw new NodeNotFoundError(entry.nodeId);

        const key = `${entry.nodeId}:${entry.runIndex}`;
        if (key === lastKey) {
          throw new ExecutionLimitError(
            `Stopped execution because node "${node.name}" appears to be in an endless loop`,
          );
        }
        lastKey = key;

        executions += 1;
        if (executions > maxExecutions) {
          throw new ExecutionLimitError(
            `Execution exceeded ${maxExecutions} node executions`,
          );
        }

        const primary = primaryItems(entry.input);
        for (const [port, ports] of Object.entries(entry.input)) {
          ports.forEach((items, index) => {
            if (items !== null && items.length > maxItems) {
              throw new ExecutionLimitError(
                `Node "${node.name}" input ${port}[${index}] received ${items.length} items, above the limit of ${maxItems}`,
              );
            }
          });
        }

        const nodeType = this.registry.get(node.type, node.typeVersion);
        if (nodeType === undefined) throw new NodeTypeNotFoundError(node.type, node.typeVersion);

        const settings = resolveNodeSettings(node, nodeType);

        const existing = runData[node.id]?.[entry.runIndex];
        const reused = existing?.status === 'success' && options.runData !== undefined && !dirty.has(node.id);
        const input = (reused && existing.input) || entry.input;
        run.bus.emit('node:start', {
          runId: run.runId,
          nodeId: node.id,
          nodeName: node.name,
          runIndex: entry.runIndex,
          itemCount: primary.length,
          totalInputCount: Object.values(input).reduce((sum, slots) =>
            sum + slots.reduce((total, items) => total + (items?.length ?? 0), 0), 0),
          get input() { return clonePortData(input); },
          reused,
        });
        if (reused) {
          rememberPreview(existing, node, entry);
          run.bus.emit('node:finish', {
            runId: run.runId,
            nodeId: node.id,
            nodeName: node.name,
            runIndex: entry.runIndex,
            task: existing,
          });
          markCurrentRunIndex(currentRunIndices, node.id, entry.runIndex);
          if (entry.itemSources !== undefined) {
            runItemSources.set(`${node.id}:${entry.runIndex}`, entry.itemSources);
          }
          if (destination !== undefined && entry.nodeId === destination) break;
          this.#route(
            graph,
            node,
            existing.output ?? { main: [[]] },
            entry.runIndex,
            waiting,
            queued,
            stack,
            allowed,
            nextRunIndices,
          );
          continue;
        }

        if (run.controller.signal.aborted) {
          status = 'canceled';
          error = serializeError(abortReason(run.controller.signal));
          break;
        }

        const nodeInput = {
          workflow,
          graph,
          node,
          nodeType,
          entry,
          runData,
          pinData,
          mode: run.mode,
          runId: run.runId,
          timezone,
          startedAt: run.startedAt,
          signal: run.controller.signal,
          executionIndex,
          currentRunIndices,
          itemSourcesByRun: runItemSources,
        };
        const activeNode = !node.disabled && !(settings.executeOnce && entry.runIndex > 0);
        const snapshot = (): Checkpoint => ({
          version: 1, runId: run.runId, startedAt: run.startedAt, elapsed: elapsed(),
          stack: [entry, ...stack], waiting: [...waiting.values()], runData,
          nextIndices: [...nextRunIndices], currentIndices: [...currentRunIndices],
          sources: [...runItemSources], executions: executions - 1,
        });
        const prepareWait = activeNode && !resume && !Object.hasOwn(pinData, node.id) ? nodeType.wait : undefined;
        if (prepareWait && !persistence) throw new Error('This node requires a durable host');
        if (resume?.reason === 'canceled') {
          status = 'canceled';
          break;
        }
        const journalMode = !prepareWait && activeNode && !Object.hasOwn(pinData, node.id) ? nodeType.journalMode?.(node) : undefined;
        if (journalMode && (!persistence?.beginJournal || !persistence.endJournal))
          throw new Error('Recorded HTTP delivery requires a durable host');
        const journalItem = journalMode && persistence!.beginJournal!(snapshot(), journalMode);
        if (journalItem) replayable = true;
        else if (replayable && !prepareWait && resume?.reason !== 'result') {
          // Beyond this boundary arbitrary node code may already have produced an external effect.
          persistence?.leaveCheckpoint?.();
          replayable = false;
        }
        const task = await this.#runNode({ ...nodeInput, prepareWait, ...(resume && { resume }), ...(journalItem && { journalItem }) });
        if ('mode' in task) {
          // Cancellation can win the microtask gap after wait() prepared the request.
          if (run.controller.signal.aborted) throw abortReason(run.controller.signal);
          // Commit only a validated request. Storage failures remain execution-level errors.
          persistence!.suspend(snapshot(), task);
          status = 'waiting';
          break;
        }
        if (journalItem && persistence!.endJournal!() === 'review') {
          status = 'waiting';
          break;
        }
        if (resume?.returnPairing) task.returnPairing = resume.returnPairing;
        resume = undefined;
        const limitError = outputLimitError(node.name, task.output, maxItems);
        if (limitError !== undefined) {
          delete task.output;
          task.status = 'error';
          task.error = serializeError(limitError);
        }
        executionIndex += 1;

        if (task.status === 'success' || task.status === 'error') {
          const tasks = runData[node.id] ?? [];
          tasks[entry.runIndex] = task;
          runData[node.id] = tasks;
        }
        markCurrentRunIndex(currentRunIndices, node.id, entry.runIndex);
        if (entry.itemSources !== undefined) {
          runItemSources.set(`${node.id}:${entry.runIndex}`, entry.itemSources);
        }

        rememberPreview(task, node, entry);
        run.bus.emit('node:finish', {
          runId: run.runId,
          nodeId: node.id,
          nodeName: node.name,
          runIndex: entry.runIndex,
          task,
        });

        if (run.controller.signal.aborted) {
          status = 'canceled';
          error = serializeError(abortReason(run.controller.signal));
          break;
        }

        if (task.status === 'error' && (limitError !== undefined || settings.onError === 'stop')) {
          status = 'error';
          error = task.error;
          failedNodeId = node.id;
          break;
        }

        const output = task.output ?? { main: [[]] };
        if (destination !== undefined && entry.nodeId === destination) break;
        this.#route(
          graph,
          node,
          output,
          entry.runIndex,
          waiting,
          queued,
          stack,
          allowed,
          nextRunIndices,
        );
      }
    } catch (caught) {
      if (run.controller.signal.aborted) {
        status = 'canceled';
        error = serializeError(abortReason(run.controller.signal));
      } else {
        status = 'error';
        error = serializeError(caught);
      }
    } finally {
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
    }

    const result: RunResult = {
      id: run.runId,
      workflowId: workflow.id,
      status,
      startedAt: run.startedAt,
      stoppedAt: this.#clock.now(),
      runData,
    };
    if (error !== undefined) result.error = error;
    if (failedNodeId !== undefined) result.failedNodeId = failedNodeId;
    if (inputs.length && status === 'success') this.#destinations.set(result, inputs);
    run.bus.emit('run:finish', { runId: run.runId, result });
    return result;
  }

  async #runNode(input: {
    prepareWait: NodeType['wait'];
    resume?: WaitResult;
    journalItem?: JournalItem;
    workflow: Workflow;
    graph: WorkflowGraph;
    node: WorkflowNode;
    nodeType: NodeType;
    entry: ExecEntry;
    runData: RunData;
    pinData: Record<string, Item[]>;
    mode: ExecutionMode;
    runId: string;
    timezone: string;
    startedAt: number;
    signal: AbortSignal;
    executionIndex: number;
    currentRunIndices: Map<string, number>;
    itemSourcesByRun: Map<string, ItemSources>;
  }): Promise<TaskData | SuspensionRequest> {
    const { node, nodeType, entry, runData, pinData, graph, workflow } = input;
    const settings = resolveNodeSettings(node, nodeType);
    const startTime = this.#clock.now();
    const stampedInput = stampInput(entry.input);

    if (settings.executeOnce && entry.runIndex > 0) {
      const previous = runData[node.id]?.[0];
      return {
        nodeId: node.id,
        runIndex: entry.runIndex,
        startTime,
        executionTime: 0,
        executionIndex: input.executionIndex,
        status: 'success',
        input: entry.input,
        output: previous?.output ?? { main: [primaryItems(stampedInput)] },
        ...(entry.source.length > 0 ? { source: entry.source } : {}),
        hints: [],
      };
    }

    if (node.disabled === true) {
      return {
        nodeId: node.id,
        runIndex: entry.runIndex,
        startTime,
        executionTime: 0,
        executionIndex: input.executionIndex,
        status: 'success',
        input: entry.input,
        output: { main: [primaryItems(stampedInput)] },
        ...(entry.source.length > 0 ? { source: entry.source } : {}),
        hints: [],
      };
    }

    const pinned = Object.hasOwn(pinData, node.id) ? pinData[node.id] : undefined;
    if (pinned !== undefined) {
      const output = normalizeOutput(pinned);
      return {
        nodeId: node.id,
        runIndex: entry.runIndex,
        startTime,
        executionTime: 0,
        executionIndex: input.executionIndex,
        status: 'success',
        input: entry.input,
        output,
        ...(entry.source.length > 0 ? { source: entry.source } : {}),
        hints: [],
      };
    }

    const context = this.#createContext({
      workflow,
      graph,
      node,
      nodeType,
      entry,
      input: entry.input,
      runData,
      mode: input.mode,
      runId: input.runId,
      timezone: input.timezone,
      startedAt: input.startedAt,
      signal: input.signal,
      pinData,
      currentRunIndices: input.currentRunIndices,
      itemSourcesByRun: input.itemSourcesByRun,
    });

    const persistence = this.#persistence;
    if (persistence?.recordEvidence)
      context.recordEvidence = (kind, value) => persistence.recordEvidence!(node.id, entry.runIndex, kind, value);
    if (input.journalItem) context.journalItem = input.journalItem;
    if (input.resume) context.resume = input.resume;
    const execute = nodeType.execute;
    if (!input.prepareWait && execute === undefined) {
      return {
        nodeId: node.id,
        runIndex: entry.runIndex,
        startTime,
        executionTime: this.#clock.now() - startTime,
        executionIndex: input.executionIndex,
        status: 'success',
        input: entry.input,
        output: { main: [primaryItems(stampedInput)] },
        ...(entry.source.length > 0 ? { source: entry.source } : {}),
        hints: [],
      };
    }

    let output: PortData | undefined;
    let caught: unknown;
    let failed = false;
    const maxTries = settings.retryOnFail ? settings.maxTries : 1;

    const hints = this.#hints.get(context)!;
    for (let attempt = 0; attempt < maxTries; attempt += 1) {
      hints.length = 0; // A retry explains only its own attempt.
      if (attempt > 0) {
        try {
          await this.#clock.sleep(settings.waitBetweenTries, input.signal);
        } catch {
          failed = true;
          caught = new ExecutionCanceledError();
          break;
        }
      }

      try {
        if (input.signal.aborted) throw abortReason(input.signal);
        if (input.prepareWait) return input.prepareWait.call(nodeType, context);
        const result = await raceWithAbort(
          Promise.resolve().then(() => {
            if (input.signal.aborted) throw abortReason(input.signal);
            return execute!.call(nodeType, context);
          }),
          input.signal,
        );
        output = normalizeOutput(result);
        failed = false;
        caught = undefined;
        break;
      } catch (error) {
        failed = true;
        caught = error;
        if (input.signal.aborted) break;
      }
    }

    const executionTime = this.#clock.now() - startTime;

    if (failed) {
      const serialized = serializeError(caught);
      const errorItem: Item = {
        json: { error: serialized.message },
        error: serialized,
        pairedItem: { item: 0 },
      };

      if (settings.onError === 'errorOutput') {
        return {
          nodeId: node.id,
          runIndex: entry.runIndex,
          startTime,
          executionTime,
          executionIndex: input.executionIndex,
          status: 'error',
          input: entry.input,
          output: { main: [[]], error: [[errorItem]] },
          error: serialized,
          ...(entry.source.length > 0 ? { source: entry.source } : {}),
          hints: [...hints],
        };
      }

      if (settings.onError === 'continue') {
        return {
          nodeId: node.id,
          runIndex: entry.runIndex,
          startTime,
          executionTime,
          executionIndex: input.executionIndex,
          status: 'error',
          input: entry.input,
          output: { main: [primaryItems(stampedInput)] },
          error: serialized,
          ...(entry.source.length > 0 ? { source: entry.source } : {}),
          hints: [...hints],
        };
      }

      return {
        nodeId: node.id,
        runIndex: entry.runIndex,
        startTime,
        executionTime,
        executionIndex: input.executionIndex,
        status: 'error',
        input: entry.input,
        ...(output === undefined ? {} : { output }),
        error: serialized,
        ...(entry.source.length > 0 ? { source: entry.source } : {}),
        hints: [...hints],
      };
    }

    const normalized = output ?? { main: [[]] };
    const withAlways = settings.alwaysOutputData
      ? ensureAlwaysOutputData(normalized, stampedInput)
      : normalized;

    return {
      nodeId: node.id,
      runIndex: entry.runIndex,
      startTime,
      executionTime,
      executionIndex: input.executionIndex,
      status: 'success',
      input: entry.input,
      output: addMissingPairing(withAlways, stampedInput),
      ...(entry.source.length > 0 ? { source: entry.source } : {}),
      hints: [...hints],
    };
  }

  #expressionContext(input: {
    node: WorkflowNode; entry: ExecEntry; graph: WorkflowGraph; workflow: Workflow; runData: RunData;
    currentRunIndices: Map<string, number>; itemSourcesByRun: Map<string, ItemSources>;
    runId: string; mode: ExecutionMode; timezone: string;
  }, itemIndex: number, portData = input.entry.input, port = 'main', slot = 0): ExpressionContext {
    const { node, entry, graph, workflow, runData } = input;
    const items = portItems(portData, port, slot);
    const item = items[itemIndex] ?? items[0] ?? { json: {} };
    return {
      item,
      itemIndex,
      runIndex: entry.runIndex,
      input: (port = 'main', index = 0) => portItems(portData, port, index),
      nodeOutput: (name, outputIndex = 0, runIndex) => {
        const target = graph.byName.get(name) ?? graph.nodes.get(name);
        if (target === undefined) throw new NodeNotFoundError(name);
        const tasks = runData[target.id];
        if (tasks === undefined) return [];
        const latestRunIndex = input.currentRunIndices.get(target.id);
        const task =
          runIndex === undefined
            ? tasks[latestRunIndex ?? tasks.length - 1]
            : tasks[runIndex];
        return task?.output?.['main']?.[outputIndex] ?? [];
      },
      resolveItem: (name, index = itemIndex, inputPort = port, inputSlot = slot) => {
        if (!portItems(portData, inputPort, inputSlot)[index]) return undefined;
        return resolveItemLineage(name, index, entry, graph, runData, input.itemSourcesByRun, inputPort, inputSlot);
      },
      nodeNames: [...graph.byName.keys()],
      vars: this.#vars,
      timezone: input.timezone,
      execution: { id: input.runId, mode: input.mode },
      workflow: { id: workflow.id, name: workflow.name },
      params: node.parameters,
      env: this.#env,
      now: new Date(this.#clock.now()),
    };
  }

  #createContext(input: {
    workflow: Workflow;
    graph: WorkflowGraph;
    node: WorkflowNode;
    nodeType: NodeType;
    entry: ExecEntry;
    input: PortData;
    runData: RunData;
    mode: ExecutionMode;
    runId: string;
    timezone: string;
    startedAt: number;
    signal: AbortSignal;
    pinData: Record<string, Item[]>;
    currentRunIndices: Map<string, number>;
    itemSourcesByRun: Map<string, ItemSources>;
  }): NodeContext {
    const { node, nodeType, entry, input: portData, workflow } = input;
    const items = primaryItems(portData);
    const engine = this;

    const makeExpressionContext = (index: number) => this.#expressionContext(input, index);

    const param = <T = ParamValue>(name: string, itemIndex = 0, fallback?: T): T => {
      const schema = nodeType.parameters.find((parameter) => parameter.name === name);
      const read = (value: unknown) =>
        schema?.literal === true ? copyLiteral(value) : engine.expression.resolve(value, makeExpressionContext(itemIndex));
      const raw = node.parameters[name];
      if (raw === undefined) {
        if (schema?.default !== undefined) return read(schema.default) as T;
        return fallback as T;
      }
      return read(raw) as T;
    };

    const resolveValue = <T,>(value: T, itemIndex = 0): T =>
      engine.expression.resolve(value, makeExpressionContext(itemIndex)) as T;

    const hints: TaskHint[] = [];
    const context: NodeContext = {
      items,
      hint: (hint) => {
        if (hints.length >= MAX_TASK_HINTS) return false;
        const value = typeof hint === 'function' ? hint() : hint;
        hints.push(cloneJson(value as unknown as JsonValue) as unknown as TaskHint);
        return true;
      },
      callablePairing: (index) => {
        const start = workflow.nodes.find((n) => n.type === 'draflow.childInput' && !n.disabled);
        const indices = new Set<number>();
        if (start)
          resolveItemLineage(
            start.name,
            index,
            entry,
            input.graph,
            input.runData,
            input.itemSourcesByRun,
            'main',
            0,
            (origin) => {
              const links = origin.pairedItem;
              for (const link of Array.isArray(links) ? links : links ? [links] : []) indices.add(link.item);
            },
          );
        return [...indices].map((item) => ({ item, input: 0 }));
      },
      itemCount: items.length,
      runIndex: entry.runIndex,
      mode: input.mode,
      param,
      resolve: resolveValue,
      input: (port = 'main', index = 0) => portItems(portData, port, index),
      firstInput: (port = 'main', index = 0) => portItems(portData, port, index)[0],
      forItem: (index): ItemContext => ({
        item: items[index] ?? { json: {} },
        itemIndex: index,
        param: <T = ParamValue>(name: string, fallback?: T) => param<T>(name, index, fallback),
        resolve: <T>(value: T) => resolveValue(value, index),
      }),
      each: async (fn) => {
        const snapshot = [...items];
        for (let index = 0; index < snapshot.length; index += 1) {
          const item = snapshot[index];
          if (item === undefined) continue;
          await fn(item, context.forItem(index), index);
        }
      },
      output: (value) => (Array.isArray(value) ? value : [value]),
      helpers: this.#helpers(input.signal),
      credentials: this.#credentialsFor(node, workflow.id, nodeType.version),
      logger: this.#logger,
      signal: input.signal,
      vars: this.#vars,
      workflow: { id: workflow.id, name: workflow.name, timezone: input.timezone },
      execution: { id: input.runId, mode: input.mode, startedAt: input.startedAt },
    };

    this.#hints.set(context, hints);
    return context;
  }

  #helpers(signal: AbortSignal): NodeHelpers {
    return {
      fetch: this.#fetch,
      now: () => this.#clock.now(),
      sleep: (ms, abort) => this.#clock.sleep(ms, abort ?? signal),
      random: this.#random,
      uuid: this.#uuid,
      hash: async (algo, data) => {
        const bytes =
          typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
        const digest = await crypto.subtle.digest(
          algo === 'sha1' ? 'SHA-1' : 'SHA-256',
          bytes,
        );
        return [...new Uint8Array(digest)]
          .map((byte) => byte.toString(16).padStart(2, '0'))
          .join('');
      },
      base64Encode: (value) => {
        const bytes = new TextEncoder().encode(value);
        let binary = '';
        for (const byte of bytes) binary += String.fromCharCode(byte);
        return btoa(binary);
      },
      base64Decode: (value) => {
        const binary = atob(value);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return new TextDecoder().decode(bytes);
      },
    };
  }

  #credentialsFor(node: WorkflowNode, workflowId: string, typeVersion: number): CredentialReader {
    const provider = this.#credentials;
    const transport = this.#credentialFetch;
    return {
      fetchForSlot: (slot, required) => {
        const bound = node.credentials && Object.hasOwn(node.credentials, slot);
        const id = bound ? node.credentials?.[slot] : undefined;
        if (bound && !required) throw new Error('Credential reference conflicts with disabled authentication');
        if (required && (!id || !transport)) throw new Error('HTTP credential unavailable');
        if (!transport) return this.#fetch;
        const binding = { workflowId, nodeId: node.id, type: node.type, typeVersion, slot, ...(id && { id }) };
        return (url, init) => transport(binding, url, init);
      },
      get: async (slot) => {
        if (provider === undefined) return null;
        const id = node.credentials?.[slot];
        if (id === undefined) return null;
        return provider.get(id);
      },
    };
  }

  #route(
    graph: WorkflowGraph,
    node: WorkflowNode,
    output: PortData,
    runIndex: number,
    waiting: Map<string, ExecEntry>,
    queued: Set<ExecEntry>,
    stack: ExecEntry[],
    allowed: Set<string> | undefined,
    nextRunIndices: Map<string, number>,
  ): void {
    for (const connection of graph.outgoing.get(node.id) ?? []) {
      if (connection.from.port !== 'main' && connection.from.port !== 'error') continue;
      if (allowed !== undefined && !allowed.has(connection.to.node)) continue;

      const items = portItems(output, connection.from.port, connection.from.index);

      const target = graph.nodes.get(connection.to.node);
      if (target === undefined) continue;

      const targetType = this.registry.get(target.type, target.typeVersion);
      const inputCount = targetType?.ports.inputs.length ?? 0;
      const incomingCount = graph.incoming.get(target.id)?.length ?? 0;
      const synchronizes = inputCount > 1;

      if (items.length === 0 && !synchronizes) continue;

      let entry = waiting.get(target.id);
      if (entry === undefined) {
        const nextRunIndex = nextRunIndices.get(target.id) ?? 0;
        nextRunIndices.set(target.id, nextRunIndex + 1);
        entry = {
          nodeId: target.id,
          input: {},
          source: [],
          runIndex: nextRunIndex,
        };
        waiting.set(target.id, entry);
      }

      if (items.length > 0) {
        appendPortItems(entry.input, connection.to.port, connection.to.index, items);
        appendItemSources(
          entry,
          connection.to.port,
          connection.to.index,
          items.length,
          {
            node: node.id,
            port: connection.from.port,
            index: connection.from.index,
            runIndex,
          },
        );
      } else {
        const ports = (entry.input[connection.to.port] ??= []);
        ports[connection.to.index] ??= [];
      }

      entry.source[connection.to.index] = {
        node: node.id,
        port: connection.from.port,
        index: connection.from.index,
        runIndex,
      };

      if (incomingCount <= 1 && isReady(target, this.registry, entry.input)) {
        fillOptionalInputs(target, this.registry, entry.input);
        if (!queued.has(entry) && (allowed === undefined || allowed.has(target.id))) {
          queued.add(entry);
          stack.push(entry);
        }
      }
    }
  }
}

class EventBus {
  readonly #handlers = new Map<string, Set<(payload: unknown) => void>>();

  on(event: string, handler: (payload: unknown) => void): () => void {
    let handlers = this.#handlers.get(event);
    if (handlers === undefined) {
      handlers = new Set();
      this.#handlers.set(event, handlers);
    }
    handlers.add(handler);
    return () => {
      handlers?.delete(handler);
    };
  }

  emit(event: string, payload: unknown): void {
    for (const handler of this.#handlers.get(event) ?? []) {
      handler(payload);
    }
  }
}

function buildStartStack(
  workflow: Workflow,
  graph: WorkflowGraph,
  options: RunOptions,
  allowed: Set<string> | undefined,
  registry: NodeRegistry,
): ExecEntry[] {
  const triggerData = options.triggerData ?? { main: [[{ json: {} }]] };
  const startNodeId = options.startNodeId;

  if (startNodeId !== undefined) {
    const node = graph.nodes.get(startNodeId);
    if (node === undefined) throw new NodeNotFoundError(startNodeId);
    return [
      {
        nodeId: node.id,
        input: clonePortData(triggerData),
        source: [null],
        runIndex: 0,
      },
    ];
  }

  const roots = graph.startNodes.filter(node => allowed === undefined || allowed.has(node.id));
  const candidates = roots.filter((node) => {
    const nodeType = registry.get(node.type, node.typeVersion);
    if (nodeType === undefined) return true;
    return nodeType.ports.inputs.length === 0 || nodeType.meta.category === 'trigger';
  });

  const starts = candidates.length > 0 ? candidates : roots;

  if (starts.length === 0) {
    if (allowed !== undefined && allowed.size === 0) return [];
    throw new WorkflowValidationError('Workflow has no start node');
  }

  return starts.map((node) => ({
    nodeId: node.id,
    input: clonePortData(triggerData),
    source: [null],
    runIndex: 0,
  }));
}

function promoteWaiting(
  waiting: Map<string, ExecEntry>,
  queued: Set<ExecEntry>,
  graph: WorkflowGraph,
  registry: NodeRegistry,
  stack: ExecEntry[],
  completed: ReadonlyMap<string, number>,
): boolean {
  if (waiting.size === 0) return false;
  const skipped = new Set<string>();
  // Drain the earliest ready join and its outgoing work before releasing later
  // joins. An intermediate node may not have received its first input yet.
  for (const nodeId of graph.topologicalOrder) {
    const entry = waiting.get(nodeId);
    const node = graph.nodes.get(nodeId)!;
    if (!entry) {
      // With the queue drained, a node with all predecessors settled but no
      // delivery was skipped. Inactive roots, blocked joins and cycles stay unknown.
      if (completed.has(nodeId)) continue;
      const incoming = graph.incoming.get(nodeId);
      if (!incoming?.length || !incoming.every(({ from }) =>
        (from.port === 'main' || from.port === 'error') && (completed.has(from.node) || skipped.has(from.node)),
      )) continue;
      // Settled predecessors cannot account for an unconnected required port.
      if (hasRequiredInputs(node, registry, (type, index) =>
        incoming.some(({ to }) => to.port === type && to.index === index),
      )) skipped.add(nodeId);
      continue;
    }
    if (skipped.size && registry.get(node.type, node.typeVersion)?.acceptSkippedInputs) {
      for (const { from, to } of graph.incoming.get(nodeId) ?? []) {
        if ((from.port === 'main' || from.port === 'error') && to.port === 'main' && skipped.has(from.node)) {
          (entry.input.main ??= [])[to.index] ??= [];
        }
      }
    }
    if (!isReady(node, registry, entry.input)) continue;
    fillOptionalInputs(node, registry, entry.input);
    queued.add(entry);
    stack.push(entry);
    return true;
  }
  // Cycles and their descendants have no topological rank. Among runnable
  // joins, prefer a strict ancestor, keeping arrival order inside a cycle.
  let selected: ExecEntry | undefined;
  for (const entry of waiting.values()) {
    const node = graph.nodes.get(entry.nodeId);
    if (node === undefined || !isReady(node, registry, entry.input)) continue;
    if (
      selected === undefined ||
      (hasPath(graph, entry.nodeId, selected.nodeId) && !hasPath(graph, selected.nodeId, entry.nodeId))
    ) {
      selected = entry;
    }
  }
  if (selected === undefined) return false;
  fillOptionalInputs(graph.nodes.get(selected.nodeId)!, registry, selected.input);
  queued.add(selected);
  stack.push(selected);
  return true;
}

function isReady(node: WorkflowNode, registry: NodeRegistry, input: PortData): boolean {
  return hasRequiredInputs(node, registry, (type, index) => input[type]?.[index] != null);
}

function hasRequiredInputs(
  node: WorkflowNode,
  registry: NodeRegistry,
  present: (type: string, index: number) => boolean,
): boolean {
  const nodeType = registry.get(node.type, node.typeVersion);
  if (nodeType === undefined) return false;

  for (const [type, definitions] of groupInputs(nodeType)) {
    for (let index = 0; index < definitions.length; index += 1) {
      if (definitions[index]?.required !== false && !present(type, index)) return false;
    }
  }
  return true;
}

function fillOptionalInputs(node: WorkflowNode, registry: NodeRegistry, input: PortData): void {
  const nodeType = registry.get(node.type, node.typeVersion);
  if (nodeType === undefined) return;

  for (const [type, definitions] of groupInputs(nodeType)) {
    const portData = (input[type] ??= []);
    for (let index = 0; index < definitions.length; index += 1) {
      if (portData[index] === undefined || portData[index] === null) {
        portData[index] = [];
      }
    }
  }
}

function groupInputs(nodeType: NodeType): Map<string, PortDef[]> {
  const groups = new Map<string, PortDef[]>();
  for (const port of nodeType.ports.inputs) {
    const definitions = groups.get(port.type) ?? [];
    definitions.push(port);
    groups.set(port.type, definitions);
  }
  return groups;
}

function appendPortItems(input: PortData, port: string, index: number, items: Item[]): void {
  const ports = (input[port] ??= []);
  const current = ports[index] ?? [];
  ports[index] = [...current, ...items];
}

function appendItemSources(
  entry: ExecEntry,
  port: string,
  index: number,
  count: number,
  source: SourceRef,
): void {
  const itemSources = (entry.itemSources ??= {});
  const portSources = (itemSources[port] ??= []);
  const sources = (portSources[index] ??= []);
  for (let itemIndex = 0; itemIndex < count; itemIndex += 1) {
    sources.push({ source, itemIndex });
  }
}

function primaryItems(input: PortData): Item[] {
  return portItems(input, 'main', 0);
}

function portItems(input: PortData, port: string, index: number): Item[] {
  return input[port]?.[index] ?? [];
}

function clonePortData(input: PortData): PortData {
  return deepClone(input);
}

function outputLimitError(
  nodeName: string,
  output: PortData | undefined,
  limit: number,
): ExecutionLimitError | undefined {
  if (output === undefined) return;
  let count = 0;
  for (const ports of Object.values(output)) {
    for (const items of ports) count += items?.length ?? 0;
  }
  if (count > limit) {
    return new ExecutionLimitError(
      `Node "${nodeName}" produced ${count} items, above the limit of ${limit}`,
    );
  }
  return undefined;
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function stampInput(input: PortData): PortData {
  const result: PortData = {};
  for (const [port, ports] of Object.entries(input)) {
    result[port] = ports.map((items, portIndex) => {
      if (items === null) return null;
      return items.map((item, itemIndex) => ({
        ...item,
        pairedItem: { item: itemIndex, input: portIndex },
      }));
    });
  }
  return result;
}

function addMissingPairing(output: PortData, input: PortData): PortData {
  const count = primaryItems(input).length;
  const result: PortData = {};
  for (const [port, ports] of Object.entries(output)) {
    result[port] = ports.map((items) => {
      if (items === null) return null;
      return items.map((item, index) => {
        if (item.pairedItem !== undefined) return item;
        if (count === items.length) return { ...item, pairedItem: { item: index } };
        return item;
      });
    });
  }
  return result;
}

function normalizeOutput(output: unknown): PortData {
  if (output === undefined || output === null) return { main: [[]] };
  if (!Array.isArray(output)) {
    if (isPlainObject(output)) {
      if ('json' in output) return { main: [[output as unknown as Item]] };
      if (Object.values(output).some((value) => Array.isArray(value))) {
        return output as unknown as PortData;
      }
    }
    return { main: [[]] };
  }
  if (output.length === 0) return { main: [[]] };

  const first = output[0];
  if (Array.isArray(first)) {
    return {
      main: output.map((entry) => (Array.isArray(entry) ? entry : [entry as Item])),
    };
  }

  if (isItem(first)) return { main: [output as Item[]] };

  const ports: PortData = {};
  for (const [port, value] of Object.entries(output as unknown as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;
    ports[port] = value.map((entry) => (Array.isArray(entry) ? entry : [entry as Item]));
  }
  return ports;
}

function isItem(value: unknown): value is Item {
  return isPlainObject(value) && isPlainObject(value.json);
}

function ensureAlwaysOutputData(output: PortData, input: PortData): PortData {
  const main = output.main ?? [];
  const hasAnyOutput = main.some((items) => items !== null && items.length > 0);
  if (hasAnyOutput) return output;

  const paired: Array<{ item: number; input: number }> = [];
  for (const [port, ports] of Object.entries(input)) {
    ports.forEach((items, portIndex) => {
      if (items === null) return;
      items.forEach((_item, itemIndex) => {
        paired.push({ item: itemIndex, input: portIndex });
        void port;
      });
    });
  }

  const nextMain = main.length > 0 ? [...main] : [];
  nextMain[0] = [{ json: {}, pairedItem: paired }];
  return { ...output, main: nextMain };
}

function nextExecutionIndex(runData: RunData): number {
  let max = -1;
  for (const tasks of Object.values(runData)) {
    for (const task of tasks) max = Math.max(max, task.executionIndex);
  }
  return max + 1;
}

function markCurrentRunIndex(
  currentRunIndices: Map<string, number>,
  nodeId: string,
  runIndex: number,
): void {
  const current = currentRunIndices.get(nodeId);
  if (current === undefined || runIndex > current) {
    currentRunIndices.set(nodeId, runIndex);
  }
}

/**
 * Nodes a partial run must execute again: the ones marked dirty, every node whose type
 * cannot be pinned (its output must come from executing it), and everything downstream
 * of them, so no later node keeps an output computed from the earlier result.
 */
function computeDirtySet(graph: WorkflowGraph, options: RunOptions, registry: NodeRegistry): Set<string> {
  const dirty = new Set<string>();
  const roots = [...(options.dirtyNodeIds ?? [])];
  if (options.runData !== undefined) {
    for (const node of graph.nodes.values()) {
      if (registry.get(node.type, node.typeVersion)?.pinnable === false) roots.push(node.id);
    }
  }
  for (const nodeId of roots) {
    dirty.add(nodeId);
    for (const downstream of downstreamOf(graph, nodeId)) dirty.add(downstream);
  }
  return dirty;
}

const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  return new ExecutionCanceledError();
}

function resolveItemLineage(
  targetName: string,
  itemIndex: number,
  entry: ExecEntry,
  graph: WorkflowGraph,
  runData: RunData,
  itemSourcesByRun: Map<string, ItemSources>,
  port: string,
  slot: number,
  collect?: (item: Item) => void,
): Item | undefined {
  const target = graph.byName.get(targetName) ?? graph.nodes.get(targetName);
  if (target === undefined) return undefined;

  const itemSource = entry.itemSources?.[port]?.[slot]?.[itemIndex];
  if (itemSource !== undefined && itemSource !== null) {
    const task = runData[itemSource.source.node]?.[itemSource.source.runIndex];
    const items = task?.output?.[itemSource.source.port]?.[itemSource.source.index] ?? [];
    const item = items[itemSource.itemIndex];
    if (item !== undefined) {
      return followLineage(
        item,
        itemSource.itemIndex,
        itemSource.source,
        target.id,
        runData,
        itemSourcesByRun,
        0,
        collect,
      );
    }
  }

  const source = entry.source[slot] ?? null;
  if (source === null) return undefined;

  const task = runData[source.node]?.[source.runIndex];
  const items = task?.output?.[source.port]?.[source.index] ?? [];
  const item = items[itemIndex];
  if (item === undefined) return undefined;

  return followLineage(item, itemIndex, source, target.id, runData, itemSourcesByRun, 0, collect);
}

function followLineage(
  item: Item,
  itemIndex: number,
  source: SourceRef | null,
  targetId: string,
  runData: RunData,
  itemSourcesByRun: Map<string, ItemSources>,
  depth: number,
  collect?: (item: Item) => void,
  visited = collect && new Map<string, number>(),
): Item | undefined {
  if (source === null || depth > 64) return undefined;
  if (visited) {
    // A shorter path can still reach ancestors beyond the first path's depth limit.
    const key = JSON.stringify([source.node, source.runIndex, source.port, source.index, itemIndex]);
    if ((visited.get(key) ?? Infinity) <= depth) return undefined;
    visited.set(key, depth);
  }
  if (source.node === targetId) {
    if (!collect) return item;
    collect(item);
    return undefined;
  }

  const task = runData[source.node]?.[source.runIndex];
  if (task === undefined) return undefined;

  const pairings =
    item.pairedItem === undefined
      ? []
      : Array.isArray(item.pairedItem)
        ? item.pairedItem
        : [item.pairedItem];

  for (const pairing of pairings) {
    const inputIndex = pairing.input ?? 0;
    const taskSources = itemSourcesByRun.get(`${source.node}:${source.runIndex}`);
    const perItem = taskSources?.['main']?.[inputIndex]?.[pairing.item];
    if (perItem !== undefined && perItem !== null) {
      const nextTask = runData[perItem.source.node]?.[perItem.source.runIndex];
      const nextItems =
        nextTask?.output?.[perItem.source.port]?.[perItem.source.index] ?? [];
      const nextItem = nextItems[perItem.itemIndex];
      if (nextItem !== undefined) {
        const found = followLineage(
          nextItem,
          perItem.itemIndex,
          perItem.source,
          targetId,
          runData,
          itemSourcesByRun,
          depth + 1,
          collect,
          visited,
        );
        if (found !== undefined) return found;
      }
      // A shared slot can receive several producers. Its slot-level source
      // cannot identify an ancestor of this row when the recorded path ends.
      continue;
    }

    const inputItems = task.input?.main?.[inputIndex] ?? [];
    const nextItem = inputItems[pairing.item];
    if (nextItem === undefined) continue;

    const nextSource = task.source?.[inputIndex] ?? null;
    const found = followLineage(
      nextItem,
      pairing.item,
      nextSource,
      targetId,
      runData,
      itemSourcesByRun,
      depth + 1,
      collect,
      visited,
    );
    if (found !== undefined) return found;
  }

  return undefined;
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(abortReason(signal));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
    };

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

/** Copies arrays and plain objects as expression resolution does, without evaluating anything. */
function copyLiteral(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyLiteral);
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) result[key] = copyLiteral(entry);
    return result;
  }
  return value;
}
