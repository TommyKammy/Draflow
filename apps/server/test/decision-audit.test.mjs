import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { hostCommandNode } from '@draflow/host-command';
import { NodeHost } from '../dist/host.js';
import { SqliteDecisionArchive } from '../dist/decision-audit.js';
import { hostEventTrigger } from '../dist/workflow-worker.js';
import { approvalNode, approvalFlow, edge, node } from './operator-approval-fixture.mjs';
import { until } from './fixture.mjs';

const postgres = process.env.DRAFLOW_TEST_POSTGRES;
const start = node('a', hostEventTrigger.type, {}, 0);
const event = () => ({ key: randomUUID(), items: [{ json: { operationId: 'op-1', n: 4, note: 'private-event' } }] });
const flow = (nodes, connections, settings = {}) => ({
  schema: 'draflow/v1', id: 'audit', name: 'Audit', settings, nodes: [start, ...nodes], connections,
});
const branch = (threshold = 3) => flow([
  node('check', 'draflow.if', {
    conditions: { combinator: 'and', conditions: [{ left: '={{ $json.n }}', operator: 'gt', right: threshold }] },
  }),
  node('yes', 'draflow.noOp'), node('no', 'draflow.noOp'),
], [edge('a', 'check'), edge('check', 'yes'), edge('check', 'no', 1)], { determinism: 'strict' });

function setup(t) {
  const organization = randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'draflow-audit-'));
  const path = join(dir, 'ledger.db');
  const archive = new SqliteDecisionArchive(join(dir, 'archive.db'));
  const decisionAudit = { archive, buildId: 'test-build-1', workflowIds: ['audit'], retentionMs: 60_000 };
  const registry = new NodeRegistry().registerAll([...standardNodes, hostEventTrigger, approvalNode, hostCommandNode]);
  let host;
  const open = (extra = {}) => {
    host = new NodeHost(path, {
      registry, organization, maxDetailBytes: 0, decisionAudit,
      ...(postgres && { shared: { organization, connectionString: postgres, pollMs: 50 } }), ...extra,
    });
    return host;
  };
  t.after(async () => {
    await host?.close();
    archive.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { open, organization, decisionAudit, archive, path, registry };
}

async function run(host, workflow) {
  host.activate('audit', host.publish(workflow));
  const id = host.accept('audit', 'a', event());
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.receipt(id).outcome, 'success');
  return id;
}

test('the archived input survives detail truncation and republication, original and changed routes compare independently', async t => {
  const { open, path, decisionAudit } = setup(t);
  const host = open();
  const id = await run(host, branch());
  const { evidence, digest } = host.decisionEvidence(id);
  assert.equal(evidence.items[0].json.note, 'private-event');
  assert.equal(evidence.environment.buildId, 'test-build-1');
  assert.equal(evidence.result.steps[1].reasons[0].code, 'condition');
  assert.ok(!JSON.stringify(await host.history.get('audit', id))?.includes('private-event'));
  evidence.items[0].json.n = 0;
  const revision = host.publish(branch(10));
  host.activate('audit', revision);
  assert.deepEqual(await host.replayDecision(id), { status: 'matched', revision: 1, comparedRevision: 1, differences: [] });
  const changed = await host.replayDecision(id, revision);
  assert.equal(changed.status, 'different');
  for (const field of ['route', 'reasons', 'order']) assert.ok(changed.differences.some(d => d.field === field), field);
  assert.ok(!JSON.stringify(changed).includes('private-event'));
  assert.equal((await host.replayDecision(id, 999)).status, 'unavailable');
  await host.close();
  if (!postgres) {
    const db = new DatabaseSync(path, { readOnly: true });
    const row = db.prepare('SELECT payload, decisionRef FROM runs WHERE runId=?').get(id);
    assert.equal(row.payload, null);
    assert.equal(JSON.parse(row.decisionRef).digest, digest);
    assert.ok(!row.decisionRef.includes('private-event'));
    db.close();
  }
  const next = open({ decisionAudit: { ...decisionAudit, buildId: 'test-build-2' } });
  assert.deepEqual(await next.replayDecision(id), { status: 'unavailable', reason: 'environment' });
});

