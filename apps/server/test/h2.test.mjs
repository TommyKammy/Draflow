// H2-05: send-back, reassignment and delegation end to end (docs/h2-plan.md, section 6,
// H-C01 to H-C04). A send-back takes the Rejected output with `json.approval.reason`
// 'returned', which an If tells apart from a rejection; the sent-back operation is never
// applied, and the requester's new request is a new run that is approved and applied. A
// reassignment and a delegated answer happen at the host only: the run resumes once, on
// the terminal decision, also when the worker restarts and learns it by query.
//
// Like the I1a, I1b and R2 tests, these take the host as a driver and observe it only
// through the conformance kit's `ConformanceHost`. Runs on SQLite, and on PostgreSQL when
// DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REFERENCE_OPERATIONS } from '@draflow/host-conformance';
import { approvalFlow, H2_TRIGGER_ID, H2_WORKFLOW_ID } from './fixtures/h2/approval-flow.mjs';
import { DRIVERS, NOTIFY, nodesRan, pump, request, setup } from './fixtures/i1a/harness.mjs';
import { until } from './fixture.mjs';

const signal = () => new AbortController().signal;
const ran = (context, runId) => nodesRan(context.worker, runId, H2_WORKFLOW_ID);
const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');

/**
 * A worker with due-date changes routed to the H2 workflow, approved under `policy` of the
 * scene (the single-approver policy by default). `host` adds NodeHost options.
 */
async function flow(t, driver, { policy = (scene) => scene.policy, host = {} } = {}) {
  const context = await setup(t, {
    driver,
    host,
    routes: { [REFERENCE_OPERATIONS.dueChange]: { workflowId: H2_WORKFLOW_ID, triggerNodeId: H2_TRIGGER_ID } },
  });
  const { scene, worker } = context;
  const workflow = approvalFlow({ policy: policy(scene), approvalStepId: scene.approvalStepId, notifyUrl: NOTIFY });
  worker.host.activate(H2_WORKFLOW_ID, worker.host.publish(workflow));
  /** Answers a request as anyone, as the host's answer screen would submit it. */
  context.answerAs = async (requestId, actor, choice, extra = {}) =>
    context.kit.answer({ tenantId: context.tenantId, actor, requestId, answer: choice, requestKey: `${choice}-${actor}-${requestId}`, ...extra });
  return context;
}

/** The approval node's output in a run: the item on the branch it took. */
async function approvalOf(context, runId) {
  const run = await context.worker.host.history.get(H2_WORKFLOW_ID, runId);
  const tasks = run.tasks.filter((task) => task.nodeId === 'approve');
  const outputs = tasks.at(-1).task.output.main;
  const branch = outputs.findIndex((items) => items?.length > 0);
  return { branch, approval: outputs[branch][0].json.approval };
}

/** The decision events the host sent for one operation, as results. */
const decisionsOf = async (context, operationId) =>
  (await context.kit.decisionEvents(context.tenantId))
    .filter((event) => event.decision.operationId === operationId)
    .map((event) => event.decision.result);

/** Asks the host to apply the operation under a command no run sent: what its state allows now. */
const applyNow = (context, operationId) =>
  context.kit.commands.port(context.tenantId).execute({ type: 'apply', commandId: 'probe-' + operationId, operationId, input: {} }, signal());

/** Delivers the decision, waits for the run to end and returns the nodes it ran. */
async function settle(context, runId) {
  await pump(context.worker);
  await finished(context, runId);
  assert.equal(context.worker.host.receipt(runId).outcome, 'success');
  return ran(context, runId);
}

