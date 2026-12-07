/**
 * evaluateRule properties the JSON fixtures cannot express: evidence, trace
 * modes, inputs that are not plain data, and that nothing is changed or thrown.
 */
import { describe, expect, it } from 'vitest';
import { type DecisionIssue, evaluateRule, type JsonObject, type ResolvedRuleDefinition, type RuleResult } from '../src/index.js';

type Json = Record<string, unknown>;

function rule(overrides: Json = {}): Json {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'due-change.long-delay-route',
    revision: 3,
    semanticsVersion: 'strict/1',
    inputSchema: {
      id: 'due-change.approval-facts',
      revision: 2,
      fields: {
        delayDays: { type: 'number', integer: true, required: true, nullable: false },
        note: { type: 'string', required: false, nullable: true },
      },
    },
    when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] },
    ...overrides,
  };
}

function resolved(definition: unknown = rule(), extra: Json = {}): ResolvedRuleDefinition {
  return { definition, contentDigest: 'sha256:abc', dependencies: [], ...extra } as unknown as ResolvedRuleDefinition;
}

const evaluate = (input: unknown, definition?: ResolvedRuleDefinition, options?: unknown): RuleResult =>
  evaluateRule(definition ?? resolved(), input as JsonObject, options as never);

const issuesOf = (result: RuleResult): DecisionIssue[] => (result.status === 'invalid' ? result.issues : []);

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const evidence = {
  definition: { id: 'due-change.long-delay-route', revision: 3, contentDigest: 'sha256:abc' },
  semanticsVersion: 'strict/1',
  inputSchema: { id: 'due-change.approval-facts', revision: 2 },
  dependencies: [],
};

describe('results', () => {
  it('returns matched and notMatched with evidence and the default trace', () => {
    expect(evaluate({ delayDays: 14 })).toEqual({
      status: 'matched',
      value: true,
      evidence,
      trace: {
        conditions: [
          { path: '/when', op: 'all', result: 'true' },
          { path: '/when/all/0', op: 'gte', field: 'delayDays', result: 'true' },
        ],
      },
    });
    expect(evaluate({ delayDays: 3 })).toMatchObject({ status: 'notMatched', value: false, evidence });
  });

  it('records the output schema in evidence when the rule has one', () => {
    const definition = rule({
      outputSchema: { id: 'due-change.approval-route', revision: 4, type: 'string' },
      then: 'projectAdmin',
    });
    const result = evaluate({ delayDays: 20 }, resolved(definition));
    expect(result.evidence).toEqual({ ...evidence, outputSchema: { id: 'due-change.approval-route', revision: 4 } });
  });

  it('leaves the trace out when the host asks for none', () => {
    const result = evaluate({ delayDays: 14 }, undefined, { trace: 'none' });
    expect(result).toEqual({ status: 'matched', value: true, evidence });
    expect(Object.hasOwn(result, 'trace')).toBe(false);
    const failed = evaluate({ delayDays: 14 }, resolved(rule({ when: { field: 'note', op: 'eq', value: 'x' } })), { trace: 'none' });
    expect(failed).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'missing_value', path: '/when', field: 'note' }],
      evidence,
    });
  });

  it('keeps evidence for invalid input but not for an invalid definition', () => {
    expect(evaluate({ delayDays: 'x' })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'type_mismatch', field: 'delayDays' }],
      evidence,
    });
    const broken = evaluate({ delayDays: 14 }, resolved(rule(), { contentDigest: '' }));
    expect(broken).toEqual({ status: 'invalid', issues: [{ code: 'invalid_definition', reason: 'invalid_digest' }] });
  });

  it('returns the same result for the same arguments', () => {
    const definition = resolved();
    expect(evaluate({ delayDays: 15, note: null }, definition)).toEqual(evaluate({ delayDays: 15, note: null }, definition));
  });

  it('builds results that share no objects with its arguments', () => {
    const definition = resolved();
    const result = evaluate({ delayDays: 15 }, definition);
    (result.evidence!.definition as { id: string }).id = 'changed';
    (result.evidence!.inputSchema as { id: string }).id = 'changed';
    expect(evaluate({ delayDays: 15 }, definition).evidence).toEqual(evidence);
  });
});

