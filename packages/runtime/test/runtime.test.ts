import { describe, expect, it } from 'vitest';
import { parseWorkflow, NodeRegistry, type NodeType, type Workflow, type WorkflowNode } from '@draflow/core';
import { MemoryRuntime, type TriggerRegistration } from '../src/index.js';

const source: NodeType = {
  type: 'source', version: 1, meta: { category: 'trigger', label: 'Source' },
  parameters: [], ports: { inputs: [], outputs: [{ type: 'main' }] },
};
const stamp: NodeType = {
  ...source, type: 'stamp', meta: { category: 'transform', label: 'Stamp' },
  ports: { inputs: [{ type: 'main' }], outputs: [{ type: 'main' }] },
  execute: ctx => ctx.items.map(item => ({
    json: { ...item.json, label: ctx.param<string>('label'), run: ctx.execution.id },
  })),
};

function node(id: string, type: string): WorkflowNode {
  return { id, name: id, type, typeVersion: 1, parameters: { label: 'published' }, position: { x: 0, y: 0 } };
}

function draft(): Workflow {
  return {
    id: 'flow', name: 'Flow', schema: 'draflow/v1', settings: {},
    nodes: [node('left', 'source'), node('right', 'source'), node('a', 'stamp'), node('b', 'stamp')],
    connections: ([['left', 'a'], ['right', 'b']] as const).map(([from, to]) => ({
      id: from, from: { node: from, port: 'main', index: 0 }, to: { node: to, port: 'main', index: 0 },
    })),
    pinData: { a: [{ json: { label: 'editor preview' } }] },
  };
}

const event = { key: 'delivery-42', runId: 'run-42', items: [{ json: { payload: 42 } }] };

