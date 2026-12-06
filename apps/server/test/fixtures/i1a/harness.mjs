// What the I1a and I1b tests share: a host driver, the worker on its adapters with both
// reference workflows (the due-date change and the agent's change set), mock receivers for the notification and calendar sends, and steps of the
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
import { checkPublication } from '@draflow/rules/manage';
import { WorkflowWorker } from '../../../dist/workflow-worker.js';
import { until } from '../../fixture.mjs';
import { dueChangeWorkflow, resolveRule as resolveDueChangeRule, testHostAdapter, TRIGGER_ID, WORKFLOW_ID } from './due-change.mjs';
import { agentChangeRoute, CHANGE_SET_TRIGGER_ID, CHANGE_SET_WORKFLOW_ID, changeSetWorkflow } from '../i1b/change-set.mjs';

export const NOTIFY = 'https://notify.test/events';
export const CALENDAR = 'https://calendar.test/entries';

/** The rules the hosts publish in these tests, looked up exactly: both reference routes. */
export const resolveRule = (ref) =>
  resolveDueChangeRule(ref) ??
  (ref.id === agentChangeRoute.definition.id && ref.revision === agentChangeRoute.definition.revision ? agentChangeRoute : undefined);

/** The `YYYY-MM-DD` date a number of days after another. */
export const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

/**
 * A host the I1a and I1b tests run against: `create` returns its `ConformanceHost`, and
 * `adapter` the worker's adapters for one of its tenants. `policies` picks the approval
 * policies of the two due-date change routes from a scene, and `changeSetPolicies` those of
 * the two change-set routes with the step they approve at. `skip` says why the host cannot
 * run the tests yet, as the conformance kit skips a case whose capability a host lacks,
 * `skipChangeSets` why it cannot run the I1b tests, `skipRules` why it cannot run the R2
 * tests, which publish decision tables at the host, and `skipH2` why it cannot run the H2
 * tests, which send back, reassign and delegate at the host.
 */
export const testHostDriver = {
  name: 'test host',
  skip: false,
  // A prefix keeps tenants apart when the tests share one PostgreSQL ledger. With
  // checkPublication, the test host publishes rule definitions (R2-07).
  create: async () => createTestHost({ idPrefix: randomUUID() + ':', checkPublication }),
  adapter: testHostAdapter,
  // The test host has one single-approver policy; the routes are told apart by the node that ran.
  policies: (scene) => ({ adminPolicy: scene.policy, requesterPolicy: scene.policy }),
  // Likewise for change sets, at the one step the test host approves at.
  changeSetPolicies: (scene) => ({ adminPolicy: scene.policy, leadPolicy: scene.policy, approvalStepId: scene.approvalStepId }),
  skipChangeSets: false,
  skipRules: false,
  skipH2: false,
};

/** What the reference flow needs of a host beyond approvals (I1a-01a). */
const CAPABILITIES = ['workflowDelivery', 'commands'];
/** What the H2 tests need of a host beyond that (kit 0.5.0). */
const H2_CAPABILITIES = ['sendBack', 'reassignment', 'delegation'];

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
    adapter: testHostAdapter,
    policies: testHostDriver.policies,
    // Prood's policies and step for change sets (I1b plan 6).
    changeSetPolicies: () => ({
      adminPolicy: { id: 'agent-change.workspace-admin', revision: 1 },
      leadPolicy: { id: 'agent-change.project-lead', revision: 1 },
      approvalStepId: 'reviewer',
    }),
  };
  if (!checkout) {
    const skip = 'PROOD_CHECKOUT is not set';
    return { ...driver, skip, skipChangeSets: skip, skipRules: skip, skipH2: skip };
  }
  const file = resolve(checkout, 'tests/contracts/prood-conformance-host.ts');
  if (!existsSync(file)) {
    const skip = 'the Prood checkout has no conformance host';
    return { ...driver, skip, skipChangeSets: skip, skipRules: skip, skipH2: skip };
  }
  // Prood's host is TypeScript source, which Node loads only with type stripping: on by
  // default from Node 22.18, and behind --experimental-strip-types from 22.6.
  if (!process.features.typescript) {
    const skip = 'this Node cannot load TypeScript: use Node 22.18 or later, or set NODE_OPTIONS=--experimental-strip-types';
    return { ...driver, skip, skipChangeSets: skip, skipRules: skip, skipH2: skip };
  }
  const { openProodConformanceHost } = await import(pathToFileURL(file).href);
  const create = () => openProodConformanceHost({ driver: process.env.PROOD_TEST_DB === 'postgres' ? 'postgres' : 'sqlite' });
  const probe = await create();
  const missing = CAPABILITIES.filter((capability) => !probe[capability]);
  const changeSets = Boolean(probe.changeSets);
  const rules = Boolean(probe.rulePublication);
  const h2 = H2_CAPABILITIES.filter((capability) => !probe[capability]);
  await probe.close?.();
  const skip = missing.length > 0 && `Prood's host has no ${missing.join(' or ')} yet (I1a-01a)`;
  return {
    ...driver,
    create,
    skip,
    skipChangeSets: skip || (!changeSets && "Prood's host holds no change sets yet (I1b-04)"),
    skipRules: skip || (!rules && "Prood's host publishes no rule definitions yet (R2-P1)"),
    skipH2: skip || (h2.length > 0 && `Prood's host has no ${h2.join(', ')} yet (H2-P1)`),
  };
}

