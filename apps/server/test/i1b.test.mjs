// I1b-03-T: the agent's change set end to end (I1b plan B-01, B-03). Each outcome —
// approved, rejected, expired, withdrawn, canceled at the host, and canceled from Draflow —
// is followed from the agent's request to its end, and the approval record, the operation
// and every task must agree: an approved set changes all its tasks, any other outcome none.
// The change-set workflow runs beside the due-date change in one worker and one ledger,
// and each request starts only its own workflow.
//
// Like the I1a tests, these take the host as a driver and observe it only through the
// conformance kit's `ConformanceHost`. Runs on SQLite, and on PostgreSQL when
// DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REFERENCE_OPERATIONS } from '@draflow/host-conformance';
import { CHANGE_SET_TRIGGER_ID, CHANGE_SET_WORKFLOW_ID } from './fixtures/i1b/change-set.mjs';
import { TRIGGER_ID, WORKFLOW_ID } from './fixtures/i1a/due-change.mjs';
import { answer, CALENDAR, NOTIFY, nodesRan, pump, setup, shift, DRIVERS } from './fixtures/i1a/harness.mjs';
import { decisionsOf, eventsOf, prepared, requestChangeSet, tasks } from './fixtures/i1b/harness.mjs';
import { until } from './fixture.mjs';

const signal = () => new AbortController().signal;
const ran = (context, runId) => nodesRan(context.worker, runId, CHANGE_SET_WORKFLOW_ID);
/**
 * Which branch the route node of a run took: `matched` leads to the admin's approval, `not
 * matched` to the other. A waiting approval node is not in the history yet; its route is.
 */
async function routed(worker, runId, workflowId = CHANGE_SET_WORKFLOW_ID) {
  const route = (await worker.host.history.get(workflowId, runId)).tasks.find((task) => task.nodeId === 'route');
  const [matched, notMatched] = route.task.output.main;
  assert.ok((matched?.length ?? 0) + (notMatched?.length ?? 0) === 1, 'one item on one branch');
  return matched?.length ? 'matched' : 'not matched';
}
const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');

/** Asks the host to apply the operation under a command no run sent: what its state allows now. */
const applyNow = (context, operationId) =>
  context.kit.commands.port(context.tenantId).execute({ type: 'apply', commandId: 'probe-' + operationId, operationId, input: {} }, signal());

