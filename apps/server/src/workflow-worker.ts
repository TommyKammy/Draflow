// The worker a business host runs to drive its workflows with Draflow (I1a plan 5, D-I1 to
// D-I4). The host hands over three adapters: its approval records, its business commands
// and its queue of events for Draflow. The worker starts a workflow for each requested
// operation, chosen by the operation's type (I1b plan D-B2), and passes each committed
// approval decision to the run waiting on it. The worker reads no business values: those
// are the workflow's and the host's to check. Every
// host-specific step stays in the adapters, so the same worker runs against the
// conformance kit's test host and against Prood.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isPlainObject, NodeRegistry, type JsonObject, type NodeType } from '@draflow/core';
import { isHostCommandId, hostCommandNode, type HostCommandPort } from '@draflow/host-command';
import { approvalNode, type ApprovalPort } from '@draflow/human-task';
import { standardNodes } from '@draflow/nodes';
import { NodeHost, type HostOptions } from './host.js';
import type { SharedOptions } from './postgres.js';
import { QueueFull } from './sqlite.js';

/** Node type of the trigger a host event starts. */
export const HOST_EVENT_NODE_TYPE = 'draflow.hostEvent';

/**
 * The trigger of a workflow the host starts: its one item is the event's payload, such as
 * a requested operation. The worker starts it; nothing else does.
 */
