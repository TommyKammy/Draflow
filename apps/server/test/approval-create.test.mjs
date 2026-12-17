// H1a-02 (ADR 0003 §5, proposal 7.8): the approval node waits, and the host asks its
// approvals port to create the request with a key fixed by the organization and the
// request. Every retry and every restart sends the same key, so the host never creates
// two requests. Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { approvalNode } from '@draflow/human-task';
import { NodeHost } from '../dist/host.js';
import { until } from './fixture.mjs';

const trigger = {
  type: 'event',
  version: 1,
  meta: { category: 'trigger', label: 'Event' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
};
const registry = new NodeRegistry().registerAll([...standardNodes, trigger, approvalNode]);

const at = (x) => ({ x, y: 0 });
function flow({ onError } = {}) {
  return {
    schema: 'draflow/v1',
    id: 'approval',
    name: 'Approval request',
    settings: {},
    nodes: [
      { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: at(0) },
      {
        id: 'approve',
        name: 'approve',
        type: 'draflow.approval',
        typeVersion: 1,
        parameters: {
          operationId: '={{ $json.operationId }}',
          approvalStepId: 'manager',
          policyId: 'due-change',
          policyRevision: 3,
        },
        ...(onError && { settings: { onError } }),
        position: at(200),
      },
      { id: 'approved', name: 'approved', type: 'draflow.noOp', typeVersion: 1, parameters: {}, position: at(400) },
      { id: 'failed', name: 'failed', type: 'draflow.noOp', typeVersion: 1, parameters: {}, position: at(400) },
    ],
    connections: [
      { id: 'e1', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'approve', port: 'main', index: 0 } },
      { id: 'e2', from: { node: 'approve', port: 'main', index: 0 }, to: { node: 'approved', port: 'main', index: 0 } },
      ...(onError === 'errorOutput'
        ? [{ id: 'e3', from: { node: 'approve', port: 'error', index: 0 }, to: { node: 'failed', port: 'main', index: 0 } }]
        : []),
    ],
  };
}

/**
 * A minimal approval host: create is idempotent by key. `lose` answers that many calls
 * with an error after committing, as if the response were lost; `down` fails every call
 * before committing; `refuse` answers every call with that refusal. `seen` runs at each
 * call, so a test can check what Draflow had saved by then.
 */
function approvalHost({ lose = 0, down = false, refuse, seen } = {}) {
  const requests = new Map();
  const calls = [];
  const port = {
    async create(request, key, signal) {
      assert.ok(signal instanceof AbortSignal);
      calls.push({ request, key });
      seen?.(request);
      if (down) throw new Error('host unavailable');
      if (refuse) return refuse;
      let existing = requests.get(key);
      const status = existing ? 'existing' : 'created';
      if (!existing) {
        existing = { requestId: `req-${requests.size + 1}`, request };
        requests.set(key, existing);
      }
      if (lose > 0) {
        lose -= 1;
        throw new Error('response lost');
      }
      return { status, requestId: existing.requestId };
    },
    query: async () => ({ status: 'pending' }),
    cancel: async () => ({ status: 'canceled' }),
  };
  return { port, calls, requests };
}

/** Retries come quickly: each timer advances the host's clock by its delay. */
function fastClock() {
  let now = Date.now();
  return {
    now: () => now,
    arm(fn, ms) {
      const timer = setTimeout(() => {
        now += ms;
        fn();
      }, 5);
      return () => clearTimeout(timer);
    },
  };
}

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-create-'));
  const path = join(dir, 'host.db');
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (approvals, options = {}) => {
    const host = new NodeHost(path, {
      organization,
      registry,
      approvals,
      scheduleClock: fastClock(),
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
      ...options,
    });
    hosts.push(host);
    return host;
  };
  return { open, organization };
}

const keyOf = (organization, operationId) =>
  createHash('sha256').update(JSON.stringify([organization, operationId, 'manager', 1])).digest('hex');
