// C1-04 (H-A05): a separate process owns the SQLite ledger of one approval run, and kills
// itself at a phase around the binding's commit. A second process with phase `resume`
// restarts the host, waits for the binding to be confirmed and reports what the ledger holds.
// The approval host keeps its requests in files beside the ledger, so they outlive the kill.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { approvalNode } from '@draflow/human-task';
import { NodeHost } from '../dist/host.js';
import { until } from './fixture.mjs';

const [db, phase] = process.argv.slice(2);
const kill = () => process.kill(process.pid, 'SIGKILL');
const lines = (path) => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [];

const trigger = {
  type: 'event',
  version: 1,
  meta: { category: 'trigger', label: 'Event' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
};
// The node's wait is what the host saves with the binding, in one transaction.
const approval = {
  ...approvalNode,
  wait(ctx) {
    if (phase === 'before-binding') kill();
    return approvalNode.wait(ctx);
  },
};
const registry = new NodeRegistry().registerAll([...standardNodes, trigger, approval]);

/** One request per idempotency key, as the proposal's host keeps it (H-A05). */
const approvals = {
  async create(request, key) {
    appendFileSync(db + '.creates', JSON.stringify({ key }) + '\n');
    if (phase === 'after-binding') kill();
    const known = lines(db + '.requests').find((entry) => entry.key === key);
    const requestId = known?.requestId ?? 'req-' + lines(db + '.requests').length;
    if (!known) appendFileSync(db + '.requests', JSON.stringify({ key, requestId, operationId: request.operationId }) + '\n');
    // The host committed the request, and its answer is lost with the process.
    if (phase === 'after-create') kill();
    return { status: 'created', requestId };
  },
  query: async () => ({ status: 'pending' }),
  cancel: async () => ({ status: 'canceled' }),
};

const position = { x: 0, y: 0 };
const flow = {
  schema: 'draflow/v1',
  id: 'approval',
  name: 'Approval',
  settings: {},
  nodes: [
    { id: 'a', name: 'a', type: 'event', typeVersion: 1, parameters: {}, position },
    {
      id: 'approve', name: 'approve', type: 'draflow.approval', typeVersion: 1, position,
      parameters: { operationId: 'op-1', approvalStepId: 'manager', policyId: 'due-change', policyRevision: 3 },
    },
    ...['approved', 'rejected', 'expired', 'canceled'].map((id) => ({ id, name: id, type: 'draflow.noOp', typeVersion: 1, parameters: {}, position })),
  ],
  connections: ['approved', 'rejected', 'expired', 'canceled'].map((id, index) => ({
    id, from: { node: 'approve', port: 'main', index }, to: { node: id, port: 'main', index: 0 },
  })).concat([{ id: 'start', from: { node: 'a', port: 'main', index: 0 }, to: { node: 'approve', port: 'main', index: 0 } }]),
};

// What the host held when the process died, read before the restarted host sends anything.
const requestsAtStart = lines(db + '.requests').length;
const host = new NodeHost(db, { organization: 'c1-04', registry, approvals });
if (phase === 'resume') {
  const first = host.byEvent('approval', 'a', 'delivery')?.runId;
  if (!first) throw new Error('The run was not accepted before the kill');
  // What the restart left: a run killed before its binding committed has no wait to resume,
  // so recovery ends it, and the host has no request (§7.8). Re-running creates one.
  const restarted = { state: host.receipt(first).state, binding: host.approvalBinding(first) !== undefined, requests: requestsAtStart };
  const id = restarted.binding ? first : host.accept('approval', 'a', { key: 'retry', items: [{ json: {} }] });
  await until(() => host.approvalBinding(id)?.createState === 'confirmed', 20_000);
  const binding = host.approvalBinding(id);
  await host.close();
  const ledger = new DatabaseSync(db, { readOnly: true });
  const count = (table) => Number(ledger.prepare(`SELECT count(*) AS n FROM ${table}`).get().n);
  console.log(JSON.stringify({ restarted, rerun: id !== first, runs: count('runs'), bindings: count('approval_bindings'), binding }));
  ledger.close();
} else {
  host.activate('approval', host.publish(flow));
  host.accept('approval', 'a', { key: 'delivery', items: [{ json: {} }] });
  // The phase's kill comes from the run; a run that never reaches it is a failure.
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  console.error('the run did not reach ' + phase);
  process.exit(1);
}
