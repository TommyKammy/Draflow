// C1-07 (D-C1-5, the proposal's §12.3): the operator metrics read what the ledger knows of
// approval waits, overdue and answered waits, and the running totals of what it turned
// away. H-A10: a failing query and a cancel still on its way show in the metrics and in the
// run's detail. Runs on SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set: the
// values are the same on both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { approvalNode, approvalFlow, edge, node, trigger } from './operator-approval-fixture.mjs';
import { hostCommandNode } from '@draflow/host-command';
import { NodeHost } from '../dist/host.js';
import { OperatorStore } from '../dist/operator-store.js';
import { LEDGER_VERSION, SqliteLedger } from '../dist/sqlite.js';
import { until } from './fixture.mjs';

const postgres = process.env.DRAFLOW_TEST_POSTGRES;
const registry = new NodeRegistry().registerAll([...standardNodes, trigger, approvalNode, hostCommandNode]);
const QUERY_MS = 60_000;

const commandFlow = {
  schema: 'draflow/v1',
  id: 'command',
  name: 'Host command',
  settings: {},
  nodes: [
    node('a', 'event', {}, 0),
    { ...node('close', 'draflow.hostCommand', { commandType: 'close', step: 'close', operationId: '={{ $json.operationId }}', input: {} }, 200) },
    node('succeeded', 'draflow.noOp'),
    node('refused', 'draflow.noOp'),
  ],
  connections: [edge('a', 'close'), edge('close', 'succeeded'), edge('close', 'refused', 1)],
};
const waitFlow = {
  schema: 'draflow/v1',
  id: 'wait',
  name: 'Wait',
  settings: {},
  nodes: [node('a', 'event', {}, 0), node('wait', 'draflow.wait', { mode: 'event', dueAt: '={{ $json.dueAt }}' }, 200), node('done', 'draflow.noOp')],
  connections: [edge('a', 'wait'), edge('wait', 'done')],
};

/** Approval and command hosts that answer from a script; an Error entry is thrown. */
function remote() {
  const script = { query: [], cancel: [], execute: [] };
  const next = (kind, fallback) => {
    const step = script[kind].shift() ?? fallback;
    if (step instanceof Error) throw step;
    return step;
  };
  return {
    script,
    approvals: {
      create: async (request) => ({ status: 'created', requestId: 'req-' + request.operationId }),
      query: async () => next('query', { status: 'pending' }),
      cancel: async () => next('cancel', { status: 'canceled' }),
    },
    commands: {
      execute: async () => next('execute', { status: 'succeeded', data: {}, replayed: false }),
      result: async () => ({ status: 'unknown' }),
    },
  };
}

