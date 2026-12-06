import { describe, expect, it } from 'vitest';
import type { FieldSchema } from '@draflow/rules';
import { openDraft } from '../src/draft.js';
import { canAddCase, expectationOf, inputOf, newCaseId, runTests, sampleFor, sampleFromInput, simulate, traceDepth, withCase } from '../src/simulate.js';

const fields: Record<string, FieldSchema> = {
  priority: { type: 'string', required: true, nullable: false },
  amount: { type: 'number', required: true, nullable: false, integer: true },
  urgent: { type: 'boolean', required: false, nullable: true },
};

const rule = {
  schema: 'draflow.rule',
  schemaVersion: 1,
  id: 'escalation',
  revision: 3,
  semanticsVersion: 'strict/1',
  inputSchema: { id: 'ticket', revision: 2, fields },
  outputSchema: { id: 'route', revision: 1, type: 'string' },
  when: { all: [{ field: 'priority', op: 'eq', value: 'high' }, { any: [{ field: 'amount', op: 'gte', value: 100 }, { field: 'urgent', op: 'eq', value: true }] }] },
  then: 'manager',
};

const table = {
  schema: 'draflow.decisionTable',
  schemaVersion: 1,
  id: 'routing',
  revision: 1,
  semanticsVersion: 'strict/1',
  hitPolicy: 'first',
  inputSchema: { id: 'ticket', revision: 2, fields },
  outputSchema: { id: 'route', revision: 1, type: 'string' },
  rows: [
    { id: 'high', when: { field: 'priority', op: 'eq', value: 'high' }, then: 'urgent' },
    { id: 'big', when: { field: 'amount', op: 'gte', value: 1000 }, then: 'finance' },
  ],
  default: { then: 'general' },
};

describe('samples', () => {
  it('starts required fields with a value of their type and leaves optional ones out', () => {
    expect([...sampleFor(fields)]).toEqual([
      ['priority', { state: 'value', value: '' }],
      ['amount', { state: 'value', value: 0 }],
      ['urgent', { state: 'missing' }],
    ]);
    // What is held is kept while it fits the field's type.
    const held = new Map([
      ['priority', { state: 'value', value: 3 } as const],
      ['amount', { state: 'null' } as const],
      ['gone', { state: 'value', value: 'x' } as const],
    ]);
    expect([...sampleFor(fields, held)]).toEqual([
      ['priority', { state: 'value', value: '' }],
      ['amount', { state: 'null' }],
      ['urgent', { state: 'missing' }],
    ]);
  });

  it('makes an input of the values and nulls, and reads one back', () => {
    const sample = sampleFor(fields, new Map([['urgent', { state: 'null' } as const]]));
    expect(inputOf(sample)).toEqual({ priority: '', amount: 0, urgent: null });
    expect(Object.keys(inputOf(sampleFor(fields)))).toEqual(['priority', 'amount']);
    expect(sampleFromInput(fields, { priority: 'high', urgent: null })).toEqual(
      new Map([
        ['priority', { state: 'value', value: 'high' }],
        ['amount', { state: 'missing' }],
        ['urgent', { state: 'null' }],
      ]),
    );
    expect(sampleFromInput(fields, { priority: 3 })).toBeUndefined();
    expect(sampleFromInput(fields, { other: 1 })).toBeUndefined();
    expect(sampleFromInput(fields, null)).toBeUndefined();
  });
});

describe('simulating a draft', () => {
  it('evaluates a rule with the value of every condition it read', () => {
    const result = simulate(openDraft(rule), { priority: 'high', amount: 150 });
    expect(result.status).toBe('matched');
    expect(result.output).toBe('manager');
    expect((result.trace && 'conditions' in result.trace ? result.trace.conditions : []).map((entry) => [entry.path, entry.result, entry.value])).toEqual([
      ['/when', 'true', undefined],
      ['/when/all/0', 'true', 'high'],
      ['/when/all/1', 'true', undefined],
      ['/when/all/1/any/0', 'true', 150],
      ['/when/all/1/any/1', 'skipped', undefined],
    ]);
    expect(traceDepth('/when/all/1/any/0')).toBe(2);
    expect(traceDepth('/rows/3/when')).toBe(0);
  });

  it('evaluates a table, naming the hit, and reports an input that does not fit', () => {
    const draft = openDraft(table);
    const hit = simulate(draft, { priority: 'low', amount: 5000 });
    expect(hit.status === 'matched' && 'hit' in hit && hit.hit).toEqual({ kind: 'row', id: 'big', index: 1 });
    expect(expectationOf(hit)).toEqual({ status: 'matched', output: 'finance', hit: { kind: 'row', id: 'big' } });
    expect(expectationOf(simulate(draft, { priority: 'low', amount: 1 }))).toEqual({ status: 'matched', output: 'general', hit: { kind: 'default' } });
    const invalid = simulate(draft, { priority: 'low' });
    expect(invalid.status).toBe('invalid');
    expect(invalid.status === 'invalid' && invalid.issues[0]).toMatchObject({ code: 'invalid_input', reason: 'missing_required', field: 'amount' });
    expect(expectationOf(invalid)).toEqual({ status: 'invalid', issueCode: 'invalid_input' });
    // The host's limits apply.
    const limited = openDraft(table, { tableLimits: { maxRows: 1 } });
    expect(simulate(limited, { priority: 'high', amount: 1 }).status).toBe('invalid');
  });
});

