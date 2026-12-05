// What the I1a tests share: a host driver, the worker on its adapters with the reference
// workflow, mock receivers for the notification and calendar sends, and steps of the
// reference flow. The tests observe the host only through the conformance kit's
// `ConformanceHost`, so the same tests run against any host with a driver (I1a plan 5).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createTestHost, REFERENCE_OPERATIONS } from '@draflow/host-conformance';
import { createRuleEvaluateNode } from '@draflow/rule-node';
import { WorkflowWorker } from '../../../dist/workflow-worker.js';
import { until } from '../../fixture.mjs';
import { dueChangeWorkflow, resolveRule, testHostAdapter, TRIGGER_ID, WORKFLOW_ID } from './due-change.mjs';

export const NOTIFY = 'https://notify.test/events';
export const CALENDAR = 'https://calendar.test/entries';

/** The `YYYY-MM-DD` date a number of days after another. */
export const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

/**
 * A host the I1a tests run against: `create` returns its `ConformanceHost`, and `adapter`
 * the worker's adapters for one of its tenants. `policies` picks the approval policies of
 * the two routes from a scene. `skip` says why the host cannot run the tests yet, as the
 * conformance kit skips a case whose capability a host lacks.
 */
export const testHostDriver = {
  name: 'test host',
  skip: false,
  // A prefix keeps tenants apart when the tests share one PostgreSQL ledger.
  create: async () => createTestHost({ idPrefix: randomUUID() + ':' }),
  adapter: testHostAdapter,
  // The test host has one single-approver policy; the routes are told apart by the node that ran.
  policies: (scene) => ({ adminPolicy: scene.policy, requesterPolicy: scene.policy }),
};

/**
 * The host's adapters, with each request Prood still delivers in I1a's shape read as kit
 * 0.3.0 delivers it (I1b plan D-B3). Only for Prood until I1b-04; I1b-03-P removes it.
 */
export function i1aRequestsAsCurrent(adapter) {
  return {
    ...adapter,
    delivery: {
      ...adapter.delivery,
      claim: async (input) => {
        const delivery = await adapter.delivery.claim(input);
        if (delivery?.eventType !== 'operation.requested' || delivery.payload.operationType !== undefined) return delivery;
        const { previousSubject, requestedSubject, delayDays, ...rest } = delivery.payload;
        const payload = {
          ...rest,
          operationType: REFERENCE_OPERATIONS.dueChange,
          subject: { previousDueOn: previousSubject, requestedDueOn: requestedSubject },
          facts: { delayDays },
        };
        return { ...delivery, payload };
      },
    },
  };
}

/** What the reference flow needs of a host beyond approvals (I1a-01a). */
const CAPABILITIES = ['workflowDelivery', 'commands'];

/**
 * Prood, through its own conformance host (`tests/contracts/prood-conformance-host.ts` in
 * the checkout at `PROOD_CHECKOUT`, built). Its database is SQLite, or PostgreSQL at
 * `DATABASE_URL` when `PROOD_TEST_DB=postgres`, as in Prood's own tests. Skipped without a
 * checkout, on a Node that cannot strip TypeScript types, and until Prood's host has the
 * capabilities the reference flow needs.
 */
export async function proodDriver(checkout = process.env.PROOD_CHECKOUT) {
  const driver = {
    name: 'Prood',
    adapter: (kit, tenantId) => i1aRequestsAsCurrent(testHostAdapter(kit, tenantId)),
    policies: testHostDriver.policies,
  };
  if (!checkout) return { ...driver, skip: 'PROOD_CHECKOUT is not set' };
  const file = resolve(checkout, 'tests/contracts/prood-conformance-host.ts');
  if (!existsSync(file)) return { ...driver, skip: 'the Prood checkout has no conformance host' };
  // Prood's host is TypeScript source, which Node loads only with type stripping: on by
  // default from Node 22.18, and behind --experimental-strip-types from 22.6.
  if (!process.features.typescript)
    return { ...driver, skip: 'this Node cannot load TypeScript: use Node 22.18 or later, or set NODE_OPTIONS=--experimental-strip-types' };
  const { openProodConformanceHost } = await import(pathToFileURL(file).href);
  const create = () => openProodConformanceHost({ driver: process.env.PROOD_TEST_DB === 'postgres' ? 'postgres' : 'sqlite' });
  const probe = await create();
  const missing = CAPABILITIES.filter((capability) => !probe[capability]);
  await probe.close?.();
  return { ...driver, create, skip: missing.length > 0 && `Prood's host has no ${missing.join(' or ')} yet (I1a-01a)` };
}

/** Every host the I1a tests run against. */
export const DRIVERS = [testHostDriver, await proodDriver()];

/**
 * Receivers that keep each Idempotency-Key's answer, as keyed receivers do. The calendar
 * can be made to fail: `calendar.fail` answers that many sends with a 503 and keeps
 * nothing, and `calendar.lose` keeps the entry and then loses that many responses.
 */
