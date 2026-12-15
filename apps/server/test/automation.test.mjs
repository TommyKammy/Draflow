// #153 — the host owns the counter, event outbox, causal trace and command receipt.
// Draflow uses its normal command and recorded-effect ledgers (SQLite or PostgreSQL).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { NodeRegistry } from '@draflow/core';
import { hostCommandNode } from '@draflow/host-command';
import { standardNodes } from '@draflow/nodes';
import { openAutomationHost } from '../../../examples/automation-host.mjs';
import { planAutomationRun } from '../../../packages/automation/dist/index.js';
import { NodeHost } from '../dist/host.js';
import { hostEventTrigger } from '../dist/workflow-worker.js';
import { until } from './fixture.mjs';

const registry = new NodeRegistry().registerAll([...standardNodes, hostCommandNode, hostEventTrigger]);
const a = { id: 'A', revision: 1, operation: 'increment' };
const b = { ...a, id: 'B' };
const key = '={{ $json.operationId }}';

function workflow(id) {
  const increment = id === 'increment';
  return {
    schema: 'draflow/v1', id, name: id, settings: {},
    nodes: [
      { id: 'event', name: 'Event', type: hostEventTrigger.type, typeVersion: 1, position: { x: 0, y: 0 }, parameters: {} },
      {
        id: 'apply', name: 'Apply', type: increment ? 'draflow.hostCommand' : 'draflow.httpRequest',
        typeVersion: increment ? 1 : 2, position: { x: 200, y: 0 },
        parameters: increment
          ? { commandType: 'increment', step: 'apply', operationId: key, input: { recordId: '={{ $json.recordId }}' } }
          : { method: 'POST', url: 'https://notify.test/reminder', delivery: 'manual', operationKey: key },
      },
    ],
    connections: [{
      id: 'e', from: { node: 'event', port: 'main', index: 0 }, to: { node: 'apply', port: 'main', index: 0 },
    }],
  };
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'draflow-automation-'));
  const organization = randomUUID();
  const hosts = [];
  const stores = new Set();
  t.after(async () => {
    for (const host of hosts) await host.close();
    for (const store of stores) store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function store() {
    const opened = openAutomationHost(join(dir, 'business.db'), organization, 'project');
    stores.add(opened);
    return { ...opened, close() { opened.db.close(); stores.delete(opened); } };
  }
  function open(options) {
    const host = new NodeHost(join(dir, 'ledger.db'), {
      organization, registry, ...options,
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
    });
    hosts.push(host);
    return host;
  }
  return { organization, open, store, file: join(dir, 'business.db') };
}

async function finish(host, run) {
  await until(() => host.receipt(run.runId).state === 'finished', 15000);
  assert.equal(host.receipt(run.runId).outcome, 'success');
}

test('the example host binds each file to one organization and project', t => {
  const { organization, file, store } = fixture(t);
  store().close();
  assert.throws(() => openAutomationHost(file, 'other', 'project'), /scope mismatch/);
  assert.throws(() => openAutomationHost(file, organization, 'other'), /scope mismatch/);
  store().close();
});

test('A → A and A → B → A record the stopped edge, while a new entry on the same record runs', async t => {
  const { open, store } = fixture(t);
  const app = store();
  const host = open({ commands: app.commands });
  host.activate('increment', host.publish(workflow('increment')));
  const root = app.emitIndependent('record');
  const first = await app.deliver(host, root, a);
  await finish(host, first);
  const emitted = run => app.db.prepare('SELECT eventId FROM outbox WHERE parentRunId=?').get(run.runId).eventId;
  const direct = await app.deliver(host, emitted(first), a);
  assert.equal(direct.reason, 'cycle');
  const second = await app.deliver(host, emitted(first), b);
  await finish(host, second);
  const indirect = await app.deliver(host, emitted(second), { ...a, revision: 2 });
  assert.equal(indirect.reason, 'cycle');
  const stopped = app.db.prepare('SELECT trace FROM plans WHERE reason=? AND runId IS NULL ORDER BY rowid').all('cycle');
  assert.deepEqual(stopped.map(r => JSON.parse(r.trace).path), [['A', 'A'], ['A', 'B', 'A']]);
  assert.equal(JSON.parse(stopped[1].trace).rootEventId, root);
  const independent = await app.deliver(host, app.emitIndependent('record'), a);
  await finish(host, independent);
  assert.notEqual(independent.operationId, first.operationId);
  assert.equal(app.db.prepare('SELECT value FROM counters').get().value, 3);
});

test('concurrent delivery, lost commit response, restart and late delivery keep one business update', async t => {
  const { open, store } = fixture(t);
  const app = store();
  const peer = store();
  const commands = [];
  let lookups = 0;
  const host = open({ commands: {
    async execute(command) {
      commands.push(command);
      await app.commands.execute(command);
      throw Error('lost after commit');
    },
    async result(ref) {
      lookups++;
      return peer.commands.result(ref);
    },
  } });
  host.activate('increment', host.publish(workflow('increment')));
  const root = app.emitIndependent('record');
  const [first, duplicate] = await Promise.all([app.deliver(host, root, a), peer.deliver(host, root, a)]);
  assert.equal(first.runId, duplicate.runId);
  await finish(host, first);
  assert.equal(commands.length, 1);
  assert.ok(lookups > 0);
  assert.equal(commands[0].operationId, first.operationId);
  await host.close();
  app.close();
  peer.close();

  const recovered = store();
  const again = open({ commands: recovered.commands });
  assert.equal((await recovered.deliver(again, root, a)).runId, first.runId);
  await assert.rejects(recovered.deliver(again, root, { ...a, revision: 2 }), /idempotency_conflict/);
  assert.equal((await recovered.commands.execute(commands[0])).replayed, true);
  const different = { ...commands[0], input: { recordId: 'other' } };
  assert.deepEqual(await recovered.commands.execute(different), { status: 'refused', reason: 'idempotency_conflict' });
  assert.equal(recovered.db.prepare('SELECT value FROM counters').get().value, 1);
  assert.equal(recovered.db.prepare('SELECT COUNT(*) AS n FROM receipts').get().n, 1);
  assert.equal(recovered.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE parentRunId IS NOT NULL').get().n, 1);
});

test('receipt failure rolls back the update and event, then two writers commit exactly once', async t => {
  const { organization, file, store } = fixture(t);
  const app = store();
  const eventId = app.emitIndependent('record');
  const plan = await app.deliver({ organization, accept: () => 'run' }, eventId, a);
  const command = {
    type: plan.operation, commandId: 'command', operationId: plan.operationId, input: plan.input,
  };
  app.db.exec(`CREATE TRIGGER failReceipt BEFORE INSERT ON receipts
    BEGIN SELECT RAISE(ABORT, 'receipt failed'); END;`);
  await assert.rejects(app.commands.execute(command), /receipt failed/);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM counters').get().n, 0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  app.db.exec('DROP TRIGGER failReceipt');

  const workers = Array.from({ length: 2 }, () => new Worker(new URL('./fixtures/automation-command.mjs', import.meta.url), {
    workerData: { organization, file, command },
  }));
  try {
    await Promise.all(workers.map(worker => once(worker, 'message')));
    const responses = await Promise.all(workers.map(worker => {
      const result = once(worker, 'message');
      worker.postMessage('commit');
      return result;
    }));
    const [[left], [right]] = responses;
    assert.deepEqual(left.data, right.data);
    assert.deepEqual([left.replayed, right.replayed].sort(), [false, true]);
    assert.equal(app.db.prepare('SELECT value FROM counters').get().value, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM receipts').get().n, 1);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE parentRunId=?').get('run').n, 1);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
});

test('an unkeyed external send with a lost response stays in review across restart and another run', async t => {
  const { open, organization } = fixture(t);
  const calls = [];
  const fetch = async (_url, init) => {
    calls.push(new Headers(init.headers).get('Idempotency-Key'));
    throw Error('response lost');
  };
  const plan = await planAutomationRun(
    { organization, project: 'project', eventId: 'event', parentRunId: null },
    { ...a, operation: 'notify' }, {},
  );
  const start = async host => {
    const id = host.accept('notify', 'event', { key: randomUUID(), items: [{ json: { operationId: plan.operationId } }] });
    await until(() => host.receipt(id).state === 'review');
    const [effect] = host.effects(id);
    assert.equal(effect.mode, 'manual');
    assert.equal(effect.state, 'unknown');
    assert.equal(host.reconcile(id, effect.key, 'retryKeyed'), false);
    return id;
  };
  const first = open({ fetch });
  first.activate('notify', first.publish(workflow('notify')));
  const recorded = await start(first);
  await first.close();
  const second = open({ fetch });
  assert.equal(second.receipt(recorded).state, 'review');
  assert.notEqual(await start(second), recorded);
  assert.deepEqual(calls, [null]);
});