describe('arguments are only read', () => {
  it('evaluates frozen definitions and inputs without changing them', () => {
    const definition = deepFreeze(resolved());
    const input = deepFreeze({ delayDays: 14, note: 'x' });
    const before = JSON.stringify([definition, input]);
    expect(evaluate(input, definition).status).toBe('matched');
    expect(JSON.stringify([definition, input])).toBe(before);
  });

  it('accepts an input without a prototype', () => {
    const input = Object.assign(Object.create(null) as object, { delayDays: 14 });
    expect(evaluate(input).status).toBe('matched');
  });

  it('never runs an input getter', () => {
    let reads = 0;
    const input = {};
    Object.defineProperty(input, 'delayDays', { enumerable: true, get: () => ++reads });
    expect(issuesOf(evaluate(input))).toEqual([
      { code: 'invalid_input', reason: 'not_plain_data', field: 'delayDays' },
    ]);
    expect(reads).toBe(0);
  });

  it('never runs a getter on the resolved definition', () => {
    let reads = 0;
    const definition = { definition: rule(), dependencies: [] };
    Object.defineProperty(definition, 'contentDigest', { enumerable: true, get: () => (++reads, 'sha256:abc') });
    expect(issuesOf(evaluate({ delayDays: 14 }, definition as unknown as ResolvedRuleDefinition))).toEqual([
      { code: 'invalid_definition', reason: 'invalid_digest' },
    ]);
    expect(reads).toBe(0);
  });
});

// R-02: inputs that are not plain data are invalid, never notMatched.
describe('inputs that are not plain data', () => {
  it.each([
    ['null', null],
    ['an array', [14]],
    ['a class instance', new (class Facts { delayDays = 14 })()],
    ['a date', new Date(0)],
    ['a string', 'delayDays=14'],
  ])('rejects %s', (_, input) => {
    expect(issuesOf(evaluate(input))).toEqual([{ code: 'invalid_input', reason: 'not_plain_data' }]);
  });

  it('rejects symbol keys, non-enumerable properties and non-JSON values', () => {
    const input: Record<string | symbol, unknown> = { delayDays: 14, note: undefined, [Symbol('tag')]: 1 };
    Object.defineProperty(input, 'hidden', { value: 1, enumerable: false });
    expect(issuesOf(evaluate(input))).toEqual([
      { code: 'invalid_input', reason: 'not_plain_data', field: 'note' },
      { code: 'invalid_input', reason: 'not_plain_data', field: 'hidden' },
      { code: 'invalid_input', reason: 'not_plain_data' },
    ]);
  });

  it.each([NaN, Infinity, -Infinity])('rejects the non-finite number %s', (value) => {
    expect(issuesOf(evaluate({ delayDays: value }))).toEqual([{ code: 'invalid_input', reason: 'not_finite', field: 'delayDays' }]);
  });

  it('rejects arrays and functions as field values', () => {
    expect(issuesOf(evaluate({ delayDays: [14], note: () => 'x' }))).toEqual([
      { code: 'invalid_input', reason: 'type_mismatch', field: 'delayDays' },
      { code: 'invalid_input', reason: 'not_plain_data', field: 'note' },
    ]);
  });

  it('names a field only when its key is a field ID', () => {
    expect(issuesOf(evaluate({ delayDays: 14, 'not a field': 1, ['x'.repeat(200)]: 1 }))).toEqual([
      { code: 'invalid_input', reason: 'unknown_property' },
      { code: 'invalid_input', reason: 'unknown_property' },
    ]);
  });
});