function start(host, items) {
  return host.accept('approval', 'a', { key: randomUUID(), items });
}
const confirmed = (host, id) => host.approvalBinding(id)?.createState === 'confirmed';
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test('a cancel between wait preparation and suspension prevents approval creation', async (t) => {
  const { open } = setup(t);
  const remote = approvalHost();
  let canceled;
  const cancelOnWait = {
    ...approvalNode,
    wait(ctx) {
      const request = approvalNode.wait(ctx);
      queueMicrotask(() => { canceled = host.cancel(id); });
      return request;
    },
  };
  const host = open(remote.port, { registry: new NodeRegistry().registerAll([...standardNodes, trigger, cancelOnWait]) });
  host.activate('approval', host.publish(flow()));
  const id = start(host, [{ json: { operationId: randomUUID() } }]);
  await until(() => host.receipt(id).state === 'finished' || remote.calls.length > 0);
  assert.equal(canceled, true);
  assert.equal(remote.calls.length, 0);
  assert.equal(host.receipt(id).outcome, 'canceled');
  assert.ok(!host.approvalBinding(id));
});

test('the host creates the request once, after the binding is saved, with the fixed key', async (t) => {
  const { open, organization } = setup(t);
  let host;
  const atCall = [];
  const remote = approvalHost({ seen: (request) => atCall.push(host.approvalBinding(request.runId)) });
  host = open(remote.port);
  host.activate('approval', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, [{ json: { operationId, taskId: 't-1' } }]);
  await until(() => confirmed(host, id));

  assert.deepEqual(remote.calls, [
    {
      key: keyOf(organization, operationId),
      request: {
        tenantId: organization,
        operationId,
        approvalStepId: 'manager',
        occurrence: 1,
        policyId: 'due-change',
        policyRevision: 3,
        runId: id,
        nodeId: 'approve',
      },
    },
  ]);
  // The binding was committed, and marked as sent, before the host was asked.
  assert.equal(atCall[0].runId, id);
  assert.equal(atCall[0].createState, 'sent');
  const binding = host.approvalBinding(id);
  assert.equal(binding.requestId, 'req-1');
  assert.equal(host.receipt(id).state, 'waiting');
  assert.deepEqual(host.transitions(id).map((row) => row.reason), ['waiting:host:approval']);
  await settle();
  assert.equal(remote.calls.length, 1);
});

test('a lost response is sent again with the same key and gets the same request', async (t) => {
  const { open, organization } = setup(t);
  const remote = approvalHost({ lose: 2 });
  const host = open(remote.port);
  host.activate('approval', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, [{ json: { operationId } }]);
  await until(() => confirmed(host, id));

  assert.equal(remote.calls.length, 3);
  assert.deepEqual(new Set(remote.calls.map((call) => call.key)), new Set([keyOf(organization, operationId)]));
  assert.equal(remote.requests.size, 1, 'the host created one request');
  assert.equal(host.approvalBinding(id).requestId, 'req-1');
});

test('a binding saved before a stop is sent after the restart with the same key', async (t) => {
  const { open, organization } = setup(t);
  const unavailable = approvalHost({ down: true });
  let host = open(unavailable.port);
  host.activate('approval', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, [{ json: { operationId } }]);
  await until(() => unavailable.calls.length >= 2);
  assert.equal(host.approvalBinding(id).createState, 'sent');
  await host.close();

  const remote = approvalHost();
  host = open(remote.port);
  await until(() => confirmed(host, id));
  assert.deepEqual(
    [...unavailable.calls, ...remote.calls].map((call) => call.key),
    [...unavailable.calls, ...remote.calls].map(() => keyOf(organization, operationId)),
  );
  assert.equal(remote.requests.size, 1);
  assert.equal(host.receipt(id).state, 'waiting');
});