/** A host clock moved by hand: a timer fires once the clock passes it, never on its own. */
function manualClock() {
  let now = Date.now();
  const timers = new Set();
  const fire = () => {
    for (const timer of [...timers])
      if (timer.at <= now) {
        timers.delete(timer);
        timer.fn();
      }
  };
  return {
    now: () => now,
    arm(fn, ms) {
      const timer = { fn, at: now + ms };
      timers.add(timer);
      setTimeout(fire, 0);
      return () => timers.delete(timer);
    },
    advance(ms) {
      now += ms;
      setTimeout(fire, 0);
    },
  };
}

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-observations-'));
  const path = join(dir, 'host.db');
  const shared = postgres && { organization, connectionString: postgres, pollMs: 50 };
  const closing = [];
  t.after(async () => {
    for (const item of closing) await item.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ports = remote();
  const clock = manualClock();
  /**
   * A host on a clock moved by hand. `role: 'worker'` on PostgreSQL takes runs but
   * schedules nothing, as the clock does on SQLite: no wait is woken by itself.
   */
  const open = (role) => {
    const host = new NodeHost(path, {
      organization,
      registry,
      approvals: ports.approvals,
      commands: ports.commands,
      approvalQueryMs: QUERY_MS,
      scheduleClock: clock,
      ...(shared && { shared: { ...shared, ...(role && { role }) } }),
    });
    closing.push(host);
    return host;
  };
  /** The ledger alone, with no host to schedule or run anything. The caller closes it. */
  const ledger = () => new SqliteLedger(path, 1024 * 1024, 8, shared || undefined, organization);
  const admin = { organization, actor: 'admin', role: 'admin' };
  return { open, ledger, admin, organization, ports, clock, path };
}

const decisionFor = (operationId, result = 'approved') => ({
  requestId: 'req-' + operationId,
  operationId,
  approvalStepId: 'manager',
  occurrence: 1,
  result,
  decidedAt: 1_800_000_000_000,
  recordRef: 'record-' + operationId,
});

// H-A10: a query that fails and a cancel the host has not confirmed are visible to operators.
test('the metrics count approval waits, failing queries and cancels on their way, and the detail names them (H-A10)', async (t) => {
  const { open, admin, organization, ports, clock } = setup(t);
  const host = open();
  host.activate('approval', host.publish(approvalFlow));
  const metrics = () => host.operate(admin, { op: 'metrics' });
  const detail = (id) => host.operate(admin, { op: 'detail', id }).approvals;
  const empty = metrics();
  assert.equal(empty.approvalWaits, 0);
  assert.equal(empty.oldestApprovalWaitMs, 0);
  assert.equal(empty.oldestApprovalRun, null);

  const [first, second] = ['op-' + randomUUID(), 'op-' + randomUUID()];
  const firstRun = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId: first } }] });
  await until(() => host.approvalBinding(firstRun)?.createState === 'confirmed');
  clock.advance(1); // the waits begin on the host's clock: the second one a moment later
  const secondRun = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId: second } }] });
  await until(() => host.approvalBinding(secondRun)?.createState === 'confirmed');
  const waiting = metrics();
  assert.equal(waiting.approvalWaits, 2);
  assert.equal(waiting.oldestApprovalRun, firstRun, 'the run that has waited longest');
  assert.ok(waiting.oldestApprovalWaitMs >= 0);
  assert.equal(waiting.approvalQueriesFailing, 0);
  assert.deepEqual(detail(firstRun), [
    {
      operationId: first,
      approvalStepId: 'manager',
      occurrence: 1,
      requestId: 'req-' + first,
      createState: 'confirmed',
      cancelState: null,
      queryAt: Number(host.approvalBinding(firstRun).queryAt),
      queryFailures: 0,
      result: null,
    },
  ]);

  // The first query fails: that request is failing until the host answers it again.
  ports.script.query.push(new Error('host busy'));
  clock.advance(QUERY_MS);
  await until(() => Number(host.approvalBinding(firstRun).queryFailures) === 1);
  assert.equal(metrics().approvalQueriesFailing, 1);
  assert.equal(metrics().approvalQueryFailingRun, firstRun);
  assert.equal(detail(firstRun)[0].queryFailures, 1);
  clock.advance(1_000); // the backoff after the failed query; the host answers pending
  await until(() => Number(host.approvalBinding(firstRun).queryFailures) === 0);
  assert.equal(metrics().approvalQueriesFailing, 0);
  assert.equal(metrics().approvalQueryFailingRun, null);

  // A cancel the host does not confirm stays on its way, and is counted.
  ports.script.cancel.push(new Error('host busy'));
  host.cancel(secondRun);
  await until(() => host.approvalBinding(secondRun)?.cancelState === 'requested');
  assert.equal(metrics().approvalCancelsPending, 1);
  assert.equal(metrics().approvalCancelPendingRun, secondRun);
  assert.equal(detail(secondRun)[0].cancelState, 'requested');
  clock.advance(1_000);
  await until(() => host.approvalBinding(secondRun)?.cancelState === 'confirmed');
  assert.equal(metrics().approvalCancelsPending, 0);
  assert.equal(metrics().approvalCancelPendingRun, null);

  // A decision ends the wait; the detail keeps its result, never its answers.
  host.acceptApprovalDecision({ organization, eventId: 'event-1', decision: decisionFor(first) });
  await until(() => host.receipt(firstRun).state === 'finished');
  const after = metrics();
  assert.equal(after.approvalWaits, 0);
  assert.equal(detail(firstRun)[0].result, 'approved');
});

