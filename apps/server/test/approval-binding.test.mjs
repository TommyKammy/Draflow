// H1a-01 (ADR 0003): an approval wait is a host-handled wait saved together with its
// binding. No token, timer or operator path can resume it. Runs on SQLite, and on
// PostgreSQL when DRAFLOW_TEST_POSTGRES is set. The create request is covered by
// approval-create.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { createWebhookServer } from '../dist/webhook.js';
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
/**
 * Suspends on whatever request its item carries, so the ledger's own checks and binding
 * rules can be tested apart from the approval node. Its `dueAt` is ignored: the host's
 * `approvalQueryMs` decides.
 */
const approvalWait = {
  type: 'test.approvalWait',
  version: 1,
  meta: { category: 'human', label: 'Approval wait' },
  ports: { inputs: [{ type: 'main', required: true }], outputs: [{ type: 'main' }] },
  parameters: [],
  pinnable: false,
  wait: (ctx) => ({ mode: 'host', kind: 'approval', dueAt: 0, request: ctx.items[0].json.request }),
  execute: (ctx) => [...ctx.items],
};
const registry = new NodeRegistry().registerAll([...standardNodes, trigger, approvalWait]);

const flow = {
  schema: 'draflow/v1',
  id: 'approval',
  name: 'Approval binding',
  settings: {},
  nodes: [
    { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position: { x: 0, y: 0 } },
    { id: 'approve', name: 'approve', type: 'test.approvalWait', typeVersion: 1, parameters: {}, position: { x: 0, y: 0 } },
  ],
  connections: [{ id: 'e', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'approve', port: 'main', index: 0 } }],
};
const request = (overrides = {}) => ({
  operationId: 'op-' + randomUUID(),
  approvalStepId: 'manager',
  occurrence: 1,
  policyId: 'due-change',
  policyRevision: 3,
  ...overrides,
});
/** A host that never answers a create request, so bindings keep their saved state. */
const port = {
  create: (_request, _key, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  query: async () => ({ status: 'pending' }),
  cancel: async () => ({ status: 'canceled' }),
};

function setup(t, { approvals = port, organization = randomUUID() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'draflow-approval-'));
  const path = join(dir, 'host.db');
  const hosts = [];
  t.after(async () => {
    for (const host of hosts) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = (options = {}) => {
    const host = new NodeHost(path, {
      organization,
      registry,
      ...(approvals && { approvals }),
      ...(process.env.DRAFLOW_TEST_POSTGRES && {
        shared: { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 },
      }),
      ...options,
    });
    hosts.push(host);
    return host;
  };
  return { open, organization };
}
function start(host, req) {
  return host.accept('approval', 'a', { key: randomUUID(), items: [{ json: { request: req } }] });
}

test('an approval wait saves its binding with a key fixed by organization and request', async (t) => {
  const { open, organization } = setup(t);
  const host = open({ approvalQueryMs: 3_600_000 });
  host.activate('approval', host.publish(flow));
  const req = request();
  const before = Date.now();
  const id = start(host, req);
  // The host sends the create request right after saving; this port never answers it.
  await until(() => host.approvalBinding(id)?.createState === 'sent');
  const after = Date.now();

  const binding = host.approvalBinding(id);
  const queryAt = Number(binding.queryAt);
  assert.ok(queryAt >= before + 3_600_000 && queryAt <= after + 3_600_000, 'the host setting decides the query time');
  assert.deepEqual(
    {
      ...binding,
      occurrence: Number(binding.occurrence),
      policyRevision: Number(binding.policyRevision),
      queryAt,
      queryFailures: Number(binding.queryFailures),
    },
    {
      ...req,
      runId: id,
      idempotencyKey: createHash('sha256')
        .update(JSON.stringify([organization, req.operationId, req.approvalStepId, req.occurrence]))
        .digest('hex'),
      requestId: null,
      createState: 'sent',
      decision: null,
      cancelState: null,
      queryAt,
      queryFailures: 0,
    },
  );
  assert.deepEqual(host.transitions(id).map((row) => row.reason), ['waiting:host:approval']);
});

// H-A04, X-10: no generic resume (token, timer, operator) reaches an approval wait.
test('no token, timer or operator path can resume an approval wait', async (t) => {
  let now = Date.now();
  const { open, organization } = setup(t);
  const host = open({
    approvalQueryMs: 1_000,
    scheduleClock: { now: () => now, arm: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); } },
  });
  host.activate('approval', host.publish(flow));
  const id = start(host, request());
  await until(() => host.receipt(id).state === 'waiting');

  // waitInfo hides it, so resolveWait has nothing to match.
  assert.equal(host.waitInfo(id), undefined);
  assert.equal(host.resolveWait(id, '', 'event', { decision: 'approved' }), false);
  assert.equal(host.resolveWait(id, '', 'canceled', {}), false);

  // The webhook resume endpoint answers 404 for any token.
  const server = createWebhookServer(host, { signingKey: 'test' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/resume/${id}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${randomUUID()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'approved' }),
  });
  assert.equal(response.status, 404);

  // The operator console offers no resume, and refuses one.
  const admin = { organization, actor: 'admin', role: 'admin' };
  const detail = host.operate(admin, { op: 'detail', id });
  assert.equal(detail.guidance.actions.some((action) => action.op === 'resume'), false);
  assert.throws(
    () => host.operate(admin, { op: 'resume', target: id, reason: 'incident-recovery', request: randomUUID(), version: detail.version }),
    (error) => error.status === 409,
  );

  // Past its query time, no scheduler tick expires it.
  now += 60_000;
  host.activate('approval', host.publish(flow));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(host.receipt(id).state, 'waiting');
  assert.deepEqual(host.transitions(id).map((row) => row.reason), ['waiting:host:approval']);
});

