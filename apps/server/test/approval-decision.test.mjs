// H1a-03 (ADR 0003 §6): the host's committed decision resumes the run waiting on its
// request once, into the decision's branch. Early, duplicate, mismatched and late
// events resume nothing they should not, and every event is recorded in the operator
// audit. Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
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

const flow = {
  schema: 'draflow/v1',
  id: 'approval',
  name: 'Approval decision',
  settings: {},
  nodes: [
    { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: { x: 0, y: 0 } },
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
      position: { x: 200, y: 0 },
    },
    ...branches.map((id, index) => ({
      id,
      name: id,
      type: 'draflow.noOp',
      typeVersion: 1,
      parameters: {},
      position: { x: 400, y: index * 100 },
    })),
  ],
  connections: [
    { id: 'e', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'approve', port: 'main', index: 0 } },
    ...branches.map((id, index) => ({
      id: 'e-' + id,
      from: { node: 'approve', port: 'main', index },
      to: { node: id, port: 'main', index: 0 },
    })),
  ],
};

/** A host that numbers requests by operation, so tests know each request ID. */
function approvalHost() {
  const calls = [];
  return {
    calls,
    port: {
      async create(request) {
        calls.push(request);
        return { status: 'created', requestId: 'req-' + request.operationId };
      },
      query: async () => ({ status: 'pending' }),
      cancel: async () => ({ status: 'canceled' }),
    },
  };
}

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-decision-'));
  const path = join(dir, 'host.db');
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const remote = approvalHost();
  const open = (options = {}) => {
    const host = new NodeHost(path, {
      organization,
      registry,
      approvals: remote.port,
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
      ...options,
    });
    hosts.push(host);
    return host;
  };
  const admin = { organization, actor: 'admin', role: 'admin' };
  return { open, organization, remote, admin, path };
}

function decisionFor(operationId, overrides = {}) {
  return {
    requestId: 'req-' + operationId,
    operationId,
    approvalStepId: 'manager',
    occurrence: 1,
    result: 'approved',
    decidedAt: 1_800_000_000_000,
    recordRef: 'record-' + operationId,
    ...overrides,
  };
}
function event(organization, decision, eventId = randomUUID()) {
  return { organization, eventId, decision };
}

