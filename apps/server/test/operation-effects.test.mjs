// I1a-01b (ADR 0004 §3): a recorded HTTP node may key its send by an operation and a
// step instead of by its run. Every run of the same operation shares one effect: the
// receiver sees one Idempotency-Key, a later run takes a stored success without sending,
// and an uncertain send puts every run that reaches it in review. Runs on SQLite, and on
// PostgreSQL when DRAFLOW_TEST_POSTGRES is set (P-01, C1-05).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { NodeHost } from '../dist/host.js';
import { SqliteLedger } from '../dist/sqlite.js';
import { until } from './fixture.mjs';

const trigger = {
  type: 'event',
  version: 1,
  meta: { category: 'trigger', label: 'Event' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
};
const registry = new NodeRegistry().registerAll([...standardNodes, trigger]);
const at = (x) => ({ x, y: 0 });

function flow({ id = 'notify', delivery = 'keyed', operationKey = '={{ $json.operationId }}', effectStep } = {}) {
  return {
    schema: 'draflow/v1',
    id,
    name: 'Notify',
    settings: {},
    nodes: [
      { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: at(0) },
      {
        id: 'notify',
        name: 'notify',
        type: 'draflow.httpRequest',
        typeVersion: 2,
        parameters: {
          method: 'POST',
          url: 'https://receiver.test/notify',
          body: { note: '={{ $json.note }}' },
          delivery,
          ...(operationKey !== undefined && { operationKey }),
          ...(effectStep !== undefined && { effectStep }),
        },
        position: at(200),
      },
    ],
    connections: [{ id: 'e1', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'notify', port: 'main', index: 0 } }],
  };
}

/**
 * A receiver that keeps each Idempotency-Key's answer, as a keyed receiver does. `lose`
 * answers that many first sends with an error after keeping the answer.
 */
function receiver({ lose = 0 } = {}) {
  const sent = [];
  const stored = new Map();
  const fetch = async (_url, init) => {
    const key = new Headers(init.headers).get('idempotency-key');
    sent.push({ key, body: JSON.parse(init.body) });
    if (!stored.has(key)) stored.set(key, { delivered: stored.size + 1 });
    if (lose > 0) {
      lose -= 1;
      throw new Error('response lost');
    }
    return Response.json(stored.get(key));
  };
  return { fetch, sent };
}

function setup(t, fetch, options = {}) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-operation-effect-'));
  const host = new NodeHost(join(dir, 'host.db'), {
    organization,
    registry,
    fetch,
    ...options,
    ...(options.httpAuth && { httpAuth: { ...options.httpAuth, organization } }),
    ...(process.env.DRAFLOW_TEST_POSTGRES && {
      shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
    }),
  });
  t.after(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { host, organization };
}

const effectKey = (organization, workflowId, operationKey, step) =>
  createHash('sha256').update(JSON.stringify(['effect', organization, workflowId, operationKey, step])).digest('hex');
const start = (host, json, workflowId = 'notify') => host.accept(workflowId, 'a', { key: randomUUID(), items: [{ json }] });
const finished = (host, id) => host.receipt(id).state === 'finished';
const inReview = (host, id) => host.receipt(id).state === 'review';
const output = async (host, id, workflowId = 'notify') =>
  (await host.history.get(workflowId, id)).tasks.find((task) => task.nodeId === 'notify').task.output.main[0][0].json;
const errorOf = async (host, id, workflowId = 'notify') => {
  assert.equal(host.receipt(id).outcome, 'error');
  const detail = await host.history.get(workflowId, id);
  return detail.tasks.find((task) => task.nodeId === 'notify')?.task.error?.message ?? detail.error?.message;
};

test('runs of the same operation share one send: a later run takes the stored result', async (t) => {
  const remote = receiver();
  const { host, organization } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow()));
  const operationId = 'op-' + randomUUID();

  const first = start(host, { operationId, note: 'a' });
  await until(() => finished(host, first));
  const second = start(host, { operationId, note: 'a' });
  await until(() => finished(host, second));

  const key = effectKey(organization, 'notify', operationId, 'notify');
  assert.deepEqual(remote.sent, [{ key, body: { note: 'a' } }]);
  assert.equal(host.receipt(second).outcome, 'success');
  assert.deepEqual(await output(host, second), { delivered: 1 });
  assert.deepEqual(await output(host, first), { delivered: 1 });

  // Another operation is another effect.
  const other = 'op-' + randomUUID();
  const third = start(host, { operationId: other, note: 'a' });
  await until(() => finished(host, third));
  assert.deepEqual(
    remote.sent.map((row) => row.key),
    [key, effectKey(organization, 'notify', other, 'notify')],
  );
});

