// I1a-03 (ADR 0004 §7): after a ledger is restored from a backup, markRestored puts every
// effect not known to have succeeded in review, and marks the runs that have not finished
// so the effects they reserve from then on go to review too. Nothing is sent until an
// operator reconciles it, except a keyed operation-scoped send, whose key the receiver
// already knows. Every test also runs on PostgreSQL when DRAFLOW_TEST_POSTGRES is set (P-01,
// C1-05): the ledger-level tests then drive the organization's shared ledger directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { NodeHost } from '../dist/host.js';
import { SqliteLedger } from '../dist/sqlite.js';
import { until } from './fixture.mjs';

const script = fileURLToPath(new URL('../dist/mark-restored.js', import.meta.url));
const trigger = {
  type: 'event',
  version: 1,
  meta: { category: 'trigger', label: 'Event' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
};
const registry = new NodeRegistry().registerAll([...standardNodes, trigger]);
const node = (id, type, parameters = {}, typeVersion = 1) => ({
  id,
  name: id,
  type,
  typeVersion,
  parameters,
  position: { x: 0, y: 0 },
});
const flow = (id, nodes) => ({
  schema: 'draflow/v1',
  id,
  name: id,
  settings: {},
  nodes,
  connections: nodes.slice(1).map((n, i) => ({
    id: 'e' + i,
    from: { node: nodes[i].id, port: 'main', index: 0 },
    to: { node: n.id, port: 'main', index: 0 },
  })),
});
const notify = (parameters = {}) =>
  node(
    'notify',
    'draflow.httpRequest',
    { method: 'POST', url: 'https://receiver.test/notify', body: { note: '={{ $json.note }}' }, delivery: 'keyed', ...parameters },
    2,
  );
const wait = () => node('wait', 'draflow.wait', { mode: 'event', dueAt: Date.now() + 86_400_000 });

/** A keyed receiver: it keeps each Idempotency-Key's answer. */
function receiver() {
  const sent = [];
  const stored = new Map();
  const fetch = async (_url, init) => {
    const key = new Headers(init.headers).get('idempotency-key');
    sent.push(key);
    if (!stored.has(key)) stored.set(key, { delivered: stored.size + 1 });
    return Response.json(stored.get(key));
  };
  return { fetch, sent };
}

/** The shared ledger of an organization, with DRAFLOW_TEST_POSTGRES. */
const shared = (organization) =>
  process.env.DRAFLOW_TEST_POSTGRES ? { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES } : undefined;
const ledgerAt = (path, organization) => new SqliteLedger(path, 4_000_000, 8, shared(organization), organization);
/**
 * The stopped ledger, to set up states no API reaches: the SQLite file, or the shared ledger,
 * which takes the same SQL (it translates the ledger's SQLite dialect).
 */
function database(path, organization) {
  if (!shared(organization)) return new DatabaseSync(path);
  const ledger = ledgerAt(path, organization);
  return { prepare: (sql) => ledger.shared.prepare(sql), close: () => ledger.close() };
}

/** Runs the offline command as an operator would, against the stopped ledger. */
function markRestored(path, organization) {
  const url = process.env.DRAFLOW_TEST_POSTGRES;
  const env = { ...process.env, DRAFLOW_ORGANIZATION: organization };
  delete env.DRAFLOW_POSTGRES_URL;
  if (url) env.DRAFLOW_POSTGRES_URL = url;
  return JSON.parse(execFileSync(process.execPath, [script, ...(url ? [] : [path])], { env, encoding: 'utf8' }));
}

const effectKey = (organization, workflowId, operationKey, step) =>
  createHash('sha256').update(JSON.stringify(['effect', organization, workflowId, operationKey, step])).digest('hex');

// X-08: a restored run sends nothing until reconciled.
test('a restored run that resumes sends nothing until reconciled, and neither does its child', async (t) => {
  const remote = receiver();
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'host.db');
  const open = () => {
    return new NodeHost(path, {
      organization,
      registry,
      fetch: remote.fetch,
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
    });
  };

  let host = open();
  host.activate('direct', host.publish(flow('direct', [node('a', 'event'), wait(), notify()])));
  const child = host.publish(
    flow('child', [node('input', 'draflow.childInput', { callers: ['parent'] }), notify(), node('return', 'draflow.return')]),
  );
  host.activate(
    'parent',
    host.publish(flow('parent', [node('a', 'event'), wait(), node('call', 'draflow.call', { workflowId: 'child', revision: child })])),
  );
  const direct = host.accept('direct', 'a', { key: randomUUID(), items: [{ json: { note: 'direct' } }] });
  const parent = host.accept('parent', 'a', { key: randomUUID(), items: [{ json: { note: 'parent' } }] });
  await until(() => host.waitInfo(direct)?.mode === 'event' && host.waitInfo(parent)?.mode === 'event');
  await host.close();

  // The backup is the ledger as it is now. Before the failure, both runs resumed and sent;
  // the restored ledger has no row for those sends.
  assert.deepEqual(markRestored(path, organization), { runs: 2, effects: 0, operationEffects: 0, review: 0 });
  host = open();
  t.after(() => host.close());
  for (const id of [direct, parent]) assert.ok(host.resolveWait(id, host.waitInfo(id).token, 'event'));
  await until(() => host.receipt(direct).state === 'review');
  await until(() => host.relations(parent).length === 1);
  const called = host.relations(parent)[0].child;
  await until(() => host.receipt(called).state === 'review');
  assert.deepEqual(remote.sent, []);

  // The new rows record no request, so a keyed retry is refused, and the operator console
  // does not offer one: the lost send may have used another key. Checked against the
  // receiver, notApplied sends once.
  const admin = { organization: host.organization, actor: 'admin', role: 'admin' };
  for (const id of [direct, called]) {
    const [pending] = host.effects(id);
    assert.equal(pending.state, 'unknown');
    assert.deepEqual(
      host.operate(admin, { op: 'detail', id }).guidance.actions.filter((action) => action.op === 'reconcile'),
      [{ op: 'reconcile', key: pending.key, node: 'notify', decisions: ['applied', 'notApplied'] }],
    );
    assert.equal(host.reconcile(id, pending.key, 'retryKeyed'), false);
    assert.ok(host.reconcile(id, pending.key, 'notApplied'));
  }
  await until(() => host.receipt(direct).state === 'finished' && host.receipt(parent).state === 'finished');
  assert.equal(host.receipt(direct).outcome, 'success');
  assert.equal(host.receipt(parent).outcome, 'success');
  assert.equal(remote.sent.length, 2);

  // A run accepted after the restore is not marked: it sends as usual.
  const fresh = host.accept('direct', 'a', { key: randomUUID(), items: [{ json: { note: 'fresh' } }] });
  await until(() => host.waitInfo(fresh)?.mode === 'event');
  assert.ok(host.resolveWait(fresh, host.waitInfo(fresh).token, 'event'));
  await until(() => host.receipt(fresh).state === 'finished');
  assert.equal(host.receipt(fresh).outcome, 'success');
  assert.equal(remote.sent.length, 3);
});

