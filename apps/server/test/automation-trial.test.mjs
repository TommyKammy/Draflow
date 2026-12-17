import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { NodeRegistry } from '@draflow/core';
import { hostCommandNode } from '@draflow/host-command';
import { standardNodes } from '@draflow/nodes';
import { openReminderHost, reminderWorkflow } from '../../../examples/automation-wait.mjs';
import { runAutomationTrial } from '../../../packages/automation/dist/index.js';
import { NodeHost } from '../dist/host.js';
import { hostEventTrigger } from '../dist/workflow-worker.js';
import { until } from './fixture.mjs';

test('a simulated, unsupported or failed operation leaves the connected host and both databases untouched', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'draflow-trial-'));
  const file = join(dir, 'ledger.db');
  const app = openReminderHost(join(dir, 'business.db'), 'org', 'project', Date.now);
  const execute = t.mock.method(app.commands, 'execute');
  const http = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected HTTP'); });
  const open = () => new NodeHost(file, {
    organization: 'org', commands: app.commands, fetch: http,
    registry: new NodeRegistry().registerAll([...standardNodes, hostCommandNode, hostEventTrigger]),
  });
  let host = open();
  function checkLedger(runs) {
    const ledger = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(count(ledger, 'runs'), runs);
      if (!runs) for (const table of ['continuations', 'effects']) assert.equal(count(ledger, table), 0, table);
    } finally {
      ledger.close();
    }
  }
  t.after(async () => {
    await host.close();
    app.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  host.activate('reminder', host.publish(reminderWorkflow()));
  const record = { id: 'record', label: 'Record', type: 'string', required: true };
  const source = {
    catalog: {
      events: [{ id: 'enter', label: 'Enter', fields: [record] }],
      operations: [{ id: 'notify', label: 'Notify', arguments: [record] }],
    },
    definition: {
      schema: 'draflow.automation', schemaVersion: 1, id: 'A', revision: 1,
      event: 'enter', wait: { key: 'record', afterMs: 1000 },
      operation: 'notify', arguments: { record: { field: 'record' } },
    },
    rules: [],
  };
  const sample = { event: 'enter', eventId: 'entry', occurredAt: Date.now() - 60000, fields: { record: 'r' } };
  app.setNotifyPermission(source.definition.id, true);
  const current = { entryId: sample.eventId, fields: sample.fields };
  app.setCurrent('r', current);
  const changes = [{ kind: 'state', at: sample.occurredAt, current }];
  const count = (db, table) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n;
  for (const [mock, status, reason] of [
    [{ operation: 'notify', result: 'succeeded' }, 'simulated', undefined],
    [undefined, 'stopped', 'missing_operation_mock'],
    [{ operation: 'notify', result: 'failed' }, 'stopped', 'mock_failed'],
  ]) {
    const request = JSON.parse(JSON.stringify({ source, sample, changes, until: Date.now(), mock }));
    const result = await runAutomationTrial(request);
    assert.equal(result.status, status);
    assert.equal(result.reason, reason);
    assert.equal(result.planned.operation, 'notify');
    assert.equal(execute.mock.callCount(), 0);
    assert.equal(http.mock.callCount(), 0);
    await host.close();
    checkLedger(0);
    host = open();
    for (const table of ['reminders', 'reminder_stops', 'reminder_rejections', 'notifications', 'reminder_audit', 'receipts', 'counters']) {
      assert.equal(count(app.db, table), 0, table);
    }
  }
  // Positive control: the exact same entry still reserves and queues once on the real route.
  const run = await app.deliver(host, source, { ...sample, organization: 'org', project: 'project', parentRunId: null });
  await until(() => host.receipt(run.runId).state === 'finished');
  assert.equal(execute.mock.callCount(), 1);
  await host.close();
  checkLedger(1);
  assert.equal(count(app.db, 'reminders'), 1);
  assert.equal(count(app.db, 'notifications'), 1);
  assert.equal(count(app.db, 'reminder_audit'), 1);
});
