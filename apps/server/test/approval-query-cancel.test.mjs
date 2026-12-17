// H1a-04 (ADR 0003 §7): the host queries an approval request when its query time comes,
// takes a run's (or its parent's) cancel to the host, and keeps doing both across stops
// and on business-only hosts. No path takes a branch on Draflow's clock alone. Runs on
// SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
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
const branches = ['approved', 'rejected', 'expired', 'canceled'];
const QUERY_MS = 60_000;

const approval = {
  id: 'approve',
  name: 'approve',
  type: 'draflow.approval',
  typeVersion: 1,
  parameters: { operationId: '={{ $json.operationId }}', approvalStepId: 'manager', policyId: 'due-change', policyRevision: 3 },
  position: { x: 200, y: 0 },
};
const sinks = branches.map((id, index) => ({
  id,
  name: id,
  type: 'draflow.noOp',
  typeVersion: 1,
  parameters: {},
  position: { x: 400, y: index * 100 },
}));
const toBranches = branches.map((id, index) => ({
  id: 'e-' + id,
  from: { node: 'approve', port: 'main', index },
  to: { node: id, port: 'main', index: 0 },
}));
const flow = {
  schema: 'draflow/v1',
  id: 'approval',
  name: 'Approval query and cancel',
  settings: {},
  nodes: [{ id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: { x: 0, y: 0 } }, approval, ...sinks],
  connections: [{ id: 'e', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'approve', port: 'main', index: 0 } }, ...toBranches],
};
// A parent that calls a published child, which waits on the approval.
const child = {
  schema: 'draflow/v1',
  id: 'child',
  name: 'Approval child',
  settings: {},
  nodes: [
    { id: 'a', name: 'a', type: 'draflow.childInput', typeVersion: 1, parameters: { callers: ['parent'] }, position: { x: 0, y: 0 } },
    approval,
    { id: 'return', name: 'return', type: 'draflow.return', typeVersion: 1, parameters: {}, position: { x: 400, y: 0 } },
  ],
  connections: [
    { id: 'e1', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'approve', port: 'main', index: 0 } },
    { id: 'e2', from: { node: 'approve', port: 'main', index: 0 }, to: { node: 'return', port: 'main', index: 0 } },
  ],
};
const parent = {
  schema: 'draflow/v1',
  id: 'parent',
  name: 'Approval parent',
  settings: {},
  nodes: [
    { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: { x: 0, y: 0 } },
    { id: 'call', name: 'call', type: 'draflow.call', typeVersion: 1, parameters: { workflowId: 'child', revision: 1 }, position: { x: 200, y: 0 } },
  ],
  connections: [{ id: 'e', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'call', port: 'main', index: 0 } }],
};

/**
 * A scriptable approval host. Requests are numbered by operation. `query` and `cancel`
 * answer from `script`, a list per call kind: each entry is an answer, or an Error to
 * throw. When a list runs out, query answers pending and cancel answers canceled.
 */
function approvalHost() {
  const log = [];
  const script = { create: [], query: [], cancel: [] };
  const next = (kind, fallback) => {
    const step = script[kind].shift() ?? fallback;
    if (step instanceof Error) throw step;
    return step;
  };
  const port = {
    async create(request, key) {
      log.push(['create', request.operationId, key]);
      return next('create', { status: 'created', requestId: 'req-' + request.operationId });
    },
    async query(requestId) {
      log.push(['query', requestId]);
      return next('query', { status: 'pending' });
    },
    async cancel(requestId, key) {
      log.push(['cancel', requestId, key]);
      return next('cancel', { status: 'canceled' });
    },
  };
  return { port, log, script, calls: (kind) => log.filter((entry) => entry[0] === kind) };
}

/** A host clock tests move by hand. Timers fire on the next tick once due. */
function manualClock() {
  let now = Date.now();
  const timers = new Set();
  const fire = () => {
    for (const timer of [...timers]) {
      if (timer.at <= now) {
        timers.delete(timer);
        timer.fn();
      }
    }
  };
  return {
    now: () => now,
    arm(fn, ms) {
      const timer = { fn, at: now + ms };
      timers.add(timer);
      setTimeout(fire, 0);
      return () => timers.delete(timer);
    },
    advance(ms) {
      now += ms;
      setTimeout(fire, 0);
    },
  };
}

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-query-'));
  const path = join(dir, 'host.db');
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const remote = approvalHost();
  const clock = manualClock();
  const open = (options = {}) => {
    const host = new NodeHost(path, {
      organization,
      registry,
      approvals: remote.port,
      approvalQueryMs: QUERY_MS,
      scheduleClock: clock,
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
      ...options,
    });
    hosts.push(host);
    return host;
  };
  return { open, organization, remote, clock, path };
}