export const hostEventTrigger: NodeType = {
  type: HOST_EVENT_NODE_TYPE,
  version: 1,
  meta: { label: 'Host event', category: 'trigger', description: 'Starts on an event the host delivers' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
  execute: (ctx) => [...ctx.items],
};

/** One claim of an event from the host's queue (the kit's `WorkflowDelivery`). */
export interface HostDelivery {
  deliveryId: string;
  /** The event's own ID, the same on every delivery of it. */
  eventId: string;
  attempt: number;
  eventType: string;
  payload: unknown;
}

/**
 * The host's queue of events for Draflow, bound to one organization. An event is queued
 * in the same commit as what it reports, claimed under a lease, and confirmed with the
 * worker's receipt. A claim whose lease runs out comes again under the same event ID.
 */
export interface HostDeliveryQueue {
  claim(input: { leaseToken: string; leaseMs: number }): Promise<HostDelivery | undefined>;
  /** False when another claimant holds the delivery now. */
  confirm(input: { deliveryId: string; leaseToken: string; receipt: string }): Promise<boolean>;
}

/** What a host hands the worker, all bound to the worker's organization. */
export interface HostAdapter {
  approvals: ApprovalPort;
  commands: HostCommandPort;
  delivery: HostDeliveryQueue;
}

/** Phase 8 business runs, kept on the same ledger and lane as workflows (I1a plan D-I2). */
export interface BusinessCallbacks {
  prepare: NonNullable<HostOptions['prepareBusiness']>;
  execute?: HostOptions['executeBusiness'];
  lookupReceipt?: HostOptions['lookupBusinessReceipt'];
}

/** A workflow and the trigger a requested operation starts it from. */
export interface WorkflowStart {
  workflowId: string;
  triggerNodeId: string;
}

export interface WorkflowWorkerOptions {
  /** The SQLite ledger, or its local file when `shared` puts the ledger in PostgreSQL. */
  ledgerPath: string;
  organization: string;
  adapter: HostAdapter;
  /**
   * The workflow each operation type starts, by the `operationType` of the requested
   * operation (I1b plan D-B2). A type with no route is confirmed as `ignored`.
   */
  routes?: Readonly<Record<string, WorkflowStart>>;
  /**
   * The workflow a requested operation without an `operationType` starts. Kept only while a
   * host still sends I1a's payload; I1b-03-P removes it.
   */
  start?: WorkflowStart;
  /** Nodes beyond the standard, approval, host command and host event nodes, such as Rule Evaluate. */
  nodes?: readonly NodeType[];
  shared?: Omit<SharedOptions, 'organization'>;
  business?: BusinessCallbacks;
  /** How long a claimed delivery stays hidden from other claimants. Default: one minute. */
  leaseMs?: number;
  /** How long `run` sleeps when the queue is empty or the ledger is full. Default: 250 ms. */
  idleMs?: number;
  /** Called with a delivery the worker could not take, before it tries again. */
  onDeliveryError?: (error: unknown) => void;
  /** Further NodeHost options, such as `fetch`, `httpAuth` or `approvalQueryMs`. */
  host?: Omit<
    HostOptions,
    | 'registry'
    | 'organization'
    | 'shared'
    | 'approvals'
    | 'commands'
    | 'businessOnly'
    | 'prepareBusiness'
    | 'executeBusiness'
    | 'lookupBusinessReceipt'
  >;
}

/**
 * What the worker did with one delivery, as it confirms it:
 * - `started`: a run was accepted for the requested operation (a redelivery finds the same run).
 * - `decision`: the decision went to the ledger, with the ledger's outcome.
 * - `invalid` and `ignored`: the event cannot start or resume anything, so it is confirmed
 *   and never comes again; the receipt says why.
 * - `deferred`: the ledger is full. The delivery is left unconfirmed and comes again after its lease.
 */
export type DeliveryResult =
  | { status: 'started'; runId: string; confirmed: boolean }
  | { status: 'decision'; outcome: string; runId?: string; duplicate?: true; confirmed: boolean }
  | { status: 'invalid' | 'ignored'; reason: string; confirmed: boolean }
  | { status: 'deferred' };

const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_IDLE_MS = 250;
/** Longest reason kept in a receipt. */
const MAX_RECEIPT_REASON = 200;

/**
 * The operation type and items a requested operation starts its workflow with, or why it
 * cannot start one. Only `operationId` is required: the worker keys the run by the event
 * and never reads the business values.
 */
function requestedItems(
  payload: unknown,
): { ok: true; operationType?: string; items: { json: JsonObject }[] } | { ok: false; reason: string } {
  if (!isPlainObject(payload)) return { ok: false, reason: 'payload is not an object' };
  let json: JsonObject;
  try {
    json = JSON.parse(JSON.stringify(payload)) as JsonObject;
  } catch {
    return { ok: false, reason: 'payload is not JSON' };
  }
  if (!isPlainObject(json)) return { ok: false, reason: 'payload is not an object' };
  if (!isHostCommandId(json.operationId)) return { ok: false, reason: 'operationId must be a non-empty string' };
  if (json.operationType === undefined) return { ok: true, items: [{ json }] };
  if (!isHostCommandId(json.operationType)) return { ok: false, reason: 'operationType must be a non-empty string' };
  return { ok: true, operationType: json.operationType, items: [{ json }] };
}

const validStart = (start: WorkflowStart | undefined): start is WorkflowStart =>
  isPlainObject(start) && isHostCommandId(start.workflowId) && isHostCommandId(start.triggerNodeId);

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, MAX_RECEIPT_REASON);

/**
 * A NodeHost wired to one host's adapters, with the loop that takes the host's deliveries.
 * Workflow runs and Phase 8 business runs share its ledger and its one `all` lane (D-I2).
 */
export class WorkflowWorker {
  readonly host: NodeHost;
  readonly #options: WorkflowWorkerOptions;
  readonly #leaseMs: number;
  readonly #idleMs: number;
  readonly #routes: ReadonlyMap<string, WorkflowStart>;

