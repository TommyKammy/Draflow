// U-01 (docs/i1a-u01.md): the due-date change request and answer through Prood's own screens
// and HTTP API, with Draflow's worker running the reference workflow behind them. Prood
// provides the app, its data and sign-in through `tests/contracts/prood-u01-app.ts` in the
// checkout at PROOD_CHECKOUT (section 5; opened by `prood-app.mjs`); the tests touch nothing
// else of Prood. They are
// skipped, with the reason, until that checkout has the entry and I1a-01a's capabilities.
import { test, expect } from '@playwright/test';
import { NOTIFY, nodesRan, pump, shift } from '../../server/test/fixtures/i1a/harness.mjs';
import { until } from '../../server/test/fixture.mjs';
import { finished, openProodApp, started } from './prood-app.mjs';

const open = () => openProodApp('Prood U-01');
const REGION = 'Due date change request';
const SHOWN = {
  pending: 'Awaiting approval',
  approved: 'Approved, due date not yet updated',
  unreflected: 'Due date updated, calendar not yet reflected',
  reflected: 'Due date updated and reflected to the calendar',
};

const requests = (context) => `/api/v1/tasks/${encodeURIComponent(context.app.taskRef)}/due-change-requests${context.query}`;

test('a request made and approved on screen shows each D-I5 state on the task until the calendar is reflected', async ({ browser }) => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { app, kit, scene, tenantId, worker, remote } = context;
    const before = await kit.record(tenantId);
    const value = shift(before.subject, 21);

    const requester = await context.page(browser, scene.requester);
    await requester.setViewportSize({ width: 375, height: 812 });
    const expandRequests = async () => {
      // A reload can replace the entire pane. Resolve the group on each attempt.
      await expect(async () => {
        const group = requester.locator('details[data-pane-group="requests"]');
        await expect(group).toBeVisible({ timeout: 1000 });
        if (await group.getAttribute('open') === null)
          await group.locator(':scope > summary').click({ timeout: 1000 });
        await expect(group).toHaveJSProperty('open', true, { timeout: 1000 });
      }).toPass({ timeout: 5000 });
    };
    await requester.goto(app.urls.task);
    await expandRequests();
    await requester.getByRole('button', { name: 'Request due date change' }).click();
    await requester.getByLabel('New due date').fill(value);
    await requester.getByRole('button', { name: 'Submit request' }).click();
    const panel = requester.getByRole('region', { name: REGION });
    await expect(panel).toContainText(SHOWN.pending);
    const runId = await started(context);
    await requester.reload();
    await expandRequests();
    const reason = panel.getByText('Cannot answer: you are not assigned or do not have permission.', { exact: true });
    // The task pane can replace the approval section while the reload settles.
    // Locate and scroll the current reason again if the previous one detached.
    await expect(async () => {
      await reason.scrollIntoViewIfNeeded({ timeout: 1000 });
      await expect(reason).toBeInViewport({ ratio: 1, timeout: 1000 });
    }).toPass({ timeout: 5000 });

    const approver = await context.page(browser, scene.approver);
    await approver.goto(app.urls.inbox);
    const item = approver.getByRole('listitem').filter({ hasText: value });
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect(approver.getByRole('listitem').filter({ hasText: value })).toHaveCount(0);

    // The decision is not taken yet: approved, but the due date is not updated.
    await requester.reload();
    await expandRequests();
    await expect(panel).toContainText(SHOWN.approved);
    expect((await kit.record(tenantId)).subject).toBe(before.subject);

    // Applied, but the calendar refused the entry: the run waits for the operator.
    remote.calendar.fail = 1;
    await pump(worker);
    await until(() => worker.host.receipt(runId).state === 'review');
    expect((await kit.record(tenantId)).subject).toBe(value);
    await requester.reload();
    await expandRequests();
    await expect(panel).toContainText(SHOWN.unreflected);

    // The operator resends it; the run records the reflection with Prood.
    const unsent = worker.host.effects(runId).find((effect) => effect.state === 'unknown');
    expect(worker.host.reconcile(runId, unsent.key, 'notApplied')).toBe(true);
    await finished(context, runId);
    await requester.reload();
    await expandRequests();
    await expect(panel).toContainText(SHOWN.reflected);
  } finally {
    await context.close?.();
  }
});

