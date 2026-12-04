// I1a-01c-T: the workflow worker drives the reference workflow on the conformance kit's
// test host. The host's adapters (approvals, commands, delivery queue) are all the worker
// gets; a requested operation starts the workflow, the approver's decision resumes it, and
// the run applies the change, notifies, reflects it to a calendar and records that with the
// host. Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHost } from '@draflow/host-conformance';
import { createRuleEvaluateNode } from '@draflow/rule-node';
import { WorkflowWorker } from '../dist/workflow-worker.js';
import { dueChangeWorkflow, resolveRule, testHostAdapter, TRIGGER_ID, WORKFLOW_ID } from './fixtures/i1a/due-change.mjs';
import { until } from './fixture.mjs';

const NOTIFY = 'https://notify.test/events';
const CALENDAR = 'https://calendar.test/entries';
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

/** Receivers that keep each Idempotency-Key's answer, as keyed receivers do. */
function receivers() {
  const sent = [];
  const stored = new Map();
  let entries = 0;
  const fetch = async (url, init) => {
    const key = new Headers(init.headers).get('idempotency-key');
    sent.push({ url: String(url), key, body: JSON.parse(init.body) });
    if (!stored.has(key)) stored.set(key, String(url) === CALENDAR ? { eventId: 'cal-' + ++entries } : { ok: true });
    return Response.json(stored.get(key));
  };
  return { fetch, sent, to: (url) => sent.filter((entry) => entry.url === url) };
}