test('the effect step names the effect instead of the node ID', async (t) => {
  const remote = receiver();
  const { host, organization } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow({ effectStep: 'notify-applicant' })));
  const operationId = 'op-' + randomUUID();
  const id = start(host, { operationId, note: 'a' });
  await until(() => finished(host, id));
  assert.deepEqual(remote.sent.map((row) => row.key), [effectKey(organization, 'notify', operationId, 'notify-applicant')]);
});

test('a different request for a step that already succeeded fails with idempotency_conflict', async (t) => {
  const remote = receiver();
  const { host } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const first = start(host, { operationId, note: 'a' });
  await until(() => finished(host, first));
  const second = start(host, { operationId, note: 'b' });
  await until(() => finished(host, second));
  assert.match(await errorOf(host, second), /idempotency_conflict/);
  assert.equal(remote.sent.length, 1);
});

test('an uncertain send puts every run of the operation in review; retryKeyed lets one run resend once', async (t) => {
  const remote = receiver({ lose: 1 });
  const { host } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow()));
  const operationId = 'op-' + randomUUID();

  const first = start(host, { operationId, note: 'a' });
  await until(() => inReview(host, first));
  const second = start(host, { operationId, note: 'a' });
  await until(() => inReview(host, second));
  assert.equal(remote.sent.length, 1, 'a run that reaches an unknown effect does not send');

  // The second run is allowed one resend with the same key.
  const [pending] = host.effects(second);
  assert.equal(pending.state, 'unknown');
  assert.ok(host.reconcile(second, pending.key, 'retryKeyed'));
  await until(() => finished(host, second));
  assert.equal(host.receipt(second).outcome, 'success');
  assert.deepEqual(await output(host, second), { delivered: 1 });
  assert.equal(remote.sent.length, 2);
  assert.equal(remote.sent[1].key, remote.sent[0].key);

  // The first run was not allowed a resend; once the effect has succeeded it cannot be
  // retried, and applied takes the stored result, not the data given.
  const [own] = host.effects(first);
  assert.equal(host.reconcile(first, own.key, 'retryKeyed'), false);
  assert.ok(host.reconcile(first, own.key, 'applied', { given: true }));
  await until(() => finished(host, first));
  assert.equal(host.receipt(first).outcome, 'success');
  assert.deepEqual(await output(host, first), { delivered: 1 });
  assert.equal(remote.sent.length, 2);
});

test('after notApplied the reconciled run sends with the same key, and a later run reuses its result', async (t) => {
  const remote = receiver({ lose: 1 });
  const { host } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow()));
  const operationId = 'op-' + randomUUID();
  const first = start(host, { operationId, note: 'a' });
  await until(() => inReview(host, first));
  const [pending] = host.effects(first);
  assert.ok(host.reconcile(first, pending.key, 'notApplied'));
  await until(() => finished(host, first));
  assert.equal(host.receipt(first).outcome, 'success');
  assert.equal(remote.sent.length, 2);
  assert.equal(remote.sent[1].key, remote.sent[0].key);

  const second = start(host, { operationId, note: 'a' });
  await until(() => finished(host, second));
  assert.equal(remote.sent.length, 2);
});

test('an operation key that evaluates empty fails instead of sending per run', async (t) => {
  const remote = receiver();
  const { host } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow()));
  const id = start(host, { note: 'a' });
  await until(() => finished(host, id));
  assert.match(await errorOf(host, id), /Operation key must be/);
  assert.equal(remote.sent.length, 0);
});

test('an operation key requires recorded delivery', async (t) => {
  const remote = receiver();
  const { host } = setup(t, remote.fetch);
  host.activate('notify', host.publish(flow({ delivery: 'none' })));
  const id = start(host, { operationId: 'op-1', note: 'a' });
  await until(() => finished(host, id));
  assert.match(await errorOf(host, id), /requires recorded delivery/);
  assert.equal(remote.sent.length, 0);
});

