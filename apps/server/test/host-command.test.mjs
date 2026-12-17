// I1a-01b (ADR 0004 §2, §4): the host command node waits, and the host sends the command
// to its commands port with an ID fixed by the organization, operation, type and step. The
// evaluated input is saved with the command, so a restart or a later run sends the same
// command. An unknown outcome is looked up and then resent with the same ID. Runs on
// SQLite, and on PostgreSQL when DRAFLOW_TEST_POSTGRES is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { hostCommandNode } from '@draflow/host-command';
import { NodeHost } from '../dist/host.js';
import { LEDGER_VERSION } from '../dist/sqlite.js';
import { until } from './fixture.mjs';

const trigger = {
  type: 'event',
  version: 1,
  meta: { category: 'trigger', label: 'Event' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
};
const registry = new NodeRegistry().registerAll([...standardNodes, trigger, hostCommandNode]);

const at = (x) => ({ x, y: 0 });
function flow({ id = 'command', triggerType = 'event', input = { reason: '={{ $json.reason }}' } } = {}) {
  return {
    schema: 'draflow/v1',
    id,
    name: 'Host command',
    settings: {},
    nodes: [
      {
        id: 'a',
        name: 'a',
        type: triggerType,
        typeVersion: 1,
        parameters: triggerType === 'draflow.webhook' ? { path: 'command' } : {},
        position: at(0),
      },
      {
        id: 'close',
        name: 'close',
        type: 'draflow.hostCommand',
        typeVersion: 1,
        parameters: { commandType: 'close', step: 'close-after-decision', operationId: '={{ $json.operationId }}', input },
        settings: { onError: 'errorOutput' },
        position: at(200),
      },
      { id: 'succeeded', name: 'succeeded', type: 'draflow.noOp', typeVersion: 1, parameters: {}, position: at(400) },
      { id: 'refused', name: 'refused', type: 'draflow.noOp', typeVersion: 1, parameters: {}, position: at(400) },
      { id: 'failed', name: 'failed', type: 'draflow.noOp', typeVersion: 1, parameters: {}, position: at(400) },
    ],
    connections: [
      { id: 'e1', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'close', port: 'main', index: 0 } },
      { id: 'e2', from: { node: 'close', port: 'main', index: 0 }, to: { node: 'succeeded', port: 'main', index: 0 } },
      { id: 'e3', from: { node: 'close', port: 'main', index: 1 }, to: { node: 'refused', port: 'main', index: 0 } },
      { id: 'e4', from: { node: 'close', port: 'error', index: 0 }, to: { node: 'failed', port: 'main', index: 0 } },
    ],
  };
}

/**
 * A minimal command host: it stores each command's outcome under its ID and answers a
 * resend from what it stored. `lose` answers that many executes with an error after
 * storing, as if the response were lost; `down` fails every call before storing;
 * `answer` decides a new command's outcome; `gate` holds executes until released.
 */