describe('published executions', () => {
  it('pins ID order on publication and preserves layout order on unversioned restores', async () => {
    const join: NodeType = {
      ...stamp, type: 'join', ports: { ...stamp.ports, inputs: [{ type: 'main' }, { type: 'main' }] },
    };
    const registry = new NodeRegistry().registerAll([source, join]);
    const runtime = new MemoryRuntime({ registry });
    const a = node('a', 'join');
    a.position.y = 100;
    const wf: Workflow = {
      ...draft(), nodes: [node('left', 'source'), node('b', 'join'), a],
      connections: ['b', 'a'].flatMap(id => [0, 1].map(index => ({
        id: id + index, from: { node: 'left', port: 'main', index: 0 }, to: { node: id, port: 'main', index },
      }))),
    };
    delete wf.pinData;
    runtime.restore({ revision: 1, workflow: wf });
    runtime.saveDraft(wf);
    const published = runtime.publish('flow');
    expect(published.workflow.settings.joinOrder).toBe('id-v1');
    expect(wf.settings).toEqual({});
    for (const [revision, expected] of [[1, ['b', 'a']], [2, ['a', 'b']]] as const) {
      await runtime.activate('flow', revision);
      const { result } = await runtime.fire('flow', 'left', event);
      expect(result.status).toBe('success');
      expect(Object.keys(result.runData)).toEqual(['left', ...expected]);
    }
  });

  it('requires an installed version on publication without rewriting the draft', () => {
    const registry = new NodeRegistry().registerAll([source, stamp, { ...stamp, version: 3 }]);
    const runtime = new MemoryRuntime({ registry });
    expect(registry.require('stamp').version).toBe(3);
    for (const version of [2, 99]) {
      const workflow = draft();
      workflow.nodes[2]!.typeVersion = version;
      runtime.saveDraft(workflow);
      expect(() => runtime.publish('flow')).toThrow(/not registered/);
      expect(runtime.loadDraft('flow')!.nodes[2]!.typeVersion).toBe(version);
    }
    runtime.saveDraft(draft());
    expect(runtime.publish('flow')).toMatchObject({ revision: 1 });
  });

  it('runs the published snapshot after draft edits and registry additions', async () => {
    const registry = new NodeRegistry().registerAll([source, stamp]);
    const runtime = new MemoryRuntime({ registry });
    const workflow = draft();
    runtime.saveDraft(workflow);
    const published = runtime.publish('flow');
    published.workflow.nodes[2]!.parameters.label = 'changed return value';
    workflow.nodes[2]!.parameters.label = 'new draft';
    runtime.saveDraft(workflow);
    registry.register({ ...stamp, version: 2, execute: () => [] });
    const next = runtime.publish('flow');
    await runtime.activate('flow', published.revision);
    const run = await runtime.fire('flow', 'left', event);
    expect(run).toMatchObject({
      revision: 1, workflowId: 'flow', triggerNodeId: 'left', eventKey: 'delivery-42',
      nodeVersions: { a: { type: 'stamp', version: 1 } }, result: { id: 'run-42', status: 'success' },
    });
    expect(run.result.runData.a?.[0]?.output?.main?.[0]?.[0]?.json)
      .toEqual({ payload: 42, label: 'published', run: 'run-42' });
    expect(next.revision).toBe(2);
  });

  it('captures nested input at fire time when a producer immediately reuses its buffer', async () => {
    const runtime = new MemoryRuntime({ registry: new NodeRegistry().registerAll([source, stamp]) });
    runtime.saveDraft(draft());
    runtime.publish('flow');
    await runtime.activate('flow', 1);
    const payload = { sequence: 1 };
    const accepted = runtime.fire('flow', 'left', { items: [{ json: { payload } }] });
    payload.sequence = 2;
    const run = await accepted;
    expect(run.result.runData.a?.[0]?.output?.main?.[0]?.[0]?.json.payload).toEqual({ sequence: 1 });
  });

  it('keeps object-valued expression results from altering the publication across runs', async () => {
    const increment: NodeType = {
      ...stamp,
      execute(ctx) {
        const counter = ctx.param<{ value: number }>('counter');
        counter.value += 1;
        return [{ json: { count: counter.value } }];
      },
    };
    const runtime = new MemoryRuntime({ registry: new NodeRegistry().registerAll([source, increment]) });
    const workflow = draft();
    workflow.nodes[2]!.parameters = { initial: { value: 0 }, counter: '={{ $parameter.initial }}' };
    runtime.saveDraft(workflow);
    runtime.publish('flow');
    await runtime.activate('flow', 1);
    for (let attempt = 0; attempt < 2; attempt++) {
      const run = await runtime.fire('flow', 'left', { items: event.items });
      expect(run.result.runData.a?.[0]?.output?.main?.[0]?.[0]?.json.count).toBe(1);
    }
  });

  it.each([['left', 'a'], ['right', 'b']])('executes only the branch registered for %s', async (id, output) => {
    const registrations = new Map<string, TriggerRegistration>();
    const runtime = new MemoryRuntime({
      registry: new NodeRegistry().registerAll([source, stamp]),
      registerTrigger: registration => { registrations.set(registration.node.id, registration); },
    });
    runtime.saveDraft(draft());
    runtime.publish('flow');
    await runtime.activate('flow', 1);
    const run = await registrations.get(id)!.fire(event);
    expect(Object.keys(run.result.runData)).toEqual([id, output]);
    await expect(runtime.fire('flow', output, event)).rejects.toThrow('Unknown active trigger');
  });

  it('rolls back partial registration and fences callbacks through repeated lifecycle operations', async () => {
    const live = new Set<TriggerRegistration>();
    let fail = true;
    const runtime = new MemoryRuntime({
      registry: new NodeRegistry().registerAll([source, stamp]),
      async registerTrigger(reg) {
        live.add(reg);
        reg.signal.addEventListener('abort', () => live.delete(reg), { once: true });
        await expect(reg.fire(event)).rejects.toThrow('Inactive trigger');
        if (reg.revision === 2 && reg.node.id === 'right' && fail) throw new Error('setup failed');
      },
    });
    runtime.saveDraft(draft());
    runtime.publish('flow');
    runtime.publish('flow');
    await Promise.all([runtime.activate('flow', 1), runtime.activate('flow', 1)]);
    const old = [...live][0]!;
    await expect(runtime.activate('flow', 2)).rejects.toThrow('setup failed');
    expect(live.size).toBe(2);
    expect((await old.fire(event)).revision).toBe(1);
    fail = false;
    await runtime.activate('flow', 2);
    expect(live.size).toBe(2);
    await expect(old.fire(event)).rejects.toThrow('Inactive trigger');
    await Promise.all([runtime.deactivate('flow'), runtime.deactivate('flow')]);
    expect(live.size).toBe(0);
    await expect(runtime.fire('flow', 'left', event)).rejects.toThrow('Inactive workflow');
  });

  it('validates publication and requires the exact installed versions on restore before registration', async () => {
    const registry = new NodeRegistry().registerAll([source, { ...stamp, version: 2 }]);
    const runtime = new MemoryRuntime({ registry });
    const workflow = draft();
    for (const n of workflow.nodes) if (n.type === 'stamp') n.typeVersion = 2;
    runtime.saveDraft(workflow);
    const release = runtime.publish('flow');
    workflow.nodes.pop();
    runtime.saveDraft(workflow);
    expect(() => runtime.publish('flow')).toThrow('unknown node');
    const registrations: string[] = [];
    const targetRegistry = new NodeRegistry().registerAll([source, stamp]);
    const target = new MemoryRuntime({
      registry: targetRegistry,
      registerTrigger: reg => { registrations.push(reg.node.id); },
    });
    expect(() => target.restore(release)).toThrow('requires stamp@2, resolved none');
    await expect(target.activate('flow', 1)).rejects.toThrow('Unknown publication');
    expect(registrations).toEqual([]);
    targetRegistry.register({ ...stamp, version: 2 });
    target.restore(release);
    await target.activate('flow', 1);
    expect(registrations).toEqual(['left', 'right']);
  });
});

