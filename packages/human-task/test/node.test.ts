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
  type NodeType,
  type ParamValue,
  type SuspensionRequest,
  type WaitResult,
  type WorkflowNode,
} from '@draflow/core';
import { APPROVAL_NODE_TYPE, approvalNode, type ApprovalDecision } from '../src/index.js';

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

const registry = new NodeRegistry().registerAll([sourceType, sinkType, approvalNode]);
const sinks = ['approved', 'rejected', 'expired', 'canceled'] as const;

const approvalParameters = {
  operationId: '={{ $json.operationId }}',
  approvalStepId: 'manager',
  policyId: 'due-change',
  policyRevision: 3,
};

function flow(
  items: Item[] = [{ json: { operationId: 'op-1', taskId: 't-1' } }],
  { parameters = approvalParameters, settings }: { parameters?: Record<string, unknown>; settings?: WorkflowNode['settings'] } = {},
) {
  const source = createNode({ id: 'src', type: sourceType.type, name: 'Source', parameters: { items: items as unknown as ParamValue } });
  const approval = createNode({
    id: 'approve',
    type: APPROVAL_NODE_TYPE,
    name: 'Approve',
    parameters: parameters as Record<string, ParamValue>,
    ...(settings && { settings }),
  });
  const outputs = sinks.map((name) => createNode({ id: name, type: sinkType.type, name }));
  const failed = createNode({ id: 'failed', type: sinkType.type, name: 'failed' });
  return createWorkflow({
    id: 'approval',
    name: 'Approval',
    nodes: [source, approval, ...outputs, failed],
    connections: [
      createConnection({ node: 'src', port: 'main', index: 0 }, { node: 'approve', port: 'main', index: 0 }),
      ...sinks.map((name, index) =>
        createConnection({ node: 'approve', port: 'main', index }, { node: name, port: 'main', index: 0 }),
      ),
      ...(settings?.onError === 'errorOutput'
        ? [createConnection({ node: 'approve', port: 'error', index: 0 }, { node: 'failed', port: 'main', index: 0 })]
        : []),
    ],
  });
}

/** Runs until the approval node suspends, and returns what it asked the host to wait on. */
async function suspend(workflow = flow()) {
  const saved: { state: Checkpoint; request: SuspensionRequest }[] = [];
  const engine = new ExecutionEngine({
    registry,
    persistence: { suspend: (state, request) => void saved.push({ state, request }) },
  });
  const result = await engine.run(workflow).done;
  return { result, saved };
}

/** Resumes a suspended run with a host result. */
async function resume(workflow: ReturnType<typeof flow>, state: Checkpoint, response: WaitResult) {
  const engine = new ExecutionEngine({
    registry,
    persistence: { checkpoint: state, resume: response, suspend: () => expect.fail('suspended again') },
  });
  return engine.run(workflow, { runId: state.runId }).done;
}

const decision = (overrides: Partial<ApprovalDecision> = {}): ApprovalDecision => ({
  requestId: 'req-1',
  operationId: 'op-1',
  approvalStepId: 'manager',
  occurrence: 1,
  result: 'approved',
  decidedAt: 1_700_000_000_000,
  recordRef: 'approval-record-1',
  ...overrides,
});

function ran(result: Awaited<ReturnType<typeof resume>>) {
  return Object.keys(result.runData).filter((id) => [...sinks, 'failed'].includes(id as (typeof sinks)[number]));
}