describe('never throws', () => {
  const throwing = new Proxy(
    {},
    {
      getPrototypeOf: () => Object.prototype,
      ownKeys: () => {
        throw new Error('trap');
      },
    },
  );

  it('turns a throwing input into invalid input', () => {
    expect(evaluate(throwing)).toEqual({ status: 'invalid', issues: [{ code: 'invalid_input', reason: 'unexpected_error' }] });
  });

  it('turns a throwing definition into an invalid definition', () => {
    expect(evaluate({ delayDays: 14 }, resolved(throwing))).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }],
    });
  });

  it('turns a revoked proxy into invalid input', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(evaluate(proxy).status).toBe('invalid');
  });

  it.each([
    ['null options', null],
    ['an unknown trace mode', { trace: 'everything' }],
    ['an unknown limit', { limits: { maxSeconds: 1 } }],
    ['a zero limit', { limits: { maxDepth: 0 } }],
  ])('rejects %s', (_, options) => {
    expect(evaluate({ delayDays: 14 }, undefined, options)).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'invalid_options' }],
    });
  });
});

describe('limits', () => {
  it('applies host limits to the definition before the input', () => {
    const long = 'x'.repeat(31);
    const result = evaluate({ delayDays: long }, resolved(rule({ title: long })), { limits: { maxStringLength: 30 } });
    expect(issuesOf(result)).toEqual([{ code: 'limit_exceeded', reason: 'string_too_long', path: '/title' }]);
  });
});

// R-05: an output only on matched, a copy, and no values in trace or evidence.
describe('constant output', () => {
  const withThen = (then: unknown) =>
    resolved(
      rule({
        outputSchema: {
          id: 'due-change.approval-route',
          revision: 1,
          type: 'object',
          fields: { route: { type: 'string', required: true, nullable: false }, reviewers: { type: 'array', items: { type: 'string' }, maxItems: 3, required: true, nullable: false } },
        },
        then,
      }),
    );

  it('is returned only on a match', () => {
    const definition = withThen({ route: 'projectAdmin', reviewers: ['lead'] });
    expect(evaluate({ delayDays: 14 }, definition)).toMatchObject({ status: 'matched', output: { route: 'projectAdmin', reviewers: ['lead'] } });
    for (const input of [{ delayDays: 3 }, { delayDays: 'x' }]) {
      expect(Object.hasOwn(evaluate(input, definition), 'output')).toBe(false);
    }
  });

  it('is absent for a predicate rule without then', () => {
    const result = evaluate({ delayDays: 14 });
    expect(result.status).toBe('matched');
    expect(Object.hasOwn(result, 'output')).toBe(false);
  });

  it('is a copy that shares nothing with the definition or other results', () => {
    const definition = deepFreeze(withThen({ route: 'projectAdmin', reviewers: ['lead'] }));
    const first = evaluate({ delayDays: 14 }, definition);
    const output = (first as { output: { route: string; reviewers: string[] } }).output;
    output.route = 'changed';
    output.reviewers.push('changed');
    expect(evaluate({ delayDays: 14 }, definition)).toMatchObject({ output: { route: 'projectAdmin', reviewers: ['lead'] } });
  });
});

describe('what the result reveals', () => {
  const secret = 'salary-9876543';
  const definition = resolved(rule({ when: { all: [{ field: 'note', op: 'eq', value: 'x' }] } }));
  const input = { delayDays: 14, note: secret };

  it('carries no input value in the default trace, the none trace, evidence or issues', () => {
    for (const options of [undefined, { trace: 'conditions' }, { trace: 'none' }]) {
      expect(JSON.stringify(evaluate(input, definition, options))).not.toContain(secret);
    }
    expect(JSON.stringify(evaluate({ delayDays: secret, note: secret }, definition))).not.toContain(secret);
  });

  it('carries input values only in a value-carrying trace, and never in evidence', () => {
    const result = evaluate(input, definition, { trace: 'conditionsWithValues' });
    expect(result.trace?.conditions[1]).toEqual({ path: '/when/all/0', op: 'eq', field: 'note', result: 'false', value: secret });
    expect(JSON.stringify(result.evidence)).not.toContain(secret);
  });

  it('copies the host digest into evidence without computing or checking it', () => {
    const result = evaluate({ delayDays: 14 }, resolved(rule(), { contentDigest: 'not-a-real-digest' }));
    expect(result.evidence?.definition.contentDigest).toBe('not-a-real-digest');
  });
});