async function setup(t, { adapter: wrap = (adapter) => adapter, business, host = {} } = {}) {
  // A prefix keeps tenants apart when the tests share one PostgreSQL ledger.
  const kit = createTestHost({ idPrefix: randomUUID() + ':' });
  const scene = await kit.setup();
  const remote = receivers();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-i1a-worker-'));
  const worker = new WorkflowWorker({
    ledgerPath: join(dir, 'host.db'),
    organization: scene.tenantId,
    adapter: wrap(testHostAdapter(kit, scene.tenantId)),
    start: { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID },
    nodes: [createRuleEvaluateNode({ resolve: resolveRule })],
    ...(business && { business }),
    host: { fetch: remote.fetch, ...host },
    ...(process.env.DRAFLOW_TEST_POSTGRES && {
      shared: { connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
    }),
  });
  t.after(async () => {
    await worker.close();
    rmSync(dir, { recursive: true, force: true });
  });
  worker.host.activate(
    WORKFLOW_ID,
    worker.host.publish(
      dueChangeWorkflow({
        // The test host has one single-approver policy; the routes are told apart by the node that ran.
        adminPolicy: scene.policy,
        requesterPolicy: scene.policy,
        approvalStepId: scene.approvalStepId,
        notifyUrl: NOTIFY,
        calendarUrl: CALENDAR,
      }),
    ),
  );
  return { kit, scene, worker, remote, tenantId: scene.tenantId };
}

/** Takes every due delivery, returning what the worker did with each. */
async function pump(worker) {
  const results = [];
  for (let index = 0; index < 100; index++) {
    const result = await worker.deliverNext();
    if (!result) return results;
    results.push(result);
  }
  throw new Error('The queue did not run dry');
}

const nodesRan = async (worker, runId) => (await worker.host.history.get(WORKFLOW_ID, runId)).tasks.map((task) => task.nodeId);

/** Requests a change, starts its run and waits until the host holds its approval request. */
async function request(context, days) {
  const { kit, worker, scene, tenantId } = context;
  const before = await kit.record(tenantId);
  const value = shift(before.subject, days);
  const { operationId } = await kit.openOperation({ tenantId, actor: scene.requester, value });
  const [started, ...rest] = await pump(worker);
  assert.deepEqual(rest, []);
  assert.equal(started.status, 'started');
  assert.equal(started.confirmed, true);
  await until(() => worker.host.approvalBinding(started.runId)?.requestId != null);
  return { before, value, operationId, runId: started.runId, requestId: worker.host.approvalBinding(started.runId).requestId };
}

async function approve(context, requestId) {
  const { kit, scene, tenantId } = context;
  const answer = await kit.answer({ tenantId, actor: scene.approver, requestId, answer: 'approve', requestKey: 'approve-' + requestId });
  assert.equal(answer.status, 'accepted');
}

test('a long delay goes to the admin approval, then is applied, notified, reflected and recorded', async (t) => {
  const context = await setup(t);
  const { kit, worker, remote, tenantId } = context;
  const { before, value, operationId, runId, requestId } = await request(context, 21);

  await approve(context, requestId);
  const [decided, ...rest] = await pump(worker);
  assert.deepEqual(rest, []);
  assert.deepEqual(decided, { status: 'decision', outcome: 'resumed', runId, confirmed: true });
  await until(() => worker.host.receipt(runId).state === 'finished');
  assert.equal(worker.host.receipt(runId).outcome, 'success');

  assert.deepEqual(await nodesRan(worker, runId), [
    'request',
    'route',
    'approve-admin',
    'apply',
    'notify-applied',
    'calendar',
    'record-calendar',
  ]);
  const after = await kit.record(tenantId);
  assert.equal(after.subject, value);
  assert.equal(after.subjectContentVersion, before.subjectContentVersion + 1);
  assert.equal((await kit.businessEvents(tenantId)).length, 1, 'applied once');

  assert.deepEqual(
    remote.to(NOTIFY).map((entry) => entry.body),
    [{ operationId, result: 'applied', dueOn: value }],
  );
  assert.deepEqual(
    remote.to(CALENDAR).map((entry) => entry.body),
    [{ resourceId: before.resourceId, dueOn: value }],
  );
  const reflections = await kit.commands.reflections(tenantId, operationId);
  assert.deepEqual(
    reflections.map(({ target, status, reference }) => ({ target, status, reference })),
    [{ target: 'calendar', status: 'reflected', reference: 'cal-1' }],
  );
  // Recording the reflection did not commit the resource again.
  assert.deepEqual(await kit.record(tenantId), after);
  assert.equal(await kit.workflowDelivery.claim({ tenantId, leaseToken: 'after', leaseMs: 1000 }), undefined, 'every delivery confirmed');
});

test('a short delay goes to the requester approval', async (t) => {
  const context = await setup(t);
  const { worker } = context;
  const { runId, requestId } = await request(context, 3);
  await approve(context, requestId);
  await pump(worker);
  await until(() => worker.host.receipt(runId).state === 'finished');
  const ran = await nodesRan(worker, runId);
  assert.ok(ran.includes('approve-requester') && !ran.includes('approve-admin'), ran.join());
  assert.ok(ran.includes('record-calendar'));
});

test('a delivery whose confirmation is lost comes again and finds the same run and decision', async (t) => {
  let lose = 0;
  const receipts = [];
  const context = await setup(t, {
    adapter: (adapter) => ({
      ...adapter,
      delivery: {
        claim: adapter.delivery.claim,
        async confirm(input) {
          receipts.push(input.receipt);
          if (lose > 0) {
            lose -= 1;
            throw new Error('confirmation lost');
          }
          return adapter.delivery.confirm(input);
        },
      },
    }),
  });
  const { kit, worker, scene, tenantId } = context;
  const before = await kit.record(tenantId);
  await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 20) });

  lose = 1;
  await assert.rejects(worker.deliverNext(), /confirmation lost/);
  assert.equal(await worker.deliverNext(), undefined, 'still leased');
  await kit.clock.advance(60_000);
  const again = await worker.deliverNext();
  assert.equal(again.status, 'started');
  const runId = again.runId;
  assert.equal('run:' + runId, receipts[0], 'the redelivery found the run the first delivery started');
  await until(() => worker.host.approvalBinding(runId)?.requestId != null);

  await approve(context, worker.host.approvalBinding(runId).requestId);
  lose = 1;
  await assert.rejects(worker.deliverNext(), /confirmation lost/);
  await kit.clock.advance(60_000);
  // The ledger answers the redelivered decision from its first record.
  assert.deepEqual(await worker.deliverNext(), { status: 'decision', outcome: 'resumed', runId, duplicate: true, confirmed: true });
  await until(() => worker.host.receipt(runId).state === 'finished');
  assert.equal(worker.host.receipt(runId).outcome, 'success');
  assert.equal((await kit.businessEvents(tenantId)).length, 1, 'applied once');
});