test('a refused request fails the node with its reason, takes no branch and is not sent again', async (t) => {
  const { open } = setup(t);
  const remote = approvalHost({ refuse: { status: 'rejected', reason: 'no approver for this project' } });
  const host = open(remote.port);
  host.activate('approval', host.publish(flow()));
  const id = start(host, [{ json: { operationId: 'op-' + randomUUID() } }]);
  await until(() => host.receipt(id).outcome === 'error');
  const run = await host.history.get('approval', id);
  assert.match(run.error.message, /Approval request rejected by the host: no approver for this project/);
  assert.equal(host.approvalBinding(id).createState, 'rejected');
  assert.equal(run.tasks.some((task) => task.nodeId === 'approved'), false);
  await settle();
  assert.equal(remote.calls.length, 1);
});

test('with errorOutput, a conflict goes to the error output, never to Approved', async (t) => {
  const { open } = setup(t);
  const remote = approvalHost({ refuse: { status: 'conflict', reason: 'x'.repeat(2_000) } });
  const host = open(remote.port);
  host.activate('approval', host.publish(flow({ onError: 'errorOutput' })));
  const id = start(host, [{ json: { operationId: 'op-' + randomUUID() } }]);
  await until(() => host.receipt(id).state === 'finished');
  const run = await host.history.get('approval', id);
  const nodes = run.tasks.map((task) => task.nodeId);
  assert.ok(nodes.includes('failed'));
  assert.equal(nodes.includes('approved'), false);
  assert.equal(host.approvalBinding(id).createState, 'conflict');
  const approve = run.tasks.find((task) => task.nodeId === 'approve').task;
  assert.equal(approve.status, 'error');
  assert.deepEqual(approve.output.main, [[]], 'nothing goes to Approved');
  const error = approve.output.error[0][0].json.error;
  assert.match(error, /^Approval request conflicts with another request: x+$/);
  assert.ok(error.length < 600, 'the reason is bounded');
});

test('several items fail the node before any binding or request (H-A02)', async (t) => {
  const { open } = setup(t);
  const remote = approvalHost();
  const host = open(remote.port);
  host.activate('approval', host.publish(flow()));
  const id = start(host, [{ json: { operationId: 'op-1' } }, { json: { operationId: 'op-2' } }]);
  await until(() => host.receipt(id).outcome === 'error');
  assert.match((await host.history.get('approval', id)).error.message, /exactly one item, not 2/);
  assert.equal(host.approvalBinding(id), undefined);
  await settle();
  assert.equal(remote.calls.length, 0);
});

test('a later run on the same request reuses the request the host created (H-A08)', async (t) => {
  const { open } = setup(t);
  const remote = approvalHost();
  const host = open(remote.port);
  host.activate('approval', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const first = start(host, [{ json: { operationId } }]);
  await until(() => confirmed(host, first));
  host.cancel(first);
  await until(() => host.receipt(first).state === 'finished');

  const again = start(host, [{ json: { operationId } }]);
  await until(() => host.receipt(again).state === 'waiting');
  const binding = host.approvalBinding(again);
  assert.equal(binding.createState, 'confirmed');
  assert.equal(binding.requestId, 'req-1');
  await settle();
  assert.equal(remote.calls.length, 1);
});

test('a refused create is asked again when a later run waits on the same request', async (t) => {
  const { open } = setup(t);
  let refuse = { status: 'rejected', reason: 'policy revision not published yet' };
  const remote = approvalHost();
  const create = remote.port.create;
  remote.port.create = (...args) => (refuse ? (remote.calls.push({ key: args[1] }), Promise.resolve(refuse)) : create(...args));
  const host = open(remote.port);
  host.activate('approval', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const first = start(host, [{ json: { operationId } }]);
  await until(() => host.receipt(first).outcome === 'error');

  refuse = undefined;
  const again = start(host, [{ json: { operationId } }]);
  await until(() => confirmed(host, again));
  assert.equal(remote.calls.length, 2);
  assert.equal(remote.calls[0].key, remote.calls[1].key);
});

test('approvals need a positive query interval', () => {
  for (const approvalQueryMs of [0, -1, 1.5, Number.NaN]) {
    assert.throws(
      () => new NodeHost(':memory:', { organization: randomUUID(), registry, approvals: approvalHost().port, approvalQueryMs }),
      /Invalid approval query interval/,
    );
  }
});
