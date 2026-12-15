import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NodeRegistry } from '@draflow/core';
import { hostCommandNode } from '@draflow/host-command';
import { standardNodes } from '@draflow/nodes';
import { openReminderHost, reminderWorkflow } from '../../../examples/automation-wait.mjs';
import { NodeHost } from '../dist/host.js';
import { hostEventTrigger } from '../dist/workflow-worker.js';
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
const registry = new NodeRegistry().registerAll([...standardNodes, hostCommandNode, hostEventTrigger]);

function fixture(t, shared = false) {
  const dir = mkdtempSync(join(tmpdir(), 'draflow-reminder-'));
  const organization = randomUUID();
  let time = ten;
  const now = shared ? Date.now : () => time;
  let app, host;
  function open() {
    app = openReminderHost(join(dir, 'business.db'), organization, 'p', now);
    host = new NodeHost(join(dir, 'ledger.db'), {
      organization, registry, commands: app.commands,
      ...(shared ? { shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 } } : {
        clock: { now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
        scheduleClock: { now, arm(fn, delay) {
          const timer = setTimeout(fn, delay);
          return () => clearTimeout(timer);
        } },
      }),
    });
  }
  async function close() { await host.close(); app.db.close(); }
  t.after(async () => { await close(); rmSync(dir, { recursive: true, force: true }); });
  open();
  host.activate('reminder', host.publish(reminderWorkflow()));
  return {
    file: join(dir, 'business.db'), organization,
    get app() { return app; }, get host() { return host; },
    at(minutes, delta = 0) { time = ten + minutes * minute + delta; },
    async restart(minutes) { await close(); time = ten + minutes * minute; open(); },
    enter(entryId) { app.setCurrent('r', { entryId, fields }); },
    deliver(eventId, occurredAt, version = source) {
      return app.deliver(host, version, { organization, project: 'p', eventId, occurredAt, event: 'entered', parentRunId: null, fields });
    },
    state(run, wanted) { return until(() => host.receipt(run.runId).state === wanted, 15000); },
    sent() { return app.db.prepare('SELECT operationId FROM notifications').all().map(row => row.operationId); },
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
});