const decisionFor = (operationId, overrides = {}) => ({
  requestId: 'req-' + operationId,
  operationId,
  approvalStepId: 'manager',
  occurrence: 1,
  result: 'approved',
  decidedAt: 1_800_000_000_000,
  recordRef: 'record-' + operationId,
  ...overrides,
});
async function waiting(host, operationId, workflow = 'approval') {
  const id = host.accept(workflow, 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');
  return id;
}
async function branchesRun(host, id, workflow = 'approval') {
  const run = await host.history.get(workflow, id);
  return run.tasks.map((task) => task.nodeId).filter((node) => branches.includes(node));
}
const reasons = (host, id) => host.transitions(id).map((row) => row.reason).filter((r) => r.includes('approval'));
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

// H-A10: queries are retried with backoff, and cancels are resent until confirmed (this file).
test('shared workers serialize creation, status queries and cancellation for one approval',
  { skip: !process.env.DRAFLOW_TEST_POSTGRES }, async (t) => {
    const { open, remote, clock } = setup(t);
    const host = open();
    host.activate('approval', host.publish(flow));
    const operationId = randomUUID();
    const requestId = 'req-' + operationId;
    let id;
    async function hold(kind, start, result) {
      let release;
      remote.script[kind].push(new Promise(resolve => { release = resolve; }));
      try {
        start();
        await until(() => remote.calls(kind).length > 0);
        const peer = open(); // startup sweep while the first worker is still awaiting the port
        await settle();
        assert.equal(remote.calls(kind).length, 1, kind);
        await peer.close();
      } finally {
        release(result);
      }
    }
    await hold('create', () => {
      id = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
    }, { status: 'created', requestId });
    await until(() => host.approvalBinding(id)?.createState === 'confirmed');
    await hold('query', () => clock.advance(QUERY_MS), { status: 'pending' });
    await until(() => Number(host.approvalBinding(id).queryAt) > clock.now());
    await hold('cancel', () => host.cancel(id), { status: 'canceled' });
    await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
    assert.deepEqual(remote.log.map(([kind]) => kind), ['create', 'query', 'cancel']);
  });

test('nothing is queried before the query time, and a pending answer waits another interval', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const first = Number(host.approvalBinding(id).queryAt);
  await settle();
  assert.equal(remote.calls('query').length, 0);

  clock.advance(QUERY_MS);
  await until(() => Number(host.approvalBinding(id).queryAt) > first);
  assert.deepEqual(remote.calls('query'), [['query', 'req-' + operationId]]);
  assert.equal(Number(host.approvalBinding(id).queryAt), clock.now() + QUERY_MS);
  assert.equal(host.receipt(id).state, 'waiting', 'time passing takes no branch');
});

test('a terminal answer to the query resumes the run once, into its branch (H-A13)', async (t) => {
  const { open, remote, clock, organization } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  remote.script.query.push(new Error('host busy'), { status: 'terminal', decision: decisionFor(operationId, { result: 'expired' }) });

  clock.advance(QUERY_MS);
  await until(() => remote.calls('query').length === 1);
  clock.advance(1_000); // the backoff after the failed query
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['expired']);
  assert.deepEqual(reasons(host, id), ['waiting:host:approval', 'approval:expired']);
  assert.equal(remote.calls('query').length, 2);

  // The same decision arriving later as an event is a redelivery of what the run took.
  const late = host.acceptApprovalDecision({ organization, eventId: randomUUID(), decision: decisionFor(operationId, { result: 'expired' }) });
  assert.equal(late.status, 'duplicate');
});