test('a host without the approvals port fails approval waits, and approvals need an organization', async (t) => {
  const { open } = setup(t, { approvals: null });
  const host = open();
  host.activate('approval', host.publish(flow));
  const id = start(host, request());
  await until(() => host.receipt(id).outcome === 'error');
  // The wait is refused while it is being saved, so the error belongs to the run.
  assert.match((await host.history.get('approval', id)).error.message, /does not handle "approval" waits/);

  assert.throws(() => new NodeHost(':memory:', { registry, approvals: port }), /require an organization/);
});

test('an invalid request fails the run instead of waiting', async (t) => {
  const { open } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const id = start(host, { ...request(), approver: 'u1' });
  await until(() => host.receipt(id).outcome === 'error');
  assert.equal(host.approvalBinding(id), undefined);
});

// H-A02: one host request is never waited on by two bindings.
test('the binding survives a restart, and one request cannot be waited on twice', async (t) => {
  const { open } = setup(t);
  let host = open();
  host.activate('approval', host.publish(flow));
  const req = request();
  const first = start(host, req);
  await until(() => host.receipt(first).state === 'waiting');
  await host.close();

  host = open();
  assert.equal(host.receipt(first).state, 'waiting');
  assert.equal(host.approvalBinding(first).operationId, req.operationId);

  // A second run on the same request while the first waits is a conflict.
  const second = start(host, req);
  await until(() => host.receipt(second).outcome === 'error');
  // So is the same request under another policy.
  const third = start(host, { ...req, policyRevision: 4 });
  await until(() => host.receipt(third).outcome === 'error');
  for (const id of [second, third]) {
    assert.match((await host.history.get('approval', id)).error.message, /Approval binding conflict/);
  }
  assert.equal(host.approvalBinding(first).runId, first);
});

test('a new run takes over a request once the run that waited on it has finished', async (t) => {
  const { open } = setup(t);
  const host = open();
  host.activate('approval', host.publish(flow));
  const req = request();
  const first = start(host, req);
  await until(() => host.receipt(first).state === 'waiting');
  const { idempotencyKey } = host.approvalBinding(first);
  host.cancel(first);
  await until(() => host.receipt(first).state === 'finished');

  const again = start(host, req);
  await until(() => host.receipt(again).state === 'waiting');
  const binding = host.approvalBinding(again);
  assert.equal(binding.runId, again);
  // Same request, same key: the host will return the request it already created.
  assert.equal(binding.idempotencyKey, idempotencyKey);
});

test(
  // X-08: an older shared ledger upgrades in place, keeping its waits.
  'a version 6 shared ledger upgrades through version 7 with the binding table',
  { skip: !process.env.DRAFLOW_TEST_POSTGRES },
  async (t) => {
    const { default: pg } = await import('pg');
    const organization = randomUUID();
    const schema = 'df_' + createHash('sha256').update(organization).digest('hex').slice(0, 56);
    const shared = { organization, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 };
    await new NodeHost(':memory:', { organization, registry, shared }).close();

    // Put the ledger back to how a version 6 host left it.
    const client = new pg.Client({ connectionString: process.env.DRAFLOW_TEST_POSTGRES });
    await client.connect();
    t.after(() => client.end());
    await client.query(`DROP TABLE ${schema}.approval_bindings; UPDATE ${schema}.ledger_version SET version=6`);

    const host = new NodeHost(':memory:', { organization, registry, shared, approvals: port });
    t.after(() => host.close());
    const { rows } = await client.query(`SELECT version FROM ${schema}.ledger_version`);
    assert.equal(rows[0].version, LEDGER_VERSION);
    host.activate('approval', host.publish(flow));
    const id = start(host, request());
    await until(() => host.receipt(id).state === 'waiting');
    assert.equal(host.approvalBinding(id).runId, id);
  },
);