test('approval receipt and refused revalidation survive restart, replay never creates an approval or executes a command', async t => {
  const { open, organization } = setup(t);
  const calls = [];
  const ports = {
    approvals: {
      async create() { calls.push('create'); return { status: 'created', requestId: 'req-1' }; },
      async query() { return { status: 'pending' }; },
      async cancel() { throw new Error('unexpected'); },
    },
    commands: {
      async execute() { calls.push('execute'); return { status: 'refused', reason: 'stale_version' }; },
      async result() { return { status: 'unknown' }; },
    },
  };
  const workflow = flow([
    approvalFlow.nodes[1], node('apply', 'draflow.hostCommand', {
      commandType: 'apply', step: 'commit', operationId: '={{ $json.operationId }}', input: { version: '={{ $json.n }}' },
    }), node('refused', 'draflow.noOp'),
  ], [edge('a', 'approve'), edge('approve', 'apply'), edge('apply', 'refused', 1)]);
  const first = open(ports);
  first.activate('audit', first.publish(workflow));
  const id = first.accept('audit', 'a', event());
  await until(() => first.approvalBinding(id)?.createState === 'confirmed');
  await first.close();
  const host = open(ports);
  const decision = {
    requestId: 'req-1', operationId: 'op-1', approvalStepId: 'manager', occurrence: 1, result: 'approved',
    decidedAt: Date.now(), recordRef: 'record-1',
  };
  assert.equal(host.acceptApprovalDecision({ organization, eventId: 'event-1', decision }).status, 'resumed');
  await until(() => host.receipt(id).state === 'finished');
  const { evidence } = host.decisionEvidence(id);
  assert.equal(evidence.waits[0].response.data.recordRef, 'record-1');
  assert.equal(evidence.waits[1].request.request.input.version, 4);
  assert.equal(evidence.waits[1].response.data.outcome.reason, 'stale_version');
  assert.equal(evidence.result.steps.at(-1).nodeId, 'refused');
  assert.equal((await host.replayDecision(id)).status, 'matched');
  workflow.nodes[2].parameters.input.version = 5;
  const changed = await host.replayDecision(id, host.publish(workflow));
  assert.deepEqual(changed.differences, [{ nodeId: 'apply', runIndex: 0, field: 'arguments' }]);
  assert.deepEqual(calls, ['create', 'execute']);
});

test('journal replay consumes the exact response, never sends or archives headers, rejects a changed payload', async t => {
  const { open } = setup(t);
  let calls = 0;
  const host = open({ fetch: async () => { calls++; return Response.json({ answer: 'external-result' }); } });
  const workflow = flow([
    { ...node('notify', 'draflow.httpRequest', {
      delivery: 'keyed', method: 'POST', url: 'https://receiver.test/notify', headers: { 'X-Test': 'private-header' },
      body: { text: '={{ $json.note }}' }, operationKey: '={{ $json.operationId }}',
    }), typeVersion: 2 },
    node('done', 'draflow.noOp'),
  ], [edge('a', 'notify'), edge('notify', 'done')]);
  const id = await run(host, workflow);
  const { evidence } = host.decisionEvidence(id);
  assert.equal(evidence.http[0].result.answer, 'external-result');
  assert.ok(!JSON.stringify(evidence).includes('private-header'));
  assert.equal((await host.replayDecision(id)).status, 'matched');
  workflow.nodes[1].parameters.body.text = 'other';
  const changed = await host.replayDecision(id, host.publish(workflow));
  assert.deepEqual(changed.differences, [{ nodeId: 'notify', runIndex: 0, field: 'arguments' }]);
  assert.equal(calls, 1);
});

test('a recorded HTTP retry archives each successful item once and replays without sending', async t => {
  const { open } = setup(t);
  const sends = [];
  const host = open({
    fetch: async (_url, init) => {
      const { item } = JSON.parse(init.body);
      sends.push(item);
      if (sends.length === 2) return new Response('try again', { status: 503 });
      return Response.json({ item, attempt: sends.length });
    },
  });
  const workflow = flow([{
    ...node('notify', 'draflow.httpRequest', {
      delivery: 'keyed', method: 'POST', url: 'https://receiver.test/notify', body: { item: '={{ $json.item }}' },
    }),
    typeVersion: 2,
    settings: { retryOnFail: true, maxTries: 2, waitBetweenTries: 1 },
  }], [edge('a', 'notify')]);
  host.activate('audit', host.publish(workflow));
  const id = host.accept('audit', 'a', { items: [0, 1].map(item => ({ json: { item } })) });
  await until(() => host.receipt(id).state === 'finished');
  assert.equal(host.receipt(id).outcome, 'success');
  assert.deepEqual(sends, [0, 1, 1]);
  const { evidence } = host.decisionEvidence(id);
  assert.deepEqual(evidence.http.map(fact => [fact.index, fact.result.attempt]), [[0, 1], [1, 3]]);
  assert.equal((await host.replayDecision(id)).status, 'matched');
  assert.deepEqual(sends, [0, 1, 1]);
});

test('missing, modified and expired evidence is unavailable, never inferred from history', async t => {
  const { open, archive, decisionAudit } = setup(t);
  const host = open();
  const id = await run(host, branch());
  const { digest, evidence } = host.decisionEvidence(id);
  const original = archive.get(digest);
  archive.put(digest, 'replacement', evidence.expiresAt);
  assert.equal(archive.get(digest), original);
  decisionAudit.archive = { get: () => original + ' ' };
  assert.deepEqual(await host.replayDecision(id), { status: 'unavailable', reason: 'integrity' });
  decisionAudit.archive = { get: () => undefined };
  assert.deepEqual(await host.replayDecision(id), { status: 'unavailable', reason: 'missing' });
  decisionAudit.archive = archive;
  const now = t.mock.method(Date, 'now', () => evidence.expiresAt);
  try {
    assert.deepEqual(await host.replayDecision(id), { status: 'unavailable', reason: 'expired' });
    assert.equal(archive.get(digest), undefined);
    assert.equal(archive.prune(), 1);
  } finally { now.mock.restore(); }
});

