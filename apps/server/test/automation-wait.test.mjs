import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planAutomationRun, restoreAutomationDraft } from '../../../packages/automation/dist/index.js';
import { runAutomationConformance } from '../../../packages/automation/dist/conformance.js';
import { openReminderHost, reminderWorkflow } from '../../../examples/automation-wait.mjs';
import { openReminderRuntime } from '../../../examples/automation-runtime.mjs';
import { until } from './fixture.mjs';

const minute = 60000;
const ten = Date.parse('2026-05-01T10:00:00Z');
const record = { id: 'record', label: 'Record', type: 'string', required: true };
const source = {
  catalog: {
    events: ['entered', 'reply'].map(id => ({ id, label: id, fields: [record] })),
    operations: [{ id: 'notify', label: 'Notify', arguments: [record] }],
  },
  rules: [],
  definition: {
    schema: 'draflow.automation', schemaVersion: 1, id: 'remind', revision: 1, event: 'entered',
    wait: { key: 'record', afterMs: 60 * minute, cancel: { event: 'reply', key: 'record' } },
    operation: 'notify', arguments: { record: { field: 'record' } },
  },
};
const fields = { record: 'r' };
const signal = { event: 'reply', entryId: 'one', fields };

function fixture(t, shared = false) {
  const dir = mkdtempSync(join(tmpdir(), 'draflow-reminder-'));
  const organization = randomUUID();
  let time = ten;
  const open = () => openReminderRuntime({
    directory: dir, organization, project: 'p',
    ...(shared ? { connectionString: process.env.DRAFLOW_TEST_POSTGRES } : { now: () => time }),
  });
  let runtime = open();
  t.after(async () => { await runtime.close(); rmSync(dir, { recursive: true, force: true }); });
  runtime.app.setNotifyPermission(source.definition.id, true);
  runtime.host.activate('reminder', runtime.host.publish(reminderWorkflow()));
  return {
    file: join(dir, 'business.db'), organization,
    get app() { return runtime.app; }, get host() { return runtime.host; },
    at(minutes, delta = 0) { time = ten + minutes * minute + delta; },
    async restart(minutes) { await runtime.close(); time = ten + minutes * minute; runtime = open(); },
    enter(entryId) { runtime.app.setCurrent('r', { entryId, fields }); },
    deliver(eventId, occurredAt, version = source) {
      return runtime.app.deliver(runtime.host, version, { organization, project: 'p', eventId, occurredAt, event: 'entered', parentRunId: null, fields });
    },
    state(run, wanted) { return until(() => runtime.host.receipt(run.runId).state === wanted, 15000); },
    audit() {
      return runtime.app.db.prepare('SELECT outcome FROM reminder_audit ORDER BY rowid').all().map(r => r.outcome);
    },
    sent() { return runtime.app.db.prepare('SELECT operationId FROM notifications').all().map(row => row.operationId); },
  };
}

test('the reminder host passes the portable intake conformance suite', async t => {
  const shared = !!process.env.DRAFLOW_TEST_POSTGRES;
  const f = fixture(t, shared);
  const event = {
    organization: f.organization, project: 'p', event: 'entered', eventId: 'one',
    fields, occurredAt: shared ? Date.now() : ten, parentRunId: null,
  };
  f.enter(event.eventId);
  await runAutomationConformance({
    deliver: (...args) => f.app.deliver(f.host, ...args),
    restart: () => f.restart(0),
    async counts() {
      const reservations = f.app.db.prepare('SELECT runId FROM reminders').all();
      for (const row of reservations) await f.state(row, 'waiting');
      return {
        reservations: reservations.length,
        runs: f.host.historyPage({ workflowId: 'reminder' }).items.length,
        stops: f.app.db.prepare('SELECT count(*) n FROM reminder_stops').get().n,
        stopAudits: f.audit().filter(outcome => outcome === 'cycle').length,
      };
    },
  }, source, event);
});

function conditional() {
  const v7 = structuredClone(source);
  const pin = { id: 'eligible', revision: 1, contentDigest: 'sha256:fixture' };
  v7.definition.revision = 7;
  v7.definition.condition = pin;
  v7.catalog.events[0].rules = [pin];
  v7.rules = [{
    contentDigest: pin.contentDigest, dependencies: [],
    definition: {
      schema: 'draflow.rule', schemaVersion: 1, semanticsVersion: 'strict/1', id: pin.id, revision: 1,
      inputSchema: { id: 'record', revision: 1, fields: { record: { type: 'string', required: true, nullable: false } } },
      when: { op: 'eq', field: 'record', value: 'another' },
    },
  }];
  return v7;
}