function commandHost({ lose = 0, down = false, answer, gate } = {}) {
  const stored = new Map();
  const executes = [];
  const lookups = [];
  const port = {
    async execute(command, signal) {
      assert.ok(signal instanceof AbortSignal);
      executes.push(structuredClone(command));
      if (gate) await gate.promise;
      if (down) throw new Error('host unavailable');
      const previous = stored.get(command.commandId);
      if (previous) return previous.status === 'succeeded' ? { ...previous, replayed: true } : previous;
      const outcome = answer?.(command) ?? { status: 'succeeded', data: { closed: command.operationId }, replayed: false };
      if (outcome.status !== 'retryable') stored.set(command.commandId, outcome);
      if (lose > 0) {
        lose -= 1;
        throw new Error('response lost');
      }
      return outcome;
    },
    async result(ref, signal) {
      assert.ok(signal instanceof AbortSignal);
      lookups.push(ref);
      if (down) throw new Error('host unavailable');
      const previous = stored.get(ref.commandId);
      return previous ? { ...previous, ...(previous.status === 'succeeded' && { replayed: true }) } : { status: 'unknown' };
    },
  };
  return { port, executes, lookups, stored };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/** Retries come quickly: each timer advances the host's clock by its delay. */
function fastClock() {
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

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-host-command-'));
  const path = join(dir, 'host.db');
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (commands, options = {}) => {
    const host = new NodeHost(path, {
      organization,
      registry,
      commands,
      scheduleClock: fastClock(),
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
      ...options,
    });
    hosts.push(host);
    return host;
  };
  return { open, organization, path };
}

const commandIdOf = (organization, operationId) =>
  createHash('sha256').update(JSON.stringify(['command', organization, operationId, 'close', 'close-after-decision'])).digest('hex');
const start = (host, json, workflowId = 'command') => host.accept(workflowId, 'a', { key: randomUUID(), items: [{ json }] });
const finished = (host, id) => host.receipt(id).state === 'finished';
const ran = async (host, id, workflowId = 'command') =>
  (await host.history.get(workflowId, id)).tasks.map((task) => task.nodeId).filter((node) => ['succeeded', 'refused', 'failed'].includes(node));
const output = async (host, id, node, workflowId = 'command') =>
  (await host.history.get(workflowId, id)).tasks.find((task) => task.nodeId === node).task.output.main[0][0].json;
/** A wait the ledger refuses ends the run in an error before any branch, as approval conflicts do. */
const failure = async (host, id, workflowId = 'command') => {
  assert.equal(host.receipt(id).outcome, 'error');
  assert.deepEqual(await ran(host, id, workflowId), []);
  return (await host.history.get(workflowId, id)).error.message;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test('two shared workers never overlap an in-flight command or look it up prematurely',
  { skip: !process.env.DRAFLOW_TEST_POSTGRES }, async (t) => {
    const { open } = setup(t);
    const gate = deferred();
    const remote = commandHost({ gate });
    const host = open(remote.port);
    host.activate('command', host.publish(flow()));
    const id = start(host, { operationId: randomUUID(), reason: 'expired' });
    try {
      await until(() => remote.executes.length === 1);
      const peer = open(remote.port);
      assert.equal(peer.receipt(id).state, 'waiting');
      await settle();
      assert.equal(remote.executes.length, 1);
      assert.equal(remote.lookups.length, 0);
    } finally {
      gate.resolve();
    }
    await until(() => finished(host, id));
    assert.equal(host.receipt(id).outcome, 'success');
    assert.equal(remote.executes.length, 1);
  });

test('the host sends the command once with its fixed ID and evaluated input, and routes Succeeded', async (t) => {
  const { open, organization } = setup(t);
  const remote = commandHost();
  const host = open(remote.port);
  host.activate('command', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, { operationId, reason: 'rejected' });
  await until(() => finished(host, id));

  const commandId = commandIdOf(organization, operationId);
  assert.deepEqual(remote.executes, [{ type: 'close', commandId, operationId, input: { reason: 'rejected' } }]);
  assert.equal(host.receipt(id).outcome, 'success');
  assert.deepEqual(await ran(host, id), ['succeeded']);
  assert.deepEqual((await output(host, id, 'succeeded')).hostCommand, {
    type: 'close',
    step: 'close-after-decision',
    commandId,
    status: 'succeeded',
    data: { closed: operationId },
    replayed: false,
  });
  assert.deepEqual(
    host.transitions(id).map((row) => row.reason).filter((reason) => reason.startsWith('waiting:host') || reason.startsWith('command:')),
    ['waiting:host:command', 'command:succeeded'],
  );
  const row = host.hostCommand(commandId);
  assert.equal(row.state, 'settled');
  assert.equal(row.input, JSON.stringify({ reason: 'rejected' }));
  await settle();
  assert.equal(remote.executes.length, 1);
});

// S-04: a refused command changes nothing and routes Refused.
test('a refusal routes Refused with its reason and is final', async (t) => {
  const { open } = setup(t);
  const remote = commandHost({ answer: () => ({ status: 'refused', reason: 'stale_subject' }) });
  const host = open(remote.port);
  host.activate('command', host.publish(flow()));
  const id = start(host, { operationId: 'op-' + randomUUID(), reason: 'rejected' });
  await until(() => finished(host, id));
  assert.deepEqual(await ran(host, id), ['refused']);
  assert.equal((await output(host, id, 'refused')).hostCommand.reason, 'stale_subject');
  await settle();
  assert.equal(remote.executes.length, 1);
  assert.equal(remote.lookups.length, 0);
});

test('a lost response is looked up, and a temporary failure is resent, always with the same ID', async (t) => {
  const { open, organization } = setup(t);
  const lost = commandHost({ lose: 1 });
  const host = open(lost.port);
  host.activate('command', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, { operationId, reason: 'expired' });
  await until(() => finished(host, id));
  assert.equal(lost.executes.length, 1, 'the stored outcome came from the lookup');
  assert.deepEqual(lost.lookups, [{ type: 'close', commandId: commandIdOf(organization, operationId) }]);
  assert.deepEqual(await ran(host, id), ['succeeded']);
  assert.equal((await output(host, id, 'succeeded')).hostCommand.replayed, true);

  let temporary = 2;
  const flaky = commandHost({
    answer: () => (temporary-- > 0 ? { status: 'retryable' } : undefined),
  });
  // A separate host on a fresh ledger: the retryable answers are resent with the same ID.
  const other = setup(t);
  const retrying = other.open(flaky.port);
  retrying.activate('command', retrying.publish(flow()));
  const operation2 = 'op-' + randomUUID();
  const id2 = start(retrying, { operationId: operation2, reason: 'expired' });
  await until(() => finished(retrying, id2));
  assert.equal(flaky.executes.length, 3);
  assert.deepEqual(new Set(flaky.executes.map((call) => call.commandId)), new Set([commandIdOf(other.organization, operation2)]));
  assert.deepEqual(await ran(retrying, id2), ['succeeded']);
});

test('a command saved before a stop is sent after the restart from its saved input', async (t) => {
  const { open, organization } = setup(t);
  const unavailable = commandHost({ down: true });
  let host = open(unavailable.port);
  host.activate('command', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, { operationId, reason: 'canceled' });
  await until(() => unavailable.executes.length >= 1);
  const commandId = commandIdOf(organization, operationId);
  assert.equal(host.hostCommand(commandId).state, 'sent');
  await host.close();

  const remote = commandHost();
  host = open(remote.port);
  await until(() => finished(host, id));
  assert.deepEqual(remote.lookups, [{ type: 'close', commandId }]);
  assert.deepEqual(remote.executes, [{ type: 'close', commandId, operationId, input: { reason: 'canceled' } }]);
  assert.deepEqual(await ran(host, id), ['succeeded']);
});

// X-03: a settled operation and step returns its outcome again without a second call.
test('a later run of the same operation and step takes the settled outcome without calling the host', async (t) => {
  const { open } = setup(t);
  const remote = commandHost();
  const host = open(remote.port);
  host.activate('command', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const first = start(host, { operationId, reason: 'rejected' });
  await until(() => finished(host, first));
  const again = start(host, { operationId, reason: 'rejected' });
  await until(() => finished(host, again));
  assert.equal(remote.executes.length, 1);
  assert.equal(remote.lookups.length, 0);
  assert.deepEqual(await ran(host, again), ['succeeded']);
  assert.deepEqual(host.transitions(again).map((row) => row.reason).filter((r) => r.startsWith('command:')), ['command:succeeded']);
});

test('a second run cannot take over an unsettled command, and a different input is a conflict', async (t) => {
  const { open } = setup(t);
  const remote = commandHost({ down: true });
  const host = open(remote.port);
  host.activate('command', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const first = start(host, { operationId, reason: 'rejected' });
  await until(() => remote.executes.length >= 1);

  const second = start(host, { operationId, reason: 'rejected' });
  await until(() => finished(host, second));
  assert.match(await failure(host, second), /another run is waiting on this command/);

  const changed = start(host, { operationId, reason: 'expired' });
  await until(() => finished(host, changed));
  assert.match(await failure(host, changed), /input differs from the saved command/);
  assert.equal(host.receipt(first).state, 'waiting');
});

test('a run canceled before its command is sent never sends it', async (t) => {
  const { open, organization } = setup(t);
  const gate = deferred();
  const remote = commandHost({ gate });
  const host = open(remote.port);
  host.activate('command', host.publish(flow()));
  // The first command holds the sweep, so the second one stays unsent.
  const blocker = start(host, { operationId: 'op-' + randomUUID(), reason: 'rejected' });
  await until(() => remote.executes.length === 1);
  const operationId = 'op-' + randomUUID();
  const id = start(host, { operationId, reason: 'rejected' });
  const commandId = commandIdOf(organization, operationId);
  await until(() => host.hostCommand(commandId)?.state === 'unsent');
  host.cancel(id);
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.receipt(id).outcome, 'canceled');
  assert.equal(host.hostCommand(commandId).state, 'abandoned');
  gate.resolve();
  await until(() => finished(host, blocker));
  await settle();
  assert.deepEqual(remote.executes.map((call) => call.operationId).includes(operationId), false);
});

test('a run canceled after its command is sent takes no branch, and the outcome is still settled', async (t) => {
  const { open, organization } = setup(t);
  const gate = deferred();
  const remote = commandHost({ gate });
  const host = open(remote.port);
  host.activate('command', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const id = start(host, { operationId, reason: 'rejected' });
  await until(() => remote.executes.length === 1);
  host.cancel(id);
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.receipt(id).outcome, 'canceled');
  gate.resolve();
  const commandId = commandIdOf(organization, operationId);
  await until(() => host.hostCommand(commandId).state === 'settled');
  assert.deepEqual(await ran(host, id), []);
  await until(() => host.transitions(id).some((row) => row.reason === 'command:settled-after-cancel:succeeded'));
});

test(
  'an intake host without a commands port still stops an unsent command it cancels',
  { skip: !process.env.DRAFLOW_TEST_POSTGRES },
  async (t) => {
    const { open, organization } = setup(t);
    const gate = deferred();
    const remote = commandHost({ gate });
    const worker = open(remote.port);
    worker.activate('command', worker.publish(flow()));
    const blocker = start(worker, { operationId: 'op-' + randomUUID(), reason: 'rejected' });
    await until(() => remote.executes.length === 1);
    const operationId = 'op-' + randomUUID();
    const id = start(worker, { operationId, reason: 'rejected' });
    const commandId = commandIdOf(organization, operationId);
    await until(() => worker.hostCommand(commandId)?.state === 'unsent');

    const intake = open(undefined, {
      shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50, role: 'intake' },
    });
    intake.cancel(id);
    await until(() => worker.hostCommand(commandId).state === 'abandoned');
    gate.resolve();
    await until(() => finished(worker, blocker));
    await until(() => finished(worker, id));
    await settle();
    assert.equal(remote.executes.some((call) => call.operationId === operationId), false);
  },
);

test('a test webhook run cannot run a host command', async (t) => {
  const { open } = setup(t);
  const remote = commandHost();
  const host = open(remote.port);
  const temp = host.listenTest(flow({ triggerType: 'draflow.webhook' }), 'a');
  const target = host.webhook(temp.path);
  const id = host.acceptWebhook(temp.path, target, { items: [{ json: { operationId: 'op-' + randomUUID(), reason: 'rejected' } }] });
  await until(() => finished(host, id));
  assert.match(await failure(host, id, temp.workflowId), /test webhook run cannot wait on a host command/);
  await settle();
  assert.equal(remote.executes.length, 0);
});

test('a published workflow is not a test run because of its ID', async (t) => {
  const { open } = setup(t);
  const remote = commandHost();
  const host = open(remote.port);
  host.activate('webhook-test-like', host.publish(flow({ id: 'webhook-test-like' })));
  const id = start(host, { operationId: 'op-' + randomUUID(), reason: 'rejected' }, 'webhook-test-like');
  await until(() => finished(host, id));
  assert.deepEqual(await ran(host, id, 'webhook-test-like'), ['succeeded']);
  assert.equal(remote.executes.length, 1);
});

test('a host without a commands port fails the node instead of waiting', async (t) => {
  const { open } = setup(t);
  const host = open(undefined);
  host.activate('command', host.publish(flow()));
  const id = start(host, { operationId: 'op-' + randomUUID(), reason: 'rejected' });
  await until(() => finished(host, id));
  assert.match(await failure(host, id), /does not handle "command" waits/);
});

// X-08: a ledger from a newer version is refused.
test('a SQLite ledger records its version and a newer one is refused', { skip: !!process.env.DRAFLOW_TEST_POSTGRES }, async (t) => {
  const { open, path } = setup(t);
  const host = open(commandHost().port);
  await host.close();
  const db = new DatabaseSync(path);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, LEDGER_VERSION);
  db.exec(`PRAGMA user_version=${LEDGER_VERSION + 1}`);
  db.close();
  assert.throws(() => open(commandHost().port), new RegExp(`Unsupported SQLite ledger version ${LEDGER_VERSION + 1}`));
});

test(
  'a version 7 shared ledger upgrades to the current version with the command table, and a newer one is refused',
  { skip: !process.env.DRAFLOW_TEST_POSTGRES },
  async (t) => {
    const { default: pg } = await import('pg');
    const organization = randomUUID();
    const schema = 'df_' + createHash('sha256').update(organization).digest('hex').slice(0, 56);
    const shared = { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 };
    await new NodeHost(':memory:', { organization, registry, shared }).close();

    // Put the ledger back to how a version 7 host left it.
    const client = new pg.Client({ connectionString: process.env.DRAFLOW_TEST_POSTGRES });
    await client.connect();
    t.after(() => client.end());
    await client.query(`DROP TABLE ${schema}.host_commands; DROP TABLE ${schema}.operation_effects;
      ALTER TABLE ${schema}.effects DROP COLUMN "operationKey"; ALTER TABLE ${schema}.runs DROP COLUMN "restoredAt";
      UPDATE ${schema}.ledger_version SET version=7`);

    const remote = commandHost();
    const host = new NodeHost(':memory:', { organization, registry, shared, commands: remote.port, scheduleClock: fastClock() });
    const { rows } = await client.query(`SELECT version FROM ${schema}.ledger_version`);
    assert.equal(rows[0].version, LEDGER_VERSION);
    host.activate('command', host.publish(flow()));
    const id = start(host, { operationId: 'op-' + randomUUID(), reason: 'rejected' });
    await until(() => finished(host, id));
    assert.deepEqual(await ran(host, id), ['succeeded']);
    await host.close();

    await client.query(`UPDATE ${schema}.ledger_version SET version=${LEDGER_VERSION + 1}`);
    assert.throws(() => new NodeHost(':memory:', { organization, registry, shared }), /Unsupported shared ledger version/);
  },
);