test('a request to another credential account is a different request, not a shared result', async (t) => {
  const remote = receiver();
  const grant = (id) => ({ id, workflowId: 'notify', nodeId: 'notify', origin: 'https://receiver.test', kind: 'bearer' });
  const { host } = setup(t, remote.fetch, {
    httpAuth: { grants: [grant('account-a'), grant('account-b')], resolve: async () => 'credential-12345' },
  });
  const bound = (account) => {
    const doc = flow();
    doc.nodes[1].parameters.authentication = 'credential';
    doc.nodes[1].credentials = { httpAuth: account };
    return doc;
  };
  host.activate('notify', host.publish(bound('account-a')));
  const operationId = 'op-' + randomUUID();
  const first = start(host, { operationId, note: 'a' });
  await until(() => finished(host, first));
  assert.equal(host.receipt(first).outcome, 'success');

  host.activate('notify', host.publish(bound('account-b')));
  const second = start(host, { operationId, note: 'a' });
  await until(() => finished(host, second));
  assert.match(await errorOf(host, second), /idempotency_conflict/);
  assert.equal(remote.sent.length, 1);
});

// A shared ledger always has an organization, so this holds on SQLite only.
test('operation-scoped sends require an organization, so binding a ledger later cannot change their keys', { skip: Boolean(process.env.DRAFLOW_TEST_POSTGRES) && 'a shared ledger always has an organization' }, async (t) => {
  const remote = receiver();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-operation-effect-'));
  const host = new NodeHost(join(dir, 'host.db'), { registry, fetch: remote.fetch });
  t.after(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  host.activate('notify', host.publish(flow()));
  const id = start(host, { operationId: 'op-1', note: 'a' });
  await until(() => finished(host, id));
  assert.match(await errorOf(host, id), /require an organization/);
  assert.equal(remote.sent.length, 0);
});

test('an operation-keyed node cannot have compensation', async (t) => {
  const { host } = setup(t, receiver().fetch);
  const doc = flow();
  doc.nodes[1].parameters.compensation = { workflowId: 'undo', revision: 1, order: 1 };
  assert.throws(() => host.publish(doc), /cannot have compensation/);
});

/**
 * The owner rules, driven on the ledger directly (SQLite, or the organization's shared
 * ledger with DRAFLOW_TEST_POSTGRES): a host's worker resumes a reconciled
 * run at once, so it cannot hold an unsent reservation still for another run to meet.
 */
function ledgerSetup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-operation-ledger-'));
  const shared = process.env.DRAFLOW_TEST_POSTGRES && { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES };
  const ledger = new SqliteLedger(join(dir, 'ledger.db'), 4_000_000, 8, shared || undefined, organization);
  t.after(() => {
    ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const workflow = flow();
  const revision = ledger.publish(workflow);
  const accept = () => ledger.accept('notify', 'a', { key: randomUUID(), items: [{ json: {} }] }, 10, null, () => {}, revision);
  const journal = (runId) =>
    ledger.beginJournal({ runId, stack: [{ nodeId: 'notify', runIndex: 0, input: { main: [[{ json: {} }]] } }] }, 'keyed');
  const scope = { operationKey: 'op-1' };
  const key = effectKey(organization, 'notify', 'op-1', 'notify');
  return { ledger, workflow, accept, journal, scope, key };
}

const lost = async () => {
  throw new Error('response lost');
};

test('an unsent reservation belongs to its run: an unfinished owner blocks other runs and sends itself', async (t) => {
  const { ledger, accept, journal, scope, key } = ledgerSetup(t);
  const a = accept();
  const b = accept();
  assert.equal(ledger.claim().receipt.runId, a);
  assert.equal(ledger.claim().receipt.runId, b);

  const keys = [];
  await assert.rejects(journal(a)(0, 'request', async (k) => (keys.push(k), lost()), scope), /response lost/);
  assert.equal(ledger.endJournal(a), 'review');
  const [pending] = ledger.effects(a);
  assert.ok(ledger.reconcile(a, pending.key, 'notApplied', {}));
  assert.equal(ledger.get(a).state, 'queued');

  // The reservation is unsent again and owned by run a, which has not ended.
  await assert.rejects(journal(b)(0, 'request', async (k) => (keys.push(k), { sent: true }), scope), /effect_in_progress/);
  assert.deepEqual(keys, [key]);

  // Run a resumes from its checkpoint and sends as the owner, with the same key.
  assert.equal(ledger.claim().receipt.runId, a);
  assert.deepEqual(await journal(a)(0, 'request', async (k) => (keys.push(k), { sent: true }), scope), { sent: true });
  assert.deepEqual(keys, [key, key]);
  assert.equal(ledger.endJournal(a), 'complete');
});

test('an unsent reservation of a run that has ended is taken over and sent with the same key', async (t) => {
  const { ledger, workflow, accept, journal, scope, key } = ledgerSetup(t);
  const a = accept();
  ledger.claim();
  const keys = [];
  await assert.rejects(journal(a)(0, 'request', async (k) => (keys.push(k), lost()), scope), /response lost/);
  assert.equal(ledger.endJournal(a), 'review');
  const [pending] = ledger.effects(a);
  assert.ok(ledger.reconcile(a, pending.key, 'notApplied', {}));

  // Run a ends without sending again.
  const job = ledger.claim();
  assert.equal(job.receipt.runId, a);
  ledger.finish(
    job.receipt,
    { id: a, workflowId: 'notify', workflowName: 'Notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'canceled', reused: 0, executed: 0 },
    { workflow, tasks: [] },
  );
  assert.equal(ledger.get(a).state, 'finished');

  const c = accept();
  assert.equal(ledger.claim().receipt.runId, c);
  assert.deepEqual(await journal(c)(0, 'request', async (k) => (keys.push(k), { sent: true }), scope), { sent: true });
  assert.deepEqual(keys, [key, key]);
});

test('a run that reaches an effect still being sent goes to review instead of sending', async (t) => {
  const { ledger, accept, journal, scope } = ledgerSetup(t);
  const a = accept();
  const b = accept();
  ledger.claim();
  ledger.claim();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const sends = [];
  const sending = journal(a)(0, 'request', async (k) => (sends.push(k), held.then(() => ({ sent: true }))), scope);
  await until(() => sends.length === 1);
  await assert.rejects(journal(b)(0, 'request', async (k) => (sends.push(k), { sent: true }), scope), /requires reconciliation/);
  assert.equal(ledger.endJournal(b), 'review');
  // While run a may still have its request in flight, no decision lets run b send.
  const [early] = ledger.effects(b);
  assert.equal(ledger.reconcile(b, early.key, 'notApplied', {}), false);
  assert.equal(ledger.reconcile(b, early.key, 'retryKeyed', {}), false);
  release();
  assert.deepEqual(await sending, { sent: true });
  assert.equal(sends.length, 1);

  // Once the effect has succeeded, the reviewing run's notApplied lets it read the result.
  const [pending] = ledger.effects(b);
  assert.ok(ledger.reconcile(b, pending.key, 'notApplied', {}));
  ledger.claim();
  assert.deepEqual(await journal(b)(0, 'request', async (k) => (sends.push(k), { sent: 'again' }), scope), { sent: true });
  assert.equal(sends.length, 1);
});

test('reconciling a run that asked for a different request never hands it another request\'s result', async (t) => {
  const { ledger, accept, journal, scope } = ledgerSetup(t);
  const a = accept();
  const b = accept();
  ledger.claim();
  ledger.claim();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const sends = [];
  const sending = journal(a)(0, 'request-a', async (k) => (sends.push(k), held.then(() => ({ from: 'a' }))), scope);
  await until(() => sends.length === 1);
  await assert.rejects(journal(b)(0, 'request-b', async () => ({ from: 'b' }), scope), /requires reconciliation/);
  assert.equal(ledger.endJournal(b), 'review');
  const [pending] = ledger.effects(b);

  // While the effect is unknown, nothing about run b's different request can settle it.
  for (const decision of ['applied', 'notApplied', 'retryKeyed'])
    assert.equal(ledger.reconcile(b, pending.key, decision, { from: 'b' }), false, decision);
  release();
  assert.deepEqual(await sending, { from: 'a' });

  // Once it has succeeded, applied does not copy run a's result: run b resumes and conflicts.
  assert.ok(ledger.reconcile(b, pending.key, 'applied', { from: 'b' }));
  assert.equal(ledger.claim().receipt.runId, b);
  await assert.rejects(journal(b)(0, 'request-b', async () => ({ from: 'b' }), scope), /idempotency_conflict/);
  assert.equal(sends.length, 1);
});