/**
 * One ledger driven directly, so a run can be stopped between reserving an effect
 * and sending it. `reopen` closes it, runs markRestored and opens it again.
 */
function ledgerSetup(t, { scoped = false } = {}) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-restore-ledger-'));
  const path = join(dir, 'ledger.db');
  const state = { ledger: ledgerAt(path, organization) };
  t.after(() => {
    state.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const revision = state.ledger.publish(
    flow('notify', [node('a', 'event'), notify(scoped ? { operationKey: '={{ $json.operationId }}' } : {})]),
  );
  const accept = () =>
    state.ledger.accept('notify', 'a', { key: randomUUID(), items: [{ json: {} }] }, 10, null, () => {}, revision);
  const journal = (runId, mode = 'keyed', scoped) =>
    state.ledger.beginJournal(
      { runId, stack: [{ nodeId: 'notify', runIndex: 0, input: { main: [[{ json: {} }]] } }] },
      mode,
      undefined,
      scoped,
    );
  const reopen = () => {
    state.ledger.close();
    const counts = markRestored(path, organization);
    state.ledger = ledgerAt(path, organization);
    return counts;
  };
  state.organization = organization;
  return { state, accept, journal, reopen, path, key: (operationKey) => effectKey(organization, 'notify', operationKey, 'notify') };
}

const lost = async () => {
  throw new Error('response lost');
};

test('markRestored puts effects not known to have succeeded in review; a reconciled run sends with its old key', async (t) => {
  const { state, accept, journal, reopen } = ledgerSetup(t);
  const keys = [];
  const send = async (k) => (keys.push(k), { sent: true });

  // Run p left a reservation unsent and went past the node (its node failed before sending
  // and continued). It never sends that row again, so the row is left as it is.
  const p = accept();
  assert.equal(state.ledger.claim().receipt.runId, p);
  journal(p);
  state.ledger.leaveCheckpoint(p);
  // Run a stopped between reserving its effect and sending it.
  const a = accept();
  assert.equal(state.ledger.claim().receipt.runId, a);
  journal(a);
  // Run b's send was lost, and an operator allowed it a keyed retry.
  const b = accept();
  assert.equal(state.ledger.claim().receipt.runId, b);
  await assert.rejects(journal(b)(0, 'request', async (k) => (keys.push(k), lost())), /response lost/);
  assert.equal(state.ledger.endJournal(b), 'review');
  const [lostSend] = state.ledger.effects(b);
  assert.ok(state.ledger.reconcile(b, lostSend.key, 'retryKeyed', {}));
  assert.equal(state.ledger.get(b).state, 'queued');
  const [reserved] = state.ledger.effects(a);
  assert.equal(reserved.state, 'unsent');

  assert.deepEqual(reopen(), { runs: 3, effects: 2, operationEffects: 0, review: 2 });
  const { ledger } = state;
  assert.equal(ledger.get(p).state, 'running');
  assert.deepEqual(ledger.effects(p).map((row) => row.state), ['unsent']);
  for (const id of [a, b]) {
    assert.equal(ledger.get(id).state, 'review');
    assert.deepEqual(ledger.effects(id).map((row) => row.state), ['unknown']);
  }
  assert.ok(!ledger.claim(), 'no run in review is claimed');

  // Run a's row records no request, so only applied or notApplied settle it. After
  // notApplied it sends with the key it reserved before the backup.
  assert.equal(ledger.reconcile(a, reserved.key, 'retryKeyed', {}), false);
  assert.ok(ledger.reconcile(a, reserved.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, a);
  assert.deepEqual(await journal(a)(0, 'request', send), { sent: true });
  // Run b recorded its request, so a keyed retry with the same key is still possible.
  assert.ok(ledger.reconcile(b, lostSend.key, 'retryKeyed', {}));
  assert.equal(ledger.claim().receipt.runId, b);
  assert.deepEqual(await journal(b)(0, 'request', send), { sent: true });
  assert.deepEqual(keys, [lostSend.key, reserved.key, lostSend.key]);
});

test('a restored run sends a keyed operation-scoped effect with its key; a manual one goes to review for every run', async (t) => {
  const { state, accept, journal, reopen, key } = ledgerSetup(t, { scoped: true });
  const keys = [];
  const send = (result) => async (k) => (keys.push(k), result);
  const a = accept();
  const b = accept();
  state.ledger.claim();
  state.ledger.claim();
  // Run d lost a keyed operation-scoped send and was allowed one retry.
  const d = accept();
  state.ledger.claim();
  await assert.rejects(journal(d, 'keyed', true)(0, 'request', async (k) => (keys.push(k), lost()), { operationKey: 'op-3' }), /response lost/);
  assert.equal(state.ledger.endJournal(d), 'review');
  const [retried] = state.ledger.effects(d);
  assert.ok(state.ledger.reconcile(d, retried.key, 'retryKeyed', {}));

  assert.deepEqual(reopen(), { runs: 3, effects: 1, operationEffects: 1, review: 1 });
  const { ledger } = state;
  // markRestored withdrew run d's retry: it is back in review.
  assert.equal(ledger.get(d).state, 'review');

  // Keyed: the key comes from the operation, so a send after the backup is deduplicated.
  assert.deepEqual(await journal(a, 'keyed', true)(0, 'request', send({ from: 'a' }), { operationKey: 'op-1' }), { from: 'a' });
  assert.deepEqual(keys, [key('op-3'), key('op-1')]);

  // Manual: the restored run goes to review, and so does a run that did not exist before.
  await assert.rejects(journal(b, 'manual', true)(0, 'request', send({ from: 'b' }), { operationKey: 'op-2' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(b), 'review');
  const c = accept();
  assert.equal(ledger.claim().receipt.runId, c);
  await assert.rejects(journal(c, 'manual', true)(0, 'request', send({ from: 'c' }), { operationKey: 'op-2' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(c), 'review');
  assert.equal(keys.length, 2);

  // A manual send cannot be retried by key. notApplied lets run b send; run c then takes
  // its stored result without sending.
  const [pending] = ledger.effects(b);
  assert.equal(ledger.reconcile(b, pending.key, 'retryKeyed', {}), false);
  assert.ok(ledger.reconcile(b, pending.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, b);
  assert.deepEqual(await journal(b, 'manual', true)(0, 'request', send({ from: 'b' }), { operationKey: 'op-2' }), { from: 'b' });
  const [waiting] = ledger.effects(c);
  assert.ok(ledger.reconcile(c, waiting.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, c);
  assert.deepEqual(await journal(c, 'manual', true)(0, 'request', send({ from: 'c' }), { operationKey: 'op-2' }), { from: 'b' });
  assert.deepEqual(keys, [key('op-3'), key('op-1'), key('op-2')]);
});

test('a manual operation-scoped reservation the run never claimed holds the shared effect before any decision', async (t) => {
  const { state, accept, journal, reopen } = ledgerSetup(t, { scoped: true });
  const keys = [];
  const send = (result) => async (k) => (keys.push(k), result);
  // Run a stopped after reserving its item, before the node evaluated the operation key.
  const a = accept();
  state.ledger.claim();
  journal(a, 'manual', true);
  assert.equal(state.ledger.effects(a)[0].state, 'unsent');

  // Its row cannot be settled on its own, so the run is not parked: it resumes.
  assert.deepEqual(reopen(), { runs: 1, effects: 0, operationEffects: 0, review: 0 });
  const { ledger } = state;
  assert.equal(ledger.get(a).state, 'running');
  await assert.rejects(journal(a, 'manual', true)(0, 'request', send({ from: 'a' }), { operationKey: 'op-2' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(a), 'review');
  // The shared effect is now held: another run waits for the same decision.
  const c = accept();
  assert.equal(ledger.claim().receipt.runId, c);
  await assert.rejects(journal(c, 'manual', true)(0, 'request', send({ from: 'c' }), { operationKey: 'op-2' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(c), 'review');

  // Applied records the result on the shared effect, so run c takes it without sending.
  const [pending] = ledger.effects(a);
  assert.ok(ledger.reconcile(a, pending.key, 'applied', { from: 'receiver' }));
  const [waiting] = ledger.effects(c);
  assert.ok(ledger.reconcile(c, waiting.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, a);
  assert.deepEqual(await journal(a, 'manual', true)(0, 'request', send({ from: 'a' }), { operationKey: 'op-2' }), { from: 'receiver' });
  assert.equal(ledger.claim().receipt.runId, c);
  assert.deepEqual(await journal(c, 'manual', true)(0, 'request', send({ from: 'c' }), { operationKey: 'op-2' }), { from: 'receiver' });
  assert.deepEqual(keys, []);
});

test('finished runs that can be reopened are marked, so the runs they start inherit the mark', async (t) => {
  const { state, accept, reopen, path } = ledgerSetup(t);
  const names = ['compensating', 'manual', 'compensated', 'pending', 'redrive', 'child', 'wave', 'retry', 'parallel', 'expired', 'plain'];
  const runs = {};
  for (const name of names) {
    const id = (runs[name] = accept());
    const job = state.ledger.claim();
    assert.equal(job.receipt.runId, id);
    state.ledger.finish(
      job.receipt,
      { id, workflowId: 'notify', workflowName: 'notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'error', reused: 0, executed: 0 },
      { workflow: state.ledger.publication('notify', 1).workflow, tasks: [] },
    );
  }
  state.ledger.close();
  const db = database(path, state.organization);
  const effect = db.prepare(`INSERT INTO effects(runId,nodeId,visit,item,key,fingerprint,mode,state) VALUES(?,'notify',0,0,?,'','manual','unsent')`);
  const step = db.prepare(`INSERT INTO compensationSteps(source,root,priority,workflow,revision,auto,input,result) VALUES(?,?,0,'notify',1,0,'{}','{}')`);
  for (const name of ['compensating', 'manual', 'compensated'])
    db.prepare('INSERT INTO compensations VALUES(?,?,?)').run(runs[name], randomUUID(), name);
  // A confirmed step whose compensation has not started yet, and one already compensated.
  for (const name of ['pending', 'compensated']) {
    const source = randomUUID();
    db.prepare(`INSERT INTO effects(runId,nodeId,visit,item,key,fingerprint,mode,state,result) VALUES(?,'notify',0,1,?,'x','keyed','success','{}')`).run(runs[name], source);
    step.run(source, runs[name]);
  }
  // retryCompensation requeues the child of a failed step.
  const failedSource = randomUUID();
  db.prepare(`INSERT INTO effects(runId,nodeId,visit,item,key,fingerprint,mode,state,result) VALUES(?,'notify',0,1,?,'x','keyed','success','{}')`).run(runs.manual, failedSource);
  db.prepare(
    `INSERT INTO compensationSteps(source,root,priority,workflow,revision,auto,input,result,child,status) VALUES(?,?,0,'notify',1,0,'{}','{}',?,'failed')`,
  ).run(failedSource, runs.manual, runs.retry);
  // A wave still running keeps a failed child for the redrive point it leaves later.
  db.prepare(`INSERT INTO parallelWork VALUES(?,?,0,1,0,'failed','failed',NULL)`).run(runs.parallel, runs.plain);
  // A redrive point reopens its run, its child and the failed children of its wave.
  const point = db.prepare(
    `INSERT INTO recoveryPoints(failure,runId,node,visit,child,reason,expires,data) VALUES(?,?,'notify',0,?,'failed',?,?)`,
  );
  point.run(randomUUID(), runs.redrive, runs.child, Date.now() + 60_000, JSON.stringify({ point: '', wave: [{ child: runs.wave }] }));
  point.run(randomUUID(), runs.expired, null, Date.now() + 60_000, null);
  // An unsent effect can be sent again only by a run that redrive reopens.
  const keys = { redrive: randomUUID(), retry: randomUUID(), parallel: randomUUID(), plain: randomUUID() };
  for (const [name, key] of Object.entries(keys)) effect.run(runs[name], key);
  db.close();
  state.ledger = ledgerAt(path, state.organization);

  assert.deepEqual(reopen(), { runs: 8, effects: 3, operationEffects: 0, review: 0 });
  const { ledger } = state;
  assert.deepEqual(ledger.effects(runs.plain).map((row) => row.state), ['unsent']);
  assert.deepEqual(ledger.effects(runs.redrive).map((row) => row.state), ['unknown']);
  assert.deepEqual(ledger.effects(runs.retry).map((row) => row.state), ['unknown']);
  assert.deepEqual(ledger.effects(runs.parallel).map((row) => row.state), ['unknown']);
  // The finished run's unknown effect is settled without reopening the run, so it can be
  // compensated; a keyed retry would need the run to send.
  assert.equal(ledger.reconcile(runs.redrive, keys.redrive, 'retryKeyed', {}), false);
  assert.ok(ledger.reconcile(runs.redrive, keys.redrive, 'applied', { ok: true }));
  assert.equal(ledger.get(runs.redrive).state, 'finished');
  assert.deepEqual(ledger.effects(runs.redrive).map((row) => row.state), ['success']);
  assert.deepEqual(ledger.inspect(runs.redrive).uncertain, []);
  ledger.close();

  const check = database(path, state.organization);
  const marked = (name) => check.prepare('SELECT restoredAt FROM runs WHERE runId=?').get(runs[name]).restoredAt !== null;
  assert.deepEqual(names.filter(marked), ['compensating', 'manual', 'pending', 'redrive', 'child', 'wave', 'retry', 'parallel']);
  check.close();
  state.ledger = ledgerAt(path, state.organization);
});

test('the operator console offers applied and notApplied for a finished run\'s restored effect', async (t) => {
  const { state, accept, reopen, path } = ledgerSetup(t);
  const id = accept();
  const job = state.ledger.claim();
  state.ledger.finish(
    job.receipt,
    { id, workflowId: 'notify', workflowName: 'notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'error', reused: 0, executed: 0 },
    { workflow: state.ledger.publication('notify', 1).workflow, tasks: [] },
  );
  state.ledger.close();
  // A failed run that redrive can reopen, with a keyed send it never confirmed.
  const key = randomUUID();
  const db = database(path, state.organization);
  db.prepare(`INSERT INTO effects(runId,nodeId,visit,item,key,fingerprint,mode,state) VALUES(?,'notify',0,0,?,'x','keyed','unsent')`).run(id, key);
  db.prepare(
    `INSERT INTO recoveryPoints(failure,runId,node,visit,child,reason,expires,data) VALUES(?,?,'notify',0,NULL,'failed',?,'{}')`,
  ).run(randomUUID(), id, Date.now() + 60_000);
  db.close();
  state.ledger = ledgerAt(path, state.organization);
  assert.equal(reopen().effects, 1);
  state.ledger.close();
  state.ledger = { close() {} };

  const host = new NodeHost(path, { organization: state.organization, registry, ...(shared(state.organization) && { shared: shared(state.organization) }) });
  t.after(() => host.close());
  const admin = { organization: host.organization, actor: 'admin', role: 'admin' };
  const detail = host.operate(admin, { op: 'detail', id });
  const reconcile = detail.guidance.actions.filter((action) => action.op === 'reconcile');
  assert.deepEqual(reconcile, [{ op: 'reconcile', key, node: 'notify', decisions: ['applied', 'notApplied'] }]);
  assert.ok(
    host.operate(admin, {
      op: 'reconcile',
      target: id,
      reason: 'receiver-confirmed',
      request: randomUUID(),
      version: detail.version,
      key,
      decision: 'applied',
    }),
  );
  assert.equal(host.receipt(id).state, 'finished');
  assert.deepEqual(host.effects(id).map((row) => row.state), ['success']);
  assert.deepEqual(host.operate(admin, { op: 'detail', id }).guidance.actions.filter((action) => action.op === 'reconcile'), []);
});

test('a restored manual send also holds a shared effect another run left unsent after the restore', async (t) => {
  const { state, accept, journal, reopen, path, key } = ledgerSetup(t, { scoped: true });
  const keys = [];
  const send = (result) => async (k) => (keys.push(k), result);
  const a = accept();
  state.ledger.claim();
  reopen();

  // After the restore, run f reserved the effect and ended before sending it.
  const f = accept();
  const job = state.ledger.claim();
  assert.equal(job.receipt.runId, f);
  state.ledger.finish(
    job.receipt,
    { id: f, workflowId: 'notify', workflowName: 'notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'error', reused: 0, executed: 0 },
    { workflow: state.ledger.publication('notify', 1).workflow, tasks: [] },
  );
  state.ledger.close();
  const db = database(path, state.organization);
  db.prepare(`INSERT INTO operation_effects(key,fingerprint,mode,state,runId,nodeId,visit,item) VALUES(?,'other','manual','unsent',?,'notify',0,0)`).run(key('op-4'), f);
  db.close();
  state.ledger = ledgerAt(path, state.organization);
  const { ledger } = state;

  // Run a goes to review and holds the effect, so run g cannot take it over and send.
  await assert.rejects(journal(a, 'manual', true)(0, 'request', send({ from: 'a' }), { operationKey: 'op-4' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(a), 'review');
  const g = accept();
  assert.equal(ledger.claim().receipt.runId, g);
  await assert.rejects(journal(g, 'manual', true)(0, 'request', send({ from: 'g' }), { operationKey: 'op-4' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(g), 'review');
  assert.deepEqual(keys, []);

  // Checked against the receiver, run a sends once and run g takes its result.
  const [pending] = ledger.effects(a);
  assert.ok(ledger.reconcile(a, pending.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, a);
  assert.deepEqual(await journal(a, 'manual', true)(0, 'request', send({ from: 'a' }), { operationKey: 'op-4' }), { from: 'a' });
  const [waiting] = ledger.effects(g);
  assert.ok(ledger.reconcile(g, waiting.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, g);
  assert.deepEqual(await journal(g, 'manual', true)(0, 'request', send({ from: 'g' }), { operationKey: 'op-4' }), { from: 'a' });
  assert.deepEqual(keys, [key('op-4')]);
});

test('a shared effect held on restore stays reachable through its owner\'s row', async (t) => {
  const { state, accept, journal, reopen, path, key } = ledgerSetup(t, { scoped: true });
  const keys = [];
  // Run f reserved the step and finished without sending; run w reserved another step and
  // went past its node, still running.
  const f = accept();
  const job = state.ledger.claim();
  state.ledger.finish(
    job.receipt,
    { id: f, workflowId: 'notify', workflowName: 'notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'error', reused: 0, executed: 0 },
    { workflow: state.ledger.publication('notify', 1).workflow, tasks: [] },
  );
  const w = accept();
  assert.equal(state.ledger.claim().receipt.runId, w);
  // Run i reserved a third step; recovery ended it as interrupted.
  const i = accept();
  const interrupted = state.ledger.claim();
  state.ledger.finish(
    interrupted.receipt,
    { id: i, workflowId: 'notify', workflowName: 'notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'error', reused: 0, executed: 0 },
    { workflow: state.ledger.publication('notify', 1).workflow, tasks: [] },
    true,
  );
  assert.equal(state.ledger.get(i).state, 'interrupted');
  state.ledger.close();
  const db = database(path, state.organization);
  const view = db.prepare(
    `INSERT INTO effects(runId,nodeId,visit,item,key,fingerprint,mode,state,operationKey) VALUES(?,'notify',0,0,?,'fp','manual','unsent',?)`,
  );
  const shared = db.prepare(`INSERT INTO operation_effects(key,fingerprint,mode,state,runId,nodeId,visit,item) VALUES(?,'fp','manual','unsent',?,'notify',0,0)`);
  const owned = { f: randomUUID(), w: randomUUID(), i: randomUUID() };
  view.run(f, owned.f, key('op-5'));
  shared.run(key('op-5'), f);
  view.run(w, owned.w, key('op-6'));
  shared.run(key('op-6'), w);
  view.run(i, owned.i, key('op-8'));
  shared.run(key('op-8'), i);
  db.close();
  state.ledger = ledgerAt(path, state.organization);

  // Both effects are held. The finished owner's row is held with its effect; the running
  // owner's row stays unsent so the run can end.
  assert.deepEqual(reopen(), { runs: 1, effects: 2, operationEffects: 3, review: 0 });
  const { ledger } = state;
  assert.deepEqual(ledger.effects(f).map((row) => row.state), ['unknown']);
  // An interrupted owner has ended too: its row takes the decision without reopening it.
  assert.deepEqual(ledger.effects(i).map((row) => row.state), ['unknown']);
  assert.equal(ledger.reconcile(i, owned.i, 'retryKeyed', {}), false);
  assert.ok(ledger.reconcile(i, owned.i, 'notApplied', {}));
  assert.equal(ledger.get(i).state, 'interrupted');
  assert.deepEqual(ledger.effects(i).map((row) => row.state), ['unsent']);
  assert.deepEqual(ledger.effects(w).map((row) => row.state), ['unsent']);

  // A later run waits for the decision, which the finished owner's row can take.
  const g = accept();
  assert.equal(ledger.claim().receipt.runId, g);
  await assert.rejects(journal(g, 'manual', true)(0, 'request', async (k) => (keys.push(k), { from: 'g' }), { operationKey: 'op-5' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(g), 'review');
  assert.ok(ledger.reconcile(f, owned.f, 'notApplied', {}));
  assert.equal(ledger.get(f).state, 'finished');
  const [waiting] = ledger.effects(g);
  assert.ok(ledger.reconcile(g, waiting.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, g);
  assert.deepEqual(await journal(g, 'manual', true)(0, 'request', async (k) => (keys.push(k), { from: 'g' }), { operationKey: 'op-5' }), { from: 'g' });
  assert.deepEqual(keys, [key('op-5')]);

  // Run w's effect stays held after w finishes: its row then takes the decision.
  const h = accept();
  assert.equal(ledger.claim().receipt.runId, h);
  await assert.rejects(journal(h, 'manual', true)(0, 'request', async (k) => (keys.push(k), { from: 'h' }), { operationKey: 'op-6' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(h), 'review');
  ledger.finish(
    ledger.get(w),
    { id: w, workflowId: 'notify', workflowName: 'notify', mode: 'trigger', startNodeId: 'a', startedAt: 0, stoppedAt: 0, status: 'success', reused: 0, executed: 0 },
    { workflow: ledger.publication('notify', 1).workflow, tasks: [] },
  );
  assert.deepEqual(ledger.effects(w).map((row) => row.state), ['unknown']);
  assert.ok(ledger.reconcile(w, owned.w, 'notApplied', {}));
  const [held] = ledger.effects(h);
  assert.ok(ledger.reconcile(h, held.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, h);
  assert.deepEqual(await journal(h, 'manual', true)(0, 'request', async (k) => (keys.push(k), { from: 'h' }), { operationKey: 'op-6' }), { from: 'h' });
  assert.deepEqual(keys, [key('op-5'), key('op-6')]);

  // Run i's reservation is not in progress after notApplied: a later run takes it over.
  const j = accept();
  assert.equal(ledger.claim().receipt.runId, j);
  assert.deepEqual(await journal(j, 'manual', true)(0, 'request', async (k) => (keys.push(k), { from: 'j' }), { operationKey: 'op-8' }), { from: 'j' });
  assert.deepEqual(keys, [key('op-5'), key('op-6'), key('op-8')]);
});

test('a restored manual send does not take an unsent reservation from an owner that has not ended', async (t) => {
  const { state, accept, journal, reopen, path, key } = ledgerSetup(t, { scoped: true });
  const keys = [];
  const a = accept();
  state.ledger.claim();
  reopen();
  // After the restore, run h reserved the effect and is still running (its send waits out a
  // cooldown, say).
  const h = accept();
  assert.equal(state.ledger.claim().receipt.runId, h);
  state.ledger.close();
  const db = database(path, state.organization);
  db.prepare(`INSERT INTO operation_effects(key,fingerprint,mode,state,runId,nodeId,visit,item) VALUES(?,'other','manual','unsent',?,'notify',0,0)`).run(key('op-7'), h);
  db.close();
  state.ledger = ledgerAt(path, state.organization);
  const { ledger } = state;

  await assert.rejects(journal(a, 'manual', true)(0, 'request', async (k) => (keys.push(k), {}), { operationKey: 'op-7' }), /requires reconciliation/);
  assert.equal(ledger.endJournal(a), 'review');
  // Run h still owns the reservation: after notApplied, run a meets it in progress.
  const [pending] = ledger.effects(a);
  assert.ok(ledger.reconcile(a, pending.key, 'notApplied', {}));
  assert.equal(ledger.claim().receipt.runId, a);
  await assert.rejects(journal(a, 'manual', true)(0, 'request', async (k) => (keys.push(k), {}), { operationKey: 'op-7' }), /effect_in_progress/);
  assert.deepEqual(keys, []);
});