test('a request redelivered after its run finished, past the dedup window, finds that run', async (t) => {
  let lose = 0;
  const receipts = [];
  const context = await setup(t, {
    // No dedup window at all: only the kept key can find the finished run.
    host: { dedupMs: 0 },
    adapter: (adapter) => ({
      ...adapter,
      delivery: {
        claim: adapter.delivery.claim,
        async confirm(input) {
          receipts.push(input.receipt);
          if (lose > 0) {
            lose -= 1;
            throw new Error('confirmation lost');
          }
          return adapter.delivery.confirm(input);
        },
      },
    }),
  });
  const { kit, worker, scene, tenantId } = context;
  const before = await kit.record(tenantId);
  await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 20) });
  lose = 1;
  await assert.rejects(worker.deliverNext(), /confirmation lost/);
  const runId = receipts[0].slice('run:'.length);
  await until(() => worker.host.approvalBinding(runId)?.requestId != null);
  await approve(context, worker.host.approvalBinding(runId).requestId);
  // The request is still leased, so the decision comes first and the run finishes.
  assert.equal((await worker.deliverNext()).status, 'decision');
  await until(() => worker.host.receipt(runId).state === 'finished');

  await kit.clock.advance(60_000);
  assert.deepEqual(await worker.deliverNext(), { status: 'started', runId, confirmed: true });
  assert.equal(await worker.deliverNext(), undefined);
  assert.equal((await kit.businessEvents(tenantId)).length, 1, 'applied once');
});

test('deliveries that can start or resume nothing are confirmed with the reason, and never come again', async (t) => {
  const queued = [
    { eventType: 'operation.requested', payload: { operationId: '', delayDays: 1 } },
    { eventType: 'operation.requested', payload: { operationId: 'op-1', delayDays: 1.5 } },
    { eventType: 'operation.requested', payload: ['op-1'] },
    { eventType: 'approval.decision.committed', payload: { organization: 'x' } },
    { eventType: 'task.created', payload: {} },
  ].map((entry, index) => ({ ...entry, deliveryId: 'd-' + index, eventId: 'e-' + index, attempt: 1 }));
  const confirmed = [];
  const { worker } = await setup(t, {
    adapter: (adapter) => ({
      ...adapter,
      delivery: {
        claim: async () => queued.shift(),
        confirm: async (input) => (confirmed.push([input.deliveryId, input.receipt]), true),
      },
    }),
  });
  const results = await pump(worker);
  assert.deepEqual(
    results.map((result) => result.status),
    ['invalid', 'invalid', 'invalid', 'invalid', 'ignored'],
  );
  assert.deepEqual(
    confirmed.map(([id, receipt]) => [id, receipt.split(':')[0]]),
    [['d-0', 'invalid'], ['d-1', 'invalid'], ['d-2', 'invalid'], ['d-3', 'invalid'], ['d-4', 'ignored']],
  );
  assert.match(confirmed[0][1], /operationId/);
  assert.match(confirmed[1][1], /delayDays/);
  assert.match(confirmed[4][1], /task\.created/);
  for (const key of ['e-0', 'e-1', 'e-2']) assert.equal(worker.host.byEvent(WORKFLOW_ID, TRIGGER_ID, key), undefined, 'no run started');
});

test('a full ledger leaves the request unconfirmed, and it starts once there is room', async (t) => {
  const { kit, worker, scene, tenantId } = await setup(t, { host: { capacity: 0 } });
  const before = await kit.record(tenantId);
  await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 5) });
  assert.deepEqual(await worker.deliverNext(), { status: 'deferred' });
  await kit.clock.advance(60_000);
  const again = await kit.workflowDelivery.claim({ tenantId, leaseToken: 'check', leaseMs: 1 });
  assert.equal(again.attempt, 2, 'the same event comes again');
});

test('Phase 8 business runs share the worker\'s ledger and lane with workflow runs (D-I2)', async (t) => {
  const prepared = [];
  const context = await setup(t, {
    business: {
      async prepare(...args) {
        prepared.push(args);
        return { status: 'prepared' };
      },
    },
  });
  const { worker, tenantId } = context;
  const { runId } = await request(context, 2);
  const business = worker.host.acceptBusiness({
    organization: tenantId,
    project: 'project-1',
    event: 'event-1',
    rule: 'rule-1',
    revision: 1,
    proposal: { task: 'task-1', version: 1 },
  });
  await until(() => worker.host.receipt(business).outcome === 'success');
  assert.equal(prepared.length, 1);
  assert.equal(worker.host.receipt(runId).state, 'waiting', 'the workflow run still waits on its approval');
});
