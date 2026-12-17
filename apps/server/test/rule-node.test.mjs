// R1b-03: the optional Rule Evaluate node runs in the persistent host. Hosts register it next
// to the standard nodes; apps/server itself does not depend on @draflow/rule-node. R2-06 adds
// a pinned decision table routed the same way, before and after a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeRegistry, parseWorkflow, serializeWorkflow } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { SqliteDecisionArchive } from '../dist/decision-audit.js';
import { createRecordedRuleNode, createRuleEvaluateNode, RULE_EVALUATE_NODE_TYPE } from '@draflow/rule-node';
import { NodeHost } from '../dist/host.js';
import { registry as fixtureRegistry, until } from './fixture.mjs';

/** The due-date change rule from the extension proposal (6.3), published as `revision`. */
function dueChange(revision) {
  return {
    definition: {
      schema: 'draflow.rule',
      schemaVersion: 1,
      id: 'due-change.long-delay-route',
      revision,
      semanticsVersion: 'strict/1',
      inputSchema: {
        id: 'due-change.approval-facts',
        revision: 1,
        fields: { delayDays: { type: 'number', integer: true, required: true, nullable: false } },
      },
      outputSchema: {
        id: 'due-change.approval-route',
        revision: 1,
        type: 'object',
        fields: { approvalRoute: { type: 'string', required: true, nullable: false } },
      },
      // Revision 4 would route every request to the project admin.
      when: { all: [{ field: 'delayDays', op: 'gte', value: revision === 3 ? 14 : 0 }] },
      then: { approvalRoute: 'projectAdmin' },
    },
    contentDigest: `sha256:due-change-${revision}`,
    dependencies: [],
  };
}

/** A host's published rules: immutable revisions, looked up exactly. */
function publishedRules(...revisions) {
  const calls = [];
  const resolve = ({ id, revision }) => {
    calls.push({ id, revision });
    return id === 'due-change.long-delay-route' && revisions.includes(revision) ? dueChange(revision) : undefined;
  };
  return { calls, resolve };
}

function node(id, type, parameters = {}) {
  return { id, type, name: id, typeVersion: 1, position: { x: 0, y: 0 }, parameters };
}
function edge(from, to, fromIndex = 0) {
  return { id: `${from}-${fromIndex}-${to}`, from: { node: from, port: 'main', index: fromIndex }, to: { node: to, port: 'main', index: 0 } };
}

/** The approval route table (ADR 0005), published as `revision`: rows, then a default. */
function routeTable(revision) {
  return {
    definition: {
      schema: 'draflow.decisionTable',
      schemaVersion: 1,
      id: 'due-change.approval-route',
      revision,
      semanticsVersion: 'strict/1',
      hitPolicy: 'first',
      inputSchema: dueChange(3).definition.inputSchema,
      outputSchema: dueChange(3).definition.outputSchema,
      rows: [
        // Revision 2 would send every delay to the workspace admin.
        { id: 'long-delay', when: { field: 'delayDays', op: 'gte', value: revision === 1 ? 14 : 0 }, then: { approvalRoute: 'workspaceAdmin' } },
        { id: 'short-delay', when: { field: 'delayDays', op: 'gte', value: 1 }, then: { approvalRoute: 'projectLead' } },
      ],
      default: { then: { approvalRoute: 'none' } },
    },
    contentDigest: `sha256:approval-route-${revision}`,
    dependencies: [],
  };
}

/** A host's published decision tables, looked up exactly like rules. */
function publishedTables(...revisions) {
  const calls = [];
  const resolve = ({ id, revision }) => {
    calls.push({ id, revision });
    return id === 'due-change.approval-route' && revisions.includes(revision) ? routeTable(revision) : undefined;
  };
  return { calls, resolve };
}

const RULE_PIN = { ruleId: 'due-change.long-delay-route', revision: 3, contentDigest: 'sha256:due-change-3' };
const TABLE_PIN = { ruleId: 'due-change.approval-route', revision: 1, contentDigest: 'sha256:approval-route-1' };

/** event → [wait] → Route (Rule Evaluate) → matched / notMatched */
function routing({ wait, pin = RULE_PIN } = {}) {
  const nodes = [
    node('a', 'event'),
    node('route', RULE_EVALUATE_NODE_TYPE, { ...pin }),
    node('matched', 'draflow.noOp'),
    node('notMatched', 'draflow.noOp'),
  ];
  const connections = [edge('route', 'matched', 0), edge('route', 'notMatched', 1)];
  if (wait === undefined) connections.push(edge('a', 'route'));
  else {
    nodes.push(node('wait', 'draflow.wait', { mode: 'event', dueAt: wait }));
    connections.push(edge('a', 'wait'), edge('wait', 'route'));
  }
  return { schema: 'draflow/v1', id: 'due-change', name: 'Due-date change routing', settings: {}, nodes, connections };
}

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'draflow-rule-node-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'host.db');
}

/** With DRAFLOW_TEST_POSTGRES, the hosts of one ledger path share a PostgreSQL ledger (P-01). */
const shared = (path) =>
  process.env.DRAFLOW_TEST_POSTGRES && { shared: { organization: path, connectionString: process.env.DRAFLOW_TEST_POSTGRES, pollMs: 50 } };

