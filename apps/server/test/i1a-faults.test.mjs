// I1a-03-T: faults and recovery of the reference due-date change flow (I-02, I-03, X-04,
// X-05, X-07, X-10, H-A13). A manual change after the request is refused as stale; a lost
// response, a stop and a redrive each finish the same operation once; the calendar
// reflection is sent with one key and recorded once, also when another run recovers it;
// redelivered and late events change nothing; test runs and operators cannot reach the
// host's records or approve a request.
//
// Like i1a.test.mjs, the tests take the host as a driver and observe it only through the
// conformance kit's `ConformanceHost`. Runs on SQLite, and on PostgreSQL when
// DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { TRIGGER_ID, WORKFLOW_ID } from './fixtures/i1a/due-change.mjs';
import {
  answer,
  CALENDAR,
  fastClock,
  faultyCommands,
  NOTIFY,
  nodesRan,
  pump,
  request,
  setup,
  shift,
  DRIVERS,
} from './fixtures/i1a/harness.mjs';
import { until } from './fixture.mjs';

/** Waits for an asynchronous check, as `until` does for a synchronous one. */
async function eventually(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('The expected state was not reached');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const settled = (context, runId) => until(() => ['finished', 'review'].includes(context.worker.host.receipt(runId).state));
const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');

/** The business events the host committed for one operation. */
const eventsOf = async (context, operationId) =>
  (await context.kit.businessEvents(context.tenantId)).filter((event) => event.operationId === operationId);

/** The item the run's trigger started with: the request as the host delivered it. */
async function requestItem(context, runId) {
  const run = await context.worker.host.history.get(WORKFLOW_ID, runId);
  return run.tasks.find((task) => task.nodeId === TRIGGER_ID).task.output.main[0][0].json;
}

/** Wraps the delivery queue so a test can lose the next confirmations before the host sees them. */
function lossyDelivery() {
  const state = { lose: 0, receipts: [] };
  const wrap = (adapter) => ({
    ...adapter,
    delivery: {
      claim: (input) => adapter.delivery.claim(input),
      async confirm(input) {
        state.receipts.push(input.receipt);
        // Lost on the way: the host never sees the confirmation, so it delivers again.
        if (state.lose > 0) {
          state.lose -= 1;
          throw new Error('confirmation lost');
        }
        return adapter.delivery.confirm(input);
      },
    },
  });
  return { wrap, state };
}

/** Wraps the approval port to count the requests Draflow creates at the host. */
function countedApprovals() {
  const created = [];
  const wrap = (adapter) => ({
    ...adapter,
    approvals: {
      ...adapter.approvals,
      create(request, key, signal) {
        created.push(request.operationId);
        return adapter.approvals.create(request, key, signal);
      },
      query: (...args) => adapter.approvals.query(...args),
      cancel: (...args) => adapter.approvals.cancel(...args),
    },
  });
  return { wrap, created };
}

for (const driver of DRIVERS) {
  // I-02: the subject changed by hand after the request.
  test(`${driver.name}: a manual due-date change after the request is refused as stale_subject and nothing is applied`, { skip: driver.skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, scene, tenantId } = context;
    const requested = await request(context, 21);
    const { recordVersion } = await kit.record(tenantId);
    const manual = shift(requested.before.subject, 2);
    const edited = await kit.edit({ tenantId, actor: scene.member, field: 'subject', value: manual, expectedRecordVersion: recordVersion });
    assert.equal(edited.status, 'saved');

    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'success');
    const ran = await nodesRan(worker, requested.runId);
    assert.deepEqual(ran.slice(-2), ['apply', 'notify-refused']);
    assert.ok(!ran.includes('calendar'));

    assert.equal((await kit.record(tenantId)).subject, manual, 'the manual change stands');
    assert.deepEqual(await eventsOf(context, requested.operationId), [], 'nothing committed for the operation');
    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [
      { operationId: requested.operationId, result: 'notApplied', reason: 'stale_subject' },
    ]);
    assert.equal(remote.to(CALENDAR).length, 0);
    assert.deepEqual(await kit.commands.reflections(tenantId, requested.operationId), []);
  });

  // I-02: a command whose response is lost, or that fails before the host sees it.
  for (const when of ['before', 'after']) {
    test(`${driver.name}: an apply that fails ${when} the host commits it is settled with the same command and applied once`, { skip: driver.skip }, async (t) => {
      const commands = faultyCommands();
      const context = await setup(t, { driver, adapter: commands.wrap, host: { scheduleClock: fastClock() } });
      const { kit, worker, tenantId } = context;
      const requested = await request(context, 21);
      commands.arm('apply', when);
      await answer(context, requested.requestId, 'approve');
      await pump(worker);
      await finished(context, requested.runId);
      assert.equal(worker.host.receipt(requested.runId).outcome, 'success');
      assert.deepEqual((await nodesRan(worker, requested.runId)).slice(-4), ['apply', 'notify-applied', 'calendar', 'record-calendar']);
      // A failure before the host saw it is sent again; a lost response is found by lookup.
      assert.equal(commands.seen.filter((type) => type === 'apply').length, when === 'before' ? 2 : 1);
      if (when === 'after') assert.ok(commands.lookups.includes('apply'));
      assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'applied once');
      assert.equal((await kit.record(tenantId)).subject, requested.value);
    });
  }

  // I-02 and X-04: a stop while the run waits, and a stop while the apply is in flight.
  test(`${driver.name}: a worker stopped while waiting and while applying finishes the same operation once`, { skip: driver.skip }, async (t) => {
    const commands = faultyCommands();
    const context = await setup(t, { driver, adapter: commands.wrap, host: { scheduleClock: fastClock() } });
    const { kit, tenantId } = context;
    const requested = await request(context, 21);

    // Stopped while waiting: the decision is committed and queued while no worker runs.
    await context.stop();
    await answer(context, requested.requestId, 'approve');
    commands.arm('apply', 'hold');
    const held = commands.held();
    context.start();
    const [decided] = await pump(context.worker);
    assert.equal(decided.outcome, 'resumed');

    // Stopped again once the host committed the apply but before its answer arrived.
    await held;
    await context.stop();
    context.start();
    await finished(context, requested.runId);
    assert.equal(context.worker.host.receipt(requested.runId).outcome, 'success');
    assert.deepEqual((await nodesRan(context.worker, requested.runId)).slice(-3), ['notify-applied', 'calendar', 'record-calendar']);
    assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'applied once');
    assert.equal((await kit.record(tenantId)).subject, requested.value);
  });

  // I-02, H-A04, H-A08 (C1-04): an operator's redrive recovers the run after the apply. The
  // calendar send waits for a credential the host withholds, so the run fails with nothing
  // sent; the redrive sends it once, and neither the approval nor the apply runs again.
  test(`${driver.name}: an operator redrive after the apply sends the calendar once and applies nothing again`, { skip: driver.skip }, async (t) => {
    const credential = { available: false };
    let organization;
    const created = countedApprovals();
    // Read when a worker opens: the first worker opens before the tenant exists, without it.
    const host = {
      get httpAuth() {
        return organization && {
          organization,
          grants: [{ id: 'calendar', workflowId: WORKFLOW_ID, nodeId: 'calendar', origin: new URL(CALENDAR).origin, kind: 'bearer' }],
          resolve: async () => (credential.available ? 'calendar-secret' : undefined),
        };
      },
    };
    const context = await setup(t, { driver, adapter: created.wrap, host });
    const { kit, remote, tenantId } = context;
    organization = tenantId;
    await context.stop();
    context.start();
    const workflow = structuredClone(context.workflow);
    const calendar = workflow.nodes.find((node) => node.id === 'calendar');
    Object.assign(calendar.parameters, { allowRedrive: true, authentication: 'credential' });
    calendar.credentials = { httpAuth: 'calendar' };
    context.worker.host.activate(WORKFLOW_ID, context.worker.host.publish(workflow));

    const requested = await request(context, 21);
    await answer(context, requested.requestId, 'approve');
    await pump(context.worker);
    await until(() => context.worker.host.receipt(requested.runId).outcome === 'error');
    assert.equal(remote.to(CALENDAR).length, 0, 'the calendar send never left the host');
    assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'applied before the failure');

    credential.available = true;
    const operator = { organization: tenantId, actor: 'operator', role: 'operator' };
    const detail = context.worker.host.operate(operator, { op: 'detail', id: requested.runId });
    const action = detail.guidance.actions.find((entry) => entry.op === 'redrive');
    assert.equal(action?.node, 'calendar');
    const redrive = { op: 'redrive', target: requested.runId, failure: action.failure, reason: 'incident-recovery', request: randomUUID(), version: detail.version };
    const attempt = context.worker.host.operate(operator, redrive);
    await finished(context, requested.runId);
    assert.equal(context.worker.host.receipt(requested.runId).outcome, 'success');
    assert.equal(context.worker.host.operate(operator, redrive), attempt, 'the same request answers with its attempt');

    assert.deepEqual(created.created, [requested.operationId], 'one approval request');
    assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'not applied again');
    assert.equal(remote.keys(CALENDAR).length, 1, 'one calendar send');
    const reflections = await kit.commands.reflections(tenantId, requested.operationId);
    assert.deepEqual(reflections.map((entry) => entry.reference), ['cal-1']);
    assert.equal((await kit.record(tenantId)).subject, requested.value);
  });

  // I-03: a send the calendar refused, settled by the operator.
  test(`${driver.name}: a calendar send that failed waits for the operator; notApplied resends it with the same key`, { skip: driver.skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, tenantId } = context;
    remote.calendar.fail = 1;
    const requested = await request(context, 21);
    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await until(() => worker.host.receipt(requested.runId).state === 'review');
    assert.deepEqual(await kit.commands.reflections(tenantId, requested.operationId), [], 'nothing recorded yet');

    const pending = worker.host.effects(requested.runId).find((effect) => effect.state === 'unknown');
    assert.ok(worker.host.reconcile(requested.runId, pending.key, 'notApplied'));
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'success');

    assert.equal(remote.to(CALENDAR).length, 2);
    assert.equal(remote.keys(CALENDAR).length, 1, 'resent with the same key');
    assert.equal(remote.to(NOTIFY).length, 1, 'notified once');
    assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'not applied again');
    const reflections = await kit.commands.reflections(tenantId, requested.operationId);
    assert.deepEqual(reflections.map((entry) => entry.reference), ['cal-1']);
  });

  // I-03: a calendar send whose answer was lost.
  test(`${driver.name}: an uncertain calendar send goes to review; retryKeyed resends it with the same key, and one entry is recorded`, { skip: driver.skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, tenantId } = context;
    remote.calendar.lose = 1;
    const requested = await request(context, 21);
    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await until(() => worker.host.receipt(requested.runId).state === 'review');

    const pending = worker.host.effects(requested.runId).find((effect) => effect.state === 'unknown');
    assert.ok(worker.host.reconcile(requested.runId, pending.key, 'retryKeyed'));
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'success');

    assert.equal(remote.keys(CALENDAR).length, 1, 'one key, so the calendar keeps one entry');
    assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'the due date was not committed again');
    const reflections = await kit.commands.reflections(tenantId, requested.operationId);
    assert.deepEqual(reflections.map((entry) => [entry.status, entry.reference]), [['reflected', 'cal-1']]);
  });

  // I-03 and X-07: another run of the operation recovers after the record command failed.
  test(`${driver.name}: after the calendar entry was made and its record failed, another run recovers with one calendar key`, { skip: driver.skip }, async (t) => {
    const commands = faultyCommands();
    const context = await setup(t, { driver, adapter: commands.wrap, host: { scheduleClock: fastClock() } });
    const { kit, worker, remote, tenantId } = context;
    commands.down('record');
    const requested = await request(context, 21);
    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await until(() => remote.keys(CALENDAR).length === 1 && commands.seen.includes('record'));

    // The operator gives up on the run while the host cannot take the record command.
    assert.equal(worker.host.cancel(requested.runId), true);
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'canceled');
    commands.up('record');

    // Another run of the same operation, as an operator start or a late redelivery makes.
    const item = await requestItem(context, requested.runId);
    const again = worker.host.accept(WORKFLOW_ID, TRIGGER_ID, { key: 'again-' + randomUUID(), items: [{ json: item }] });
    await finished(context, again);
    assert.equal(worker.host.receipt(again).outcome, 'success');
    assert.deepEqual((await nodesRan(worker, again)).slice(-4), ['apply', 'notify-applied', 'calendar', 'record-calendar']);
    assert.equal(String(worker.host.approvalBinding(again).requestId), requested.requestId, 'the approval was not asked again');

    assert.equal(remote.to(CALENDAR).length, 1, 'the calendar was not sent again');
    assert.equal(remote.to(NOTIFY).length, 1, 'nor was the notification');
    assert.equal((await eventsOf(context, requested.operationId)).length, 1, 'applied once');
    const decisions = (await kit.decisionEvents(tenantId)).filter((event) => event.decision.operationId === requested.operationId);
    assert.deepEqual(decisions.map((event) => event.decision.result), ['approved']);
    await eventually(async () => (await kit.commands.reflections(tenantId, requested.operationId)).length > 0);
    const reflections = await kit.commands.reflections(tenantId, requested.operationId);
    assert.deepEqual(reflections.map((entry) => entry.reference), ['cal-1'], 'recorded once');
  });

  // X-05: redelivered events, a decision before the request's redelivery, and no self-trigger.
  test(`${driver.name}: redelivered and out-of-order events run the operation once, and its own commits queue nothing`, { skip: driver.skip }, async (t) => {
    const delivery = lossyDelivery();
    const context = await setup(t, { driver, adapter: delivery.wrap });
    const { kit, worker, remote, scene, tenantId } = context;
    const before = await kit.record(tenantId);
    const { operationId } = await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 21) });

    // The request starts the run, but its confirmation is lost: it stays leased.
    delivery.state.lose = 1;
    await assert.rejects(worker.deliverNext(), /confirmation lost/);
    const runId = delivery.state.receipts[0].slice('run:'.length);
    await until(() => worker.host.approvalBinding(runId)?.requestId != null);

    // The decision comes before the request comes again, and its confirmation is lost too.
    await answer(context, String(worker.host.approvalBinding(runId).requestId), 'approve');
    delivery.state.lose = 1;
    await assert.rejects(worker.deliverNext(), /confirmation lost/);
    await finished(context, runId);
    assert.equal(worker.host.receipt(runId).outcome, 'success');

    // Both come again, the request first: each finds what it did the first time.
    await kit.clock.advance(60_000);
    assert.deepEqual(await pump(worker), [
      { status: 'started', runId, confirmed: true },
      { status: 'decision', outcome: 'resumed', runId, duplicate: true, confirmed: true },
    ]);
    // Applying, notifying and recording queued no delivery: the run does not trigger itself.
    assert.deepEqual(await pump(worker), []);
    assert.equal((await eventsOf(context, operationId)).length, 1, 'applied once');
    assert.equal(remote.to(CALENDAR).length, 1);
    assert.equal((await kit.commands.reflections(tenantId, operationId)).length, 1);
  });

  // H-A13: a decision that reaches Draflow before the wait it decides was saved.
  test(`${driver.name}: a decision that comes before its run waits is held, and the run takes it without asking the host again`, { skip: driver.skip }, async (t) => {
    const approvals = countedApprovals();
    const context = await setup(t, { driver, adapter: approvals.wrap });
    const { kit, worker, scene, tenantId } = context;
    const before = await kit.record(tenantId);
    const { operationId } = await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 21) });

    // Another worker claimed the request and stopped before its run saved the wait: its lease holds the request back.
    const claimed = await kit.workflowDelivery.claim({ tenantId, leaseToken: 'stopped-worker', leaseMs: 30_000 });
    assert.equal(claimed?.eventType, 'operation.requested');
    // That worker had made the host request, with Draflow's key, and the approver answers it.
    const key = createHash('sha256').update(JSON.stringify([tenantId, operationId, scene.approvalStepId, 1])).digest('hex');
    const created = await kit.approvals(tenantId).create(
      {
        tenantId,
        operationId,
        approvalStepId: scene.approvalStepId,
        occurrence: 1,
        policyId: scene.policy.id,
        policyRevision: scene.policy.revision,
        runId: 'stopped-run',
        nodeId: 'approval',
      },
      key,
      new AbortController().signal,
    );
    assert.equal(created.status, 'created');
    await answer(context, created.requestId, 'approve');

    // The decision comes first. No run waits on it, so the ledger holds it.
    assert.deepEqual(await pump(worker), [{ status: 'decision', outcome: 'held:no_wait_yet', confirmed: true }]);

    // Once the lease runs out, the request comes again and starts the run, whose wait takes the held decision.
    await kit.clock.advance(60_000);
    const [started, ...rest] = await pump(worker);
    assert.deepEqual(rest, []);
    assert.equal(started.status, 'started');
    await finished(context, started.runId);
    assert.equal(worker.host.receipt(started.runId).outcome, 'success');
    assert.equal(String(worker.host.approvalBinding(started.runId).requestId), created.requestId);
    assert.deepEqual(approvals.created, [], 'Draflow asked the host for no request');
    assert.equal((await eventsOf(context, operationId)).length, 1, 'applied once');
    assert.deepEqual(await pump(worker), []);
  });

  // X-07: a test webhook run of the reference workflow makes no host record.
  // H-A04: a test webhook run reaches no host approval record.
  test(`${driver.name}: a test webhook run of the reference workflow is refused at its approval and reaches no host record`, { skip: driver.skip }, async (t) => {
    const approvals = countedApprovals();
    const context = await setup(t, { driver, adapter: approvals.wrap });
    const { kit, worker, remote, scene, tenantId } = context;
    const before = await kit.record(tenantId);
    const { operationId } = await kit.openOperation({ tenantId, actor: scene.requester, value: shift(before.subject, 21) });

    const draft = structuredClone(context.workflow);
    const trigger = draft.nodes.find((node) => node.id === TRIGGER_ID);
    Object.assign(trigger, { type: 'draflow.webhook', parameters: { path: 'due-change-test' } });
    const { path } = worker.host.listenTest(draft, TRIGGER_ID);
    const runId = worker.host.acceptWebhook(path, worker.host.webhook(path), {
      items: [{ json: { operationId, facts: { delayDays: 21 } } }],
    });
    await finished(context, runId);
    assert.equal(worker.host.receipt(runId).outcome, 'error');
    const ran = await worker.host.history.get(worker.host.receipt(runId).workflowId, runId);
    assert.ok(!ran.tasks.some((task) => ['apply', 'close', 'notify-applied', 'calendar'].includes(task.nodeId)));

    assert.deepEqual(approvals.created, [], 'no approval request reached the host');
    assert.deepEqual(await kit.decisionEvents(tenantId), []);
    assert.deepEqual(await eventsOf(context, operationId), []);
    assert.deepEqual(remote.sent, []);
  });

  // X-10: no operator path approves a request.
  test(`${driver.name}: an operator can neither resume a waiting approval nor turn a rejection into an approval`, { skip: driver.skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, tenantId } = context;
    const requested = await request(context, 21);
    const { runId } = requested;

    assert.equal(worker.host.resolveWait(runId, '', 'event', { decision: 'approved' }), false);
    const admin = { organization: tenantId, actor: 'admin', role: 'admin' };
    const detail = worker.host.operate(admin, { op: 'detail', id: runId });
    assert.equal(detail.guidance.actions.some((action) => action.op === 'resume'), false);
    assert.throws(
      () => worker.host.operate(admin, { op: 'resume', target: runId, reason: 'incident-recovery', request: randomUUID(), version: detail.version }),
      (error) => error.status === 409,
    );
    assert.equal(worker.host.receipt(runId).state, 'waiting');
    assert.equal(await kit.receipt(tenantId, requested.requestId), undefined, 'still pending at the host');

    // Once the approver rejects, another run of the operation follows the rejection.
    await answer(context, requested.requestId, 'reject');
    await pump(worker);
    await finished(context, runId);
    const item = await requestItem(context, runId);
    const again = worker.host.accept(WORKFLOW_ID, TRIGGER_ID, { key: 'again-' + randomUUID(), items: [{ json: item }] });
    await finished(context, again);
    const ran = await nodesRan(worker, again);
    assert.ok(ran.includes('close') && !ran.includes('apply'), ran.join());
    assert.equal((await kit.record(tenantId)).subject, requested.before.subject);
    assert.deepEqual((await eventsOf(context, requested.operationId)).map((event) => event.eventType), ['operation.canceled']);
  });
}
