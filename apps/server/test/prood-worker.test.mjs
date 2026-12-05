// I1a-01c-P and I1b-03-P: `src/prood-worker.mjs`, as deployed, on Prood's own adapters. Prood's
// application exports `createDraflowHostAdapter` (I1a plan 6, row 8), and the worker process
// runs both reference workflows on it, routed by operation type: a due-date change requested
// and answered through Prood's U-01 use cases is routed by Prood's published rule, applied by
// Prood, notified, reflected to the calendar and recorded with Prood; an agent's change set
// requested through Prood's MCP use case is routed by Prood's other rule, approved, applied to
// every task and notified. Skipped, with the reason, until the built checkout at
// PROOD_CHECKOUT exports the factory. Prood's database is SQLite, or PostgreSQL at
// DATABASE_URL when PROOD_TEST_DB=postgres; Draflow's ledger is PostgreSQL at
// DRAFLOW_TEST_POSTGRES when set. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuleEvaluateNode } from '@draflow/rule-node';
import { WorkflowWorker } from '../dist/workflow-worker.js';
import { dueChangeWorkflow, TRIGGER_ID, WORKFLOW_ID } from './fixtures/i1a/due-change.mjs';
import { CHANGE_SET_TRIGGER_ID, CHANGE_SET_WORKFLOW_ID, changeSetWorkflow } from './fixtures/i1b/change-set.mjs';

const WORKER = fileURLToPath(new URL('../src/prood-worker.mjs', import.meta.url));
const checkout = process.env.PROOD_CHECKOUT;
const load = (file) => import(pathToFileURL(resolve(checkout, file)).href);
const application = checkout ? await load('packages/application/dist/index.js') : {};
const skip = !checkout
  ? 'PROOD_CHECKOUT is not set'
  : typeof application.createDraflowHostAdapter !== 'function' && 'Prood exports no createDraflowHostAdapter yet (I1a plan 6, row 8)';

/** The route rule Prood publishes (I1a plan 6, 2026-12-05). */
const PROOD_RULE = {
  id: 'due-change.long-delay-route',
  revision: 1,
  contentDigest: 'sha256:8aa31896db19581f8a8743f283375031bfe96d3476adaec7e4f30b9a735fe257',
};
/** The change-set route rule Prood publishes (I1b-04, Prood 5b9908a). */
const PROOD_CHANGE_SET_RULE = {
  id: 'agent-change.route',
  revision: 1,
  contentDigest: 'sha256:34fb4a031aa016bbfa922c20278d74f677bedc227314a11b59de68f29e84752c',
};

/** Polls an async check until it returns a value, failing with the worker's output. */
async function eventually(check, output, timeoutMs = 20_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('The worker did not reach the expected state. Its output:\n' + output());
    await delay(50);
  }
}

/** Notification and calendar receivers that keep each Idempotency-Key's answer. */
async function receivers(t) {
  const sent = [];
  const stored = new Map();
  let entries = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const key = req.headers['idempotency-key'];
      sent.push({ path: req.url, key, body: JSON.parse(body) });
      if (!stored.has(key)) stored.set(key, req.url === '/calendar' ? { eventId: 'cal-' + ++entries } : { ok: true });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(stored.get(key)));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { sent, notifyUrl: base + '/notify', calendarUrl: base + '/calendar' };
}

/** Prood's database, and the environment that points `selectDatabaseClient` at it. */
async function proodDatabase(t, dir) {
  const env = { ...process.env };
  for (const name of ['DATABASE_URL', 'PROOD_DB_DRIVER', 'PROOD_PG_SCHEMA', 'PROOD_SQLITE_PATH']) delete env[name];
  if (process.env.PROOD_TEST_DB === 'postgres') {
    const url = process.env.DATABASE_URL;
    assert.ok(url, 'DATABASE_URL is required when PROOD_TEST_DB=postgres');
    const pg = await load('packages/persistence/postgres/dist/index.js');
    const schema = 'draflow_worker_' + randomUUID().replaceAll('-', '');
    await pg.createPostgresSchema(url, schema);
    const db = pg.createPostgresDatabase({ connectionString: url, schema });
    t.after(async () => {
      await db.close();
      await pg.dropPostgresSchema(url, schema);
    });
    return { db, env: { ...env, PROOD_DB_DRIVER: 'postgres', DATABASE_URL: url, PROOD_PG_SCHEMA: schema } };
  }
  const { selectDatabaseClient } = await load('apps/server/dist/index.js');
  const path = join(dir, 'prood.sqlite');
  const db = selectDatabaseClient({ PROOD_SQLITE_PATH: path });
  t.after(() => db.close());
  return { db, env: { ...env, PROOD_DB_DRIVER: 'sqlite', PROOD_SQLITE_PATH: path } };
}