export function receivers() {
  const sent = [];
  const stored = new Map();
  const calendar = { fail: 0, lose: 0 };
  let entries = 0;
  const fetch = async (url, init) => {
    const key = new Headers(init.headers).get('idempotency-key');
    const target = String(url);
    sent.push({ url: target, key, body: JSON.parse(init.body) });
    if (target === CALENDAR && calendar.fail > 0) {
      calendar.fail -= 1;
      return new Response('calendar unavailable', { status: 503 });
    }
    if (!stored.has(key)) stored.set(key, target === CALENDAR ? { eventId: 'cal-' + ++entries } : { ok: true });
    if (target === CALENDAR && calendar.lose > 0) {
      calendar.lose -= 1;
      throw new Error('calendar response lost');
    }
    return Response.json(stored.get(key));
  };
  return {
    fetch,
    sent,
    calendar,
    to: (url) => sent.filter((entry) => entry.url === url),
    /** The distinct Idempotency-Keys a receiver was sent. */
    keys: (url) => [...new Set(sent.filter((entry) => entry.url === url).map((entry) => entry.key))],
  };
}

/** A host clock whose timers fire at once, moving the clock by their delay: retries come quickly. */
export function fastClock() {
  let now = Date.now();
  return {
    now: () => now,
    arm(fn, ms) {
      const timer = setTimeout(() => {
        now += ms;
        fn();
      }, 5);
      return () => clearTimeout(timer);
    },
  };
}

/**
 * A fresh host tenant and a worker on its adapters, with the reference workflow active.
 * `adapter` may wrap the host's adapters, and `host` adds NodeHost options. `routes` and
 * `start` name the workflows requests start (I1b plan D-B2): by default, a due-date change
 * starts the reference workflow, and a request without a type starts nothing. `stop` closes
 * the worker as a process stop would, and `start` opens a new one on the same ledger; the
 * reference workflow stays active in it.
 */
export async function setup(
  t,
  {
    driver = testHostDriver,
    adapter: wrap = (adapter) => adapter,
    business,
    host = {},
    routes = { [REFERENCE_OPERATIONS.dueChange]: { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID } },
    start,
  } = {},
) {
  const kit = await driver.create();
  const scene = await kit.setup();
  const remote = receivers();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-i1a-'));
  const open = () =>
    new WorkflowWorker({
      ledgerPath: join(dir, 'host.db'),
      organization: scene.tenantId,
      adapter: wrap(driver.adapter(kit, scene.tenantId)),
      ...(routes && { routes }),
      ...(start && { start }),
      nodes: [createRuleEvaluateNode({ resolve: resolveRule })],
      ...(business && { business }),
      host: { fetch: remote.fetch, ...host },
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
    });
  const context = { kit, scene, remote, tenantId: scene.tenantId, worker: open() };
  context.stop = async () => {
    await context.worker?.close();
    context.worker = undefined;
  };
  context.start = () => {
    context.worker = open();
    return context.worker;
  };
  t.after(async () => {
    await context.worker?.close();
    await kit.close?.();
    rmSync(dir, { recursive: true, force: true });
  });
  context.workflow = dueChangeWorkflow({
    ...driver.policies(scene),
    approvalStepId: scene.approvalStepId,
    notifyUrl: NOTIFY,
    calendarUrl: CALENDAR,
  });
  context.worker.host.activate(WORKFLOW_ID, context.worker.host.publish(context.workflow));
  return context;
}

/** Takes every due delivery, returning what the worker did with each. */
export async function pump(worker) {
  const results = [];
  for (let index = 0; index < 100; index++) {
    const result = await worker.deliverNext();
    if (!result) return results;
    results.push(result);
  }
  throw new Error('The queue did not run dry');
}

/** The nodes a run executed, in order. */
export const nodesRan = async (worker, runId) =>
  (await worker.host.history.get(WORKFLOW_ID, runId)).tasks.map((task) => task.nodeId);

/** Requests a change, starts its run and waits until the host holds its approval request. */
export async function request(context, days) {
  const { kit, worker, scene, tenantId } = context;
  const before = await kit.record(tenantId);
  const value = shift(before.subject, days);
  const { operationId } = await kit.openOperation({ tenantId, actor: scene.requester, value });
  const [started, ...rest] = await pump(worker);
  assert.deepEqual(rest, []);
  assert.equal(started.status, 'started');
  assert.equal(started.confirmed, true);
  await until(() => worker.host.approvalBinding(started.runId)?.requestId != null);
  return { before, value, operationId, runId: started.runId, requestId: worker.host.approvalBinding(started.runId).requestId };
}

/** The approver's answer, as the host's answer screen would submit it. */
export async function answer(context, requestId, choice = 'approve') {
  const { kit, scene, tenantId } = context;
  const outcome = await kit.answer({ tenantId, actor: scene.approver, requestId, answer: choice, requestKey: `${choice}-${requestId}` });
  assert.equal(outcome.status, 'accepted');
}