/** Starts a run and waits until the host has confirmed its request. */
async function waiting(host, operationId) {
  const id = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');
  return id;
}
async function executed(host, id) {
  const run = await host.history.get('approval', id);
  return run.tasks.map((task) => task.nodeId).filter((node) => branches.includes(node));
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

test('a matching decision resumes the run once, into its branch', async (t) => {
  const { open, organization } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  for (const result of branches) {
    const operationId = 'op-' + randomUUID();
    const id = await waiting(host, operationId);
    const decision = decisionFor(operationId, { result });
    assert.deepEqual(host.acceptApprovalDecision(event(organization, decision)), { status: 'resumed', runId: id });
    await until(() => host.receipt(id).state === 'finished');
    assert.equal(host.receipt(id).outcome, 'success');
    assert.deepEqual(await executed(host, id), [result]);
    const run = await host.history.get('approval', id);
    const routed = run.tasks.find((task) => task.nodeId === result).task.input.main[0][0].json;
    assert.deepEqual(routed.approval, {
      result,
      requestId: decision.requestId,
      operationId,
      approvalStepId: 'manager',
      decidedAt: decision.decidedAt,
      recordRef: decision.recordRef,
    });
    assert.deepEqual(host.transitions(id).map((row) => row.reason).filter((r) => r.includes('approval')), [
      'waiting:host:approval',
      'approval:' + result,
    ]);
    assert.equal(host.approvalBinding(id).decision, JSON.stringify(decision));
  }
});

test('redelivery and a second event with the same decision resume nothing more', async (t) => {
  const { open, organization } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const first = event(organization, decisionFor(operationId));
  assert.equal(host.acceptApprovalDecision(first).status, 'resumed');
  // The same delivery again gets its first answer.
  assert.deepEqual(host.acceptApprovalDecision(first), { status: 'resumed', runId: id, duplicate: true });
  // Another event carrying the same decision is a duplicate of it.
  assert.equal(host.acceptApprovalDecision(event(organization, decisionFor(operationId))).status, 'duplicate');
  // An event ID reused for different content is refused.
  assert.deepEqual(host.acceptApprovalDecision({ ...first, decision: decisionFor(operationId, { result: 'rejected' }) }), {
    status: 'ignored',
    reason: 'event_id_reused',
  });
  await until(() => host.receipt(id).state === 'finished');
  await settle();
  assert.deepEqual(await executed(host, id), ['approved']);
});

test('mismatched and conflicting decisions resume nothing and are recorded', async (t) => {
  const { open, organization, admin } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);

  const cases = [
    [event(randomUUID(), decisionFor(operationId)), 'organization_mismatch'],
    [event(organization, decisionFor(operationId, { requestId: 'req-other' })), 'request_mismatch'],
    // This request ID belongs to the manager step; the event names another step.
    [event(organization, decisionFor(operationId, { approvalStepId: 'director' })), 'request_mismatch'],
  ];
  for (const [delivery, reason] of cases) {
    assert.deepEqual(host.acceptApprovalDecision(delivery), { status: 'ignored', reason }, reason);
  }
  await settle();
  assert.equal(host.receipt(id).state, 'waiting');
  assert.equal(host.approvalBinding(id).decision, null);

  // Once decided, a different decision for the same request is a conflict.
  assert.equal(host.acceptApprovalDecision(event(organization, decisionFor(operationId))).status, 'resumed');
  const conflict = event(organization, decisionFor(operationId, { result: 'rejected' }));
  assert.deepEqual(host.acceptApprovalDecision(conflict), { status: 'ignored', reason: 'decision_conflict' });
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await executed(host, id), ['approved']);

  const audit = host.operate(admin, { op: 'audit' }).filter((row) => row.action === 'approvalDecision');
  const reasons = audit.map((row) => row.reason).sort();
  assert.deepEqual(reasons, ['decision_conflict', 'organization_mismatch', 'request_mismatch', 'request_mismatch', 'resumed']);
  for (const row of audit) assert.equal(row.actor, 'approval-host');
  const foreign = audit.find((row) => row.reason === 'organization_mismatch');
  assert.deepEqual(JSON.parse(foreign.changeinfo), { eventId: cases[0][0].eventId }, 'nothing from another organization is kept');
  assert.equal(audit.find((row) => row.reason === 'decision_conflict').target, id);
});

test('a send-back resumes into Rejected with its reason, and a decision differing only in reason conflicts (ADR 0003 §10)', async (t) => {
  const { open, organization, admin } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const returned = decisionFor(operationId, { result: 'rejected', reason: 'returned' });
  assert.deepEqual(host.acceptApprovalDecision(event(organization, returned)), { status: 'resumed', runId: id });
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await executed(host, id), ['rejected']);
  const run = await host.history.get('approval', id);
  const routed = run.tasks.find((task) => task.nodeId === 'rejected').task.input.main[0][0].json;
  assert.equal(routed.approval.reason, 'returned');
  assert.equal(host.approvalBinding(id).decision, JSON.stringify(returned));

  // The same send-back again is a duplicate; a plain rejection of the same request conflicts.
  assert.equal(host.acceptApprovalDecision(event(organization, returned)).status, 'duplicate');
  const plain = decisionFor(operationId, { result: 'rejected' });
  assert.deepEqual(host.acceptApprovalDecision(event(organization, plain)), { status: 'ignored', reason: 'decision_conflict' });
  const audit = host.operate(admin, { op: 'audit' }).filter((row) => row.action === 'approvalDecision' && row.reason === 'resumed');
  assert.equal(JSON.parse(audit[0].changeinfo).reason, 'returned', 'the audit keeps the reason with the result');

  // A plain rejection keeps no reason anywhere.
  const other = 'op-' + randomUUID();
  const second = await waiting(host, other);
  host.acceptApprovalDecision(event(organization, decisionFor(other, { result: 'rejected' })));
  await until(() => host.receipt(second).state === 'finished');
  assert.equal(JSON.parse(host.approvalBinding(second).decision).reason, undefined);
});

