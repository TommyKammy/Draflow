// R2-08: decision tables end to end (docs/rules-r2-plan.md, R-07 and R-10). The host
// publishes the approval route table through `checkPublication` (kit 0.4.0
// `rulePublication`), and a workflow pinned to it routes due-date changes to four
// approvals. A failing saved test stops a publication, and a run pinned to revision 1
// goes on with revision 1 after revision 2 is published, a restart included.
//
// Like the I1a and I1b tests, these take the host as a driver and observe it only through
// the conformance kit's `ConformanceHost`. Runs on SQLite, and on PostgreSQL when
// DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REFERENCE_OPERATIONS } from '@draflow/host-conformance';
import {
  approvalRouteTable,
  approvalRouteTests,
  ROUTE_WORKFLOW_ID,
  ROUTES,
  routeWorkflow,
  TABLE_ID,
  TRIGGER_ID,
} from './fixtures/r2/approval-route.mjs';
import { answer, DRIVERS, NOTIFY, nodesRan, pump, request, setup } from './fixtures/i1a/harness.mjs';
import { until } from './fixture.mjs';

const ran = (context, runId) => nodesRan(context.worker, runId, ROUTE_WORKFLOW_ID);
const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');

/** The route node's result in a run: the table's revision, the hit and the route. */
async function decided(context, runId) {
  const route = (await context.worker.host.history.get(ROUTE_WORKFLOW_ID, runId)).tasks.find((task) => task.nodeId === 'route');
  const [matched, notMatched] = route.task.output.main;
  assert.deepEqual(notMatched ?? [], [], 'the table has a default, so nothing is unmatched');
  const { rule } = matched[0].json;
  return { revision: rule.evidence.definition.revision, hit: rule.hit, route: rule.output.approvalRoute };
}

/**
 * A worker whose Rule Evaluate node resolves from the host's published definitions, with
 * due-date changes routed to the R2 workflow. `calls` lists every revision it resolved.
 */
async function routed(t, driver) {
  const calls = [];
  const context = await setup(t, {
    driver,
    routes: { [REFERENCE_OPERATIONS.dueChange]: { workflowId: ROUTE_WORKFLOW_ID, triggerNodeId: TRIGGER_ID } },
    rules: (kit, scene) => (reference) => {
      calls.push({ ...reference });
      return kit.rulePublication.resolve({ tenantId: scene.tenantId, ...reference });
    },
  });
  const { publisher } = await context.kit.rulePublication.prepare(context.scene);
  context.calls = calls;
  context.publish = (definition, tests = approvalRouteTests()) =>
    context.kit.rulePublication.publish({ tenantId: context.tenantId, actor: publisher, definition, tests });
  /** Publishes and activates the workflow pinned to a published revision. */
  context.pin = (published) => {
    assert.equal(published.status, 'published', JSON.stringify(published));
    const workflow = routeWorkflow({
      table: { id: published.id, revision: published.revision, contentDigest: published.contentDigest },
      policy: context.scene.policy,
      approvalStepId: context.scene.approvalStepId,
      notifyUrl: NOTIFY,
    });
    context.worker.host.activate(ROUTE_WORKFLOW_ID, context.worker.host.publish(workflow));
  };
  return context;
}

/** Requests a change of `days`, approves it and waits until its run has applied it. */
async function approved(context, days) {
  const requested = await request(context, days);
  await answer(context, requested.requestId, 'approve');
  await pump(context.worker);
  await finished(context, requested.runId);
  assert.equal(context.worker.host.receipt(requested.runId).outcome, 'success');
  return requested;
}

