// I1b-03-T: faults, recovery and principals of the agent's change set (I1b plan B-02, B-05).
// A task changed after the request makes the whole set stale, and nothing is applied; a
// lost response, a stop and another run of the operation each apply the set once; neither
// the agent, the person it acts for, nor a Draflow operator can approve it.
//
// Like the I1a tests, these take the host as a driver and observe it only through the
// conformance kit's `ConformanceHost`. Runs on SQLite, and on PostgreSQL when
// DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CHANGE_SET_TRIGGER_ID, CHANGE_SET_WORKFLOW_ID } from './fixtures/i1b/change-set.mjs';
import { answer, fastClock, faultyCommands, NOTIFY, nodesRan, pump, setup, DRIVERS } from './fixtures/i1a/harness.mjs';
import { decisionsOf, eventsOf, requestChangeSet, requestItem, tasks } from './fixtures/i1b/harness.mjs';
import { until } from './fixture.mjs';

const ran = (context, runId) => nodesRan(context.worker, runId, CHANGE_SET_WORKFLOW_ID);
const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');

/** Checks that the set's tasks changed exactly once each, and the others not at all. */
async function appliedOnce(context, requested) {
  const { now, applied } = await tasks(context, requested);
  assert.deepEqual(now.map((resource) => resource.subject), applied);
  now.forEach((resource, index) =>
    assert.equal(
      resource.subjectContentVersion,
      requested.before[index].subjectContentVersion + (index < requested.changes.length ? 1 : 0),
      `${resource.resourceId} changed once`,
    ),
  );
}