test('archive failure, policy exclusions and unsupported nodes leave production runs intact', async t => {
  const { open, decisionAudit, archive, registry } = setup(t);
  const host = open();
  async function verify(workflow, reason) {
    const id = await run(host, workflow);
    assert.deepEqual(await host.replayDecision(id), { status: 'unavailable', reason });
  }
  decisionAudit.workflowIds = [];
  await verify(branch(), 'not-recorded');
  decisionAudit.workflowIds = ['audit'];
  decisionAudit.maxBytes = 32;
  await verify(branch(), 'too-large');
  delete decisionAudit.maxBytes;
  decisionAudit.archive = { put() { throw Error('archive offline'); } };
  await verify(branch(), 'storage');
  decisionAudit.archive = archive;
  const privateFlow = branch();
  privateFlow.settings.saveExecutionData = 'none';
  await verify(privateFlow, 'unsupported');
  let executed = 0;
  registry.register({
    ...registry.require('draflow.noOp', 1), type: 'custom',
    execute(ctx) { executed++; return [...ctx.items]; },
  });
  await verify(flow([node('x', 'custom')], [edge('a', 'x')]), 'unsupported');
  assert.equal(executed, 1);
});

test('losing a checkpoint archive cannot silently produce a new complete record', async t => {
  const { open, decisionAudit, archive } = setup(t);
  const host = open();
  const workflow = flow([node('wait', 'draflow.wait', { dueAt: Date.now() + 60_000 })], [edge('a', 'wait')]);
  host.activate('audit', host.publish(workflow));
  const id = host.accept('audit', 'a', event());
  await until(() => host.receipt(id).state === 'waiting');
  decisionAudit.archive = { get: () => undefined, put: archive.put.bind(archive) };
  host.resolveWait(id, host.waitInfo(id).token, 'event');
  await until(() => host.receipt(id).outcome === 'success');
  assert.deepEqual(await host.replayDecision(id), { status: 'unavailable', reason: 'missing' });
});

test('the 51st decision is compared even when the same output and the 50 visible hints agree', async t => {
  const { open } = setup(t);
  const host = open({ limits: { maxItemsPerNode: 100 } });
  const original = branch('={{ $json.minimum }}');
  host.activate('audit', host.publish(original));
  const items = Array.from({ length: 51 }, (_, i) => ({ json: { n: 5, minimum: 1, updated: i === 50 ? 2 : 1 } }));
  const id = host.accept('audit', 'a', { key: randomUUID(), items });
  await until(() => host.receipt(id).outcome === 'success');
  const { evidence } = host.decisionEvidence(id);
  assert.equal(evidence.effectiveLimits.maxItemsPerNode, 100);
  assert.equal(evidence.result.steps[1].reasons.length, 50);
  assert.equal(evidence.decisions.length, 51);
  assert.equal((await host.replayDecision(id)).status, 'matched');
  const compared = await host.replayDecision(id, host.publish(branch('={{ $json.updated }}')));
  assert.deepEqual(compared.differences, [{ nodeId: 'check', runIndex: 0, field: 'reasons' }]);
});

test('a large input cannot be archived repeatedly across waits beyond the total byte budget', async t => {
  const { open, decisionAudit } = setup(t);
  decisionAudit.maxBytes = 32_000;
  const host = open();
  const workflow = flow([node('wait', 'draflow.wait', { dueAt: Date.now() + 60_000 })], [edge('a', 'wait')]);
  host.activate('audit', host.publish(workflow));
  const id = host.accept('audit', 'a', { items: [{ json: { text: 'x'.repeat(20_000) } }] });
  await until(() => host.receipt(id).state === 'waiting');
  host.resolveWait(id, host.waitInfo(id).token, 'event');
  await until(() => host.receipt(id).outcome === 'success');
  assert.deepEqual(await host.replayDecision(id), { status: 'unavailable', reason: 'too-large' });
});

test('the order of external steps matters even when the requests are identical', async t => {
  const { open } = setup(t);
  let sends = 0;
  const host = open({ fetch: async () => { sends++; return Response.json({ ok: 1 }); } });
  const post = id => ({
    ...node(id, 'draflow.httpRequest', { delivery: 'manual', method: 'POST', url: 'https://receiver.test/notify' }),
    typeVersion: 2,
  });
  const sequence = (first, second) => flow([post('x'), post('y')], [edge('a', first), edge(first, second)]);
  const id = await run(host, sequence('x', 'y'));
  assert.equal((await host.replayDecision(id)).status, 'matched');
  const changed = await host.replayDecision(id, host.publish(sequence('y', 'x')));
  assert.deepEqual(changed.differences, [{ nodeId: 'y', runIndex: 0, field: 'order' }]);
  assert.equal(sends, 2);
});
