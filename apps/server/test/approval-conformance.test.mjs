// H1a-05 and H1b-03: Draflow's approval binding against the conformance kit's test host,
// end to end. The test host owns the approval records and business updates; NodeHost only
// binds the wait to the host's request and follows its committed decisions (ADR 0003).
// Covers the Draflow side of H-A05, H-A08, H-A10 and H-A13 with a host that keeps its own
// contract, for one approver and for several under ALL or ANY (H-B01 is the host's).
// Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { approvalNode } from '@draflow/human-task';
import { createTestHost } from '@draflow/host-conformance';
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

/** The approval workflow for a scene: its policy and step come from the host's setup. */
function flow(scene, policy = scene.policy) {
  return {
    schema: 'draflow/v1',
    id: 'approval',
    name: 'Due date change',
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
          approvalStepId: scene.approvalStepId,
          policyId: policy.id,
          policyRevision: policy.revision,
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

/** `pick` chooses the workflow's policy from the scene: one approver unless it says otherwise. */
async function setup(t, pick = (scene) => scene.policy) {
  const remote = createTestHost({ idPrefix: randomUUID().slice(0, 8) + '-' });
  const scene = await remote.setup();
  const calls = [];
  const port = remote.approvals(scene.tenantId);
  const counted = Object.fromEntries(
    ['create', 'query', 'cancel'].map((kind) => [
      kind,
      (...args) => {
        calls.push(kind);
        return port[kind](...args);
      },
    ]),
  );
  const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-conformance-'));
  const clock = manualClock();
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = () => {
    const host = new NodeHost(join(dir, 'host.db'), {
      organization: scene.tenantId,
      registry,
      approvals: counted,
      approvalQueryMs: QUERY_MS,
      scheduleClock: clock,
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization: scene.tenantId, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
    });
    hosts.push(host);
    host.activate('approval', host.publish(flow(scene, pick(scene))));
    return host;
  };
  /** Opens a business request at the host and starts a run that waits on its approval. */
  const start = async (host, operationId) => {
    operationId ??= (await remote.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-15' }))
      .operationId;
    const id = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
    await until(() => host.approvalBinding(id)?.createState === 'confirmed');
    return { id, operationId, requestId: String(host.approvalBinding(id).requestId) };
  };
  const answer = (requestId, kind = 'approve', actor = scene.approver) =>
    remote.answer({
      tenantId: scene.tenantId,
      actor,
      requestId,
      answer: kind,
      requestKey: `answer-${requestId}-${actor}`,
    });
  /** Hands every decision event in the host's outbox to Draflow, as its delivery loop would. */
  const deliver = async (host) => {
    const outcomes = [];
    for (const event of await remote.decisionEvents(scene.tenantId)) outcomes.push(host.acceptApprovalDecision(event));
    return outcomes;
  };
  return { remote, scene, calls, clock, open, start, answer, deliver };
}

/** Like `until`, for checks that read the test host (its reads are async). */
async function untilHost(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('The test host did not reach the expected state');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function branchesRun(host, id) {
  const run = await host.history.get('approval', id);
  return run.tasks.map((task) => task.nodeId).filter((node) => branches.includes(node));
}

test('an approval at the host takes the Approved branch once, and its receipt applies the update', async (t) => {
  const { remote, scene, open, start, answer, deliver } = await setup(t);
  const host = open();
  const { id, operationId, requestId } = await start(host);
  assert.deepEqual(await remote.approvals(scene.tenantId).query(requestId, new AbortController().signal), {
    status: 'pending',
  });
  assert.equal((await answer(requestId)).status, 'accepted');
  const [first] = await deliver(host);
  assert.equal(first.status, 'resumed');
  // The outbox delivers again after a stop: the same event resumes nothing more.
  const [again] = await deliver(host);
  assert.equal(again.status, 'resumed');
  assert.equal(again.duplicate, true);
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['approved']);

  // The branch's business step: the host verifies its own receipt, whatever the run carries.
  const [event] = await remote.decisionEvents(scene.tenantId);
  const { recordVersion } = await remote.record(scene.tenantId);
  const applied = await remote.execute({
    tenantId: scene.tenantId,
    actor: scene.requester,
    commandId: 'apply-' + id,
    operationId,
    expectedRecordVersion: recordVersion,
    receiptRef: event.decision.recordRef,
  });
  assert.equal(applied.status, 'committed');
  assert.equal((await remote.record(scene.tenantId)).subject, '2027-02-15');
});

test('each terminal result at the host takes its own branch', async (t) => {
  const { remote, scene, open, start, answer, deliver } = await setup(t);
  const host = open();
  const rejected = await start(host);
  await answer(rejected.requestId, 'reject');
  const expired = await start(host);
  await remote.clock.advance(scene.approvalMs);
  await remote.runExpiry();
  const canceled = await start(host);
  const withdrawn = await remote.cancelTask({ tenantId: scene.tenantId, actor: scene.requester, requestId: canceled.requestId });
  assert.equal(withdrawn.status, 'canceled');
  await deliver(host);
  for (const [run, branch] of [
    [rejected, 'rejected'],
    [expired, 'expired'],
    [canceled, 'canceled'],
  ]) {
    await until(() => host.receipt(run.id).state === 'finished');
    assert.deepEqual(await branchesRun(host, run.id), [branch]);
  }
});

test('a decision event that never arrives is found by the query, and the run resumes once', async (t) => {
  const { scene, remote, clock, open, start, answer, deliver } = await setup(t);
  const host = open();
  const { id, requestId } = await start(host);
  await answer(requestId);
  clock.advance(QUERY_MS);
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['approved']);
  // The event turns up late: it is the decision the run already followed.
  assert.deepEqual(await deliver(host), [{ status: 'duplicate' }]);
  assert.deepEqual(await branchesRun(host, id), ['approved']);
  assert.equal((await remote.decisionEvents(scene.tenantId)).length, 1);
});

test('a create whose response is lost leaves one request at the host', async (t) => {
  const { remote, scene, calls, clock, open, answer, deliver } = await setup(t);
  const host = open();
  const { operationId } = await remote.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-10' });
  remote.faults.arm('afterCommit');
  const id = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId } }] });
  await until(() => calls.filter((call) => call === 'create').length === 1);
  clock.advance(1_000);
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');
  assert.equal(calls.filter((call) => call === 'create').length, 2);
  const requestId = String(host.approvalBinding(id).requestId);
  await answer(requestId);
  await deliver(host);
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['approved']);
  const events = await remote.decisionEvents(scene.tenantId);
  assert.deepEqual(events.map((event) => event.decision.requestId), [requestId], 'one request, decided once');
});

