import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { OwnershipLost, PostgresDatabase } from '../dist/postgres.js';
import { ExecutionLedger, QueueFull } from '../dist/sqlite.js';
import { event, workflow } from './fixture.mjs';

const connectionString = process.env.DRAFLOW_TEST_POSTGRES;
const pg = { skip: !connectionString };

function open(t, organization = randomUUID()) {
  const ledger = new ExecutionLedger('', 4000000, 8, { organization, connectionString, leaseMs: 60000 });
  t.after(() => ledger.close());
  return ledger;
}

test('standalone reads see committed data while another session holds the writer lock', pg, t => {
  const org = randomUUID();
  const writer = open(t, org);
  const reader = open(t, org);
  const revision = writer.publish(workflow());
  const id = writer.accept('flow', 'a', event, 10, 10000, () => {}, revision);
  const db = reader.shared;
  db.raw("SET lock_timeout='100ms'");
  writer.shared.atomic(() => {
    writer.claim();
    assert.equal(writer.get(id).state, 'running', 'nested reads see their own writes');
    assert.equal(reader.get(id).state, 'queued');
    assert.equal(reader.byEvent('flow', 'a', event.key).runId, id);
    assert.equal(reader.stats().queued, 1);
    assert.deepEqual(reader.historyPage({ workflowId: 'flow' }).items, []);
    assert.throws(() => reader.claim(), /lock timeout/);
  });
  assert.equal(reader.get(id).state, 'running');
  db.lease.run({ id, generation: 1 }, () => {
    assert.throws(() => reader.get(id), OwnershipLost);
    assert.throws(() => reader.byEvent('flow', 'a', event.key), OwnershipLost);
    assert.throws(() => reader.stats(), OwnershipLost);
    assert.throws(() => reader.historyPage({ workflowId: 'flow' }), OwnershipLost);
  });
});

test('receipt, event lookup, stats and history each use one database request', pg, async t => {
  const ledger = open(t);
  const revision = ledger.publish(workflow());
  const id = ledger.accept('flow', 'a', event, 10, 10000, () => {}, revision);
  const spy = t.mock.method(ledger.shared, 'raw');
  assert.equal(ledger.get(id).runId, id);
  assert.equal(ledger.byEvent('flow', 'a', event.key, 'trigger').runId, id);
  assert.equal(ledger.byEvent('flow', 'a', event.key, 'webhook'), undefined);
  assert.ok(ledger.stats().oldestQueuedMs >= 0);
  assert.equal(ledger.historyPage({ workflowId: 'flow' }).next, null);
  assert.deepEqual(await ledger.history.list('flow'), []);
  assert.equal(spy.mock.callCount(), 6);
});

test('one admission snapshot checks duplicate keys before capacity and uses the ledger clock', pg, t => {
  const ledger = open(t);
  const revision = ledger.publish(workflow());
  const accept = input => ledger.accept('flow', 'a', input, 1, 0, () => {}, revision);
  const before = ledger.shared.now();
  const spy = t.mock.method(ledger.shared, 'raw');
  const id = accept(event);
  assert.equal(spy.mock.callCount(), 5, 'begin and lock, admission, run, delivery, commit');
  const receipt = ledger.get(id);
  assert.ok(receipt.acceptedAt >= before && receipt.acceptedAt <= ledger.shared.now());
  assert.equal(accept(event), id, 'a queued run keeps the key beyond its TTL');
  assert.throws(() => accept({ ...event, mode: 'webhook' }), QueueFull);
  assert.throws(() => accept({ items: event.items }), QueueFull);
  ledger.shared.atomic(() => ledger.shared.raw("UPDATE runs SET state='finished'"));
  const next = accept(event);
  assert.notEqual(next, id);
  assert.equal(ledger.byEvent('flow', 'a', event.key).runId, next);
});