test('the Prood worker runs a due-date change and an agent\'s change set on Prood\'s adapters, each in its own workflow', { skip }, async (t) => {
  const { createDraflowHostAdapter, createSystemIdGenerator, createWorkUseCases, createWorkflowApprovalUseCases } = application;
  const dir = mkdtempSync(join(tmpdir(), 'draflow-prood-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { db, env } = await proodDatabase(t, dir);
  await db.migrate();
  const ids = createSystemIdGenerator();
  const deps = { uow: db.uow, idGenerator: ids, clock: { now: () => new Date() } };
  const work = createWorkUseCases(deps);
  const approvals = createWorkflowApprovalUseCases(deps);
  const unwrap = (result) => {
    assert.equal(result.ok, true, JSON.stringify(result));
    return result.data;
  };

  // A workspace with a task, its requester, and one approver for each route.
  const workspace = ids.next('wks');
  const [admin, requester, approver] = [ids.next('usr'), ids.next('usr'), ids.next('usr')];
  const createdAt = new Date().toISOString();
  await db.uow.run(async (repos) => {
    await repos.workspaces.create({ id: workspace, name: 'Worker test', slug: 'worker-' + workspace, createdAt });
    for (const [id, role] of [[admin, 'admin'], [requester, 'member'], [approver, 'member']]) {
      await repos.users.create({ id, email: id + '@example.test', displayName: id, createdAt });
      await repos.memberships.create({ id: ids.next('mbr'), workspaceId: workspace, userId: id, role, createdAt });
    }
  });
  const as = (userId) => ({ userId, actorType: 'user', channel: 'web' });
  const { project } = unwrap(await work.createProject(as(admin), workspace, { name: 'Release', kind: 'general', visibility: 'workspace' }));
  const { task } = unwrap(await work.createTask(as(admin), project.id, { title: 'Ship the release', dueOn: '2027-01-31' }));
  const targets = [];
  for (const title of ['Write the notes', 'Tag the build'])
    targets.push(unwrap(await work.createTask(as(admin), project.id, { title, dueOn: '2027-01-31' })).task);
  const policies = { adminPolicy: { id: 'due-change.project-admin', revision: 1 }, requesterPolicy: { id: 'due-change.task-requester', revision: 1 } };
  const setPolicies = { adminPolicy: { id: 'agent-change.workspace-admin', revision: 1 }, leadPolicy: { id: 'agent-change.project-lead', revision: 1 } };
  for (const [policy, approvers] of [
    [policies.adminPolicy, [admin]],
    [policies.requesterPolicy, [approver]],
    [setPolicies.adminPolicy, [admin]],
    [setPolicies.leadPolicy, [approver]],
  ])
    await approvals.upsertPolicy({ workspaceId: workspace, policyId: policy.id, revision: policy.revision, mode: 'single', approvalMs: 3 * 86_400_000, approvers });

  // Both reference workflows, pinned to the rules Prood publishes, active in the worker's ledger.
  const adapter = createDraflowHostAdapter(deps, workspace);
  const rule = await adapter.resolveRule({ id: PROOD_RULE.id, revision: PROOD_RULE.revision });
  assert.equal(rule?.contentDigest, PROOD_RULE.contentDigest);
  const setRule = await adapter.resolveRule({ id: PROOD_CHANGE_SET_RULE.id, revision: PROOD_CHANGE_SET_RULE.revision });
  assert.equal(setRule?.contentDigest, PROOD_CHANGE_SET_RULE.contentDigest);
  const routes = {
    'task.dueChange': { workflowId: WORKFLOW_ID, triggerNodeId: TRIGGER_ID },
    'agent.taskChangeSet': { workflowId: CHANGE_SET_WORKFLOW_ID, triggerNodeId: CHANGE_SET_TRIGGER_ID },
  };
  const remote = await receivers(t);
  const ledgerPath = join(dir, 'draflow.db');
  const shared = process.env.DRAFLOW_TEST_POSTGRES;
  const publisher = new WorkflowWorker({
    ledgerPath,
    organization: workspace,
    adapter: (({ resolveRule, ...ports }) => ports)(adapter),
    routes,
    nodes: [createRuleEvaluateNode({ resolve: adapter.resolveRule })],
    ...(shared && { shared: { connectionString: shared } }),
  });
  const workflow = dueChangeWorkflow({
    ...policies,
    approvalStepId: 'manager',
    notifyUrl: remote.notifyUrl,
    calendarUrl: remote.calendarUrl,
    rule,
  });
  publisher.host.activate(WORKFLOW_ID, publisher.host.publish(workflow));
  const sets = changeSetWorkflow({ ...setPolicies, approvalStepId: 'reviewer', notifyUrl: remote.notifyUrl, rule: setRule });
  publisher.host.activate(CHANGE_SET_WORKFLOW_ID, publisher.host.publish(sets));
  await publisher.close();

  // The worker process, as deployed.
  let output = '';
  const worker = spawn(process.execPath, [WORKER, checkout, workspace, ledgerPath], {
    env: { ...env, DRAFLOW_WORKFLOW_ROUTES: JSON.stringify(routes), ...(shared && { DRAFLOW_POSTGRES_URL: shared }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [worker.stdout, worker.stderr]) stream.on('data', (chunk) => (output += chunk));
  const exited = new Promise((done) => worker.once('exit', (code, signal) => done({ code, signal })));
  t.after(async () => {
    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill('SIGKILL');
      await exited;
    }
  });
  const log = () => output;

  // The requester asks for three more weeks: 14 days or more go to the project admin.
  const requestedDueOn = '2027-02-21';
  const { request } = unwrap(
    await approvals.requestDueChange(as(requester), task.id, { requestedDueOn, idempotencyKey: 'worker-approve' }, { workspaceId: workspace }),
  );
  assert.equal(request.status, 'pending');
  const waiting = await eventually(async () => {
    const { items } = unwrap(await approvals.listPendingApprovalRequests(as(admin), workspace));
    return items.find((item) => item.operationId === request.operationId);
  }, log);
  assert.equal(waiting.delayDays, 21);
  const other = unwrap(await approvals.listPendingApprovalRequests(as(approver), workspace)).items;
  assert.deepEqual(other.map((item) => item.operationId), [], 'the long delay is not routed to the requester policy');

  const answered = unwrap(
    await approvals.answerPendingApprovalRequest(as(admin), workspace, waiting.requestId, { answer: 'approve', requestKey: 'worker-approve' }),
  );
  assert.equal(answered.status, 'accepted');

  // Prood applies the change under the delegated actor, and the run records the calendar entry.
  const done = await eventually(async () => {
    const { items } = unwrap(await approvals.listTaskDueChangeRequests(as(requester), task.id, { workspaceId: workspace }));
    const latest = items.find((item) => item.operationId === request.operationId);
    return latest?.status === 'applied' && latest.calendar.status === 'reflected' && latest;
  }, log);
  assert.equal(done.calendar.reference, 'cal-1');
  assert.equal(unwrap(await work.getTask(as(requester), task.id)).task.dueOn, requestedDueOn);
  const to = (path) => remote.sent.filter((entry) => entry.path === path);
  assert.deepEqual(
    to('/notify').map((entry) => entry.body),
    [{ operationId: request.operationId, result: 'applied', dueOn: requestedDueOn }],
  );
  assert.equal(to('/calendar').length, 1);
  assert.equal(to('/calendar')[0].body.dueOn, requestedDueOn);

  // The requester's agent asks, over MCP, to move two tasks. Two are fewer than the rule's five,
  // so the set goes to the project lead's policy, and its approver alone sees it.
  const agent = { userId: requester, actorType: 'agent', channel: 'mcp', clientId: 'release-agent' };
  const movedTo = '2027-02-14';
  const { request: set } = unwrap(
    await approvals.requestAgentTaskChangeSet(agent, {
      workspaceId: workspace,
      agentId: 'release-agent',
      changes: targets.map((target) => ({ taskRef: target.id, dueOn: movedTo })),
      idempotencyKey: 'worker-change-set',
    }),
  );
  assert.equal(set.status, 'pending');
  const reviewing = await eventually(async () => {
    const { items } = unwrap(await approvals.listPendingApprovalRequests(as(approver), workspace));
    return items.find((item) => item.operationId === set.operationId);
  }, log);
  assert.equal(reviewing.targetCount, 2);
  const forAdmin = unwrap(await approvals.listPendingApprovalRequests(as(admin), workspace)).items;
  assert.deepEqual(forAdmin.map((item) => item.operationId), [], 'two tasks are not routed to the workspace admin');
  const denied = await approvals.answerPendingApprovalRequest(as(requester), workspace, reviewing.requestId, { answer: 'approve', requestKey: 'worker-self' });
  assert.ok(!denied.ok || denied.data.status !== 'accepted', 'the person the agent acts for cannot approve');
  const approvedSet = unwrap(
    await approvals.answerPendingApprovalRequest(as(approver), workspace, reviewing.requestId, { answer: 'approve', requestKey: 'worker-set' }),
  );
  assert.equal(approvedSet.status, 'accepted');

  const appliedSet = await eventually(async () => {
    const { request: latest } = unwrap(await approvals.getChangeSetRequest(as(requester), workspace, set.operationId));
    return latest.status === 'applied' && latest;
  }, log);
  assert.equal(appliedSet.targetCount, 2);
  for (const target of targets) assert.equal(unwrap(await work.getTask(as(requester), target.id)).task.dueOn, movedTo);
  await eventually(() => to('/notify').length === 2, log);
  assert.deepEqual(to('/notify')[1].body, { operationId: set.operationId, result: 'applied', targetCount: 2 });
  assert.equal(to('/calendar').length, 1, 'a change set is reflected nowhere outside Prood');

  // A stop request ends the process cleanly.
  worker.kill('SIGTERM');
  assert.deepEqual(await exited, { code: 0, signal: null }, log());
});