describe('approval node', () => {
  it('declares four outputs, write effect, no pins and no continue', () => {
    expect(approvalNode.type).toBe('draflow.approval');
    expect(approvalNode.meta).toMatchObject({ category: 'human', externalEffect: 'write' });
    expect(approvalNode.ports.outputs.map((port) => port.label)).toEqual(['Approved', 'Rejected', 'Expired', 'Canceled']);
    expect(approvalNode.pinnable).toBe(false);
    expect(approvalNode.errorModes).toEqual(['errorOutput']);
    const literal = approvalNode.parameters.filter((p) => 'literal' in p && p.literal).map((p) => p.name);
    expect(literal).toEqual(['approvalStepId', 'policyId', 'policyRevision', 'occurrence']);
  });

  // H-A04: pinned data is never taken as a human approval.
  it('validation refuses pins, continue, and expressions in pinned parameters', () => {
    const codes = (workflow: ReturnType<typeof flow>) => validateWorkflow(workflow, registry).issues.map((issue) => issue.code);
    expect(codes(flow())).toEqual([]);
    expect(codes({ ...flow(), pinData: { approve: [{ json: {} }] } })).toContain('PIN_NOT_ALLOWED');
    expect(codes(flow(undefined, { settings: { onError: 'continue' } }))).toContain('ON_ERROR_UNSUPPORTED');
    expect(codes(flow(undefined, { parameters: { ...approvalParameters, approvalStepId: '={{ $json.step }}' } }))).toContain(
      'LITERAL_PARAMETER_EXPRESSION',
    );
  });

  it('suspends on a host approval wait for its one item; the host picks the query time', async () => {
    const { result, saved } = await suspend();
    expect(result.status).toBe('waiting');
    expect(saved.map((s) => s.request)).toEqual([
      {
        mode: 'host',
        kind: 'approval',
        dueAt: 0,
        request: { operationId: 'op-1', approvalStepId: 'manager', occurrence: 1, policyId: 'due-change', policyRevision: 3 },
      },
    ]);
  });

  it('needs a durable host', async () => {
    const result = await new ExecutionEngine({ registry }).run(flow()).done;
    expect(result.status).toBe('error');
    expect(result.error?.message).toMatch(/durable host/);
  });

  it('fails on zero or several items instead of waiting (H-A02)', async () => {
    for (const items of [[], [{ json: { operationId: 'op-1' } }, { json: { operationId: 'op-2' } }]]) {
      const { result, saved } = await suspend(flow(items));
      expect(saved).toEqual([]);
      if (items.length === 0) continue; // An empty input does not run the node at all.
      expect(result.status).toBe('error');
      expect(result.error?.message).toBe('The approval node takes exactly one item, not 2');
    }
  });

  it('fails on an invalid request, and routes the failure to the error output when asked', async () => {
    const missing = flow([{ json: {} }]);
    const { result, saved } = await suspend(missing);
    expect(saved).toEqual([]);
    expect(result.error?.message).toMatch(/^Invalid approval request: operationId /);

    const guarded = flow([{ json: {} }], { settings: { onError: 'errorOutput' } });
    const routed = await suspend(guarded);
    expect(routed.saved).toEqual([]);
    expect(Object.keys(routed.result.runData)).toContain('failed');
    expect(Object.keys(routed.result.runData)).not.toContain('approved');
  });

  it('routes the item by the decision and records it under json.approval', async () => {
    for (const [index, result] of (['approved', 'rejected', 'expired', 'canceled'] as const).entries()) {
      const workflow = flow();
      const { saved } = await suspend(workflow);
      const done = await resume(workflow, saved[0]!.state, { reason: 'result', data: { ...decision({ result }) } });
      expect(done.status).toBe('success');
      expect(ran(done)).toEqual([sinks[index]]);
      const item = done.runData[sinks[index]!]![0]!.output!.main![0]![0]!;
      expect(item.json).toEqual({
        operationId: 'op-1',
        taskId: 't-1',
        approval: {
          result,
          requestId: 'req-1',
          operationId: 'op-1',
          approvalStepId: 'manager',
          decidedAt: 1_700_000_000_000,
          recordRef: 'approval-record-1',
        },
      });
    }
  });

  it('routes a send-back to Rejected with json.approval.reason (ADR 0003 §10)', async () => {
    const workflow = flow();
    const { saved } = await suspend(workflow);
    const done = await resume(workflow, saved[0]!.state, { reason: 'result', data: { ...decision({ result: 'rejected', reason: 'returned' }) } });
    expect(done.status).toBe('success');
    expect(ran(done)).toEqual([sinks[1]]);
    const approval = done.runData[sinks[1]!]![0]!.output!.main![0]![0]!.json.approval as Record<string, unknown>;
    expect(approval).toMatchObject({ result: 'rejected', reason: 'returned' });
    // A plain rejection has no reason key at all.
    const plain = await resume(workflow, saved[0]!.state, { reason: 'result', data: { ...decision({ result: 'rejected' }) } });
    expect(Object.hasOwn(plain.runData[sinks[1]!]![0]!.output!.main![0]![0]!.json.approval as object, 'reason')).toBe(false);
  });

  it('takes no branch on a host failure, an invalid decision, or a decision for another request', async () => {
    const cases: [WaitResult, RegExp][] = [
      [{ reason: 'result', data: {}, failure: 'Approval request rejected by the host: no approver' }, /no approver/],
      [{ reason: 'result', data: { ...decision(), result: 'maybe' } }, /^Invalid approval decision: result /],
      [{ reason: 'result', data: { ...decision(), approver: 'u1' } }, /Unknown approval decision field "approver"/],
      [{ reason: 'result', data: { ...decision(), reason: 'returned' } }, /reason returned belongs to a rejected decision/],
      [{ reason: 'result', data: { ...decision({ result: 'rejected' }), reason: 'resubmit' } }, /reason must be one of returned/],
      [{ reason: 'result', data: { ...decision({ operationId: 'op-2' }) } }, /another request/],
      [{ reason: 'result', data: { ...decision({ approvalStepId: 'director' }) } }, /another request/],
      [{ reason: 'result', data: { ...decision({ occurrence: 2 }) } }, /another request/],
      [{ reason: 'event', data: { ...decision() } }, /Missing approval decision/],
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