test('the totals count the duplicates and version conflicts the ledger turned away', async (t) => {
  const { open, admin, organization, ports } = setup(t);
  const host = open();
  host.activate('approval', host.publish(approvalFlow));
  host.activate('command', host.publish(commandFlow));
  const totals = () => {
    const { duplicates, versionConflicts } = host.operate(admin, { op: 'metrics' });
    return { duplicates, versionConflicts };
  };
  assert.deepEqual(totals(), {
    duplicates: { deliveries: 0, businessDeliveries: 0, approvalDecisions: 0 },
    versionConflicts: { hostCommands: 0, operator: 0 },
  });

  // A delivery with a key the ledger already has finds its run.
  const operationId = 'op-' + randomUUID();
  const event = { key: 'delivery-1', items: [{ json: { operationId } }] };
  const id = host.accept('approval', 'a', event);
  assert.equal(host.accept('approval', 'a', event), id);
  await until(() => host.approvalBinding(id)?.createState === 'confirmed');

  // A redelivered decision event, and the same decision under another event ID.
  const decision = decisionFor(operationId);
  assert.equal(host.acceptApprovalDecision({ organization, eventId: 'event-1', decision }).status, 'resumed');
  assert.equal(host.acceptApprovalDecision({ organization, eventId: 'event-1', decision }).duplicate, true);
  assert.equal(host.acceptApprovalDecision({ organization, eventId: 'event-2', decision }).status, 'duplicate');
  await until(() => host.receipt(id).state === 'finished');

  // The host refused a command because its record moved on; another refusal is no conflict.
  ports.script.execute.push({ status: 'refused', reason: 'stale_version' }, { status: 'refused', reason: 'forbidden' });
  for (const operation of ['op-' + randomUUID(), 'op-' + randomUUID()]) {
    const run = host.accept('command', 'a', { key: randomUUID(), items: [{ json: { operationId: operation } }] });
    await until(() => host.receipt(run).state === 'finished');
  }

  // An operator's decision on a detail that changed since it was read.
  const waiting = host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId: 'op-' + randomUUID() } }] });
  await until(() => host.approvalBinding(waiting)?.createState === 'confirmed');
  assert.throws(
    () => host.operate(admin, { op: 'cancel', target: waiting, request: randomUUID(), reason: 'operator-request', version: 'stale' }),
    (error) => error.status === 409,
  );

  assert.deepEqual(totals(), {
    duplicates: { deliveries: 1, businessDeliveries: 0, approvalDecisions: 2 },
    versionConflicts: { hostCommands: 1, operator: 1 },
  });
});