/** The one-line opt-in: the standard nodes plus the Rule Evaluate node. */
function open(t, path, rules) {
  const registry = fixtureRegistry()
    .registerAll(standardNodes)
    .register(createRuleEvaluateNode({ resolve: rules.resolve }));
  const host = new NodeHost(path, { registry, ...shared(path) });
  t.after(() => host.close());
  return host;
}

const requests = { key: 'requests', items: [{ json: { delayDays: 21, task: 'T-1' } }, { json: { delayDays: 3, task: 'T-2' } }] };

async function routed(host, runId) {
  const run = await host.history.get('due-change', runId);
  const output = run.tasks.find((row) => row.nodeId === 'route').task.output.main;
  return output.map((items) => items.map((item) => [item.json.task, item.json.rule.status, item.json.rule.output ?? null]));
}

/** Each routed item's task, status and table hit. */
async function hits(host, runId) {
  const run = await host.history.get('due-change', runId);
  const output = run.tasks.find((row) => row.nodeId === 'route').task.output.main;
  return output.map((items) => items.map((item) => [item.json.task, item.json.rule.status, item.json.rule.hit ?? null]));
}

// R-07: a pinned revision is used as published; a missing one stops the run, with no fallback.
test('a published workflow routes items by its pinned rule revision', async (t) => {
  const rules = publishedRules(3, 4);
  const host = open(t, database(t), rules);
  host.activate('due-change', host.publish(routing()));
  const id = host.accept('due-change', 'a', requests);
  await until(() => host.receipt(id).outcome === 'success');

  assert.deepEqual(await routed(host, id), [
    [['T-1', 'matched', { approvalRoute: 'projectAdmin' }]],
    [['T-2', 'notMatched', null]],
  ]);
  // Revision 4 exists, but the workflow pinned 3 and only 3 was asked for.
  assert.deepEqual(rules.calls, [{ id: 'due-change.long-delay-route', revision: 3 }]);
});

test('the publication preview walks past the rule node, which reports no external effect', (t) => {
  const host = open(t, database(t), publishedRules(3));
  // Standard local nodes report nothing, so use sinks that declare no effect: the preview
  // lists them as undeclared, which shows it reached both branches.
  const flow = routing();
  for (const sink of flow.nodes.filter((n) => n.id === 'matched' || n.id === 'notMatched')) sink.type = 'write';
  const [trigger] = host.previewPublication(flow).triggers;
  assert.deepEqual(trigger.effects.map((effect) => [effect.nodeId, effect.kind]).sort(), [
    ['a', 'undeclared'],
    ['matched', 'undeclared'],
    ['notMatched', 'undeclared'],
  ]);
});

test('the pinned reference survives a workflow JSON round trip unchanged', () => {
  const flow = routing();
  const reread = parseWorkflow(JSON.parse(serializeWorkflow(parseWorkflow(flow))));
  assert.deepEqual(reread.nodes.find((n) => n.id === 'route').parameters, flow.nodes.find((n) => n.id === 'route').parameters);
});

test('a run resumed after a restart evaluates the same pinned revision', async (t) => {
  const path = database(t);
  const first = open(t, path, publishedRules(3));
  first.activate('due-change', first.publish(routing({ wait: Date.now() + 86_400_000 })));
  const id = first.accept('due-change', 'a', requests);
  await until(() => first.receipt(id).state === 'waiting');
  await first.close();

  // A host that no longer registers the node cannot open a ledger that needs it.
  assert.throws(() => new NodeHost(path, { registry: fixtureRegistry().registerAll(standardNodes), ...shared(path) }), /requires draflow\.ruleEvaluate@1/);

  const rules = publishedRules(3, 4);
  const restarted = open(t, path, rules);
  restarted.resolveWait(id, restarted.waitInfo(id).token, 'event');
  await until(() => restarted.receipt(id).outcome === 'success');
  assert.deepEqual(await routed(restarted, id), [
    [['T-1', 'matched', { approvalRoute: 'projectAdmin' }]],
    [['T-2', 'notMatched', null]],
  ]);
  assert.deepEqual(rules.calls, [{ id: 'due-change.long-delay-route', revision: 3 }]);
});

test('a resumed run stops when its pinned revision is gone, instead of using another', async (t) => {
  const path = database(t);
  const first = open(t, path, publishedRules(3));
  first.activate('due-change', first.publish(routing({ wait: Date.now() + 86_400_000 })));
  const id = first.accept('due-change', 'a', requests);
  await until(() => first.receipt(id).state === 'waiting');
  await first.close();

  const rules = publishedRules(4);
  const restarted = open(t, path, rules);
  restarted.resolveWait(id, restarted.waitInfo(id).token, 'event');
  await until(() => restarted.receipt(id).outcome === 'error');
  const run = await restarted.history.get('due-change', id);
  const route = run.tasks.find((row) => row.nodeId === 'route').task;
  assert.equal(route.error.message, 'rule_not_found: Rule "due-change.long-delay-route" revision 3 is not available');
  assert.equal(run.tasks.some((row) => row.nodeId === 'matched' || row.nodeId === 'notMatched'), false);
  assert.deepEqual(rules.calls, [{ id: 'due-change.long-delay-route', revision: 3 }]);
});