/** Waits for an asynchronous check, as `until` does for a synchronous one. */
async function eventually(check, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('The host did not reach the expected state');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** How each non-approved outcome comes about at the host, after the set's request is pending. */
const ENDINGS = [
  {
    result: 'rejected',
    title: 'the approver rejects the set',
    end: (context, requested) => answer(context, requested.requestId, 'reject'),
  },
  {
    result: 'expired',
    title: 'the request runs past its due time',
    async end(context) {
      await context.kit.clock.advance(context.scene.approvalMs);
      await context.kit.runExpiry();
    },
  },
  {
    result: 'canceled',
    title: 'the person the agent acts for withdraws the set',
    async end(context, requested) {
      const { kit, scene, tenantId } = context;
      const outcome = await kit.cancelOperation({
        tenantId,
        actor: scene.requester,
        commandId: 'withdraw-' + requested.operationId,
        operationId: requested.operationId,
        reason: 'withdrawn',
      });
      assert.deepEqual(outcome, { status: 'canceled', replayed: false });
    },
  },
  {
    result: 'canceled',
    title: 'the person the agent acts for cancels the approval task',
    async end(context, requested) {
      const { kit, scene, tenantId } = context;
      assert.deepEqual(await kit.cancelTask({ tenantId, actor: scene.requester, requestId: requested.requestId }), { status: 'canceled' });
    },
  },
];

for (const driver of DRIVERS) {
  const skip = driver.skipChangeSets;

  test(`${driver.name}: an approved change set changes every task in it, once, and its trail agrees`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, tenantId } = context;
    const requested = await requestChangeSet(context, 3);
    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'success');

    // Three tasks are fewer than the rule's five: the project lead's route.
    const nodes = await ran(context, requested.runId);
    assert.deepEqual(nodes, [CHANGE_SET_TRIGGER_ID, 'route', 'approve-lead', 'apply', 'notify-applied']);

    const { now, applied } = await tasks(context, requested);
    assert.deepEqual(now.map((resource) => resource.subject), applied, 'the three tasks changed, the fourth did not');
    now.forEach((resource, index) =>
      assert.equal(resource.subjectContentVersion, requested.before[index].subjectContentVersion + (index < 3 ? 1 : 0), resource.resourceId),
    );
    assert.equal((await kit.receipt(tenantId, requested.requestId)).result, 'approved');
    assert.deepEqual(await decisionsOf(context, requested.operationId), ['approved']);
    const events = await eventsOf(context, requested.operationId);
    assert.ok(events.length > 0, 'the apply committed its events');
    assert.ok(events.every((event) => event.eventType !== 'operation.canceled' && event.correlationId === requested.operationId));
    assert.deepEqual(await applyNow(context, requested.operationId), { status: 'refused', reason: 'already_committed' });

    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [{ operationId: requested.operationId, result: 'applied', targetCount: 3 }]);
    assert.equal(remote.to(CALENDAR).length, 0, 'a change set is reflected nowhere outside the host');
    assert.deepEqual(await kit.commands.reflections(tenantId, requested.operationId), []);
  });

  for (const ending of ENDINGS) {
    test(`${driver.name}: ${ending.title}: the run closes the set as ${ending.result} and changes no task`, { skip }, async (t) => {
      const context = await setup(t, { driver });
      const { kit, worker, remote, tenantId } = context;
      const requested = await requestChangeSet(context, 3);
      await ending.end(context, requested);
      const [decided, ...rest] = await pump(worker);
      assert.deepEqual(rest, []);
      assert.equal(decided.status, 'decision');
      assert.equal(decided.outcome, 'resumed');
      await finished(context, requested.runId);
      assert.equal(worker.host.receipt(requested.runId).outcome, 'success');

      const nodes = await ran(context, requested.runId);
      assert.deepEqual(nodes.slice(-2), ['close', 'notify-closed']);
      for (const node of ['apply', 'notify-applied', 'notify-refused', 'close-refused']) assert.ok(!nodes.includes(node), `${node} did not run`);

      assert.equal((await kit.receipt(tenantId, requested.requestId)).result, ending.result);
      assert.deepEqual(await decisionsOf(context, requested.operationId), [ending.result]);
      assert.deepEqual((await eventsOf(context, requested.operationId)).map((event) => event.eventType), ['operation.canceled'], 'closed once');
      assert.deepEqual(await kit.changeSets.records(tenantId), requested.before, 'no task changed');
      assert.equal((await applyNow(context, requested.operationId)).status, 'refused');
      assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [{ operationId: requested.operationId, result: ending.result }]);
    });
  }

  test(`${driver.name}: an operator who cancels a waiting change-set run closes the request and the set, and no branch runs`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, tenantId } = context;
    const requested = await requestChangeSet(context, 3);
    assert.equal(worker.host.cancel(requested.runId), true);
    await eventually(async () => (await kit.receipt(tenantId, requested.requestId))?.result === 'canceled');

    const [decided, ...rest] = await pump(worker);
    assert.deepEqual(rest, []);
    assert.equal(decided.status, 'decision');
    assert.notEqual(decided.outcome, 'resumed');
    await finished(context, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'canceled');

    const nodes = await ran(context, requested.runId);
    for (const node of ['apply', 'close', 'notify-applied', 'notify-refused', 'notify-closed']) assert.ok(!nodes.includes(node), `${node} did not run`);
    assert.deepEqual(await decisionsOf(context, requested.operationId), ['canceled']);
    assert.deepEqual((await eventsOf(context, requested.operationId)).map((event) => event.eventType), ['operation.canceled']);
    assert.deepEqual(await kit.changeSets.records(tenantId), requested.before);
    assert.equal((await applyNow(context, requested.operationId)).status, 'refused');
    assert.deepEqual(remote.sent, []);
  });

  // The kit's `prepare` gives each tenant four tasks, on the test host and on Prood, so no
  // real set reaches the rule's five. The delivery is counted up on its way to the worker,
  // which checks the route the workflow takes; the rule itself is the rule node's to test.
  test(`${driver.name}: a set counted at five tasks or more goes to the workspace admin's route`, { skip }, async (t) => {
    const counted = (adapter) => ({
      ...adapter,
      delivery: {
        ...adapter.delivery,
        async claim(input) {
          const delivery = await adapter.delivery.claim(input);
          if (delivery?.payload?.operationType !== REFERENCE_OPERATIONS.changeSet) return delivery;
          return { ...delivery, payload: { ...delivery.payload, facts: { ...delivery.payload.facts, targetCount: 5 } } };
        },
      },
    });
    const context = await setup(t, { driver, adapter: counted });
    const requested = await requestChangeSet(context, 3);
    assert.equal(await routed(context.worker, requested.runId), 'matched');
    await answer(context, requested.requestId, 'approve');
    await pump(context.worker);
    await finished(context, requested.runId);
    assert.deepEqual(await ran(context, requested.runId), [CHANGE_SET_TRIGGER_ID, 'route', 'approve-admin', 'apply', 'notify-applied']);
  });

  // B-03: both businesses in one worker and one ledger.
  test(`${driver.name}: a change set and a due-date change run side by side, each in its own workflow`, { skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, scene, tenantId } = context;
    const { agent } = await prepared(context);
    const before = await kit.changeSets.records(tenantId);
    const due = await kit.record(tenantId);
    const set = await kit.changeSets.open({ tenantId, actor: scene.requester, agent, changes: [{ resourceId: before[0].resourceId, value: 'side-by-side' }] });
    const change = await kit.openOperation({ tenantId, actor: scene.requester, value: shift(due.subject, 3) });

    const started = await pump(worker);
    assert.deepEqual(started.map((result) => [result.status, result.confirmed]), [['started', true], ['started', true]]);
    const runs = started.map((result) => worker.host.receipt(result.runId).workflowId);
    assert.deepEqual(runs, [CHANGE_SET_WORKFLOW_ID, WORKFLOW_ID], 'each request started its own workflow, in queue order');
    const [setRun, dueRun] = started.map((result) => result.runId);
    await until(() => worker.host.approvalBinding(setRun)?.requestId != null && worker.host.approvalBinding(dueRun)?.requestId != null);
    // Three days' delay and one task: each below its own rule's threshold.
    assert.equal(await routed(worker, setRun), 'not matched');
    assert.equal(await routed(worker, dueRun, WORKFLOW_ID), 'not matched');

    for (const runId of [setRun, dueRun]) await answer(context, String(worker.host.approvalBinding(runId).requestId), 'approve');
    await pump(worker);
    await finished(context, setRun);
    await finished(context, dueRun);
    assert.equal((await kit.changeSets.records(tenantId))[0].subject, 'side-by-side');
    assert.equal((await kit.record(tenantId)).subject, shift(due.subject, 3));
    assert.deepEqual(
      remote.to(NOTIFY).map((entry) => [entry.body.operationId, entry.body.result]).sort(),
      [[set.operationId, 'applied'], [change.operationId, 'applied']].sort(),
    );
    assert.equal(remote.to(CALENDAR).length, 1, 'only the due-date change reflects to the calendar');
    assert.deepEqual(await pump(worker), [], 'neither run queued a delivery');
  });

  test(`${driver.name}: a worker without a route for change sets confirms one as ignored and starts nothing`, { skip }, async (t) => {
    const routes = { [REFERENCE_OPERATIONS.dueChange]: { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID } };
    const context = await setup(t, { driver, routes });
    const { kit, worker, scene, tenantId } = context;
    const { agent } = await prepared(context);
    const before = await kit.changeSets.records(tenantId);
    await kit.changeSets.open({ tenantId, actor: scene.requester, agent, changes: [{ resourceId: before[0].resourceId, value: 'x' }] });
    const [ignored, ...rest] = await pump(worker);
    assert.deepEqual(rest, []);
    assert.equal(ignored.status, 'ignored');
    assert.equal(ignored.confirmed, true);
    assert.match(ignored.reason, /agent\.taskChangeSet/);
    assert.equal(ignored.runId, undefined, 'no run started');
    assert.equal(await kit.workflowDelivery.claim({ tenantId, leaseToken: 'after', leaseMs: 1000 }), undefined, 'nothing left queued');
    assert.deepEqual(await kit.changeSets.records(tenantId), before);
  });
}
