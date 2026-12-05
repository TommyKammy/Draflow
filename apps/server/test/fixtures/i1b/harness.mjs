// What the I1b tests add to the I1a harness: an agent's change set requested at the host and
// started in the worker, and what the host holds for it. The worker, drivers and receivers
// are the I1a harness's, so both reference workflows run side by side in one ledger.
import assert from 'node:assert/strict';
import { until } from '../../fixture.mjs';
import { pump } from '../i1a/harness.mjs';
import { CHANGE_SET_TRIGGER_ID, CHANGE_SET_WORKFLOW_ID } from './change-set.mjs';

/** The agent and the tasks it may change, made once per tenant. */
export async function prepared(context) {
  context.changeSet ??= await context.kit.changeSets.prepare(context.scene);
  return context.changeSet;
}

/**
 * The agent asks to change the first `count` tasks (each task's subject with `-changed`
 * appended); the worker starts the change-set workflow, which asks the host for approval.
 */
export async function requestChangeSet(context, count = 3) {
  const { kit, worker, scene, tenantId } = context;
  const { agent } = await prepared(context);
  const before = await kit.changeSets.records(tenantId);
  const changes = before.slice(0, count).map((resource) => ({ resourceId: resource.resourceId, value: resource.subject + '-changed' }));
  const { operationId } = await kit.changeSets.open({ tenantId, actor: scene.requester, agent, changes });
  const [started, ...rest] = await pump(worker);
  assert.deepEqual(rest, []);
  assert.equal(started.status, 'started');
  assert.equal(started.confirmed, true);
  assert.equal(worker.host.receipt(started.runId).workflowId, CHANGE_SET_WORKFLOW_ID);
  await until(() => worker.host.approvalBinding(started.runId)?.requestId != null);
  return { agent, before, changes, operationId, runId: started.runId, requestId: String(worker.host.approvalBinding(started.runId).requestId) };
}

/** The tasks as the host holds them now, with what each would be had the set applied. */
export async function tasks(context, requested) {
  const now = await context.kit.changeSets.records(context.tenantId);
  return { now, applied: requested.before.map((resource, index) => requested.changes[index]?.value ?? resource.subject) };
}

/** The business events the host committed for one operation. */
export const eventsOf = async (context, operationId) =>
  (await context.kit.businessEvents(context.tenantId)).filter((event) => event.operationId === operationId);

/** The decisions the host's outbox holds for one operation. */
export const decisionsOf = async (context, operationId) =>
  (await context.kit.decisionEvents(context.tenantId))
    .filter((event) => event.decision.operationId === operationId)
    .map((event) => event.decision.result);

/** The item a change-set run started with: the request as the host delivered it. */
export async function requestItem(context, runId) {
  const run = await context.worker.host.history.get(CHANGE_SET_WORKFLOW_ID, runId);
  return run.tasks.find((task) => task.nodeId === CHANGE_SET_TRIGGER_ID).task.output.main[0][0].json;
}