test("a run's cancel withdraws the host's pending request, and the run takes no branch", async (t) => {
  const { remote, scene, open, start } = await setup(t);
  const host = open();
  const { id, requestId } = await start(host);
  host.cancel(id);
  await until(() => host.receipt(id).state === 'finished');
  await untilHost(async () => (await remote.decisionEvents(scene.tenantId)).length === 1);
  assert.equal((await remote.receipt(scene.tenantId, requestId)).result, 'canceled');
  assert.deepEqual(await branchesRun(host, id), []);
});

test("a run canceled after a decision closes the host's open operation and keeps the decision", async (t) => {
  const { remote, scene, open, start, answer, deliver } = await setup(t);
  const host = open();
  // The decided branches wait for an event, as a run on its way to its closing command would.
  const doc = flow(scene);
  for (const node of doc.nodes.filter((n) => n.id === 'approved' || n.id === 'rejected'))
    Object.assign(node, { type: 'draflow.wait', parameters: { mode: 'event', dueAt: Date.now() + 86_400_000 } });
  host.activate('approval', host.publish(doc));
  for (const kind of ['approve', 'reject']) {
    const { id, operationId, requestId } = await start(host);
    assert.equal((await answer(requestId, kind)).status, 'accepted');
    await deliver(host);
    await until(() => host.waitInfo(id)?.mode === 'event');
    const result = kind === 'approve' ? 'approved' : 'rejected';
    const receipt = await remote.receipt(scene.tenantId, requestId);
    assert.equal(receipt.result, result);

    host.cancel(id);
    await until(() => host.approvalBinding(id)?.cancelState === 'confirmed');
    await until(() => host.receipt(id).state === 'finished');
    assert.equal(host.receipt(id).outcome, 'canceled');
    assert.deepEqual(await remote.receipt(scene.tenantId, requestId), receipt, 'the decision is kept');
    assert.equal(JSON.parse(host.approvalBinding(id).decision).result, result);
    const closes = (await remote.businessEvents(scene.tenantId)).filter(
      (event) => event.operationId === operationId && event.eventType === 'operation.canceled',
    );
    assert.equal(closes.length, 1, 'the operation is closed once');
    assert.ok(host.transitions(id).some((row) => row.reason === 'approval:cancel-terminal:' + result));
  }
});

test('a redrive after an approval reuses the host request, and the business update then commits', async (t) => {
  const { remote, scene, calls, open, start, answer, deliver } = await setup(t);
  const host = open();
  const first = await start(host);
  await answer(first.requestId);
  // The business step fails temporarily: the approval record could not be read.
  remote.faults.arm('receiptLookup');
  const { recordVersion } = await remote.record(scene.tenantId);
  const command = {
    tenantId: scene.tenantId,
    actor: scene.requester,
    commandId: 'apply-' + first.operationId,
    operationId: first.operationId,
    expectedRecordVersion: recordVersion,
  };
  assert.deepEqual(await remote.execute(command), { status: 'retryable' });
  await deliver(host);
  await until(() => host.receipt(first.id).state === 'finished');

  // The redrive is a new run for the same operation: it follows the decision already made.
  const redrive = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId: first.operationId } }] });
  await until(() => host.receipt(redrive).state === 'finished');
  assert.deepEqual(await branchesRun(host, redrive), ['approved']);
  assert.deepEqual(calls, ['create'], 'neither a new request nor a query: the binding holds the decision');
  assert.equal(String(host.approvalBinding(redrive).requestId), first.requestId);
  assert.equal((await remote.execute(command)).status, 'committed', 'the same command, retried');
});