/** Every host the I1a and I1b tests run against. */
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

/**
 * Wraps the host's command port so a test can break it: `before(type)` throws before the
 * host sees the command, `after(type)` throws after the host committed it, and `hold(type)`
 * commits it and then waits until the caller gives up.
 */
export function faultyCommands() {
  const faults = [];
  const seen = [];
  const lookups = [];
  const down = new Set();
  let held;
  const wrap = (adapter) => ({
    ...adapter,
    commands: {
      async execute(command, signal) {
        seen.push(command.type);
        if (down.has(command.type)) throw new Error('host unavailable');
        const index = faults.findIndex((fault) => fault.type === command.type);
        const fault = index === -1 ? undefined : faults.splice(index, 1)[0];
        if (fault?.when === 'before') throw new Error('host unavailable');
        const outcome = await adapter.commands.execute(command, signal);
        if (fault?.when === 'after') throw new Error('response lost');
        if (fault?.when === 'hold') {
          held?.();
          await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));
        }
        return outcome;
      },
      result(ref, signal) {
        lookups.push(ref.type);
        if (down.has(ref.type)) throw new Error('host unavailable');
        return adapter.commands.result(ref, signal);
      },
    },
  });
  return {
    wrap,
    seen,
    lookups,
    arm: (type, when) => faults.push({ type, when }),
    /** Fails every send and lookup of a command type until `up`. */
    down: (type) => down.add(type),
    up: (type) => down.delete(type),
    /** Resolves once a held command has been committed by the host. */
    held: () => new Promise((resolve) => (held = resolve)),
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
 * A fresh host tenant and a worker on its adapters, with both reference workflows active
 * in one ledger. `adapter` may wrap the host's adapters, and `host` adds NodeHost options.
 * `routes` names the workflows requests start (I1b plan D-B2): by default, a due-date
 * change and a change set each start their own reference workflow. `rules(kit, scene)`
 * gives the Rule Evaluate node's resolver: by default the two reference routes, fixed in
 * the tests (R2 resolves from the definitions the host published). `stop` closes the worker as a process stop would, and
 * `start` opens a new one on the same ledger; the workflows stay active in it.
 */
export async function setup(
  t,
  {
    driver = testHostDriver,
    adapter: wrap = (adapter) => adapter,
    business,
    host = {},
    rules = () => resolveRule,
    routes = {
      [REFERENCE_OPERATIONS.dueChange]: { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID },
      [REFERENCE_OPERATIONS.changeSet]: { workflowId: CHANGE_SET_WORKFLOW_ID, triggerNodeId: CHANGE_SET_TRIGGER_ID },
    },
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
      nodes: [createRuleEvaluateNode({ resolve: rules(kit, scene) })],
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
  context.changeSetWorkflow = changeSetWorkflow({ ...driver.changeSetPolicies(scene), notifyUrl: NOTIFY });
  context.worker.host.activate(CHANGE_SET_WORKFLOW_ID, context.worker.host.publish(context.changeSetWorkflow));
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
export const nodesRan = async (worker, runId, workflowId = WORKFLOW_ID) =>
  (await worker.host.history.get(workflowId, runId)).tasks.map((task) => task.nodeId);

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
