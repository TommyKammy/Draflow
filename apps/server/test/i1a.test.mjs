// I1a-01d-T: the reference due-date change flow end to end (proposal 13.2, I-01). Each
// outcome — approved, rejected, expired, withdrawn by the requester, canceled at the host,
// and canceled from Draflow — is followed from the request to its end, and the approval
// record, the operation and the resource must agree. No branch after a decision reaches
// the success path unless the decision approved (step 7).
//
// The tests take the host as a driver and observe it only through the conformance kit's
// `ConformanceHost`. They run against the kit's test host here; I1a-01d-P adds Prood.
// Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, CALENDAR, NOTIFY, nodesRan, pump, request, setup, DRIVERS } from './fixtures/i1a/harness.mjs';
import { until } from './fixture.mjs';

const signal = () => new AbortController().signal;

/** What the host holds for one operation: its business events, decisions and the resource. */
async function trail(context, operationId) {
  const { kit, tenantId } = context;
  return {
    events: (await kit.businessEvents(tenantId)).filter((event) => event.operationId === operationId),
    decisions: (await kit.decisionEvents(tenantId))
      .filter((event) => event.decision.operationId === operationId)
      .map((event) => event.decision.result),
    record: await kit.record(tenantId),
  };
}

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

const finished = (worker, runId) => until(() => worker.host.receipt(runId).state === 'finished');

/** How each non-approved outcome comes about at the host, after the request is pending. */
const ENDINGS = [
  {
    result: 'rejected',
    title: 'the approver rejects',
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
    title: 'the requester withdraws the operation',
    // Withdrawing closes the operation and ends the request in one commit; the run's
    // close then finds the operation already closed (I1a plan 4).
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
    title: 'the requester cancels the approval task',
    async end(context, requested) {
      const { kit, scene, tenantId } = context;
      const outcome = await kit.cancelTask({ tenantId, actor: scene.requester, requestId: requested.requestId });
      assert.deepEqual(outcome, { status: 'canceled' });
    },
  },
];

for (const driver of DRIVERS) {
  test(`${driver.name}: an approved request is applied, notified and reflected, and its trail agrees`, { skip: driver.skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, tenantId } = context;
    const requested = await request(context, 21);
    await answer(context, requested.requestId, 'approve');
    await pump(worker);
    await finished(worker, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'success');

    const ran = await nodesRan(worker, requested.runId);
    assert.deepEqual(ran.slice(-4), ['apply', 'notify-applied', 'calendar', 'record-calendar']);
    assert.ok(!ran.includes('close'));

    const { events, decisions, record } = await trail(context, requested.operationId);
    assert.equal((await kit.receipt(tenantId, requested.requestId)).result, 'approved');
    assert.deepEqual(decisions, ['approved']);
    assert.equal(events.length, 1, 'applied once');
    assert.notEqual(events[0].eventType, 'operation.canceled');
    assert.equal(events[0].correlationId, requested.operationId);
    assert.equal(record.subject, requested.value);
    assert.deepEqual(await applyNow(context, requested.operationId), { status: 'refused', reason: 'already_committed' });

    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body.result), ['applied']);
    assert.equal(remote.to(CALENDAR).length, 1);
    assert.equal((await kit.commands.reflections(tenantId, requested.operationId)).length, 1);
  });

  for (const ending of ENDINGS) {
    test(`${driver.name}: ${ending.title}: the run closes the operation as ${ending.result} and never applies`, { skip: driver.skip }, async (t) => {
      const context = await setup(t, { driver });
      const { kit, worker, remote, tenantId } = context;
      const requested = await request(context, 21);
      await ending.end(context, requested);
      const [decided, ...rest] = await pump(worker);
      assert.deepEqual(rest, []);
      assert.equal(decided.status, 'decision');
      assert.equal(decided.outcome, 'resumed');
      await finished(worker, requested.runId);
      assert.equal(worker.host.receipt(requested.runId).outcome, 'success');

      const ran = await nodesRan(worker, requested.runId);
      assert.deepEqual(ran.slice(-2), ['close', 'notify-closed']);
      for (const node of ['apply', 'notify-applied', 'notify-refused', 'calendar', 'record-calendar', 'close-refused'])
        assert.ok(!ran.includes(node), `${node} did not run`);

      const { events, decisions, record } = await trail(context, requested.operationId);
      assert.equal((await kit.receipt(tenantId, requested.requestId)).result, ending.result);
      assert.deepEqual(decisions, [ending.result]);
      assert.deepEqual(
        events.map((event) => event.eventType),
        ['operation.canceled'],
        'the operation closed once',
      );
      assert.equal(record.subject, requested.before.subject, 'the resource is unchanged');
      assert.equal(record.subjectContentVersion, requested.before.subjectContentVersion);
      assert.equal((await applyNow(context, requested.operationId)).status, 'refused');

      assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [
        { operationId: requested.operationId, result: ending.result },
      ]);
      assert.equal(remote.to(CALENDAR).length, 0);
      assert.deepEqual(await kit.commands.reflections(tenantId, requested.operationId), []);
    });
  }

  test(`${driver.name}: an operator who cancels the waiting run closes the request and the operation, and no branch runs`, { skip: driver.skip }, async (t) => {
    const context = await setup(t, { driver });
    const { kit, worker, remote, tenantId } = context;
    const requested = await request(context, 21);
    assert.equal(worker.host.cancel(requested.runId), true);
    // The ledger cancels the host's request after the run cancel commits (ADR 0003 §7).
    await eventually(async () => (await kit.receipt(tenantId, requested.requestId))?.result === 'canceled');

    // The host's canceled decision still comes; nothing waits on it any more.
    const [decided, ...rest] = await pump(worker);
    assert.deepEqual(rest, []);
    assert.equal(decided.status, 'decision');
    assert.notEqual(decided.outcome, 'resumed');
    await finished(worker, requested.runId);
    assert.equal(worker.host.receipt(requested.runId).outcome, 'canceled');

    const ran = await nodesRan(worker, requested.runId);
    for (const node of ['apply', 'close', 'notify-applied', 'notify-refused', 'notify-closed', 'calendar'])
      assert.ok(!ran.includes(node), `${node} did not run`);
    const { events, decisions, record } = await trail(context, requested.operationId);
    assert.deepEqual(decisions, ['canceled']);
    assert.deepEqual(events.map((event) => event.eventType), ['operation.canceled'], 'the operation closed with the request');
    assert.equal(record.subject, requested.before.subject);
    assert.equal((await applyNow(context, requested.operationId)).status, 'refused');
    assert.deepEqual(remote.sent, []);
  });
}
