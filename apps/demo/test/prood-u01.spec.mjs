// U-01 (docs/i1a-u01.md): the due-date change request and answer through Prood's own screens
// and HTTP API, with Draflow's worker running the reference workflow behind them. Prood
// provides the app, its data and sign-in through `tests/contracts/prood-u01-app.ts` in the
// checkout at PROOD_CHECKOUT (section 5); the tests touch nothing else of Prood. They are
// skipped, with the reason, until that checkout has the entry and I1a-01a's capabilities.
import { test, expect, request as http } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testHostAdapter } from '../../server/test/fixtures/i1a/due-change.mjs';
import { i1aRequestsAsCurrent, nodesRan, pump, setup, shift } from '../../server/test/fixtures/i1a/harness.mjs';
import { until } from '../../server/test/fixture.mjs';

const ENTRY = 'tests/contracts/prood-u01-app.ts';
const REGION = 'Due date change request';
const SHOWN = {
  pending: 'Awaiting approval',
  approved: 'Approved, due date not yet updated',
  unreflected: 'Due date updated, calendar not yet reflected',
  reflected: 'Due date updated and reflected to the calendar',
};

/** Prood's U-01 app with Draflow's worker on its adapters, or why it cannot run yet. */
async function open() {
  const checkout = process.env.PROOD_CHECKOUT;
  if (!checkout) return { skip: 'requires a built Prood checkout (PROOD_CHECKOUT)' };
  const file = resolve(checkout, ENTRY);
  if (!existsSync(file)) return { skip: 'the Prood checkout has no U-01 test entry (docs/i1a-u01.md section 5)' };
  const { openProodU01App } = await import(pathToFileURL(file).href);
  const app = await openProodU01App({ driver: process.env.PROOD_TEST_DB === 'postgres' ? 'postgres' : 'sqlite' });
  const missing = ['workflowDelivery', 'commands'].filter((capability) => !app.host[capability]);
  if (missing.length > 0) {
    await app.close();
    return { skip: `Prood's host has no ${missing.join(' or ')} yet (I1a-01a)` };
  }
  const cleanups = [];
  // The I1a harness, on the app's host and the scene it already set up.
  const context = await setup(
    { after: (fn) => cleanups.push(fn) },
    {
      driver: {
        name: 'Prood U-01',
        create: async () => ({ ...app.host, setup: async () => app.scene, close: undefined }),
        // Prood still delivers I1a's request until I1b-04; I1b-03-P removes the shim.
        adapter: (kit, tenantId) => i1aRequestsAsCurrent(testHostAdapter(kit, tenantId)),
        policies: (scene) => ({ adminPolicy: scene.policy, requesterPolicy: scene.policy }),
        // The harness activates the change-set workflow too; U-01 never starts it.
        changeSetPolicies: (scene) => ({ adminPolicy: scene.policy, leadPolicy: scene.policy, approvalStepId: scene.approvalStepId }),
      },
    },
  );
  const query = '?workspaceId=' + encodeURIComponent(app.scene.tenantId);
  const opened = [];
  const session = async (userId) => {
    const { cookies, headers = {} } = await app.session(userId);
    return { cookies: cookies.map((cookie) => ({ ...cookie, url: app.baseUrl })), headers };
  };
  return {
    app,
    ...context,
    query,
    /** A browser page signed in as a scene user, in the en locale. */
    async page(browser, userId) {
      const { cookies, headers } = await session(userId);
      const signedIn = await browser.newContext({ locale: 'en-US', baseURL: app.baseUrl, extraHTTPHeaders: headers });
      await signedIn.addCookies(cookies);
      opened.push(signedIn);
      return signedIn.newPage();
    },
    /** An HTTP client signed in as a scene user. */
    async api(userId) {
      const { cookies, headers } = await session(userId);
      const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
      const client = await http.newContext({ baseURL: app.baseUrl, extraHTTPHeaders: { ...headers, cookie } });
      opened.push(client);
      return client;
    },
    async close() {
      // Browser contexts close; HTTP clients are disposed.
      for (const each of opened) await (each.dispose ? each.dispose() : each.close());
      for (const fn of cleanups.reverse()) await fn();
      await app.close();
    },
  };
}

/** Takes the requested operation's delivery and waits until its run holds the approval request. */
async function started(context) {
  const [delivery, ...rest] = await pump(context.worker);
  expect(rest).toEqual([]);
  expect(delivery.status).toBe('started');
  await until(() => context.worker.host.approvalBinding(delivery.runId)?.requestId != null);
  return delivery.runId;
}

const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');
const requests = (context) => `/api/v1/tasks/${encodeURIComponent(context.app.taskRef)}/due-change-requests${context.query}`;

test('a request made and approved on screen shows each D-I5 state on the task until the calendar is reflected', async ({ browser }) => {
  const context = await open();
  test.skip(Boolean(context.skip), context.skip);
  try {
    const { app, kit, scene, tenantId, worker, remote } = context;
    const before = await kit.record(tenantId);
    const value = shift(before.subject, 21);

    const requester = await context.page(browser, scene.requester);
    await requester.goto(app.urls.task);
    await requester.getByRole('button', { name: 'Request due date change' }).click();
    await requester.getByLabel('New due date').fill(value);
    await requester.getByRole('button', { name: 'Submit request' }).click();
    const panel = requester.getByRole('region', { name: REGION });
    await expect(panel).toContainText(SHOWN.pending);
    const runId = await started(context);

    const approver = await context.page(browser, scene.approver);
    await approver.goto(app.urls.inbox);
    const item = approver.getByRole('listitem').filter({ hasText: value });
    await item.getByRole('button', { name: 'Approve' }).click();
    await expect(approver.getByRole('listitem').filter({ hasText: value })).toHaveCount(0);

    // The decision is not taken yet: approved, but the due date is not updated.
    await requester.reload();
    await expect(panel).toContainText(SHOWN.approved);
    expect((await kit.record(tenantId)).subject).toBe(before.subject);

    // Applied, but the calendar refused the entry: the run waits for the operator.
    remote.calendar.fail = 1;
    await pump(worker);
    await until(() => worker.host.receipt(runId).state === 'review');
    expect((await kit.record(tenantId)).subject).toBe(value);
    await requester.reload();
    await expect(panel).toContainText(SHOWN.unreflected);

    // The operator resends it; the run records the reflection with Prood.
    const unsent = worker.host.effects(runId).find((effect) => effect.state === 'unknown');
    expect(worker.host.reconcile(runId, unsent.key, 'notApplied')).toBe(true);
    await finished(context, runId);
    await requester.reload();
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