describe('saved tests', () => {
  it('adds a case from a sample, with what to expect and no trace (R-12)', () => {
    const draft = openDraft(rule);
    const input = { priority: 'high', amount: 150 };
    const tests = withCase(undefined, 'escalation', input, simulate(draft, input), 'High and large');
    expect(tests).toEqual({
      schema: 'draflow.ruleTests',
      schemaVersion: 1,
      target: { id: 'escalation' },
      cases: [{ id: 'case-1', title: 'High and large', input, expect: { status: 'matched', output: 'manager' } }],
    });
    const more = withCase(tests, 'escalation', { priority: 'low', amount: 1 }, simulate(draft, { priority: 'low', amount: 1 }));
    expect(more.cases.map((test) => [test.id, test.expect])).toEqual([
      ['case-1', { status: 'matched', output: 'manager' }],
      ['case-2', { status: 'notMatched' }],
    ]);
    expect(more.cases[0]).toBe(tests.cases[0]);
    expect(tests.cases).toHaveLength(1);
    expect(JSON.stringify(more)).not.toContain('trace');
    // The cases run, and pass, against the draft.
    const run = runTests(draft, more);
    expect(run.ok && run.report.passed).toBe(true);
    expect(run.ok && run.report.cases.map((test) => test.case)).toEqual(['case-1', 'case-2']);
  });

  it('keeps the rest of the test document, runs nothing that is not a test document, and names cases uniquely', () => {
    const draft = openDraft(rule);
    const tests = { schema: 'draflow.ruleTests', schemaVersion: 1, title: 'Kept', metadata: { owner: 'ops' }, target: { id: 'escalation' }, cases: [{ id: 'case-2', input: {}, expect: { status: 'invalid' } }] };
    const more = withCase(tests, 'escalation', { priority: 'x', amount: 1 }, simulate(draft, { priority: 'x', amount: 1 }));
    expect(Object.keys(more)).toEqual(['schema', 'schemaVersion', 'title', 'metadata', 'target', 'cases']);
    expect(more.cases.map((test) => test.id)).toEqual(['case-2', 'case-3']);
    expect(newCaseId([{ id: 'case-1' }, { id: 'case-3' }])).toBe('case-4');
    expect(newCaseId([{ id: 'case-2' }, { id: 'case-3' }])).toBe('case-4');
    expect([canAddCase(undefined), canAddCase(tests), canAddCase({ cases: 3 }), canAddCase([]), canAddCase(null)]).toEqual([true, true, false, false, false]);
    let read = false;
    const accessor = { schema: 'draflow.ruleTests' };
    Object.defineProperty(accessor, 'cases', { enumerable: true, get: () => ((read = true), []) });
    expect(canAddCase(accessor)).toBe(false);
    expect(read).toBe(false);
    const run = runTests(draft, { schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: 'other' }, cases: tests.cases });
    expect(run.ok).toBe(false);
  });

  it("runs none of the host's accessors when reading cases and adding one", () => {
    const draft = openDraft(rule);
    let runs = 0;
    const getter = () => (runs++, 'high');
    const input = { amount: 1 };
    Object.defineProperty(input, 'priority', { enumerable: true, get: getter });
    expect(sampleFromInput(fields, input)).toBeUndefined();
    const item = { input: {}, expect: { status: 'invalid' } };
    Object.defineProperty(item, 'id', { enumerable: true, get: getter });
    const cases: unknown[] = [{ id: 'case-1', input, expect: { status: 'invalid' } }];
    Object.defineProperty(cases, '1', { enumerable: true, configurable: true, get: () => (runs++, item) });
    const tests = { schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: 'escalation' }, cases };
    expect(newCaseId(cases)).toBe('case-3');
    const more = withCase(tests, 'escalation', { priority: 'x', amount: 1 }, simulate(draft, { priority: 'x', amount: 1 }));
    expect(more.cases).toHaveLength(3);
    expect(Object.getOwnPropertyDescriptor(more.cases, '1')?.get).toBeDefined();
    expect(Object.getOwnPropertyDescriptor(more.cases, '2')?.value).toMatchObject({ id: 'case-3' });
    // The saved tests refuse such a document without running its accessors either.
    expect(runTests(draft, more).ok).toBe(false);
    expect(runs).toBe(0);
  });
});
