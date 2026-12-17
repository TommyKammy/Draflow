import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { waitNode } from '@draflow/nodes';
import { NodeHost } from '../dist/host.js';
import { event, registry, until, workflow } from './fixture.mjs';

test('bounded history and opt-in expiry preserve receipts, other workflows and active waits', async t => {
  const organization = randomUUID();
  const connectionString = process.env.DRAFLOW_TEST_POSTGRES;
  const dir = mkdtempSync(join(tmpdir(), 'draflow-retention-'));
  const open = () => new NodeHost(join(dir, 'ledger.db'), {
    organization,
    registry: registry().registerAll([waitNode]),
    clock: { now: () => 100, sleep: async () => {} },
    ...(connectionString && { shared: { organization, connectionString, pollMs: 50 } }),
  });
  let host = open();
  t.after(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const workflowId = 'flow';
  host.activate(workflowId, host.publish(workflow()));
  host.activate('other', host.publish({ ...workflow(), id: 'other' }));
  const ids = ['a', 'b', 'c'].map(key => host.accept(workflowId, 'a', { ...event, key }, { keepKey: true }));
  const other = host.accept('other', 'a', event);
  await until(() => [...ids, other].every(id => host.receipt(id).state === 'finished'));
  const wait = workflow();
  Object.assign(wait.nodes[2], { type: 'draflow.wait', parameters: { mode: 'event', dueAt: Date.now() + 600000 } });
  host.activate(workflowId, host.publish(wait));
  const live = host.accept(workflowId, 'a', event);
  await until(() => host.receipt(live).state === 'waiting');
  const query = { workflowId, status: 'success', limit: 2 };
  const page = host.historyPage(query);
  assert.equal(page.items.length, 2);
  assert.equal(page.next.startedAt, 100);
  const rest = host.historyPage({ ...query, before: page.next });
  assert.equal(rest.next, null);
  assert.deepEqual([...page.items, ...rest.items].map(item => item.id), [...ids].sort().reverse());
  for (const limit of [null, 0, -1, 1.1, 501, '2']) {
    assert.throws(() => host.historyPage({ workflowId, limit }));
    assert.throws(() => host.pruneHistory({ workflowId, retentionMs: 1, apply: true, limit }));
  }
  assert.throws(() => host.historyPage({ workflowId, before: { startedAt: 100 } }));
  assert.throws(() => host.historyPage({ workflowId, status: 'unknown' }));
  for (const retentionMs of [undefined, null, 0, -1, 1.2, '1', Infinity])
    assert.throws(() => host.pruneHistory({ workflowId, retentionMs, apply: true }));
  assert.throws(() => host.pruneHistory({ workflowId, retentionMs: 1, apply: 'false' }));
  assert.deepEqual(host.pruneHistory({ workflowId, retentionMs: 86400000, apply: true }).ids, []);
  const policy = { workflowId, retentionMs: 1, limit: 2 };
  await until(() => host.pruneHistory(policy).hasMore);
  const preview = host.pruneHistory(policy);
  assert.equal(preview.deleted, 0);
  assert.equal(host.historyPage({ workflowId }).items.length, 4);
  const first = host.pruneHistory({ ...policy, apply: true });
  assert.deepEqual(first.ids, preview.ids);
  assert.equal(first.deleted, 2);
  assert.equal(first.hasMore, true);
  const last = host.pruneHistory({ ...policy, apply: true });
  assert.equal(last.deleted, 1);
  assert.equal(last.hasMore, false);
  await host.close();
  host = open();
  assert.deepEqual(host.historyPage({ workflowId }).items.map(row => row.id), [live]);
  assert.equal(host.receipt(live).state, 'waiting');
  assert.ok(await host.history.get('other', other));
  assert.equal(await host.history.get(workflowId, ids[0]), null);
  assert.equal(host.receipt(ids[0]).outcome, 'success');
  assert.equal(host.accept(workflowId, 'a', { ...event, key: 'a' }, { keepKey: true }), ids[0]);
  assert.equal(host.pruneHistory({ ...policy, apply: true }).deleted, 0);
});