// H1b-03: several approvers. The host aggregates; Draflow sees one decision, as with one.

test('under ALL a partial answer leaves the run waiting through its query, and the last answer resumes it once', async (t) => {
  const { remote, scene, calls, clock, open, start, answer, deliver } = await setup(t, (scene) => scene.allPolicy);
  const host = open();
  const { id, requestId } = await start(host);
  assert.deepEqual(await answer(requestId), { status: 'recorded', replayed: false });
  assert.deepEqual(await deliver(host), [], 'no decision event for a partial answer');
  // The query deadline comes while the second approver has not answered: the host says
  // pending, and the run waits another interval.
  const queryAt = Number(host.approvalBinding(id).queryAt);
  clock.advance(QUERY_MS);
  await until(() => Number(host.approvalBinding(id).queryAt) > queryAt);
  assert.deepEqual(calls, ['create', 'query']);
  assert.equal(host.receipt(id).state, 'waiting', 'a partial answer takes no branch');
  assert.deepEqual(await branchesRun(host, id), []);

  assert.deepEqual(await answer(requestId, 'approve', scene.secondApprover), {
    status: 'accepted',
    result: 'approved',
    replayed: false,
  });
  const [resumed] = await deliver(host);
  assert.equal(resumed.status, 'resumed');
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['approved']);
  assert.deepEqual((await deliver(host)).map((outcome) => outcome.duplicate), [true], 'a redelivery resumes nothing more');
  assert.deepEqual(await branchesRun(host, id), ['approved']);
  assert.equal((await remote.receipt(scene.tenantId, requestId)).decisions.length, 2);
});

test('the aggregated result at the host decides the branch, under ALL and ANY', async (t) => {
  for (const [pick, answers, branch] of [
    [(scene) => scene.allPolicy, [['approve', 'approver'], ['reject', 'secondApprover']], 'rejected'],
    [(scene) => scene.anyPolicy, [['reject', 'approver'], ['approve', 'secondApprover']], 'approved'],
    [(scene) => scene.anyPolicy, [['reject', 'approver'], ['reject', 'secondApprover']], 'rejected'],
  ]) {
    const { scene, open, start, answer, deliver } = await setup(t, pick);
    const host = open();
    const { id, requestId } = await start(host);
    for (const [kind, who] of answers) await answer(requestId, kind, scene[who]);
    await deliver(host);
    await until(() => host.receipt(id).state === 'finished');
    assert.deepEqual(await branchesRun(host, id), [branch], answers.map(([kind]) => kind).join(' then '));
  }
});

test('a lapsed assignee under ALL leaves the run waiting until the host expires the request', async (t) => {
  const { remote, scene, open, start, answer, deliver } = await setup(t, (scene) => scene.allPolicy);
  const host = open();
  const { id, requestId } = await start(host);
  await remote.revoke(scene.tenantId, scene.secondApprover);
  assert.deepEqual(await answer(requestId), { status: 'recorded', replayed: false });
  assert.deepEqual(await deliver(host), []);
  assert.equal(host.receipt(id).state, 'waiting');
  await remote.clock.advance(scene.approvalMs);
  await remote.runExpiry();
  await deliver(host);
  await until(() => host.receipt(id).state === 'finished');
  assert.deepEqual(await branchesRun(host, id), ['expired']);
});

test("a run's cancel between answers withdraws the request, keeps the answer given, and takes no branch", async (t) => {
  const { remote, scene, open, start, answer } = await setup(t, (scene) => scene.allPolicy);
  const host = open();
  const { id, requestId } = await start(host);
  await answer(requestId);
  host.cancel(id);
  await until(() => host.receipt(id).state === 'finished');
  await untilHost(async () => (await remote.decisionEvents(scene.tenantId)).length === 1);
  const receipt = await remote.receipt(scene.tenantId, requestId);
  assert.equal(receipt.result, 'canceled');
  assert.deepEqual(receipt.decisions, [{ actor: scene.approver, answer: 'approve' }]);
  assert.deepEqual(await branchesRun(host, id), []);
  assert.deepEqual(await answer(requestId, 'approve', scene.secondApprover), { status: 'closed', result: 'canceled' });
});

test('a redrive after an ANY approval reuses the host request without a create or query', async (t) => {
  const { scene, calls, open, start, answer, deliver } = await setup(t, (scene) => scene.anyPolicy);
  const host = open();
  const first = await start(host);
  await answer(first.requestId, 'approve', scene.secondApprover);
  await deliver(host);
  await until(() => host.receipt(first.id).state === 'finished');
  const redrive = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId: first.operationId } }] });
  await until(() => host.receipt(redrive).state === 'finished');
  assert.deepEqual(await branchesRun(host, redrive), ['approved']);
  assert.deepEqual(calls, ['create']);
  assert.equal(String(host.approvalBinding(redrive).requestId), first.requestId);
});