test('a lost accept response and restart attach the original run to the durable reservation', async t => {
  const shared = !!process.env.DRAFLOW_TEST_POSTGRES;
  const f = fixture(t, shared);
  const occurredAt = shared ? Date.now() : ten;
  f.enter('one');
  let original;
  const lost = {
    organization: f.organization,
    accept(...args) {
      original = f.host.accept(...args);
      throw Error('response lost');
    },
  };
  const event = {
    organization: f.organization, project: 'p', event: 'entered', eventId: 'one',
    fields, occurredAt, parentRunId: null,
  };
  await assert.rejects(f.app.deliver(lost, source, event), /response lost/);
  await f.state({ runId: original }, 'waiting');
  assert.equal(f.app.db.prepare('SELECT runId FROM reminders').get().runId, null);
  await f.restart(0);
  const replay = await f.deliver('one', occurredAt, conditional());
  assert.equal(replay.runId, original);
  assert.equal(replay.schedule.definition.revision, 1);
  assert.equal(f.app.find(replay.operationId).runId, original);
  assert.equal(f.host.historyPage({ workflowId: 'reminder' }).items.length, 1);
  assert.deepEqual(f.audit(), []);
});

test('redelivery after a failed cancellation stops the attached run across restart', async t => {
  const shared = !!process.env.DRAFLOW_TEST_POSTGRES;
  const f = fixture(t, shared);
  f.enter('one');
  const event = {
    organization: f.organization, project: 'p', event: 'entered', eventId: 'one',
    fields, occurredAt: shared ? Date.now() : ten, parentRunId: null,
  };
  const interrupted = {
    organization: f.organization,
    accept(workflow, trigger, delivery, options) {
      const id = f.host.accept(workflow, trigger, delivery, options);
      // Commit cancellation before the business DB has the run ID.
      assert.equal(f.app.cancel(f.host, delivery.key, signal).status, 'canceled');
      return id;
    },
    cancel() { throw Error('host offline'); },
  };
  await assert.rejects(f.app.deliver(interrupted, source, event), /host offline/);
  const row = f.app.db.prepare('SELECT runId,reason FROM reminders').get();
  assert.equal(row.reason, 'canceled');
  await f.state(row, 'waiting');
  await f.restart(0);
  const replay = await f.deliver('one', event.occurredAt);
  assert.equal(replay.runId, row.runId);
  await f.state(replay, 'finished');
  assert.equal(f.host.receipt(row.runId).outcome, 'canceled');
  await f.deliver('one', event.occurredAt);
  assert.equal(f.host.historyPage({ workflowId: 'reminder' }).items.length, 1);
  assert.deepEqual(f.audit(), ['canceled']);
  assert.deepEqual(f.sent(), []);
});

test('a skipped event keeps its decision and revision across restart and replacement, without blocking re-entry', async t => {
  const f = fixture(t);
  f.enter('one');
  const original = await f.deliver('one', ten, conditional());
  assert.equal(original.reason, 'condition_failed');
  await f.restart(61);
  const v8 = structuredClone(source);
  v8.definition.revision = 8;
  assert.deepEqual(await f.deliver('one', ten, v8), original);
  assert.equal(original.revision, 7);
  await assert.rejects(f.deliver('one', ten + 1, v8), /idempotency_conflict/);
  assert.equal(f.app.db.prepare('SELECT count(*) n FROM reminders').get().n, 0);
  assert.deepEqual(f.sent(), []);
  assert.deepEqual(f.audit(), ['condition_failed']);
  const audit = f.app.db.prepare('SELECT * FROM reminder_audit').get();
  assert.equal(audit.revision, 7);
  assert.equal(audit.operationId, original.operationId);
  f.enter('two');
  const next = await f.deliver('two', ten, v8);
  await f.state(next, 'finished');
  assert.deepEqual(f.sent(), [next.operationId]);
  assert.deepEqual(f.audit(), ['condition_failed', 'queued']);
});

test('a missing parent can be supplied later and a committed cycle is replayed without resolving it again', async t => {
  const f = fixture(t);
  const cause = { organization: f.organization, project: 'p', eventId: 'root', parentRunId: null };
  const parent = { runId: 'parent', trace: (await planAutomationRun(cause, source.definition, fields)).trace };
  const event = { ...cause, parentRunId: parent.runId, eventId: 'child', event: 'entered', occurredAt: ten, fields };
  assert.equal((await f.app.deliver(f.host, conditional(), event)).reason, 'invalid_input');
  assert.deepEqual(f.audit(), []);
  const cycle = await f.app.deliver(f.host, source, event, parent);
  assert.equal(cycle.reason, 'cycle');
  assert.deepEqual(cycle.plan.trace.path, ['remind', 'remind']);
  await f.restart(61);
  assert.deepEqual(await f.app.deliver(f.host, conditional(), event), cycle);
  assert.deepEqual(f.audit(), ['cycle']);
  assert.deepEqual(f.sent(), []);
});