test('a send-back answer to the query resumes into Rejected with its reason, and a cancel keeps it (ADR 0003 §10)', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const returned = decisionFor(operationId, { result: 'rejected', reason: 'returned' });
  remote.script.query.push({ status: 'terminal', decision: returned });
  clock.advance(QUERY_MS);
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['rejected']);
  const run = await host.history.get('approval', id);
  assert.equal(run.tasks.find((task) => task.nodeId === 'rejected').task.input.main[0][0].json.approval.reason, 'returned');

  // A cancel the host answers with an earlier send-back keeps the reason with the decision.
  const other = 'op-' + randomUUID();
  const canceled = await waiting(host, other);
  remote.script.cancel.push({ status: 'alreadyTerminal', decision: decisionFor(other, { result: 'rejected', reason: 'returned' }) });
  host.cancel(canceled);
  await until(() => host.approvalBinding(canceled)?.cancelState === 'confirmed');
  assert.equal(JSON.parse(host.approvalBinding(canceled).decision).reason, 'returned');
  await until(() => host.receipt(canceled).state === 'finished');
  assert.deepEqual(await branchesRun(host, canceled), []);
});

test('unknown and mismatched answers take no branch and are recorded on the run', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  remote.script.query.push(
    { status: 'unknown' },
    { status: 'terminal', decision: decisionFor('op-someone-else') },
    { status: 'nonsense' },
  );
  for (const expected of [1, 2]) {
    clock.advance(QUERY_MS);
    await until(() => remote.calls('query').length === expected && reasons(host, id).length === expected + 1);
  }
  clock.advance(QUERY_MS);
  await until(() => remote.calls('query').length === 3);
  await settle();
  assert.equal(host.receipt(id).state, 'waiting');
  assert.deepEqual(reasons(host, id), ['waiting:host:approval', 'approval:query-unknown', 'approval:query-mismatch']);
  assert.equal(host.approvalBinding(id).decision, null);
});

test("a run's cancel reaches the host, and the run takes no branch", async (t) => {
  const { open, remote } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const key = host.approvalBinding(id).idempotencyKey;
  host.cancel(id);
  await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
  assert.deepEqual(remote.calls('cancel'), [
    ['cancel', 'req-' + operationId, createHash('sha256').update(JSON.stringify(['cancel', key])).digest('hex')],
  ]);
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.receipt(id).outcome, 'canceled');
  assert.deepEqual(await branchesRun(host, id), []);
  assert.ok(reasons(host, id).includes('approval:cancel-confirmed'));
});

test('a request the host had already decided keeps its decision, and the canceled run takes no branch', async (t) => {
  const { open, remote } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  remote.script.cancel.push({ status: 'alreadyTerminal', decision: decisionFor(operationId) });
  host.cancel(id);
  await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
  assert.equal(JSON.parse(host.approvalBinding(id).decision).result, 'approved');
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.receipt(id).outcome, 'canceled');
  assert.deepEqual(await branchesRun(host, id), []);
  assert.ok(reasons(host, id).includes('approval:cancel-terminal:approved'));
});

test("a parent's cancel reaches the host for its child's approval", async (t) => {
  const { open, remote } = setup(t);
  const host = open();
  host.publish(child);
  host.activate('parent', host.publish(parent));
  const operationId = 'op-' + randomUUID();
  const top = host.accept('parent', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.relations(top).some((relation) => relation.childState === 'waiting'));
  const childRun = host.relations(top)[0].child;
  await until(() => host.approvalBinding(childRun)?.createState === 'confirmed');

  host.cancel(top);
  await until(() => host.approvalBinding(childRun)?.cancelState === 'confirmed');
  assert.deepEqual(remote.calls('cancel').map((call) => call[1]), ['req-' + operationId]);
  await until(() => host.receipt(childRun).state === 'finished' && host.receipt(top).state === 'finished');
  assert.equal(host.receipt(childRun).outcome, 'canceled');
});

test('a cancel whose create outcome is unknown learns the request with the same key, then cancels it', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  remote.script.create.push(new Error('response lost'));
  const id = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => remote.calls('create').length === 1);
  assert.equal(host.approvalBinding(id).createState, 'sent');

  host.cancel(id);
  clock.advance(1_000); // the backoff after the lost response
  await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
  const creates = remote.calls('create');
  assert.equal(creates.length, 2);
  assert.equal(creates[0][2], creates[1][2], 'the same create key');
  assert.deepEqual(remote.calls('cancel').map((call) => call[1]), ['req-' + operationId]);
});