test('an invalid input fails the run without recording the value', async (t) => {
  const host = open(t, database(t), publishedRules(3));
  host.activate('due-change', host.publish(routing()));
  const id = host.accept('due-change', 'a', { key: 'bad', items: [{ json: { delayDays: 'SECRET-21' } }] });
  await until(() => host.receipt(id).outcome === 'error');
  const run = await host.history.get('due-change', id);
  const route = run.tasks.find((row) => row.nodeId === 'route').task;
  assert.match(route.error.message, /^rule_input_invalid: .*type_mismatch \(field delayDays\)$/);
  assert.equal(JSON.stringify(route.error).includes('SECRET'), false);
  assert.equal(run.tasks.some((row) => row.nodeId === 'matched' || row.nodeId === 'notMatched'), false);
});

const tableRequests = {
  key: 'table-requests',
  items: [{ json: { delayDays: 21, task: 'T-1' } }, { json: { delayDays: 3, task: 'T-2' } }, { json: { delayDays: 0, task: 'T-3' } }],
};

test('a run resumed after a restart evaluates the same pinned decision table, rows and default', async (t) => {
  const path = database(t);
  const first = open(t, path, publishedTables(1));
  first.activate('due-change', first.publish(routing({ wait: Date.now() + 86_400_000, pin: TABLE_PIN })));
  const id = first.accept('due-change', 'a', tableRequests);
  await until(() => first.receipt(id).state === 'waiting');
  await first.close();

  // Revision 2 is published by now; the run still evaluates revision 1.
  const tables = publishedTables(1, 2);
  const restarted = open(t, path, tables);
  restarted.resolveWait(id, restarted.waitInfo(id).token, 'event');
  await until(() => restarted.receipt(id).outcome === 'success');
  assert.deepEqual(await hits(restarted, id), [
    [
      ['T-1', 'matched', { kind: 'row', id: 'long-delay', index: 0 }],
      ['T-2', 'matched', { kind: 'row', id: 'short-delay', index: 1 }],
      ['T-3', 'matched', { kind: 'default' }],
    ],
    [],
  ]);
  assert.deepEqual((await routed(restarted, id))[0].map(([, , output]) => output.approvalRoute), ['workspaceAdmin', 'projectLead', 'none']);
  assert.deepEqual(tables.calls, [{ id: 'due-change.approval-route', revision: 1 }]);
});

test('a UNIQUE conflict fails the run and routes nothing', async (t) => {
  const unique = {
    resolve: ({ id, revision }) => {
      const table = id === 'due-change.approval-route' && revision === 1 ? routeTable(1) : undefined;
      if (table) table.definition.hitPolicy = 'unique';
      return table;
    },
  };
  const host = open(t, database(t), unique);
  host.activate('due-change', host.publish(routing({ pin: TABLE_PIN })));
  const id = host.accept('due-change', 'a', { key: 'conflict', items: [{ json: { delayDays: 21 } }] });
  await until(() => host.receipt(id).outcome === 'error');
  const run = await host.history.get('due-change', id);
  const route = run.tasks.find((row) => row.nodeId === 'route').task;
  assert.match(route.error.message, /^rule_conflict: .*conflict\/multiple_rows_matched at \/rows \(rows long-delay, short-delay\)$/);
  assert.equal(run.tasks.some((row) => row.nodeId === 'matched' || row.nodeId === 'notMatched'), false);
});

for (const [pin, catalog] of [[RULE_PIN, publishedRules], [TABLE_PIN, publishedTables]]) {
  test('offline replay uses the frozen definition and never calls the live resolver for ' + pin.ruleId, async t => {
    const path = database(t);
    const rules = catalog(pin.revision);
    const registry = new NodeRegistry().registerAll(standardNodes).register(createRuleEvaluateNode({ resolve: rules.resolve }));
    const archive = new SqliteDecisionArchive(':memory:');
    const host = new NodeHost(path, {
      registry, ...shared(path), decisionAudit: {
        archive, workflowIds: ['due-change'], retentionMs: 60_000, buildId: 'rules-test', recordedRuleNode: createRecordedRuleNode,
      },
    });
    t.after(async () => { await host.close(); archive.close(); });
    const workflow = routing({ pin });
    workflow.nodes[0].type = 'draflow.manualTrigger';
    host.activate('due-change', host.publish(workflow));
    const id = host.accept('due-change', 'a', requests);
    await until(() => host.receipt(id).state === 'finished');
    const { evidence } = host.decisionEvidence(id);
    assert.equal(evidence.rules[0].value.resolved.contentDigest, pin.contentDigest);
    assert.equal(evidence.decisions[0].value.result.status, 'matched');
    assert.deepEqual(evidence.decisions[0].value.input, { delayDays: 21 });
    assert.equal((await host.replayDecision(id)).status, 'matched');
    assert.equal(rules.calls.length, 1);
  });
}