test('a decision that arrives before the wait is held, then resumes it without a create (H-A13)', async (t) => {
  const { open, organization, remote } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  assert.deepEqual(host.acceptApprovalDecision(event(organization, decisionFor(operationId, { result: 'rejected' }))), {
    status: 'held',
    reason: 'no_wait_yet',
  });

  const id = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await executed(host, id), ['rejected']);
  assert.deepEqual(host.transitions(id).map((row) => row.reason).filter((r) => r.includes('approval')), [
    'waiting:host:approval',
    'approval:rejected',
  ]);
  const binding = host.approvalBinding(id);
  assert.equal(binding.policyId, 'due-change');
  assert.equal(binding.requestId, 'req-' + operationId);
  await settle();
  assert.equal(remote.calls.length, 0, 'the host already has this request');
});

test('a decision for a wait that has ended resumes nothing', async (t) => {
  const { open, organization } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  host.cancel(id);
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(host.acceptApprovalDecision(event(organization, decisionFor(operationId))), {
    status: 'held',
    reason: 'wait_finished',
  });
  await settle();
  assert.equal(host.receipt(id).outcome, 'canceled');
  assert.deepEqual(await executed(host, id), []);
});

test('answers and approver details in an event are never read or kept (H-A11)', async (t) => {
  const { open, organization, admin } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const secret = 'approver-password-' + randomUUID();
  const delivery = {
    ...event(organization, { ...decisionFor(operationId), answer: secret, approver: { password: secret } }),
    credentials: secret,
  };
  assert.equal(host.acceptApprovalDecision(delivery).status, 'resumed');
  await until(() => host.receipt(id).state === 'finished');
  const run = await host.history.get('approval', id);
  assert.equal(JSON.stringify(run).includes(secret), false);
  assert.equal(JSON.stringify(host.approvalBinding(id)).includes(secret), false);
  assert.equal(JSON.stringify(host.operate(admin, { op: 'audit' })).includes(secret), false);
});

test('malformed events throw, and a host without approvals takes no decisions', async (t) => {
  const { open, organization } = setup(t);
  const host = open();
  const valid = event(organization, decisionFor('op-1'));
  for (const bad of [
    null,
    [],
    { ...valid, eventId: '' },
    { ...valid, organization: 7 },
    { ...valid, decision: null },
    { ...valid, decision: { ...valid.decision, result: 'maybe' } },
    { ...valid, decision: { ...valid.decision, decidedAt: undefined } },
    { ...valid, decision: { ...valid.decision, reason: 'returned' } },
    { ...valid, decision: { ...valid.decision, result: 'rejected', reason: 'resubmit' } },
  ]) {
    assert.throws(() => host.acceptApprovalDecision(bad), TypeError, JSON.stringify(bad));
  }
  const plain = new NodeHost(':memory:', { organization, registry });
  t.after(() => plain.close());
  assert.throws(() => plain.acceptApprovalDecision(valid), /does not handle approval decisions/);
});

test('a decision accepted just before a stop resumes the run once after the restart', async (t) => {
  const { open, organization } = setup(t);
  let host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  const delivery = event(organization, decisionFor(operationId, { result: 'expired' }));
  assert.equal(host.acceptApprovalDecision(delivery).status, 'resumed');
  await host.close();

  host = open();
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.acceptApprovalDecision(delivery).duplicate, true);
  await settle();
  assert.deepEqual(await executed(host, id), ['expired']);
});