test('the metrics read an overdue wait and an answered wait no worker has taken up, and stats name the queue age', async (t) => {
  const { open, ledger } = setup(t);
  const host = open('worker');
  host.activate('wait', host.publish(waitFlow));
  const soon = Date.now() + 300;
  const overdue = host.accept('wait', 'a', { key: randomUUID(), items: [{ json: { dueAt: soon } }] });
  const later = host.accept('wait', 'a', { key: randomUUID(), items: [{ json: { dueAt: Date.now() + 3_600_000 } }] });
  // Due first, but canceled below: no scheduler answers it, so it is not overdue work.
  const canceled = host.accept('wait', 'a', { key: randomUUID(), items: [{ json: { dueAt: soon - 100 } }] });
  await until(() => [overdue, later, canceled].every((id) => host.receipt(id).state === 'waiting'));
  await host.close();

  // No host runs: the ledger alone, as the operator API reads it.
  const db = ledger();
  t.after(() => db.close());
  const now = () => db.shared?.now() ?? Date.now();
  // The shared ledger uses the database clock, which can lag behind the test process.
  await until(() => now() >= soon + 100);
  assert.equal(db.operators.observations().overdueWaitRun, canceled);
  db.cancelTree(canceled);
  let seen = db.operators.observations();
  assert.equal(seen.overdueWaits, 1);
  assert.equal(seen.overdueWaitRun, overdue);
  assert.ok(seen.overdueWaitMs >= 100, 'since its due time');
  assert.equal(seen.resumeLagRun, null);
  assert.equal(seen.resumeLagMs, 0);

  // The answer to the later wait queues its run; until a worker takes it, it lags.
  assert.equal(db.resolveWait(later, String(db.waitInfo(later).token), 'event', {}, now()), true);
  const afterAnswer = now();
  await until(() => now() >= afterAnswer + 50);
  seen = db.operators.observations();
  assert.equal(seen.resumeLagRun, later);
  assert.ok(seen.resumeLagMs >= 50, 'since the answer');

  // The queue age is measured from the run's acceptance, under its own name.
  const stats = db.stats();
  assert.equal(stats.queued, 2, 'the answered run and the canceled one');
  assert.ok(stats.oldestQueuedMs >= seen.resumeLagMs);
  assert.ok(stats.oldestWaitMs >= stats.oldestQueuedMs, 'the deprecated name reads the same age');
});