test('a request made and rejected over HTTP is rejected, replays by its key, and leaves the due date', async () => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { kit, scene, tenantId, worker, query } = context;
    const before = await kit.record(tenantId);
    const value = shift(before.subject, 5);
    const requester = await context.api(scene.requester);
    const send = () => requester.post(requests(context), { data: { requestedDueOn: value }, headers: { 'idempotency-key': 'u01-reject' } });
    const made = await send();
    expect(made.status()).toBe(201);
    const { request: created } = await made.json();
    expect(created).toMatchObject({ status: 'pending', requestedDueOn: value, previousDueOn: before.subject });
    const again = await send();
    expect(again.status()).toBe(200);
    expect((await again.json()).request.operationId).toBe(created.operationId);
    const runId = await started(context);

    const approver = await context.api(scene.approver);
    const { items } = await (await approver.get('/api/v1/approval-requests' + query)).json();
    const waiting = items.find((entry) => entry.operationId === created.operationId);
    expect(waiting).toMatchObject({ requestedDueOn: value, currentDueOn: before.subject });
    const answered = await approver.post(`/api/v1/approval-requests/${encodeURIComponent(waiting.requestId)}/answer${query}`, {
      data: { answer: 'reject', requestKey: 'u01-reject' },
    });
    expect(answered.ok()).toBe(true);
    expect((await answered.json()).status).toBe('accepted');

    await pump(worker);
    await finished(context, runId);
    const [latest] = (await (await requester.get(requests(context))).json()).items;
    expect(latest).toMatchObject({ operationId: created.operationId, status: 'rejected' });
    expect((await kit.record(tenantId)).subject).toBe(before.subject);
  } finally {
    await context.close?.();
  }
});

test('a request withdrawn over HTTP is canceled, leaves the approver inbox, and its run closes the operation', async () => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { kit, scene, tenantId, worker, query } = context;
    const before = await kit.record(tenantId);
    const requester = await context.api(scene.requester);
    const made = await requester.post(requests(context), { data: { requestedDueOn: shift(before.subject, 30), idempotencyKey: 'u01-withdraw' } });
    expect(made.status()).toBe(201);
    const { request: created } = await made.json();
    const runId = await started(context);

    const withdrawn = await requester.post(`/api/v1/due-change-requests/${encodeURIComponent(created.operationId)}/withdraw${query}`, {
      data: { idempotencyKey: 'u01-withdraw' },
    });
    expect(withdrawn.ok()).toBe(true);
    expect((await withdrawn.json()).request.status).toBe('canceled');
    const approver = await context.api(scene.approver);
    const { items } = await (await approver.get('/api/v1/approval-requests' + query)).json();
    expect(items.map((entry) => entry.operationId)).not.toContain(created.operationId);

    await pump(worker);
    await finished(context, runId);
    expect(await nodesRan(worker, runId)).toContain('close');
    const [latest] = (await (await requester.get(requests(context))).json()).items;
    expect(latest).toMatchObject({ operationId: created.operationId, status: 'canceled' });
    expect((await kit.record(tenantId)).subject).toBe(before.subject);
  } finally {
    await context.close?.();
  }
});

// I-02: read the terminal request from Prood after Draflow handles the refused apply.
test('an approved request ends stale when a manual edit wins before apply', async () => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { kit, scene, tenantId, worker, query } = context;
    const before = await kit.record(tenantId);
    const requester = await context.api(scene.requester);
    const made = await requester.post(requests(context), {
      data: { requestedDueOn: shift(before.subject, 21), idempotencyKey: 'u01-stale' },
    });
    expect(made.status()).toBe(201);
    const { request: created } = await made.json();
    const runId = await started(context);
    const { requestId } = worker.host.approvalBinding(runId);
    const approver = await context.api(scene.approver);
    const answered = await approver.post(`/api/v1/approval-requests/${encodeURIComponent(requestId)}/answer${query}`, {
      data: { answer: 'approve', requestKey: 'u01-stale' },
    });
    expect((await answered.json()).status).toBe('accepted');

    const manual = shift(before.subject, 2);
    const edited = await kit.edit({ tenantId, actor: scene.member, field: 'subject', value: manual, expectedRecordVersion: before.recordVersion });
    expect(edited.status).toBe('saved');
    await pump(worker);
    await finished(context, runId);
    const [latest] = (await (await requester.get(requests(context))).json()).items;
    expect(latest).toMatchObject({ operationId: created.operationId, status: 'notApplied' });
    expect(context.remote.to(NOTIFY).map((entry) => entry.body)).toEqual([
      { operationId: created.operationId, result: 'notApplied', reason: 'stale_subject' },
    ]);
    expect((await kit.record(tenantId)).subject).toBe(manual);
  } finally {
    await context.close?.();
  }
});
