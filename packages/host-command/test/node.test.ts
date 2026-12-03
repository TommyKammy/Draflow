import { describe, expect, it } from 'vitest';
import {
  ExecutionEngine,
  NodeRegistry,
  createConnection,
  createNode,
  createWorkflow,
  validateWorkflow,
  type Checkpoint,
  type Item,
  type JsonObject,
  type NodeType,
  type ParamValue,
  type SuspensionRequest,
  type WaitResult,
  type WorkflowNode,
} from '@draflow/core';
import { HOST_COMMAND_NODE_TYPE, hostCommandNode } from '../src/index.js';

/** Emits the items given in its `items` parameter. */
const sourceType: NodeType = {
  type: 'test.source',
  version: 1,
  meta: { label: 'Source', category: 'trigger' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [{ name: 'items', label: 'Items', type: 'json', literal: true, default: [] }],
  execute(ctx) {
    return ctx.param<Item[]>('items', 0);
  },
};

const sinkType: NodeType = {
  type: 'test.sink',
  version: 1,
  meta: { label: 'Sink', category: 'core' },
  ports: { inputs: [{ type: 'main', required: true }], outputs: [{ type: 'main' }] },
  parameters: [],
  execute(ctx) {
    return [...ctx.items];
  },
};

const registry = new NodeRegistry().registerAll([sourceType, sinkType, hostCommandNode]);
const sinks = ['succeeded', 'refused'] as const;

const commandParameters = {
  commandType: 'close',
  step: 'close-after-decision',
  operationId: '={{ $json.operationId }}',
  input: { reason: '={{ $json.approval.result }}' },
};

function flow(
  items: Item[] = [{ json: { operationId: 'op-1', approval: { result: 'rejected' } } }],
  { parameters = commandParameters, settings }: { parameters?: Record<string, unknown>; settings?: WorkflowNode['settings'] } = {},
) {
  const source = createNode({ id: 'src', type: sourceType.type, name: 'Source', parameters: { items: items as unknown as ParamValue } });
  const command = createNode({
    id: 'command',
    type: HOST_COMMAND_NODE_TYPE,
    name: 'Close',
    parameters: parameters as Record<string, ParamValue>,
    ...(settings && { settings }),
  });
  const outputs = sinks.map((name) => createNode({ id: name, type: sinkType.type, name }));
  const failed = createNode({ id: 'failed', type: sinkType.type, name: 'failed' });
  return createWorkflow({
    id: 'command',
    name: 'Command',
    nodes: [source, command, ...outputs, failed],
    connections: [
      createConnection({ node: 'src', port: 'main', index: 0 }, { node: 'command', port: 'main', index: 0 }),
      ...sinks.map((name, index) =>
        createConnection({ node: 'command', port: 'main', index }, { node: name, port: 'main', index: 0 }),
      ),
      ...(settings?.onError === 'errorOutput'
        ? [createConnection({ node: 'command', port: 'error', index: 0 }, { node: 'failed', port: 'main', index: 0 })]
        : []),
    ],
  });
}

async function suspend(workflow = flow()) {
  const saved: { state: Checkpoint; request: SuspensionRequest }[] = [];
  const engine = new ExecutionEngine({
    registry,
    persistence: { suspend: (state, request) => void saved.push({ state, request }) },
  });
  const result = await engine.run(workflow).done;
  return { result, saved };
}

async function resume(workflow: ReturnType<typeof flow>, state: Checkpoint, response: WaitResult) {
  const engine = new ExecutionEngine({
    registry,
    persistence: { checkpoint: state, resume: response, suspend: () => expect.fail('suspended again') },
  });
  return engine.run(workflow, { runId: state.runId }).done;
}

const answer = (outcome: JsonObject, overrides: JsonObject = {}): JsonObject => ({
  commandId: 'c'.repeat(64),
  type: 'close',
  step: 'close-after-decision',
  operationId: 'op-1',
  outcome,
  ...overrides,
});

function ran(result: Awaited<ReturnType<typeof resume>>) {
  return Object.keys(result.runData).filter((id) => [...sinks, 'failed'].includes(id as (typeof sinks)[number]));
}

describe('host command node', () => {
  it('declares two outputs, write effect, no pins and no continue', () => {
    expect(hostCommandNode.type).toBe('draflow.hostCommand');
    expect(hostCommandNode.meta).toMatchObject({ category: 'network', externalEffect: 'write' });
    expect(hostCommandNode.ports.outputs.map((port) => port.label)).toEqual(['Succeeded', 'Refused']);
    expect(hostCommandNode.pinnable).toBe(false);
    expect(hostCommandNode.errorModes).toEqual(['errorOutput']);
    const literal = hostCommandNode.parameters.filter((p) => 'literal' in p && p.literal).map((p) => p.name);
    expect(literal).toEqual(['commandType', 'step']);
  });

  it('validation refuses pins, continue, and expressions in the type and step', () => {
    const codes = (workflow: ReturnType<typeof flow>) => validateWorkflow(workflow, registry).issues.map((issue) => issue.code);
    expect(codes(flow())).toEqual([]);
    expect(codes({ ...flow(), pinData: { command: [{ json: {} }] } })).toContain('PIN_NOT_ALLOWED');
    expect(codes(flow(undefined, { settings: { onError: 'continue' } }))).toContain('ON_ERROR_UNSUPPORTED');
    expect(codes(flow(undefined, { parameters: { ...commandParameters, step: '={{ $json.step }}' } }))).toContain(
      'LITERAL_PARAMETER_EXPRESSION',
    );
  });

  it('suspends on a host command wait with its input evaluated', async () => {
    const { result, saved } = await suspend();
    expect(result.status).toBe('waiting');
    expect(saved.map((s) => s.request)).toEqual([
      {
        mode: 'host',
        kind: 'command',
        dueAt: 0,
        request: { type: 'close', step: 'close-after-decision', operationId: 'op-1', input: { reason: 'rejected' } },
      },
    ]);
  });

  it('needs a durable host', async () => {
    const result = await new ExecutionEngine({ registry }).run(flow()).done;
    expect(result.status).toBe('error');
    expect(result.error?.message).toMatch(/durable host/);
  });

  it('fails on several items, a missing operation or an oversized input instead of waiting', async () => {
    const two = await suspend(flow([{ json: { operationId: 'op-1' } }, { json: { operationId: 'op-2' } }]));
    expect(two.saved).toEqual([]);
    expect(two.result.error?.message).toBe('The host command node takes exactly one item, not 2');

    const missing = await suspend(flow([{ json: { approval: { result: 'rejected' } } }]));
    expect(missing.saved).toEqual([]);
    expect(missing.result.error?.message).toMatch(/^Invalid host command: operationId /);

    const large = await suspend(
      flow(undefined, { parameters: { ...commandParameters, input: { note: 'x'.repeat(5000) } } }),
    );
    expect(large.saved).toEqual([]);
    expect(large.result.error?.message).toMatch(/input exceeds 4096 bytes/);
  });

  it('routes Succeeded and Refused and records the outcome under json.hostCommand', async () => {
    const workflow = flow();
    const { saved } = await suspend(workflow);
    const succeeded = await resume(workflow, saved[0]!.state, {
      reason: 'result',
      data: answer({ status: 'succeeded', data: { recordVersion: 4 }, replayed: true }),
    });
    expect(ran(succeeded)).toEqual(['succeeded']);
    expect(succeeded.runData.succeeded![0]!.output!.main![0]![0]!.json.hostCommand).toEqual({
      type: 'close',
      step: 'close-after-decision',
      commandId: 'c'.repeat(64),
      status: 'succeeded',
      data: { recordVersion: 4 },
      replayed: true,
    });

    const refused = await resume(workflow, saved[0]!.state, {
      reason: 'result',
      data: answer({ status: 'refused', reason: 'stale_subject' }),
    });
    expect(ran(refused)).toEqual(['refused']);
    expect(refused.runData.refused![0]!.output!.main![0]![0]!.json.hostCommand).toMatchObject({
      status: 'refused',
      reason: 'stale_subject',
    });
  });

  it('routes on resume without evaluating its input or operation again', async () => {
    const { saved } = await suspend();
    // The host's environment changed since the wait: these expressions now fail.
    const changed = flow(undefined, {
      parameters: { ...commandParameters, operationId: '={{ $json.gone.deep }}', input: { reason: '={{ $json.gone.deep }}' } },
    });
    const done = await resume(changed, saved[0]!.state, {
      reason: 'result',
      data: answer({ status: 'succeeded', data: {}, replayed: false }),
    });
    expect(ran(done)).toEqual(['succeeded']);
    expect(done.runData.succeeded![0]!.output!.main![0]![0]!.json.hostCommand).toMatchObject({ status: 'succeeded' });
  });

  it('takes no branch on a host failure, a temporary outcome or an outcome for another command', async () => {
    const cases: [WaitResult, RegExp][] = [
      [{ reason: 'result', data: {}, failure: 'Host command conflict: the input differs' }, /input differs/],
      [{ reason: 'result', data: answer({ status: 'retryable' }) }, /Invalid host command outcome/],
      [{ reason: 'result', data: answer({ status: 'succeeded', data: {} }) }, /Invalid host command outcome/],
      [{ reason: 'result', data: answer({ status: 'refused', reason: 'x' }, { step: 'apply' }) }, /another command/],
      [{ reason: 'result', data: answer({ status: 'refused', reason: 'x' }, { operationId: '' }) }, /another command/],
      [{ reason: 'event', data: answer({ status: 'refused', reason: 'x' }) }, /Missing host command outcome/],
    ];
    for (const [response, message] of cases) {
      for (const settings of [undefined, { onError: 'errorOutput' as const }]) {
        const workflow = flow(undefined, { ...(settings && { settings }) });
        const { saved } = await suspend(workflow);
        const done = await resume(workflow, saved[0]!.state, response);
        if (settings) {
          expect(ran(done), JSON.stringify(response)).toEqual(['failed']);
          expect(done.runData.failed![0]!.output!.main![0]![0]!.json.error).toMatch(message);
        } else {
          expect(done.status, JSON.stringify(response)).toBe('error');
          expect(done.error?.message).toMatch(message);
          expect(ran(done)).toEqual([]);
        }
      }
    }
  });
});
