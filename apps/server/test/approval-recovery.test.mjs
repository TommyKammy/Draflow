// C1-04: recovering an approval run neither creates the approval again nor decides it.
// An operator's redrive retries only the failed recorded step, before or after the approval;
// a pinned approval node never reaches a run; and a SIGKILL around the binding's commit
// leaves one binding and one host request. Runs on SQLite, and on PostgreSQL when
// DRAFLOW_TEST_POSTGRES is set (the SIGKILL cases own a SQLite file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
const branches = ['approved', 'rejected', 'expired', 'canceled'];
const position = { x: 0, y: 0 };

const approve = {
  id: 'approve', name: 'approve', type: 'draflow.approval', typeVersion: 1, position,
  parameters: { operationId: '={{ $("a").item.json.operationId }}', approvalStepId: 'manager', policyId: 'due-change', policyRevision: 3 },
};
/**
 * A recorded HTTP step the operator may redrive. It sends with a credential the host can
 * withhold: a send that never leaves the host is a definite failure with a redrive point,
 * where a send that left and failed is uncertain and goes to reconciliation instead.
 */
const apply = (id) => ({
  id, name: id, type: 'draflow.httpRequest', typeVersion: 2, position,
  parameters: { url: 'https://sink.example.test/' + id, method: 'POST', body: '={{ $json }}', delivery: 'keyed', allowRedrive: true, authentication: 'credential' },
  credentials: { httpAuth: 'sink' },
});
const edge = (from, to, index = 0) => ({ id: `${from}-${index}-${to}`, from: { node: from, port: 'main', index }, to: { node: to, port: 'main', index: 0 } });
const noOps = branches.filter((id) => id !== 'approved').map((id) => ({ id, name: id, type: 'draflow.noOp', typeVersion: 1, parameters: {}, position }));

/** Event → Approval → (approved) recorded HTTP apply. The other branches end in NoOps. */
const applyAfter = {
  schema: 'draflow/v1', id: 'apply-after', name: 'Apply after approval', settings: {},
  nodes: [{ id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position }, approve, apply('apply'), ...noOps],
  connections: [edge('a', 'approve'), edge('approve', 'apply', 0), ...branches.slice(1).map((id, i) => edge('approve', id, i + 1))],
};
/** Event → recorded HTTP prepare → Approval. */
const prepareBefore = {
  schema: 'draflow/v1', id: 'prepare-before', name: 'Prepare before approval', settings: {},
  nodes: [{ id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position }, apply('prepare'), approve, ...noOps,
    { id: 'approved', name: 'approved', type: 'draflow.noOp', typeVersion: 1, parameters: {}, position }],
  connections: [edge('a', 'prepare'), edge('prepare', 'approve'), ...branches.map((id, i) => edge('approve', id, i))],
};

/**
 * The approval host numbers requests by operation. The receiver of the recorded step counts
 * what it takes by idempotency key; its credential is withheld until `credential.available`.
 */
function remote() {
  const creates = [];
  const sends = [];
  const applied = new Map();
  const credential = { available: false };
  return {
    creates, sends, applied, credential,
    approvals: {
      async create(request, key) {
        creates.push({ ...request, key });
        return { status: 'created', requestId: 'req-' + request.operationId };
      },
      query: async () => ({ status: 'pending' }),
      cancel: async () => ({ status: 'canceled' }),
    },
    async fetch(url, init) {
      const path = new URL(url).pathname;
      const key = init.headers['Idempotency-Key'];
      sends.push({ path, key });
      applied.set(key, (applied.get(key) ?? 0) + 1);
      return Response.json({ ok: true });
    },
  };
}

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-recovery-'));
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const world = remote();
  const open = () => {
    const host = new NodeHost(join(dir, 'host.db'), {
      organization, registry, approvals: world.approvals, fetch: world.fetch,
      httpAuth: {
        organization,
        grants: ['apply-after', 'prepare-before'].map((workflowId) => ({
          id: 'sink', workflowId, nodeId: workflowId === 'apply-after' ? 'apply' : 'prepare', origin: 'https://sink.example.test', kind: 'bearer',
        })),
        resolve: async () => (world.credential.available ? 'sink-secret' : undefined),
      },
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
    });
    hosts.push(host);
    return host;
  };
  const role = (name) => ({ organization, actor: name, role: name });
  return { open, organization, world, role };
}
const decision = (operationId, result = 'approved') => ({
  requestId: 'req-' + operationId, operationId, approvalStepId: 'manager', occurrence: 1, result,
  decidedAt: 1_800_000_000_000, recordRef: 'record-' + operationId,
});
const redrive = (host, identity, id) => {
  const detail = host.operate(identity, { op: 'detail', id });
  const action = detail.guidance.actions.find((entry) => entry.op === 'redrive');
  assert.ok(action, 'the operator console offers a redrive');
  return host.operate(identity, { op: 'redrive', target: id, failure: action.failure, reason: 'incident-recovery', request: randomUUID(), version: detail.version });
};
const approvalReasons = (host, id) => host.transitions(id).map((row) => row.reason).filter((reason) => reason.includes('approval'));