// ADR 0004 §5: the first binary of version 11 adds what the observations read, in place.
test('a version 10 ledger is upgraded to the current version when it is opened', async (t) => {
  const { ledger, path } = setup(t);
  const older = [
    'ALTER TABLE approval_bindings DROP COLUMN queryFailures',
    'DROP INDEX approvalCancelRequested',
    'DROP INDEX approvalQueryDue',
    'DROP TABLE ledger_counters',
    'DROP INDEX operationDelivery',
    'ALTER TABLE deliveries DROP COLUMN operationEvent',
    'ALTER TABLE deliveries DROP COLUMN fingerprint',
  ];
  const before = ledger();
  if (postgres) {
    for (const sql of [...older, 'UPDATE ledger_version SET version=10']) before.shared.prepare(sql).run();
    before.close();
  } else {
    before.close();
    const file = new DatabaseSync(path);
    file.exec(older.join(';') + '; PRAGMA user_version=10');
    file.close();
  }
  const upgraded = ledger();
  assert.equal(upgraded.operators.observations().approvalQueriesFailing, 0);
  assert.deepEqual(upgraded.operators.observations().versionConflicts, { hostCommands: 0, operator: 0 });
  if (postgres) {
    assert.equal(Number(upgraded.shared.prepare('SELECT version FROM ledger_version').get().version), LEDGER_VERSION);
    assert.ok(upgraded.shared.raw(`SELECT to_regclass('"approvalQueryDue"') AS idx`).rows[0].idx);
  }
  upgraded.close();
  if (!postgres) {
    const file = new DatabaseSync(path);
    assert.equal(file.prepare('PRAGMA user_version').get().user_version, LEDGER_VERSION);
    assert.ok(file.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='approvalQueryDue'").get());
    assert.ok(file.prepare("SELECT 1 FROM pragma_table_info('approval_bindings') WHERE name='queryFailures'").get());
    file.close();
  }
});

// Plan §6: the observations are read when the operator API asks, through indexes. On a
// ledger of 10,000 approval waits and as many finished ones, they read the waits and
// nothing of the history.
test('the observations read 10,000 approval waits through indexes', { skip: Boolean(postgres) && 'the query plans checked are SQLite’s' }, (t) => {
  const { ledger, path } = setup(t);
  ledger().close();
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const now = Date.now();
  db.exec('BEGIN');
  db.prepare("INSERT INTO publications VALUES('approval',1,'{}')").run();
  const run = db.prepare(
    "INSERT INTO runs(runId,workflowId,revision,triggerNodeId,mode,payload,state,acceptedAt) VALUES(?,'approval',1,'a','trigger','[]',?,?)",
  );
  const binding = db.prepare(
    "INSERT INTO approval_bindings(operationId,approvalStepId,occurrence,runId,idempotencyKey,policyId,policyRevision,requestId,createState,cancelState,queryAt) VALUES(?,'manager',1,?,?,'due-change',3,?,'confirmed',?,?)",
  );
  const transition = db.prepare("INSERT INTO transitions VALUES(?,'approve',?,'waiting:host:approval')");
  const wait = db.prepare("INSERT INTO continuations VALUES(?,'{}',?,'host',?,NULL)");
  for (let i = 0; i < 20_000; i++) {
    const id = 'run-' + i;
    const waiting = i < 10_000;
    run.run(id, waiting ? 'waiting' : 'finished', now - 20_000 + i);
    binding.run('op-' + i, id, 'key-' + i, 'req-' + i, waiting && i % 100 === 0 ? 'requested' : null, now + i);
    transition.run(id, now - 20_000 + i);
    if (waiting) wait.run(id, 'key-' + i, now + i);
  }
  db.exec('COMMIT');

  const plans = [];
  const store = new OperatorStore(
    (sql) => {
      plans.push(...db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map((row) => row.detail));
      return db.prepare(sql);
    },
    (fn) => fn(),
    () => now,
    false,
  );
  const started = performance.now();
  const seen = store.observations();
  const elapsed = performance.now() - started;
  assert.equal(seen.approvalWaits, 10_000);
  assert.equal(seen.oldestApprovalRun, 'run-0');
  assert.equal(seen.approvalCancelsPending, 100);
  const scanned = plans.filter((detail) => /^SCAN /.test(detail) && !/ USING (COVERING )?INDEX /.test(detail));
  // The waits are reached through the run states, the bindings and transitions by key; only
  // the few running totals are read whole.
  assert.deepEqual([...new Set(scanned)], ['SCAN ledger_counters'], plans.join('\n'));
  t.diagnostic(`observations of 10,000 approval waits: ${elapsed.toFixed(1)} ms`);
});

test('strict receipts keep their content check after restart and reject unverifiable legacy keys', async (t) => {
  const { open, admin } = setup(t);
  const doc = {
    ...waitFlow, id: 'decide', nodes: [node('a', 'draflow.manualTrigger')], connections: [],
  };
  const event = { key: 'one', items: [{ json: { order: 1 } }] };
  const changed = { ...event, items: [{ json: { order: 2 } }] };
  const host = open();
  host.activate(doc.id, host.publish(doc));
  const legacy = host.accept(doc.id, 'a', event, { keepKey: true });
  assert.equal(host.accept(doc.id, 'a', changed), legacy);
  const verified = host.accept(doc.id, 'a', { ...event, key: 'opt' }, { verifyContent: true });
  assert.throws(() => host.accept(doc.id, 'a', { ...changed, key: 'opt' }), /event_id_reused/);
  doc.settings = { determinism: 'strict' };
  host.activate(doc.id, host.publish(doc));
  assert.throws(() => host.accept(doc.id, 'a', changed), /event_content_unverified/);
  const runId = host.accept(doc.id, 'a', { ...event, key: 'two' }, { keepKey: true });
  await until(() => [legacy, verified, runId].every(id => host.receipt(id).state === 'finished'));
  await host.close();
  const next = open();
  assert.throws(() => next.accept(doc.id, 'a', { ...changed, key: 'two' }), /event_id_reused/);
  assert.equal(next.accept(doc.id, 'a', { ...event, key: 'two' }), runId);
  const metrics = next.operate(admin, { op: 'metrics' });
  assert.equal(metrics.deliveryConflicts, 3);
  assert.equal(metrics.duplicates.deliveries, 2);
});
