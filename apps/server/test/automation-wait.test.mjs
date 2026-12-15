import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { restoreAutomationDraft } from '../../../packages/automation/dist/index.js';
import { reminderWorkflow } from '../../../examples/automation-wait.mjs';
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