test('a missing Rule and a failed intake audit do not consume the delivery', async t => {
  const f = fixture(t);
  assert.equal((await f.deliver('one', ten, { ...conditional(), rules: [] })).reason, 'invalid_rule');
  assert.equal(f.app.db.prepare('SELECT reason FROM reminder_rejections').get().reason, 'invalid_rule');
  assert.deepEqual(f.audit(), []);
  f.app.db.exec("CREATE TRIGGER fail BEFORE INSERT ON reminder_audit BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  await assert.rejects(f.deliver('one', ten, conditional()), /audit failed/);
  assert.deepEqual(f.audit(), []);
  f.app.db.exec('DROP TRIGGER fail');
  assert.equal((await f.deliver('one', ten, conditional())).reason, 'condition_failed');
  assert.deepEqual(f.audit(), ['condition_failed']);
});

test('two connections racing to skip or schedule observe the same committed decision', async t => {
  const f = fixture(t);
  const peer = openReminderHost(f.file, f.organization, 'p', () => ten);
  t.after(() => peer.db.close());
  const event = { organization: f.organization, project: 'p', eventId: 'one', event: 'entered', occurredAt: ten, parentRunId: null, fields };
  const [a, b] = await Promise.all([f.deliver('one', ten, conditional()), peer.deliver(f.host, source, event)]);
  assert.deepEqual(a, b);
  assert.deepEqual(await f.deliver('one', ten), a);
  if (a.runId) {
    await f.state(a, 'waiting');
    assert.deepEqual(f.audit(), []);
  } else {
    assert.equal(a.reason, 'condition_failed');
    assert.deepEqual(f.audit(), ['condition_failed']);
    assert.equal(f.app.db.prepare('SELECT count(*) n FROM reminders').get().n, 0);
  }
});

test('10:00 entry, 10:30 reply, 10:40 re-entry survive restart, delayed reply and publication replacement', async t => {
  const f = fixture(t);
  f.enter('one');
  const first = await f.deliver('one', ten);
  await f.state(first, 'waiting');
  f.at(30);
  assert.equal(f.app.cancel(f.host, first.operationId, signal).status, 'canceled');
  f.at(40);
  f.enter('two');
  const second = await f.deliver('two', ten + 40 * minute);
  await f.state(second, 'waiting');
  assert.notEqual(first.operationId, second.operationId);
  await f.restart(60);
  const newer = structuredClone(source);
  newer.definition.revision++;
  newer.definition.wait.afterMs = minute;
  const replay = await f.deliver('two', ten + 40 * minute, newer);
  assert.equal(replay.runId, second.runId);
  assert.equal(replay.schedule.definition.revision, 1);
  assert.equal(replay.schedule.dueAt, ten + 100 * minute);
  assert.equal(f.app.cancel(f.host, second.operationId, signal).reason, 'different_entry');
  f.app.cancel(f.host, first.operationId, signal);
  await f.state(second, 'waiting');
  assert.deepEqual(f.sent(), []);
  await f.restart(100);
  await f.state(second, 'finished');
  assert.deepEqual(f.sent(), [second.operationId]);
  assert.deepEqual(f.audit(), ['canceled', 'queued']);
  assert.equal(f.app.find(first.operationId).reason, 'canceled');
  assert.equal(f.app.cancel(f.host, second.operationId, { ...signal, entryId: 'two' }).reason, 'settled');
});

test('late delivery uses occurrence time and sees a newer entry even without the cancellation message', async t => {
  const f = fixture(t, !!process.env.DRAFLOW_TEST_POSTGRES);
  f.enter('two');
  const old = await f.deliver('one', (process.env.DRAFLOW_TEST_POSTGRES ? Date.now() : ten) - 90 * minute);
  await f.state(old, 'finished');
  assert.equal(f.app.find(old.operationId).reason, 'entry_changed');
  assert.deepEqual(f.sent(), []);
});

test('a cancellation committed 1 ms before the deadline wins even against an in-flight command', async t => {
  const f = fixture(t);
  f.enter('one');
  const run = await f.deliver('one', ten);
  await f.state(run, 'waiting');
  f.at(60, -1);
  f.app.cancel(f.host, run.operationId, signal);
  await f.restart(60);
  const command = { commandId: 'cmd', operationId: run.operationId, type: 'notify', input: { record: 'r' } };
  assert.deepEqual(await f.app.commands.execute(command), { status: 'refused', reason: 'canceled' });
  assert.deepEqual(f.sent(), []);
});

test('two deliveries at the deadline commit once, and a later cancellation cannot undo the commit', async t => {
  const f = fixture(t);
  f.enter('one');
  const run = await f.deliver('one', ten);
  await f.state(run, 'waiting');
  f.at(60);
  const command = { commandId: 'cmd', operationId: run.operationId, type: 'notify', input: { record: 'r' } };
  const workers = [1, 2].map(() => new Worker(new URL('./fixtures/automation-deadline.mjs', import.meta.url), {
    workerData: { file: f.file, organization: f.organization, command, dueAt: run.schedule.dueAt },
  }));
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  await Promise.all(workers.map(worker => once(worker, 'message')));
  const outcomes = workers.map(worker => once(worker, 'message'));
  workers.forEach(worker => worker.postMessage('go'));
  const results = await Promise.all(outcomes);
  assert.deepEqual(results.map(([result]) => result.replayed).sort(), [false, true]);
  assert.equal(f.app.cancel(f.host, run.operationId, signal).reason, 'settled');
  assert.deepEqual(f.sent(), [run.operationId]);
  assert.deepEqual(f.audit(), ['queued']);
});

test('publishing v3 from v1 leaves the in-flight v2 deadline and payload pinned across restart', async t => {
  const f = fixture(t);
  const v1 = structuredClone(source.definition);
  const v2 = structuredClone(v1);
  v2.revision = 2;
  v2.wait.afterMs = 90 * minute;
  v2.arguments.record = { value: 'v2-recipient' };
  f.enter('one');
  const old = await f.deliver('one', ten, { ...source, definition: v2 });
  await f.state(old, 'waiting');
  const published = [v1, v2];
  const candidate = restoreAutomationDraft(published, 1, { id: v2.id, revision: 3 });
  assert.deepEqual(candidate, { ...v1, revision: 3 });
  assert.notEqual(candidate.arguments, v1.arguments);
  published.push(candidate);
  const latest = { ...source, definition: published.at(-1) };
  await f.restart(60);
  const replay = await f.deliver('one', ten, latest);
  assert.equal(replay.runId, old.runId);
  assert.equal(replay.schedule.definition.revision, 2);
  assert.equal(replay.schedule.dueAt, ten + 90 * minute);
  await f.state(replay, 'waiting');
  assert.deepEqual(f.sent(), []);
  await f.restart(90);
  await f.state(old, 'finished');
  f.enter('two');
  const next = await f.deliver('two', ten + 90 * minute, latest);
  assert.equal(next.schedule.definition.revision, 3);
  assert.equal(next.schedule.dueAt, ten + 150 * minute);
  await f.state(next, 'waiting');
  await f.restart(150);
  await f.state(next, 'finished');
  const sent = f.app.db.prepare('SELECT payload FROM notifications ORDER BY rowid').all();
  assert.deepEqual(sent.map(r => JSON.parse(r.payload).record), ['v2-recipient', 'r']);
  assert.deepEqual(v1, source.definition);
});

test('revocation while waiting survives restart, and a later grant cannot replay a denied notification', async t => {
  const f = fixture(t);
  f.enter('one');
  const run = await f.deliver('one', ten);
  await f.state(run, 'waiting');
  f.app.setNotifyPermission('remind', false);
  await f.restart(60);
  await f.state(run, 'finished');
  const { commandId, reason } = f.app.find(run.operationId);
  assert.equal(reason, 'permission_denied');
  f.app.setNotifyPermission('remind', true);
  const command = { commandId, operationId: run.operationId, type: 'notify', input: { record: 'r' } };
  assert.deepEqual(await f.app.commands.execute(command), { status: 'refused', reason });
  assert.deepEqual(f.sent(), []);
  assert.deepEqual(f.audit(), ['permission_denied']);
});

test('audit failure rolls back the notification and receipt so the same command can retry', async t => {
  const f = fixture(t);
  f.enter('one');
  const run = await f.deliver('one', ten);
  await f.state(run, 'waiting');
  f.at(60);
  const command = { commandId: 'cmd', operationId: run.operationId, type: 'notify', input: { record: 'r' } };
  f.app.db.exec("CREATE TRIGGER fail BEFORE INSERT ON reminder_audit BEGIN SELECT RAISE(ABORT,'audit failed'); END");
  await assert.rejects(f.app.commands.execute(command), /audit failed/);
  assert.equal(f.app.find(run.operationId).commandId, null);
  assert.deepEqual(f.sent(), []);
  assert.deepEqual(f.audit(), []);
  f.app.db.exec('DROP TRIGGER fail');
  assert.equal((await f.app.commands.execute(command)).status, 'succeeded');
  assert.deepEqual(f.sent(), [run.operationId]);
  assert.deepEqual(f.audit(), ['queued']);
});
