// What the U-01 and U-02 browser tests share: Prood's test app with Draflow's worker on its
// adapters. Prood provides the app, its data and sign-in through
// `tests/contracts/prood-u01-app.ts` in the checkout at PROOD_CHECKOUT (docs/i1a-u01.md
// section 5); the tests touch nothing else of Prood. The worker runs both reference
// workflows, routed by operation type, with Prood's policies and steps for each.
import { expect, request as http } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { testHostAdapter } from '../../server/test/fixtures/i1a/due-change.mjs';
import { pump, setup } from '../../server/test/fixtures/i1a/harness.mjs';
import { until } from '../../server/test/fixture.mjs';

const ENTRY = 'tests/contracts/prood-u01-app.ts';

/**
 * Prood's app with Draflow's worker on its adapters, or why it cannot run yet. `needs` are
 * the capabilities of Prood's host the test needs beyond I1a-01a's.
 */
export async function openProodApp(name, { needs = [] } = {}) {
  const checkout = process.env.PROOD_CHECKOUT;
  if (!checkout) return { skip: 'requires a built Prood checkout (PROOD_CHECKOUT)' };
  const file = resolve(checkout, ENTRY);
  if (!existsSync(file)) return { skip: 'the Prood checkout has no U-01 test entry (docs/i1a-u01.md section 5)' };
  const { openProodU01App } = await import(pathToFileURL(file).href);
  const app = await openProodU01App({ driver: process.env.PROOD_TEST_DB === 'postgres' ? 'postgres' : 'sqlite' });
  const missing = ['workflowDelivery', 'commands', ...needs].filter((capability) => !app.host[capability]);
  if (missing.length > 0) {
    await app.close();
    return { skip: `Prood's host has no ${missing.join(' or ')} yet` };
  }
  const cleanups = [];
  // The I1a harness, on the app's host and the scene it already set up.
  const context = await setup(
    { after: (fn) => cleanups.push(fn) },
    {
      driver: {
        name,
        create: async () => ({ ...app.host, setup: async () => app.scene, close: undefined }),
        adapter: testHostAdapter,
        policies: (scene) => ({ adminPolicy: scene.policy, requesterPolicy: scene.policy }),
        // Prood's policies and step for change sets (I1b plan 6).
        changeSetPolicies: () => ({
          adminPolicy: { id: 'agent-change.workspace-admin', revision: 1 },
          leadPolicy: { id: 'agent-change.project-lead', revision: 1 },
          approvalStepId: 'reviewer',
        }),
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
export async function started(context) {
  const [delivery, ...rest] = await pump(context.worker);
  expect(rest).toEqual([]);
  expect(delivery.status).toBe('started');
  await until(() => context.worker.host.approvalBinding(delivery.runId)?.requestId != null);
  return delivery.runId;
}

export const finished = (context, runId) => until(() => context.worker.host.receipt(runId).state === 'finished');