for (const driver of DRIVERS) {
  const skip = driver.skip || driver.skipRules;

  test(`${driver.name}: a published decision table routes due-date changes to four approvals, each applied`, { skip }, async (t) => {
    const context = await routed(t, driver);
    const { kit, tenantId, remote } = context;
    const published = await context.publish(approvalRouteTable(1));
    context.pin(published);

    const expected = [
      [21, { kind: 'row', id: 'long-delay', index: 0 }, 'workspaceAdmin'],
      [7, { kind: 'row', id: 'medium-delay', index: 1 }, 'projectAdmin'],
      [2, { kind: 'row', id: 'short-delay', index: 2 }, 'projectLead'],
      [-3, { kind: 'default' }, 'taskRequester'],
    ];
    const operations = [];
    for (const [days, hit, route] of expected) {
      const requested = await approved(context, days);
      operations.push(requested.operationId);
      assert.deepEqual(await decided(context, requested.runId), { revision: 1, hit, route }, `${days} days`);
      const nodes = await ran(context, requested.runId);
      assert.ok(nodes.includes(ROUTES[route]), `${days} days ran ${ROUTES[route]}: ${nodes.join(' → ')}`);
      assert.deepEqual(nodes.filter((id) => id.startsWith('approve-')), [ROUTES[route]], 'one approval');
      assert.deepEqual(nodes.slice(-2), ['apply', 'notify-applied']);
      assert.equal((await kit.record(tenantId)).subject, requested.value, 'applied');
    }
    assert.deepEqual(remote.to(NOTIFY).map((entry) => entry.body), operations.map((operationId) => ({ operationId, result: 'applied' })));
    // Every run resolved the one pinned revision.
    assert.deepEqual(new Set(context.calls.map((call) => `${call.id}@${call.revision}`)), new Set([`${TABLE_ID}@1`]));
  });

  test(`${driver.name}: a revision that fails its saved tests is not published, and runs keep the pinned one`, { skip }, async (t) => {
    const context = await routed(t, driver);
    const { kit, tenantId } = context;
    context.pin(await context.publish(approvalRouteTable(1)));

    // Revision 2 moves a week's delay to the project lead, but the saved tests still say the
    // project admin: nothing is published.
    const refused = await context.publish(approvalRouteTable(2));
    assert.equal(refused.status, 'refused');
    assert.deepEqual(refused.reasons, ['tests_failed']);
    assert.equal(await kit.rulePublication.resolve({ tenantId, id: TABLE_ID, revision: 2 }), undefined);
    assert.deepEqual((await kit.rulePublication.revisions({ tenantId, id: TABLE_ID })).map((entry) => entry.revision), [1]);
    // Reordered rows under FIRST change what matches first, and fail too.
    const reordered = approvalRouteTable(2, { medium: 5 });
    reordered.rows.reverse();
    assert.deepEqual((await context.publish(reordered)).reasons, ['tests_failed']);

    const requested = await approved(context, 7);
    assert.deepEqual(await decided(context, requested.runId), { revision: 1, hit: { kind: 'row', id: 'medium-delay', index: 1 }, route: 'projectAdmin' });

    // With its tests updated to the new route, revision 2 is published.
    const second = await context.publish(approvalRouteTable(2), approvalRouteTests({ medium: 'projectLead' }));
    assert.equal(second.status, 'published');
    assert.notEqual(second.contentDigest, (await kit.rulePublication.resolve({ tenantId, id: TABLE_ID, revision: 1 })).contentDigest);
  });

  test(`${driver.name}: a run pinned to revision 1 goes on with it after revision 2 is published, across a restart`, { skip }, async (t) => {
    const context = await routed(t, driver);
    const { kit, tenantId } = context;
    context.pin(await context.publish(approvalRouteTable(1)));

    // A week's delay waits for the project admin under revision 1.
    const waiting = await request(context, 7);
    assert.deepEqual(await decided(context, waiting.runId), { revision: 1, hit: { kind: 'row', id: 'medium-delay', index: 1 }, route: 'projectAdmin' });

    // Revision 2 is published and the workflow now pins it; the worker restarts.
    const second = await context.publish(approvalRouteTable(2), approvalRouteTests({ medium: 'projectLead' }));
    context.pin(second);
    await context.stop();
    context.start();

    await answer(context, waiting.requestId, 'approve');
    await pump(context.worker);
    await finished(context, waiting.runId);
    assert.equal(context.worker.host.receipt(waiting.runId).outcome, 'success');
    const nodes = await ran(context, waiting.runId);
    assert.deepEqual(nodes.filter((id) => id.startsWith('approve-')), [ROUTES.projectAdmin], 'still the route of revision 1');
    assert.deepEqual(nodes.slice(-2), ['apply', 'notify-applied']);
    assert.deepEqual(await decided(context, waiting.runId), { revision: 1, hit: { kind: 'row', id: 'medium-delay', index: 1 }, route: 'projectAdmin' });
    assert.equal((await kit.record(tenantId)).subject, waiting.value);

    // A new request starts on revision 2, where a week goes to the project lead.
    const next = await approved(context, 7);
    assert.deepEqual(await decided(context, next.runId), { revision: 2, hit: { kind: 'row', id: 'short-delay', index: 2 }, route: 'projectLead' });
    assert.deepEqual(context.calls.map((call) => call.revision), [1, 2], 'revision 1 for the first run, revision 2 for the next');
    // Revision 1 is still published, unchanged.
    assert.deepEqual((await kit.rulePublication.resolve({ tenantId, id: TABLE_ID, revision: 1 })).definition, approvalRouteTable(1));
  });
}
