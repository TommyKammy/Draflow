/**
 * Evaluation time of @draflow/rules (R1a-04). Run after `pnpm build`:
 *
 *   pnpm bench:rules
 *
 * Every condition is true, so nothing short-circuits and each call evaluates the
 * whole definition: the worst case for its size. Each call also validates the
 * definition and input in full, as evaluateRule always does. Prints one JSON line
 * per case; asserts results only, since time budgets are set from these numbers later.
 */
import assert from 'node:assert/strict';
import { evaluateRule, validateRuleDefinition } from '../../../packages/rules/dist/index.js';
import { evaluateDecisionTable } from '../../../packages/rules/dist/table/index.js';

const fields = {
  amount: { type: 'number', integer: true, required: true, nullable: false },
  ratio: { type: 'number', required: true, nullable: false },
  status: { type: 'string', required: true, nullable: false },
  urgent: { type: 'boolean', required: true, nullable: false },
  note: { type: 'string', required: false, nullable: true },
};
const input = { amount: 1200, ratio: 0.25, status: 'review', urgent: true, note: null };
const statuses = ['draft', 'review', 'approved', 'rejected', 'archived', 'pending', 'hold', 'closed'];
/** True leaves over every operator kind. */
const kinds = [
  { field: 'amount', op: 'gte', value: 1000 },
  { field: 'ratio', op: 'lt', value: 0.5 },
  { field: 'status', op: 'in', value: statuses },
  { field: 'urgent', op: 'eq', value: true },
  { field: 'note', op: 'isNull' },
  { field: 'status', op: 'neq', value: 'closed' },
  { field: 'amount', op: 'lte', value: 5000 },
  { field: 'note', op: 'hasField' },
];

/**
 * `conditions` in all: an `all` of nested `all` groups of three true leaves, padded
 * with leaves. Only `all` is used, because a true leaf would stop an `any` group.
 */
function definition(conditions) {
  const items = [];
  let count = 1;
  let leaf = 0;
  const next = () => structuredClone(kinds[leaf++ % kinds.length]);
  while (count < conditions) {
    if (conditions - count >= 4) {
      items.push({ all: [next(), next(), next()] });
      count += 4;
    } else {
      items.push(next());
      count += 1;
    }
  }
  return {
    definition: {
      schema: 'draflow.rule', schemaVersion: 1, id: `bench.c${conditions}`, revision: 1, semanticsVersion: 'strict/1',
      inputSchema: { id: 'bench.facts', revision: 1, fields },
      outputSchema: { id: 'bench.route', revision: 1, type: 'string' },
      when: { all: items },
      then: 'projectAdmin',
    },
    contentDigest: 'sha256:bench',
    dependencies: [],
  };
}

function percentiles(samples) {
  samples.sort((a, b) => a - b);
  const at = (p) => Number(samples[Math.min(samples.length - 1, Math.floor(samples.length * p))].toFixed(4));
  const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
  return { p50Ms: at(0.5), p95Ms: at(0.95), p99Ms: at(0.99), meanMs: Number(mean.toFixed(4)) };
}

function measure(run, iterations) {
  for (let i = 0; i < 2000; i++) run();
  const samples = new Array(iterations);
  for (let i = 0; i < iterations; i++) {
    const start = process.hrtime.bigint();
    run();
    samples[i] = Number(process.hrtime.bigint() - start) / 1e6;
  }
  return percentiles(samples);
}

for (const conditions of [16, 256]) {
  const resolved = definition(conditions);
  const bytes = Buffer.byteLength(JSON.stringify(resolved.definition));
  const iterations = conditions === 16 ? 20_000 : 5_000;
  for (const trace of ['none', 'conditions', 'conditionsWithValues']) {
    const options = { trace };
    const result = evaluateRule(resolved, input, options);
    assert.equal(result.status, 'matched', JSON.stringify(result));
    assert.equal(result.output, 'projectAdmin');
    assert.equal(result.trace?.conditions.length, trace === 'none' ? undefined : conditions);
    // Every condition is evaluated: none skipped, all true.
    if (result.trace) assert.ok(result.trace.conditions.every((entry) => entry.result === 'true'), 'a condition was skipped');
    console.log(JSON.stringify({ conditions, definitionBytes: bytes, trace, iterations, ...measure(() => evaluateRule(resolved, input, options), iterations) }));
  }
  assert.deepEqual(validateRuleDefinition(resolved), { ok: true });
  console.log(JSON.stringify({ conditions, definitionBytes: bytes, validateOnly: true, iterations, ...measure(() => validateRuleDefinition(resolved), iterations) }));
}

// Decision tables (R2-02): 256 rows of one leaf each, and only the last row matches, so FIRST
// tries every row; UNIQUE tries every row whatever matches. Each call validates the table too.
const rows = 256;
const table = {
  definition: {
    schema: 'draflow.decisionTable', schemaVersion: 1, id: 'bench.table', revision: 1, semanticsVersion: 'strict/1',
    hitPolicy: 'first',
    inputSchema: { id: 'bench.facts', revision: 1, fields: { amount: fields.amount } },
    outputSchema: { id: 'bench.route', revision: 1, type: 'number', integer: true },
    rows: Array.from({ length: rows }, (_, index) => ({ id: `row-${index}`, when: { field: 'amount', op: 'eq', value: index }, then: index })),
  },
  contentDigest: 'sha256:bench-table',
  dependencies: [],
};
const tableBytes = Buffer.byteLength(JSON.stringify(table.definition));
for (const hitPolicy of ['first', 'unique']) {
  const resolved = { ...table, definition: { ...table.definition, hitPolicy } };
  for (const trace of ['none', 'conditions']) {
    const options = { trace };
    const result = evaluateDecisionTable(resolved, { amount: rows - 1 }, options);
    assert.equal(result.status, 'matched', JSON.stringify(result));
    assert.deepEqual(result.hit, { kind: 'row', id: `row-${rows - 1}`, index: rows - 1 });
    assert.equal(result.trace?.rows.length, trace === 'none' ? undefined : rows);
    console.log(JSON.stringify({ table: hitPolicy, rows, definitionBytes: tableBytes, trace, iterations: 5_000, ...measure(() => evaluateDecisionTable(resolved, { amount: rows - 1 }, options), 5_000) }));
  }
}