test('a cancel the host has not confirmed is sent again after a restart', async (t) => {
  const { open, remote, clock } = setup(t);
  let host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  remote.script.cancel.push(new Error('host unavailable'));
  host.cancel(id);
  await until(() => remote.calls('cancel').length === 1);
  assert.equal(host.approvalBinding(id).cancelState, 'requested');
  await host.close();

  host = open();
  if (process.env.DRAFLOW_TEST_POSTGRES) {
    // The restarted worker observes the failed cancel's shared retry deadline.
    clock.advance(999);
    await settle();
    assert.equal(remote.calls('cancel').length, 1);
    clock.advance(1);
  }
  await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
  const cancels = remote.calls('cancel');
  assert.equal(cancels.length, 2);
  assert.equal(cancels[0][2], cancels[1][2], 'the same cancel key');
});

test('a business-only host queries due requests too', async (t) => {
  const { open, remote, clock } = setup(t);
  let host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  await host.close();

  remote.script.query.push({ status: 'terminal', decision: decisionFor(operationId, { result: 'rejected' }) });
  host = open({ businessOnly: true, prepareBusiness: async () => ({ status: 'prepared' }) });
  clock.advance(QUERY_MS);
  await until(() => host.approvalBinding(id)?.decision !== null);
  assert.equal(JSON.parse(host.approvalBinding(id).decision).result, 'rejected');
  assert.deepEqual(remote.calls('query'), [['query', 'req-' + operationId]]);
  await host.close();

  // An ordinary worker runs the resumed run into its branch.
  host = open();
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['rejected']);
});

/** Runs SQL against the ledger directly, to set up states that only a race produces. */
async function rewrite(organization, path, statements) {
  if (process.env.DRAFLOW_TEST_POSTGRES) {
    const { default: pg } = await import('pg');
    const schema = 'df_' + createHash('sha256').update(organization).digest('hex').slice(0, 56);
    const client = new pg.Client({ connectionString: process.env.DRAFLOW_TEST_POSTGRES });
    await client.connect();
    try {
      for (const [sql, params] of statements) await client.query(sql.replaceAll('{schema}', schema), params);
    } finally {
      await client.end();
    }
    return;
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path);
  try {
    for (const [sql, params] of statements) db.prepare(sql.replaceAll('{schema}.', '').replaceAll(/\$\d/g, '?')).run(...params);
  } finally {
    db.close();
  }
}

test('a cancel whose create was never sent is confirmed without calling the host', async (t) => {
  const { open, remote, organization, path } = setup(t);
  let host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  remote.script.cancel.push(new Error('host unavailable'));
  host.cancel(id);
  await until(() => remote.calls('cancel').length === 1);
  await host.close();
  // As if the run had been canceled between saving its binding and sending the create.
  await rewrite(organization, path, [
    [`UPDATE {schema}.approval_bindings SET "createState"='unsent',"requestId"=NULL WHERE "runId"=$1`, [id]],
  ]);

  host = open();
  await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
  assert.equal(remote.calls('cancel').length, 1, 'nothing exists at the host to cancel');
  assert.equal(remote.calls('create').length, 1);
  assert.ok(reasons(host, id).includes('approval:cancel-confirmed'));
});

test('a later run on a request whose cancel was confirmed can still query it', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const first = await waiting(host, operationId);
  host.cancel(first);
  await until(() => host.approvalBinding(first)?.cancelState === 'confirmed' && host.receipt(first).state === 'finished');

  const again = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.receipt(again).state === 'waiting');
  assert.equal(host.approvalBinding(again).cancelState, null);
  // The host canceled the request; its event never came, so the query finds out.
  remote.script.query.push({ status: 'terminal', decision: decisionFor(operationId, { result: 'canceled' }) });
  clock.advance(QUERY_MS);
  await until(() => host.receipt(again).state === 'finished');
  assert.deepEqual(await branchesRun(host, again), ['canceled']);
  assert.equal(remote.calls('create').length, 1, 'the request is reused');
});

test('a failed query moves to its retry time, so other due requests are reached', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const id = await waiting(host, 'op-' + randomUUID());
  remote.script.query.push(new Error('host busy'));
  clock.advance(QUERY_MS);
  await until(() => remote.calls('query').length === 1);
  await until(() => Number(host.approvalBinding(id).queryAt) === clock.now() + 1_000);
});