// H-A04, H-A08, X-10: an operator's redrive after the decision sends the failed step once, and
// a repeated redrive answers with the first attempt; the approval is neither created nor decided again.
test('an operator redrive after the approval retries the failed step only', async (t) => {
  const { open, organization, world, role } = setup(t);
  const host = open();
  host.activate('apply-after', host.publish(applyAfter));
  const operationId = 'op-' + randomUUID();
  const id = host.accept('apply-after', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');
  const event = { organization, eventId: randomUUID(), decision: decision(operationId) };
  assert.equal(host.acceptApprovalDecision(event).status, 'resumed');
  await until(() => host.receipt(id).outcome === 'error');
  assert.equal(world.sends.length, 0, 'the failed step sent nothing');
  const binding = host.approvalBinding(id);

  world.credential.available = true;
  const attempt = redrive(host, role('operator'), id);
  await until(() => host.receipt(id).outcome === 'success');
  // The same request again answers with its first attempt and sends nothing.
  const detail = host.operate(role('admin'), { op: 'detail', id });
  assert.equal(host.operate(role('admin'), { op: 'redrive', target: id, failure: detail.recovery[0].failure, reason: 'incident-recovery', request: randomUUID(), version: detail.version }), attempt);

  assert.equal(world.creates.length, 1, 'one approval request');
  assert.deepEqual(host.approvalBinding(id), binding, 'the binding and its decision are kept');
  assert.deepEqual(approvalReasons(host, id), ['waiting:host:approval', 'approval:approved']);
  assert.deepEqual(world.sends.map((send) => send.path), ['/apply']);
  assert.deepEqual([...world.applied.values()], [1]);
  // The decision event again resumes nothing.
  assert.equal(host.acceptApprovalDecision(event).duplicate, true);
  assert.equal(world.applied.size, 1);
});

// H-A04, I-02: a redrive before the approval reaches the approval node, which waits for the host.
// Neither the operator nor the admin can resume it, and only the host's decision ends the wait.
test('an operator redrive before the approval leads to a wait that only the host decides', async (t) => {
  const { open, organization, world, role } = setup(t);
  const host = open();
  host.activate('prepare-before', host.publish(prepareBefore));
  const operationId = 'op-' + randomUUID();
  const id = host.accept('prepare-before', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.receipt(id).outcome === 'error');
  assert.equal(world.creates.length, 0);

  world.credential.available = true;
  redrive(host, role('operator'), id);
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');
  assert.equal(host.receipt(id).state, 'waiting');
  for (const name of ['operator', 'admin']) {
    const detail = host.operate(role(name), { op: 'detail', id });
    assert.deepEqual(detail.guidance.actions.filter((action) => ['resume', 'redrive'].includes(action.op)), [], name);
    assert.throws(
      () => host.operate(role(name), { op: 'resume', target: id, reason: 'incident-recovery', request: randomUUID(), version: detail.version }),
      (error) => error.status === 409,
      name,
    );
  }
  assert.equal(host.receipt(id).state, 'waiting');

  assert.equal(host.acceptApprovalDecision({ organization, eventId: randomUUID(), decision: decision(operationId, 'rejected') }).status, 'resumed');
  await until(() => host.receipt(id).outcome === 'success');
  const run = await host.history.get('prepare-before', id);
  assert.deepEqual(run.tasks.map((task) => task.nodeId).filter((node) => branches.includes(node)), ['rejected']);
  assert.equal(world.creates.length, 1);
  assert.deepEqual(approvalReasons(host, id), ['waiting:host:approval', 'approval:rejected']);
});

// H-A04: a pinned approval node is refused wherever a draft enters the host, so a pin never
// stands in for a decision, not even in a test run.
test('a pinned approval node is refused by publication, preview and test runs', async (t) => {
  const { open } = setup(t);
  const host = open();
  const pin = { approve: [{ json: { approval: { result: 'approved' } } }] };
  const webhook = { id: 'hook', name: 'hook', type: 'draflow.webhook', typeVersion: 1, parameters: { path: 'approval-test', method: 'POST' }, position };
  const viaWebhook = {
    ...applyAfter,
    id: 'pinned-test',
    nodes: [webhook, ...applyAfter.nodes.filter((node) => node.id !== 'a')],
    connections: applyAfter.connections.map((connection) => connection.from.node === 'a' ? { ...connection, from: { ...connection.from, node: 'hook' } } : connection),
  };
  const refused = /Node "approve" cannot be pinned/;
  assert.throws(() => host.publish({ ...applyAfter, id: 'pinned', pinData: pin }), refused);
  assert.throws(() => host.previewPublication({ ...applyAfter, id: 'pinned', pinData: pin }), refused);
  assert.throws(() => host.listenTest({ ...viaWebhook, pinData: pin }, 'hook'), refused);
  // The same drafts without the pin are taken, so the pin alone is what is refused.
  assert.equal(host.publish({ ...applyAfter, id: 'pinned' }), 1);
  assert.match(host.listenTest(viaWebhook, 'hook').path, /^\/webhook-test\//);
});

const script = fileURLToPath(new URL('./approval-process.mjs', import.meta.url));
const child = (db, phase) => spawnSync(process.execPath, [script, db, phase], { encoding: 'utf8', timeout: 60_000 });
const lines = (path) => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];

// H-A05 (§7.8): SIGKILL just before the binding commits, just after it (create not yet answered),
// and after the host created the request but before its answer was saved.
// - Before the commit, the restart finds neither a wait nor a host request, and recovery ends the
//   run as interrupted; running it again creates the request once.
// - After the commit, the restart keeps the wait and sends the create again with the same key, and
//   the host answers with the request it already has.
// Each ends with one binding, confirmed, and one request at the host, under the binding's key.
for (const phase of ['before-binding', 'after-binding', 'after-create']) {
  test('SIGKILL ' + phase + ' leaves one binding and one host request', { skip: Boolean(process.env.DRAFLOW_TEST_POSTGRES) }, (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-kill-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const db = join(dir, 'host.db');
    const first = child(db, phase);
    assert.equal(first.signal, 'SIGKILL', first.stderr);
    const second = child(db, 'resume');
    assert.equal(second.status, 0, second.stderr);
    const result = JSON.parse(second.stdout);
    const before = phase === 'before-binding';
    assert.deepEqual(result.restarted, before
      ? { state: 'interrupted', binding: false, requests: 0 }
      : { state: 'waiting', binding: true, requests: phase === 'after-create' ? 1 : 0 });
    assert.equal(result.rerun, before);
    assert.equal(result.runs, before ? 2 : 1);
    assert.equal(result.bindings, 1);
    assert.equal(result.binding.createState, 'confirmed');
    const requests = lines(db + '.requests');
    assert.equal(requests.length, 1, 'the host holds one request');
    assert.equal(requests[0].key, result.binding.idempotencyKey);
    assert.equal(result.binding.requestId, requests[0].requestId);
    const calls = lines(db + '.creates');
    assert.ok(calls.length >= (before ? 1 : 2), 'a create cut off by the kill is sent again');
    assert.equal(new Set(calls.map((call) => call.key)).size, 1, 'every create carries the same key');
  });
}