it('checks defaults before publishing and pins the trusted implementation across JSON restore', async () => {
  const input: NodeType = { ...source, determinism: { kind: 'input', implementationId: 'host/1' } };
  const action: NodeType = {
    ...stamp, determinism: { kind: 'external', implementationId: 'writer/1' },
    parameters: [{ type: 'string', name: 'operationId', label: 'Key', default: '={{ $execution.id }}' }],
  };
  const runtime = new MemoryRuntime({ registry: new NodeRegistry().registerAll([input, action]) });
  const flow = draft();
  flow.settings = { determinism: 'strict' };
  runtime.saveDraft(flow);
  expect(() => runtime.publish('flow')).toThrow(/a parameters.operationId/);
  for (const n of flow.nodes) n.parameters.operationId = '={{ $json.id }}';
  runtime.saveDraft(flow);
  const { workflow, revision } = runtime.publish('flow');
  expect(revision).toBe(1);
  expect(workflow.nodes.map(n => n.implementationId)).toEqual(['host/1', 'host/1', 'writer/1', 'writer/1']);
  expect(flow.nodes[0]!.implementationId).toBeUndefined();
  expect(parseWorkflow(JSON.stringify(workflow))).toEqual(workflow);
  const changed = new MemoryRuntime({ registry: new NodeRegistry().registerAll([input, {
    ...action, determinism: { kind: 'external', implementationId: 'writer/2' },
  }]) });
  expect(() => changed.restore({ workflow, revision })).toThrow(/differs/);
  delete workflow.nodes[0]!.implementationId;
  expect(() => changed.restore({ workflow, revision })).toThrow(/Missing implementation/);
  const other = new MemoryRuntime({ registry: new NodeRegistry().registerAll([source, stamp]) });
  other.saveDraft(flow);
  expect(() => other.publish('flow')).toThrow(/Declare/);
  flow.settings.joinOrder = 'canvas-v1';
  runtime.saveDraft(flow);
  expect(() => runtime.publish('flow')).toThrow(/id-v1/);
  expect(() => parseWorkflow({ ...flow, settings: { determinism: 'unknown' } })).toThrow(/determinism/);
});
