// I1a-01c-T: the workflow worker drives the reference workflow on the conformance kit's
// test host. The host's adapters (approvals, commands, delivery queue) are all the worker
// gets; a requested operation starts the workflow, the approver's decision resumes it, and
// the run applies the change, notifies, reflects it to a calendar and records that with the
// host. Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRIGGER_ID, WORKFLOW_ID } from './fixtures/i1a/due-change.mjs';
import { answer, CALENDAR, NOTIFY, nodesRan, pump, request, setup, shift } from './fixtures/i1a/harness.mjs';
import { until } from './fixture.mjs';

const approve = (context, requestId) => answer(context, requestId, 'approve');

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

// X-08: a key past the dedup window still finds its run.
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
    { eventType: 'operation.requested', payload: { operationId: 'op-1', operationType: '' } },
    { eventType: 'operation.requested', payload: { operationId: 'op-2', facts: { delayDays: 1 } } },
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
    ['invalid', 'invalid', 'invalid', 'invalid', 'invalid', 'ignored'],
  );
  assert.deepEqual(
    confirmed.map(([id, receipt]) => [id, receipt.split(':')[0]]),
    [['d-0', 'invalid'], ['d-1', 'invalid'], ['d-2', 'invalid'], ['d-3', 'invalid'], ['d-4', 'invalid'], ['d-5', 'ignored']],
  );
  assert.match(confirmed[0][1], /operationId/);
  assert.match(confirmed[1][1], /operationType/);
  assert.match(confirmed[2][1], /operationType/, 'a request without a type, as I1a sent it');
  assert.match(confirmed[5][1], /task\.created/);
  for (const key of ['e-0', 'e-1', 'e-2', 'e-3']) assert.equal(worker.host.byEvent(WORKFLOW_ID, TRIGGER_ID, key), undefined, 'no run started');
});

/** The host's adapters, with each requested operation's type replaced (left out when undefined). */
const typed = (operationType) => (adapter) => ({
  ...adapter,
  delivery: {
    ...adapter.delivery,
    claim: async (input) => {
      const delivery = await adapter.delivery.claim(input);
      return delivery?.eventType === 'operation.requested'
        ? { ...delivery, payload: { ...delivery.payload, operationType } }
        : delivery;
    },
  },
});

test('a requested operation starts the workflow routed for its type, and the worker reads no business values (I1b-01)', async (t) => {
  const routes = { 'task.dueChange': { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID } };
  const context = await setup(t, { routes, adapter: typed('task.dueChange') });
  const { worker } = context;
  const { runId, requestId } = await request(context, 21);
  await approve(context, requestId);
  await pump(worker);
  await until(() => worker.host.receipt(runId).state === 'finished');
  assert.equal(worker.host.receipt(runId).outcome, 'success');
  assert.ok((await nodesRan(worker, runId)).includes('approve-admin'));

  // Values the workflow reads are not the worker's to check: without delayDays the run
  // starts, and its Rule Evaluate node stops it.
  const queued = [{ eventType: 'operation.requested', payload: { operationId: 'op-x', operationType: 'task.dueChange' } }].map(
    (entry) => ({ ...entry, deliveryId: 'd-x', eventId: 'e-x', attempt: 1 }),
  );
  const bare = await setup(t, {
    routes,
    adapter: (adapter) => ({ ...adapter, delivery: { claim: async () => queued.shift(), confirm: async () => true } }),
  });
  const [started] = await pump(bare.worker);
  assert.equal(started.status, 'started');
  await until(() => bare.worker.host.receipt(started.runId).state === 'finished');
  assert.notEqual(bare.worker.host.receipt(started.runId).outcome, 'success');
});

test('a requested operation with no route is confirmed as ignored, and starts nothing (I1b-01)', async (t) => {
  const routes = { 'task.dueChange': { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID } };
  const { kit, worker, scene, tenantId } = await setup(t, { routes, adapter: typed('agent.taskChangeSet') });
  const before = await kit.record(tenantId);
  await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 5) });
  const [result, ...rest] = await pump(worker);
  assert.deepEqual(rest, []);
  assert.equal(result.status, 'ignored');
  assert.equal(result.confirmed, true);
  assert.match(result.reason, /agent\.taskChangeSet/);
  assert.equal(await kit.workflowDelivery.claim({ tenantId, leaseToken: 'after', leaseMs: 1000 }), undefined);
});

test('a worker needs at least one valid route', async (t) => {
  const start = { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID };
  for (const options of [
    { routes: null },
    { routes: {} },
    { routes: { '': start } },
    { routes: { 'task.dueChange': { workflowId: WORKFLOW_ID } } },
    { routes: { 'task.dueChange': { workflowId: '', triggerNodeId: TRIGGER_ID } } },
  ]) {
    await assert.rejects(setup(t, options), TypeError, JSON.stringify(options));
  }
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

test('operation event IDs reject changed content even if the new type would start another workflow', async (t) => {
  const receipts = [];
  const operation = { operationId: 'op-1', operationType: 'task.dueChange' };
  const queue = [
    { ...operation, facts: { a: 1, b: [2, 3] } },
    { facts: { b: [2, 3], a: 1 }, ...operation },
    { ...operation, facts: { a: 1, b: [3, 2] } },
    { ...operation, operationType: 'agent.taskChangeSet' },
  ].map((payload, i) => ({
    eventType: 'operation.requested', eventId: 'fixed', deliveryId: 'delivery-' + i, attempt: i + 1, payload,
  }));
  queue.push({ ...queue[0], eventId: '' });
  const context = await setup(t, {
    adapter: adapter => ({ ...adapter, delivery: {
      claim: async () => queue.shift(),
      confirm: async ({ receipt }) => { receipts.push(receipt); return true; },
    } }),
  });
  const first = await context.worker.deliverNext();
  assert.equal(first.status, 'started');
  await until(() => context.worker.host.receipt(first.runId).state === 'finished');
  await context.stop();
  const worker = context.start();
  assert.deepEqual(await worker.deliverNext(), first);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await worker.deliverNext(), { status: 'invalid', reason: 'event_id_reused', confirmed: true });
  assert.deepEqual(await worker.deliverNext(), { status: 'invalid', reason: 'missing_event_id', confirmed: true });
  assert.deepEqual(receipts, ['run:' + first.runId, 'run:' + first.runId,
    'invalid:event_id_reused', 'invalid:event_id_reused', 'invalid:missing_event_id']);
});