test('a cancel answer about another request is not taken, and the cancel is tried again', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const other = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const bystander = await waiting(host, other);
  remote.script.cancel.push({ status: 'alreadyTerminal', decision: decisionFor(other) });
  host.cancel(id);
  await until(() => reasons(host, id).includes('approval:cancel-mismatch'));
  assert.equal(host.approvalBinding(id).cancelState, 'requested');
  await settle();
  assert.equal(host.receipt(bystander).state, 'waiting', 'the other run is not resumed');
  assert.equal(host.approvalBinding(bystander).decision, null);

  clock.advance(1_000);
  await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
  assert.equal(remote.calls('cancel').length, 2);
});

test('a query that falls due during a slow pass is swept again', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const a = 'op-' + randomUUID();
  const b = 'op-' + randomUUID();
  await waiting(host, a);
  await waiting(host, b);
  // The first answer is pending; the second takes two intervals to arrive.
  const query = remote.port.query;
  remote.port.query = async (requestId, signal) => {
    if (requestId === 'req-' + b && remote.calls('query').length === 1) clock.advance(2 * QUERY_MS);
    return query(requestId, signal);
  };
  clock.advance(QUERY_MS);
  // A shared ledger's poll may sweep the overdue query at once; elsewhere the re-armed timer does.
  await until(() => remote.calls('query').length >= 2);
  await settle();
  clock.advance(1_000);
  await until(() => remote.calls('query').length >= 3);
  assert.equal(remote.calls('query')[2][1], 'req-' + a);
});

test('a failing query keeps backing off while it is deferred out of the due batch', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const id = await waiting(host, 'op-' + randomUUID());
  remote.script.query.push(new Error('host busy'), new Error('host busy'));
  clock.advance(QUERY_MS);
  await until(() => remote.calls('query').length === 1);
  // Another wait sweeps while the failed query is deferred.
  await waiting(host, 'op-' + randomUUID());
  clock.advance(1_000);
  await until(() => remote.calls('query').length === 2);
  await until(() => Number(host.approvalBinding(id).queryAt) === clock.now() + 2_000, 'the second failure waits longer');
});

test('a refused create learned while canceling resumes the run that took the request over', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  remote.script.create.push(new Error('response lost'), { status: 'rejected', reason: 'no approver' });
  const first = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => remote.calls('create').length === 1);
  host.cancel(first);
  await until(() => host.receipt(first).state === 'finished');

  // The cancel is still on its way (the create outcome is unknown), and a new run takes the request.
  const again = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.receipt(again).state === 'waiting');
  assert.equal(host.approvalBinding(again).cancelState, 'requested');
  await settle();
  clock.advance(1_000);
  await until(() => host.receipt(again).state === 'finished');
  assert.equal(host.receipt(again).outcome, 'error');
  assert.deepEqual(await branchesRun(host, again), []);
});

test('a create learned while canceling is kept for the run that took the request over during the call', async (t) => {
  const { open, remote, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  let answer;
  const gate = new Promise((resolve) => (answer = resolve));
  remote.script.create.push(new Error('response lost'), gate);
  const first = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => remote.calls('create').length === 1);
  host.cancel(first);
  await until(() => host.receipt(first).state === 'finished');
  clock.advance(1_000);
  // The cancel creates again with the same key to learn the request ID; the call is on its way.
  await until(() => remote.calls('create').length === 2);

  const again = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.receipt(again).state === 'waiting');
  answer({ status: 'created', requestId: 'req-' + operationId });
  await until(() => host.approvalBinding(again).cancelState === 'confirmed');
  const binding = host.approvalBinding(again);
  assert.equal(binding.createState, 'confirmed');
  assert.equal(binding.requestId, 'req-' + operationId);

  // The host canceled the request; its event never came, so the query finds out.
  remote.script.query.push({ status: 'terminal', decision: decisionFor(operationId, { result: 'canceled' }) });
  clock.advance(QUERY_MS);
  await until(() => host.receipt(again).state === 'finished');
  assert.deepEqual(await branchesRun(host, again), ['canceled']);
});
