// U-02 (I1b plan 6, row 6): an agent's change set answered through Prood's own inbox and HTTP
// API, with Draflow's worker running the change-set reference workflow behind them. The
// approver sees each task's change before and after, and what they saw is kept as a snapshot
// the approval record points to (proposal 7.5, `immutableSnapshotRef`). The agent's request
// comes through the host's `changeSets.open`, which stands in for Prood's MCP tool; the Prood
// worker test sends one through the tool's use case. Skipped, with the reason, until the
// checkout's host holds change sets (I1b-04).
import { test, expect } from '@playwright/test';
import { nodesRan, pump } from '../../server/test/fixtures/i1a/harness.mjs';
import { CHANGE_SET_WORKFLOW_ID } from '../../server/test/fixtures/i1b/change-set.mjs';
import { finished, openProodApp, started } from './prood-app.mjs';

const open = () => openProodApp('Prood U-02', { needs: ['changeSets'] });

/** The agent asks to move the first tasks to the given statuses; the worker starts its run. */
async function requestSet(context, values) {
  const { kit, scene, tenantId } = context;
  const { agent } = await kit.changeSets.prepare(scene);
  const before = await kit.changeSets.records(tenantId);
  const changes = values.map((value, index) => ({ resourceId: before[index].resourceId, value }));
  const { operationId } = await kit.changeSets.open({ tenantId, actor: scene.requester, agent, changes });
  const runId = await started(context);
  return { agent, before, changes, operationId, runId, requestId: String(context.worker.host.approvalBinding(runId).requestId) };
}

test('a change set opened and approved in the inbox shows each change, keeps a snapshot, and is applied to every task', async ({ browser }) => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { app, kit, scene, tenantId, worker, remote, query } = context;
    const set = await requestSet(context, ['review-ready', 'in-progress']);

    const approver = await context.page(browser, scene.approver);
    await approver.goto(app.urls.inbox);
    const item = approver.locator(`li[data-approval-request-id="${set.requestId}"]`);
    await expect(item).toContainText('Agent change set (2 tasks)');
    await expect(item).toContainText(set.agent);
    await item.getByRole('button', { name: 'Review changes' }).click();
    const details = item.getByRole('region', { name: 'Change set details' });
    const snapshotRef = await details.getAttribute('data-change-set-snapshot-ref');
    expect(snapshotRef).toMatch(/^asn_/);
    await expect(details).toContainText(snapshotRef);
    const table = details.getByRole('table', { name: 'Proposed task changes' });
    for (const value of ['review-ready', 'in-progress']) await expect(table).toContainText(value);
    await details.getByRole('button', { name: 'Approve' }).click();
    await expect(item).toHaveCount(0);

    // Approved, and not applied until the worker takes the decision.
    expect(await kit.changeSets.records(tenantId)).toEqual(set.before);
    const receipt = await kit.receipt(tenantId, set.requestId);
    expect(receipt.result).toBe('approved');
    expect(receipt.immutableSnapshotRef).toBe(snapshotRef);

    await pump(worker);
    await finished(context, set.runId);
    expect((await nodesRan(worker, set.runId, CHANGE_SET_WORKFLOW_ID)).slice(-2)).toEqual(['apply', 'notify-applied']);
    const after = await kit.changeSets.records(tenantId);
    expect(after.map((resource) => resource.subject)).toEqual(set.before.map((resource, index) => set.changes[index]?.value ?? resource.subject));
    expect(remote.sent.map((entry) => entry.body)).toEqual([{ operationId: set.operationId, result: 'applied', targetCount: 2 }]);

    const requester = await context.api(scene.requester);
    const { request } = await (await requester.get(`/api/v1/change-set-requests/${encodeURIComponent(set.operationId)}${query}`)).json();
    expect(request).toMatchObject({ status: 'applied', targetCount: 2, immutableSnapshotRef: snapshotRef });
    const { snapshot } = await (await requester.get(`/api/v1/approval-snapshots/${encodeURIComponent(snapshotRef)}${query}`)).json();
    expect(snapshot.operationId).toBe(set.operationId);
    expect(snapshot.payload.changes.map((change) => change.fields.map((field) => field.after))).toEqual([['review-ready'], ['in-progress']]);
  } finally {
    await context.close?.();
  }
});

test('a change set rejected over HTTP is closed by its run, and no task changes', async () => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { kit, scene, tenantId, worker, remote, query } = context;
    const set = await requestSet(context, ['cancelled']);

    const approver = await context.api(scene.approver);
    const { items } = await (await approver.get('/api/v1/approval-requests' + query)).json();
    const waiting = items.find((entry) => entry.operationId === set.operationId);
    expect(waiting).toMatchObject({ requestId: set.requestId, operationType: 'agent.taskChangeSet', agent: set.agent, targetCount: 1 });
    expect(waiting.immutableSnapshotRef).toMatch(/^asn_/);
    expect(waiting.changes.map((change) => change.taskId)).toEqual([set.changes[0].resourceId]);

    // The person the agent acts for cannot answer it.
    const self = await context.api(scene.requester);
    const denied = await self.post(`/api/v1/approval-requests/${encodeURIComponent(set.requestId)}/answer${query}`, {
      data: { answer: 'approve', requestKey: 'u02-self' },
    });
    expect(denied.status()).toBe(403);

    const answered = await approver.post(`/api/v1/approval-requests/${encodeURIComponent(set.requestId)}/answer${query}`, {
      data: { answer: 'reject', requestKey: 'u02-reject' },
    });
    expect(answered.ok()).toBe(true);
    const answer = await answered.json();
    expect(answer.status).toBe('accepted');
    expect(answer.immutableSnapshotRef).toBe(waiting.immutableSnapshotRef);

    await pump(worker);
    await finished(context, set.runId);
    expect((await nodesRan(worker, set.runId, CHANGE_SET_WORKFLOW_ID)).slice(-2)).toEqual(['close', 'notify-closed']);
    expect(await kit.changeSets.records(tenantId)).toEqual(set.before);
    expect(remote.sent.map((entry) => entry.body)).toEqual([{ operationId: set.operationId, result: 'rejected' }]);
    const { request } = await (await approver.get(`/api/v1/change-set-requests/${encodeURIComponent(set.operationId)}${query}`)).json();
    expect(request.status).toBe('rejected');
  } finally {
    await context.close?.();
  }
});