test('recovery checks live leases in one query and takes only missing or expired leases', pg, t => {
  const ledger = open(t);
  const revision = ledger.publish(workflow());
  const ids = [];
  const spy = t.mock.method(ledger.shared, 'raw');
  function cost() {
    spy.mock.resetCalls();
    ledger.recover();
    return spy.mock.callCount();
  }
  const empty = cost();
  for (let i = 0; i < 8; i++) {
    const id = ledger.accept('flow', 'a', { ...event, key: String(i) }, 10, 10000, () => {}, revision);
    assert.equal(ledger.claim().receipt.runId, id);
    ids.push(id);
  }
  assert.equal(cost(), empty);
  ledger.shared.raw('DELETE FROM leases WHERE id=$1', [ids[0]]);
  ledger.shared.raw('UPDATE leases SET expires=0 WHERE id=$1', [ids[1]]);
  ledger.recover();
  assert.deepEqual(ids.map(id => ledger.get(id).state), ['interrupted', 'interrupted', ...Array(6).fill('running')]);
});

for (const phase of ['lock', 'body', 'commit']) {
  test('rollback failure preserves the original error during ' + phase + ' and discards the session', pg, async t => {
    const db = new PostgresDatabase({ connectionString, organization: randomUUID() });
    t.after(() => db.close());
    const original = Error('original ' + phase);
    const raw = db.raw.bind(db);
    const disconnected = t.mock.fn();
    db.onDisconnect = disconnected;
    t.mock.method(db, 'raw', (sql, values) => {
      if (phase === 'lock' && sql.includes('pg_advisory_xact_lock')) throw original;
      if (phase === 'commit' && sql === 'COMMIT') throw original;
      if (sql === 'ROLLBACK') throw Error('rollback failed');
      return raw(sql, values);
    });
    assert.throws(() => db.atomic(() => {
      if (phase === 'body') throw original;
    }), error => error === original);
    await Promise.resolve();
    assert.equal(disconnected.mock.callCount(), 1);
    assert.throws(() => db.now(), /Closed PostgreSQL session/);
  });
}

test('a statement timeout rolls back cleanly and leaves the session usable', pg, t => {
  const db = open(t).shared;
  assert.throws(() => db.atomic(() => {
    db.raw("SET LOCAL statement_timeout='25ms'");
    db.raw('SELECT pg_sleep(1)');
  }), /statement timeout/);
  assert.equal(db.atomic(() => db.raw('SELECT 42 AS answer').rows[0].answer), 42);
});

test('a bridge timeout reports an uncertain outcome and never attempts rollback on the closed session', pg, async t => {
  const db = open(t).shared;
  const disconnected = t.mock.fn();
  db.onDisconnect = disconnected;
  const rollback = t.mock.method(db, 'rollback');
  assert.throws(() => db.atomic(() => {
    // Exercise the actual timeout branch without blocking this test for 20 seconds.
    t.mock.method(Atomics, 'wait', () => 'timed-out', { times: 1 });
    db.raw('SELECT pg_sleep(0.1)');
  }), /transaction outcome requires verification/);
  await Promise.resolve();
  assert.equal(rollback.mock.callCount(), 0);
  assert.equal(disconnected.mock.callCount(), 1);
  assert.throws(() => db.now(), /Closed PostgreSQL session/);
});

test('two admissions agree on checked content even at capacity, and expiry replaces the fingerprint', pg, t => {
  const org = randomUUID();
  const first = open(t, org);
  const other = open(t, org);
  const revision = first.publish(workflow());
  const admit = (ledger, input) => ledger.accept('flow', 'a', input, 1, 0, () => true, revision);
  const changed = { ...event, items: [{ json: { order: 43 } }] };
  const id = admit(first, event);
  assert.throws(() => admit(other, changed), /event_id_reused/);
  assert.equal(admit(other, event), id);
  first.shared.atomic(() => first.shared.raw("UPDATE runs SET state='finished',payload=NULL"));
  assert.notEqual(admit(other, changed), id);
  assert.throws(() => admit(first, event), /event_id_reused/);
});
