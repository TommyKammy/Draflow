// Use a disposable database. Each run creates a fresh organization per scenario.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { NodeHost } from '../dist/host.js';
import { PostgresDatabase } from '../dist/postgres.js';
import { ExecutionLedger } from '../dist/sqlite.js';
import { event, registry, workflow } from './fixture.mjs';

const connectionString = process.env.DRAFLOW_TEST_POSTGRES;
if (!connectionString) throw Error('Set DRAFLOW_TEST_POSTGRES to a disposable database');
const rounds = 40;
const warmup = 5;
const shared = organization => ({ organization, connectionString, role: 'intake', leaseMs: 60000 });
const open = organization => new NodeHost('', { registry: registry(), shared: shared(organization), capacity: 1000 });

// Model a fixed round-trip cost per synchronous request, including time spent holding
// the advisory lock. Instrument only the benchmark process.
function instrument(delayMs) {
  const raw = PostgresDatabase.prototype.raw;
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const samples = [];
  let calls = 0;
  PostgresDatabase.prototype.raw = function (...args) {
    calls++;
    if (delayMs) Atomics.wait(flag, 0, 0, delayMs);
    return raw.apply(this, args);
  };
  return {
    samples,
    measure(name, fn) {
      calls = 0;
      const start = performance.now();
      const value = fn();
      samples.push({ name, calls, ms: performance.now() - start });
      return value;
    },
    restore() { PostgresDatabase.prototype.raw = raw; },
  };
}

function report(samples) {
  const result = {};
  for (const name of new Set(samples.map(s => s.name))) {
    const rows = samples.filter(s => s.name === name).sort((a, b) => a.ms - b.ms);
    const percentile = p => Number(rows[Math.ceil(p * rows.length) - 1].ms.toFixed(2));
    result[name] = {
      requests: rows.reduce((sum, row) => sum + row.calls, 0) / rows.length,
      p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    };
  }
  return result;
}

async function client({ organization, index, delayMs }) {
  const host = open(organization);
  const { measure, samples, restore } = instrument(delayMs);
  try {
    function cycle(i) {
      const key = index + '-' + i;
      const id = measure('accept', () => host.accept('flow', 'a', { ...event, key }));
      assert.equal(measure('receipt', () => host.receipt(id)).eventKey, key);
      assert.equal(measure('byEvent', () => host.byEvent('flow', 'a', key)).runId, id);
      assert.ok(measure('stats', () => host.stats()).queued > 0);
      assert.equal(measure('historyPage', () => host.historyPage({ workflowId: 'flow' })).items.length, 0);
    }
    for (let i = -warmup; i < 0; i++) cycle(i);
    samples.length = 0;
    parentPort.postMessage('ready');
    await once(parentPort, 'message');
    const start = performance.now();
    for (let i = 0; i < rounds; i++) cycle(i);
    parentPort.postMessage({ samples, start, end: performance.now() });
  } finally {
    restore();
    await host.close();
  }
}

async function mixed(clients, delayMs) {
  const organization = randomUUID();
  const host = open(organization);
  const workers = [];
  try {
    host.activate('flow', host.publish(workflow()));
    for (let index = 0; index < clients; index++) {
      workers.push(new Worker(new URL(import.meta.url), { workerData: { organization, index, delayMs } }));
    }
    await Promise.all(workers.map(w => once(w, 'message')));
    const results = await Promise.all(workers.map(async w => {
      w.postMessage('start');
      return (await once(w, 'message'))[0];
    }));
    const samples = results.flatMap(r => r.samples);
    const ms = Math.max(...results.map(r => r.end)) - Math.min(...results.map(r => r.start));
    assert.equal(host.stats().queued, clients * (rounds + warmup));
    console.log(JSON.stringify({
      clients, delayMs, rounds, opsPerSec: Math.round(samples.length * 1000 / ms), ...report(samples),
    }));
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
    await host.close();
  }
}

function recovery(delayMs) {
  const ledger = new ExecutionLedger('', 4000000, 8, shared(randomUUID()));
  try {
    const revision = ledger.publish(workflow());
    for (let i = 0; i < 32; i++) {
      const id = ledger.accept('flow', 'a', { ...event, key: String(i) }, 100, 10000, () => {}, revision);
      assert.equal(ledger.claim().receipt.runId, id);
    }
    const { samples, measure, restore } = instrument(delayMs);
    try {
      for (let i = 0; i < rounds; i++) measure('recover', () => ledger.recover());
      assert.equal(ledger.stats().interrupted, 0);
      console.log(JSON.stringify({ active: 32, delayMs, rounds, ...report(samples) }));
    } finally { restore(); }
  } finally { ledger.close(); }
}

if (isMainThread) {
  for (const delayMs of [0, 2]) {
    await mixed(1, delayMs);
    await mixed(4, delayMs);
    recovery(delayMs);
  }
} else await client(workerData);