for (const driver of DRIVERS) {
  const skip = driver.skipChangeSets;

  // B-02: one task of the set changed by hand after the request.
  test(`${driver.name}: a task of the set changed after the request makes the set stale, and no task is applied`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, scene, tenantId } = context;
    const requested = await requestChangeSet(context, 3);
    const target = requested.before[1];
    const edited = await kit.changeSets.edit({
      tenantId,
      actor: scene.member,
      resourceId: target.resourceId,
      field: 'subject',
      value: 'by-hand',
      expectedRecordVersion: target.recordVersion,
    });
    assert.equal(edited.status, 'saved');

    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'success');
    assert.deepEqual((await ran(context, requested.runId)).slice(-2), ['apply', 'notify-refused']);

    const now = await kit.changeSets.records(tenantId);
    assert.deepEqual(
      now.map((resource) => resource.subject),
      requested.before.map((resource, index) => (index === 1 ? 'by-hand' : resource.subject)),
      'only the change by hand stands',
    );
    assert.deepEqual(await eventsOf(context, requested.operationId), [], 'nothing committed for the set');
    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [
      { operationId: requested.operationId, result: 'notApplied', reason: 'stale_subject' },
    ]);
  });

  // B-02: an apply whose response is lost, or that fails before the host sees it.
  for (const when of ['before', 'after']) {
    test(`${driver.name}: a set's apply that fails ${when} the host commits it is settled with the same command and applied once`, { skip }, async (t) => {
      const commands = faultyCommands();
      const context = await setup(t, { driver, adapter: commands.wrap, host: { scheduleClock: fastClock() } });
      const { worker } = context;
      const requested = await requestChangeSet(context, 3);
      commands.arm('apply', when);
      await answer(context, requested.requestId, 'approve');
      await pump(worker);
      await finished(context, requested.runId);
      assert.equal(worker.host.receipt(requested.runId).outcome, 'success');
      assert.deepEqual((await ran(context, requested.runId)).slice(-2), ['apply', 'notify-applied']);
      assert.equal(commands.seen.filter((type) => type === 'apply').length, when === 'before' ? 2 : 1);
      if (when === 'after') assert.ok(commands.lookups.includes('apply'));
      await appliedOnce(context, requested);
    });
  }

  // B-02: a stop while the run waits, and a stop while the apply is in flight.
  test(`${driver.name}: a worker stopped while the set waits and while it is applied applies it once`, { skip }, async (t) => {
    const commands = faultyCommands();
    const context = await setup(t, { driver, adapter: commands.wrap, host: { scheduleClock: fastClock() } });
    const requested = await requestChangeSet(context, 3);

    await context.stop();
    await answer(context, requested.requestId, 'approve');
    commands.arm('apply', 'hold');
    const held = commands.held();
    context.start();
    const [decided] = await pump(context.worker);
    assert.equal(decided.outcome, 'resumed');

    await held;
    await context.stop();
    context.start();
    await finished(context, requested.runId);
    assert.equal(context.worker.host.receipt(requested.runId).outcome, 'success');
    assert.deepEqual((await ran(context, requested.runId)).slice(-1), ['notify-applied']);
    await appliedOnce(context, requested);
    assert.equal(context.remote.to(NOTIFY).length, 1);
  });

  // B-02: another run of the same set, as an operator start or a late redelivery makes.
  test(`${driver.name}: another run of an applied set finds the approval and the apply already done, and sends nothing again`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { worker, remote } = context;
    const requested = await requestChangeSet(context, 3);
    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await finished(context, requested.runId);
    const events = await eventsOf(context, requested.operationId);

    const item = await requestItem(context, requested.runId);
    const again = worker.host.accept(CHANGE_SET_WORKFLOW_ID, CHANGE_SET_TRIGGER_ID, { key: 'again-' + randomUUID(), items: [{ json: item }] });
    await finished(context, again);
    assert.equal(worker.host.receipt(again).outcome, 'success');
    assert.deepEqual((await ran(context, again)).slice(-2), ['apply', 'notify-applied']);
    assert.equal(String(worker.host.approvalBinding(again).requestId), requested.requestId, 'the approval was not asked again');

    await appliedOnce(context, requested);
    assert.deepEqual(await eventsOf(context, requested.operationId), events, 'not applied again');
    assert.deepEqual(await decisionsOf(context, requested.operationId), ['approved']);
    assert.equal(remote.to(NOTIFY).length, 1, 'notified once');
  });

  // B-05 and X-10: no one but an approver decides the set.
  test(`${driver.name}: neither the agent, the person it acts for, nor an operator can approve the set`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, scene, tenantId } = context;
    const requested = await requestChangeSet(context, 3);
    const { runId } = requested;

    for (const actor of [requested.agent, scene.requester]) {
      const outcome = await kit.answer({ tenantId, actor, requestId: requested.requestId, answer: 'approve', requestKey: 'self-' + actor });
      assert.equal(outcome.status, 'denied', actor);
    }
    assert.equal(worker.host.resolveWait(runId, '', 'event', { decision: 'approved' }), false);
    const admin = { organization: tenantId, actor: 'admin', role: 'admin' };
    const detail = worker.host.operate(admin, { op: 'detail', id: runId });
    assert.equal(detail.guidance.actions.some((action) => action.op === 'resume'), false);
    assert.throws(
      () => worker.host.operate(admin, { op: 'resume', target: runId, reason: 'incident-recovery', request: randomUUID(), version: detail.version }),
      (error) => error.status === 409,
    );
    assert.deepEqual(await pump(worker), [], 'the refused answers queued no decision');
    assert.equal(worker.host.receipt(runId).state, 'waiting');
    assert.equal(await kit.receipt(tenantId, requested.requestId), undefined, 'still pending at the host');

    // Once the approver rejects, another run of the set follows the rejection.
    await answer(context, requested.requestId, 'reject');
    await pump(worker);
    await finished(context, runId);
    const item = await requestItem(context, runId);
    const again = worker.host.accept(CHANGE_SET_WORKFLOW_ID, CHANGE_SET_TRIGGER_ID, { key: 'again-' + randomUUID(), items: [{ json: item }] });
    await finished(context, again);
    const nodes = await ran(context, again);
    assert.ok(nodes.includes('close') && !nodes.includes('apply'), nodes.join());
    assert.deepEqual(await kit.changeSets.records(tenantId), requested.before);
    assert.deepEqual((await eventsOf(context, requested.operationId)).map((event) => event.eventType), ['operation.canceled']);
  });

  // B-05: the person the agent acts for lost access between the approval and the apply.
  test(`${driver.name}: an approved set whose requester lost access is refused as forbidden, and no task is applied`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, scene, tenantId } = context;
    const requested = await requestChangeSet(context, 3);
    await answer(context, requested.requestId, 'approve');
    await kit.revoke(tenantId, scene.requester);
    await pump(worker);
    await finished(context, requested.runId);
    assert.deepEqual((await ran(context, requested.runId)).slice(-2), ['apply', 'notify-refused']);
    assert.deepEqual(await kit.changeSets.records(tenantId), requested.before);
    assert.deepEqual(await eventsOf(context, requested.operationId), []);
    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body.reason), ['forbidden']);
  });
}