/** An approval node on `step`, for flows that wait on more than one step. */
const approvalOn = (id, step, settings) => ({
  id,
  name: id,
  type: 'draflow.approval',
  typeVersion: 1,
  parameters: { operationId: '={{ $json.operationId }}', approvalStepId: step, policyId: 'due-change', policyRevision: 3 },
  ...(settings && { settings }),
  position: { x: 200, y: 0 },
});
const link = (from, to, port = 'main', index = 0) => ({
  id: `${from}-${port}-${index}-${to}`,
  from: { node: from, port, index },
  to: { node: to, port: 'main', index: 0 },
});
const triggerNode = { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: { x: 0, y: 0 } };

test("a decision carrying another step's request ID never resumes a binding still waiting for its own", async (t) => {
  const { open, organization } = setup(t);
  // The manager step's request is created; the director step's create never answers.
  const port = {
    create: (request, _key, signal) =>
      request.approvalStepId === 'manager'
        ? Promise.resolve({ status: 'created', requestId: 'req-' + request.operationId })
        : new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    query: async () => ({ status: 'pending' }),
    cancel: async () => ({ status: 'canceled' }),
  };
  const host = open({ approvals: port });
  host.activate('approval', host.publish(flow));
  const director = { ...flow, id: 'director', nodes: [triggerNode, approvalOn('approve', 'director'), ...flow.nodes.slice(2)] };
  host.activate('director', host.publish(director));
  const operationId = 'op-' + randomUUID();
  const manager = await waiting(host, operationId);
  const second = host.accept('director', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.approvalBinding(second)?.createState === 'sent');
  assert.equal(host.approvalBinding(second).requestId, null);

  const stolen = decisionFor(operationId, { approvalStepId: 'director' }); // carries the manager's request ID
  assert.deepEqual(host.acceptApprovalDecision(event(organization, stolen)), {
    status: 'ignored',
    reason: 'request_mismatch',
  });
  await settle();
  assert.equal(host.receipt(second).state, 'waiting');
  assert.equal(host.approvalBinding(second).requestId, null);
  assert.equal(host.approvalBinding(second).decision, null);
  assert.equal(host.receipt(manager).state, 'waiting');
});

test('a late decision for an earlier binding of the run never resumes its current approval wait', async (t) => {
  const { open, organization } = setup(t);
  const calls = [];
  // The host refuses the manager request; the run goes on through the error output to the director step.
  const port = {
    async create(request) {
      calls.push(request.approvalStepId);
      return request.approvalStepId === 'manager'
        ? { status: 'rejected', reason: 'no manager' }
        : { status: 'created', requestId: 'req-director-' + request.operationId };
    },
    query: async () => ({ status: 'pending' }),
    cancel: async () => ({ status: 'canceled' }),
  };
  const host = open({ approvals: port });
  const operationId = 'op-' + randomUUID();
  // The error output carries only the error, so the second step names its operation itself.
  const second = approvalOn('second', 'director');
  second.parameters = { ...second.parameters, operationId };
  const chained = {
    ...flow,
    id: 'chained',
    nodes: [triggerNode, approvalOn('first', 'manager', { onError: 'errorOutput' }), second, ...flow.nodes.slice(2)],
    connections: [link('a', 'first'), link('first', 'second', 'error'), ...branches.map((b, i) => link('second', b, 'main', i))],
  };
  host.activate('chained', host.publish(chained));
  const id = host.accept('chained', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.approvalBinding(id)?.approvalStepId === 'director' && host.approvalBinding(id).createState === 'confirmed');

  // The manager request is decided after all, but the run no longer waits on it.
  assert.deepEqual(host.acceptApprovalDecision(event(organization, decisionFor(operationId))), {
    status: 'held',
    reason: 'wait_finished',
  });
  await settle();
  assert.equal(host.receipt(id).state, 'waiting');
  assert.equal(host.approvalBinding(id).approvalStepId, 'director');
  assert.deepEqual(calls, ['manager', 'director'], 'the refused request is not sent again');

  // The director's own decision resumes it.
  const director = decisionFor(operationId, { approvalStepId: 'director', requestId: 'req-director-' + operationId, result: 'rejected' });
  assert.equal(host.acceptApprovalDecision(event(organization, director)).status, 'resumed');
  await until(() => host.receipt(id).state === 'finished');
  const run = await host.history.get('chained', id);
  assert.deepEqual(
    run.tasks.map((task) => task.nodeId).filter((node) => branches.includes(node)),
    ['rejected'],
  );
});