for (const driver of DRIVERS) {
  const skip = driver.skip || driver.skipH2;

  test(`${driver.name}: a send-back is told apart from a rejection, is never applied, and the requester asks again in a new run`, { skip }, async (t) => {
    const context = await flow(t, driver);
    const { kit, scene, tenantId, remote } = context;

    const returned = await request(context, 10);
    assert.deepEqual(await context.answerAs(returned.requestId, scene.approver, 'return'), { status: 'accepted', result: 'rejected', replayed: false });
    assert.deepEqual(await settle(context, returned.runId), ['request', 'approve', 'returned', 'close-returned', 'notify-returned']);
    const decided = await approvalOf(context, returned.runId);
    assert.equal(decided.branch, 1, 'a send-back takes the Rejected output');
    assert.equal(decided.approval.result, 'rejected');
    assert.equal(decided.approval.reason, 'returned');
    assert.deepEqual(await decisionsOf(context, returned.operationId), ['rejected'], 'one decision');
    assert.equal((await applyNow(context, returned.operationId)).status, 'refused', 'the sent-back operation is never applied');
    assert.equal((await kit.record(tenantId)).subject, returned.before.subject);

    // The requester asks again: a new operation, request and run, approved and applied.
    const again = await request(context, 10);
    assert.notEqual(again.operationId, returned.operationId);
    assert.notEqual(again.requestId, returned.requestId);
    assert.notEqual(again.runId, returned.runId);
    assert.deepEqual(await context.answerAs(again.requestId, scene.approver, 'approve'), { status: 'accepted', result: 'approved', replayed: false });
    assert.deepEqual((await settle(context, again.runId)).slice(-2), ['apply', 'notify-applied']);
    assert.equal((await kit.record(tenantId)).subject, again.value);

    // A plain rejection carries no reason and is closed as before.
    const rejected = await request(context, 12);
    assert.deepEqual(await context.answerAs(rejected.requestId, scene.approver, 'reject'), { status: 'accepted', result: 'rejected', replayed: false });
    assert.deepEqual((await settle(context, rejected.runId)).slice(-3), ['returned', 'close', 'notify-closed']);
    assert.ok(!('reason' in (await approvalOf(context, rejected.runId)).approval));

    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [
      { operationId: returned.operationId, result: 'returned', askAgain: true },
      { operationId: again.operationId, result: 'applied' },
      { operationId: rejected.operationId, result: 'rejected' },
    ]);
  });

  test(`${driver.name}: under ALL a reassigned assignment decides the run once, learned by query after a restart`, { skip }, async (t) => {
    const context = await flow(t, driver, { policy: (scene) => scene.allPolicy, host: { approvalQueryMs: 50 } });
    const { kit, scene, tenantId, remote } = context;
    const { admin } = await kit.reassignment.prepare(scene);
    const requested = await request(context, 10);

    assert.deepEqual(await context.answerAs(requested.requestId, scene.approver, 'approve'), { status: 'recorded', replayed: false });
    const moved = await kit.reassignment.reassign({
      tenantId,
      actor: admin,
      requestId: requested.requestId,
      from: scene.secondApprover,
      to: scene.member,
      reason: 'the approver is away',
      requestKey: 'move-' + requested.requestId,
    });
    assert.deepEqual(moved, { status: 'moved', replayed: false });
    assert.deepEqual(await decisionsOf(context, requested.operationId), [], 'a move sends no decision event');
    assert.deepEqual(await pump(context.worker), [], 'nor anything else to deliver');
    assert.equal(context.worker.host.receipt(requested.runId).state, 'waiting');

    // The new assignee decides while the worker is down; the restarted worker queries the host.
    await context.stop();
    assert.deepEqual(await context.answerAs(requested.requestId, scene.member, 'approve'), { status: 'accepted', result: 'approved', replayed: false });
    await new Promise((resolve) => setTimeout(resolve, 100));
    context.start();
    await finished(context, requested.runId);
    // The decision event arrives after the query resumed the run, and changes nothing.
    await pump(context.worker);
    assert.equal(context.worker.host.receipt(requested.runId).outcome, 'success');
    const nodes = await ran(context, requested.runId);
    assert.deepEqual(nodes.slice(-2), ['apply', 'notify-applied']);
    assert.equal(nodes.filter((id) => id === 'apply').length, 1, 'resumed once');
    assert.deepEqual(await decisionsOf(context, requested.operationId), ['approved']);
    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), [{ operationId: requested.operationId, result: 'applied' }]);
    assert.equal((await kit.record(tenantId)).subject, requested.value);

    const receipt = await kit.receipt(tenantId, requested.requestId);
    assert.deepEqual([...receipt.assignees].sort(), [scene.approver, scene.member].sort());
    assert.deepEqual(receipt.decisions, [
      { actor: scene.approver, answer: 'approve' },
      { actor: scene.member, answer: 'approve' },
    ]);
    assert.deepEqual(receipt.reassignments.map(({ from, to, actor }) => [from, to, actor]), [[scene.secondApprover, scene.member, admin]]);
  });

  test(`${driver.name}: a delegate's answer decides the run, and the receipt keeps whom it was for`, { skip }, async (t) => {
    const context = await flow(t, driver);
    const { kit, scene, tenantId } = context;
    const now = kit.clock.now();
    const delegated = await kit.delegation.delegate({
      tenantId,
      from: scene.approver,
      to: scene.member,
      startsAt: now,
      endsAt: now + scene.approvalMs,
      requestKey: 'delegate-' + tenantId,
    });
    assert.equal(delegated.status, 'delegated');
    const requested = await request(context, 10);

    const answered = await context.answerAs(requested.requestId, scene.member, 'approve', { onBehalfOf: scene.approver });
    assert.deepEqual(answered, { status: 'accepted', result: 'approved', replayed: false });
    assert.deepEqual((await settle(context, requested.runId)).slice(-2), ['apply', 'notify-applied']);
    const decided = await approvalOf(context, requested.runId);
    assert.equal(decided.branch, 0);
    assert.equal(decided.approval.result, 'approved');
    assert.deepEqual(await decisionsOf(context, requested.operationId), ['approved']);
    assert.equal((await kit.record(tenantId)).subject, requested.value);

    const receipt = await kit.receipt(tenantId, requested.requestId);
    assert.deepEqual(receipt.assignees, [scene.approver], "the assignment stays the approver's");
    assert.deepEqual(receipt.decisions, [{ actor: scene.member, answer: 'approve', onBehalfOf: scene.approver }]);
  });
}