  constructor(options: WorkflowWorkerOptions) {
    const { organization, adapter, business } = options;
    this.#leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.#idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    for (const value of [this.#leaseMs, this.#idleMs]) {
      if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid worker interval');
    }
    const routes = Object.entries(options.routes ?? {});
    if (routes.length === 0 && options.start === undefined) throw new TypeError('Expected the workflows operations start');
    for (const [type, start] of routes) {
      if (!isHostCommandId(type) || !validStart(start)) throw new TypeError('Expected the workflow and trigger an operation type starts');
    }
    if (options.start !== undefined && !validStart(options.start))
      throw new TypeError('Expected the workflow and trigger an operation starts');
    this.#routes = new Map(routes.map(([type, { workflowId, triggerNodeId }]) => [type, { workflowId, triggerNodeId }]));
    this.#options = options;
    const registry = new NodeRegistry().registerAll([
      ...standardNodes,
      approvalNode,
      hostCommandNode,
      hostEventTrigger,
      ...(options.nodes ?? []),
    ]);
    this.host = new NodeHost(options.ledgerPath, {
      ...options.host,
      registry,
      organization,
      ...(options.shared && { shared: { ...options.shared, organization } }),
      approvals: adapter.approvals,
      commands: adapter.commands,
      ...(business && {
        prepareBusiness: business.prepare,
        ...(business.execute && { executeBusiness: business.execute }),
        ...(business.lookupReceipt && { lookupBusinessReceipt: business.lookupReceipt }),
      }),
    });
  }

  /**
   * Claims the oldest due delivery and takes it. Undefined when none was due. A failure of
   * the queue or the ledger other than a full ledger is thrown, and the delivery comes
   * again once its lease runs out.
   */
  async deliverNext(): Promise<DeliveryResult | undefined> {
    const leaseToken = randomUUID();
    const delivery = await this.#options.adapter.delivery.claim({ leaseToken, leaseMs: this.#leaseMs });
    if (!delivery) return undefined;
    const confirm = (receipt: string) =>
      this.#options.adapter.delivery.confirm({ deliveryId: delivery.deliveryId, leaseToken, receipt });

    if (delivery.eventType === 'operation.requested') {
      const parsed = requestedItems(delivery.payload);
      if (!parsed.ok) return { status: 'invalid', reason: parsed.reason, confirmed: await confirm('invalid:' + parsed.reason) };
      const start = parsed.operationType === undefined ? this.#options.start : this.#routes.get(parsed.operationType);
      if (!start) {
        const reason =
          parsed.operationType === undefined
            ? 'no workflow for an operation without operationType'
            : 'no workflow for operation type ' + parsed.operationType.slice(0, 64);
        return { status: 'ignored', reason, confirmed: await confirm('ignored:' + reason) };
      }
      let runId: string;
      try {
        // The event ID is the key, kept for good: a redelivery finds the run it started
        // however late it comes, even after that run finished.
        runId = this.host.accept(
          start.workflowId,
          start.triggerNodeId,
          { key: delivery.eventId, items: parsed.items },
          { keepKey: true },
        );
      } catch (error) {
        if (error instanceof QueueFull) return { status: 'deferred' };
        throw error;
      }
      return { status: 'started', runId, confirmed: await confirm('run:' + runId) };
    }

    if (delivery.eventType === 'approval.decision.committed') {
      let outcome;
      try {
        outcome = this.host.acceptApprovalDecision(delivery.payload as Parameters<NodeHost['acceptApprovalDecision']>[0]);
      } catch (error) {
        // Only a malformed event throws here: it can never resume a run.
        if (!(error instanceof TypeError)) throw error;
        const reason = reasonOf(error);
        return { status: 'invalid', reason, confirmed: await confirm('invalid:' + reason) };
      }
      const label = outcome.status + (outcome.reason ? ':' + outcome.reason : '');
      return {
        status: 'decision',
        outcome: label,
        ...(outcome.runId !== undefined && { runId: outcome.runId }),
        ...(outcome.duplicate && { duplicate: true as const }),
        confirmed: await confirm('decision:' + label),
      };
    }

    const reason = 'unknown event type ' + String(delivery.eventType).slice(0, 64);
    return { status: 'ignored', reason, confirmed: await confirm('ignored:' + reason) };
  }

  /**
   * Takes deliveries until `signal` aborts, sleeping while the queue is empty or the
   * ledger is full. A failed delivery is reported and tried again after the idle time.
   */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let result: DeliveryResult | undefined;
      try {
        result = await this.deliverNext();
      } catch (error) {
        this.#options.onDeliveryError?.(error);
      }
      if (result === undefined || result.status === 'deferred') {
        await delay(this.#idleMs, undefined, { signal }).catch(() => undefined);
      }
    }
  }

  close(deadlineMs?: number) {
    return this.host.close(deadlineMs);
  }
}