/** Runs SQL against the ledger directly, as an older Draflow revision would have left it. */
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

test('approval waits saved before continuations named their binding still create and resume', async (t) => {
  const { open, organization, path, remote } = setup(t);
  let host = open();
  host.activate('approval', host.publish(flow));
  const operationId = 'op-' + randomUUID();
  const id = await waiting(host, operationId);
  await host.close();
  // How H1a-02 saved this wait: no token, and here its create request was never sent.
  await rewrite(organization, path, [
    [`UPDATE {schema}.continuations SET token='' WHERE "runId"=$1`, [id]],
    [`UPDATE {schema}.approval_bindings SET "createState"='unsent',"requestId"=NULL WHERE "runId"=$1`, [id]],
  ]);

  host = open();
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');
  assert.equal(remote.calls.length, 2, 'the unsent create is sent after the upgrade');
  assert.deepEqual(host.acceptApprovalDecision(event(organization, decisionFor(operationId))), {
    status: 'resumed',
    runId: id,
  });
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await executed(host, id), ['approved']);
});

test('the backfill picks the current binding when an earlier refused one shares its query time', async (t) => {
  const { open, organization, path } = setup(t);
  const port = {
    async create(request) {
      return request.approvalStepId === 'manager'
        ? { status: 'rejected', reason: 'no manager' }
        : { status: 'created', requestId: 'req-director-' + request.operationId };
    },
    query: async () => ({ status: 'pending' }),
    cancel: async () => ({ status: 'canceled' }),
  };
  let host = open({ approvals: port });
  const operationId = 'op-' + randomUUID();
  const second = approvalOn('second', 'director');
  second.parameters = { ...second.parameters, operationId };
  const chained = {
    ...flow,
    id: 'chained',
    nodes: [triggerNode, approvalOn('first', 'manager', { onError: 'errorOutput' }), second, ...flow.nodes.slice(2)],
    connections: [link('a', 'first'), link('first', 'second', 'error'), ...branches.map((b, i) => link('second', b, 'main', i))],
  };
  host.activate('chained', host.publish(chained));
  const id = host.accept('chained', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => host.approvalBinding(id)?.approvalStepId === 'director' && host.approvalBinding(id).createState === 'confirmed');
  const queryAt = Number(host.approvalBinding(id).queryAt);
  await host.close();
  // As H1a-02 left it, with both waits saved in the same millisecond.
  await rewrite(organization, path, [
    [`UPDATE {schema}.continuations SET token='' WHERE "runId"=$1`, [id]],
    [`UPDATE {schema}.approval_bindings SET "queryAt"=$1 WHERE "runId"=$2`, [queryAt, id]],
  ]);

  host = open({ approvals: port });
  assert.equal(host.approvalBinding(id).approvalStepId, 'director');
  assert.deepEqual(host.acceptApprovalDecision(event(organization, decisionFor(operationId))), {
    status: 'held',
    reason: 'wait_finished',
  });
  const director = decisionFor(operationId, { approvalStepId: 'director', requestId: 'req-director-' + operationId });
  assert.equal(host.acceptApprovalDecision(event(organization, director)).status, 'resumed');
  await until(() => host.receipt(id).state === 'finished');
  const run = await host.history.get('chained', id);
  assert.deepEqual(run.tasks.map((task) => task.nodeId).filter((node) => branches.includes(node)), ['approved']);
});
