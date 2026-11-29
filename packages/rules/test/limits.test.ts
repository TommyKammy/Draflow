/// <reference types="node" />
/**
 * Every limit at its boundary (R-03): a value exactly at the limit is accepted,
 * one past it is rejected as limit_exceeded, never rounded to false.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULE_LIMITS,
  type DecisionIssue,
  evaluateRule,
  type EvaluationOptions,
  type JsonObject,
  type ResolvedRuleDefinition,
  type RuleLimits,
  type RuleResult,
  validateRuleDefinition,
} from '../src/index.js';

type Json = Record<string, unknown>;

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

function rule(overrides: Json = {}, fields: Json = {}): Json {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'limits.rule',
    revision: 1,
    semanticsVersion: 'strict/1',
    inputSchema: {
      id: 'limits.facts',
      revision: 1,
      fields: {
        delayDays: { type: 'number', integer: true, required: true, nullable: false },
        note: { type: 'string', required: false, nullable: true },
        ...fields,
      },
    },
    when: { field: 'delayDays', op: 'gte', value: 1 },
    ...overrides,
  };
}

const resolved = (definition: unknown): ResolvedRuleDefinition =>
  ({ definition, contentDigest: 'sha256:limits', dependencies: [] }) as unknown as ResolvedRuleDefinition;

const definitionIssues = (definition: Json, limits: Partial<RuleLimits>): DecisionIssue[] => {
  const result = validateRuleDefinition(resolved(definition), { limits });
  return result.ok ? [] : result.issues;
};

const evaluate = (definition: Json, input: Json, options: EvaluationOptions): RuleResult =>
  evaluateRule(resolved(definition), input as JsonObject, options);

const issuesOf = (result: RuleResult): DecisionIssue[] => (result.status === 'invalid' ? result.issues : []);

const leaves = (count: number) => Array.from({ length: count }, () => ({ field: 'delayDays', op: 'gt', value: 0 }));

function nested(levels: number): Json {
  let when: Json = { field: 'delayDays', op: 'gt', value: 0 };
  for (let level = 0; level < levels; level++) when = { all: [when] };
  return when;
}

describe('defaults', () => {
  it('match the plan', () => {
    expect(DEFAULT_RULE_LIMITS).toEqual({
      maxDepth: 16,
      maxConditions: 256,
      maxInValues: 256,
      maxStringLength: 4096,
      maxInputFields: 128,
      maxDefinitionBytes: 65_536,
      maxInputBytes: 65_536,
      maxOutputBytes: 16_384,
      maxTraceStringLength: 256,
    });
    expect(Object.isFrozen(DEFAULT_RULE_LIMITS)).toBe(true);
  });
});

describe('definition limits at the boundary', () => {
  it('maxDepth', () => {
    expect(definitionIssues(rule({ when: nested(4) }), { maxDepth: 4 })).toEqual([]);
    expect(definitionIssues(rule({ when: nested(5) }), { maxDepth: 4 })).toEqual([
      { code: 'limit_exceeded', reason: 'too_deep', path: '/when' + '/all/0'.repeat(4) + '/all' },
    ]);
  });

  it('maxConditions, counting the group', () => {
    expect(definitionIssues(rule({ when: { all: leaves(9) } }), { maxConditions: 10 })).toEqual([]);
    expect(definitionIssues(rule({ when: { all: leaves(10) } }), { maxConditions: 10 })).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_conditions', path: '/when/all/9' },
    ]);
  });

  it('maxInValues', () => {
    const list = (count: number) => ({ field: 'delayDays', op: 'in', value: Array.from({ length: count }, (_, index) => index) });
    expect(definitionIssues(rule({ when: list(5) }), { maxInValues: 5 })).toEqual([]);
    expect(definitionIssues(rule({ when: list(6) }), { maxInValues: 5 })).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_values', path: '/when/value', field: 'delayDays' },
    ]);
  });

  it('maxStringLength', () => {
    expect(definitionIssues(rule({ title: 'x'.repeat(40) }), { maxStringLength: 40 })).toEqual([]);
    expect(definitionIssues(rule({ title: 'x'.repeat(41) }), { maxStringLength: 40 })).toEqual([
      { code: 'limit_exceeded', reason: 'string_too_long', path: '/title' },
    ]);
  });

  it('maxInputFields', () => {
    expect(definitionIssues(rule(), { maxInputFields: 2 })).toEqual([]);
    expect(definitionIssues(rule({}, { extra: { type: 'boolean', required: false, nullable: false } }), { maxInputFields: 2 })).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_fields', path: '/inputSchema/fields' },
    ]);
  });

  it('maxDefinitionBytes, counting escapes and multi-byte characters as JSON writes them', () => {
    const definition = rule({ description: 'é😀"\\\n\u0001期限', metadata: { list: [1.5, -0, true, null], empty: {} } });
    const bytes = size(definition);
    expect(definitionIssues(definition, { maxDefinitionBytes: bytes })).toEqual([]);
    expect(definitionIssues(definition, { maxDefinitionBytes: bytes - 1 })).toEqual([
      { code: 'limit_exceeded', reason: 'too_large', path: '' },
    ]);
  });

  it('maxOutputBytes', () => {
    const then = { route: 'projectAdmin', note: 'é"', reviewers: ['lead'] };
    const definition = rule({
      outputSchema: {
        id: 'limits.output',
        revision: 1,
        type: 'object',
        fields: {
          route: { type: 'string', required: true, nullable: false },
          note: { type: 'string', required: true, nullable: false },
          reviewers: { type: 'array', items: { type: 'string' }, maxItems: 2, required: true, nullable: false },
        },
      },
      then,
    });
    expect(definitionIssues(definition, { maxOutputBytes: size(then) })).toEqual([]);
    expect(definitionIssues(definition, { maxOutputBytes: size(then) - 1 })).toEqual([
      { code: 'limit_exceeded', reason: 'too_large', path: '/then' },
    ]);
  });

  it('stops reading a huge object or array once it is over the size', () => {
    const wide: Json = {};
    for (let index = 0; index < 200_000; index++) wide[`k${index}`] = index;
    expect(definitionIssues(rule({ metadata: wide }), {})).toEqual([{ code: 'limit_exceeded', reason: 'too_large', path: '' }]);
    const long = new Array<number>(1_000_000).fill(0);
    expect(definitionIssues(rule({ metadata: { long } }), {})).toEqual([{ code: 'limit_exceeded', reason: 'too_large', path: '' }]);
  });
});

describe('objects with many long keys', () => {
  /** A plain object behind a proxy that counts the properties read. */
  function counted(keyLength: number, count: number) {
    const target: Json = {};
    for (let index = 0; index < count; index++) target[String(index).padStart(keyLength, 'k')] = 0;
    const reads = { count: 0 };
    const proxy = new Proxy(target, {
      getOwnPropertyDescriptor: (object, key) => {
        reads.count++;
        return Reflect.getOwnPropertyDescriptor(object, key);
      },
    });
    return { proxy, reads };
  }

  it('stop the walk once the keys alone are over the size', () => {
    // 2,000 keys of 4,000 characters: about 8 MB of JSON against the default 64 KiB.
    const { proxy, reads } = counted(4000, 2000);
    expect(definitionIssues(rule({ metadata: proxy }), {})).toEqual([{ code: 'limit_exceeded', reason: 'too_large', path: '' }]);
    expect(reads.count).toBeLessThan(20);
  });

  it('stop the walk when the keys are also too long', () => {
    const { proxy, reads } = counted(5000, 2000);
    const issues = definitionIssues(rule({ metadata: proxy }), {});
    expect(issues.at(-1)).toEqual({ code: 'limit_exceeded', reason: 'too_large', path: '' });
    expect(issues.slice(0, -1).every((issue) => issue.reason === 'string_too_long')).toBe(true);
    expect(reads.count).toBeLessThan(20);
  });
});

describe('input limits at the boundary', () => {
  it('maxStringLength', () => {
    const options = { limits: { maxStringLength: 40 } };
    expect(evaluate(rule(), { delayDays: 1, note: 'x'.repeat(40) }, options).status).toBe('matched');
    expect(issuesOf(evaluate(rule(), { delayDays: 1, note: 'x'.repeat(41) }, options))).toEqual([
      { code: 'limit_exceeded', reason: 'string_too_long', field: 'note' },
    ]);
  });

  it('maxStringLength applies to keys as well', () => {
    expect(issuesOf(evaluate(rule(), { delayDays: 1, ['k'.repeat(41)]: 1 }, { limits: { maxStringLength: 40 } }))).toEqual([
      { code: 'limit_exceeded', reason: 'string_too_long' },
    ]);
  });

  it('maxInputFields, as keys in the input', () => {
    const options = { limits: { maxInputFields: 2 } };
    expect(evaluate(rule(), { delayDays: 1, note: null }, options).status).toBe('matched');
    expect(issuesOf(evaluate(rule(), { delayDays: 1, note: null, extra: 1 }, options))).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_fields' },
    ]);
  });

  it('maxInputBytes', () => {
    const input = { delayDays: 12345, note: 'é😀"\n期限' };
    const bytes = size(input);
    expect(evaluate(rule(), input, { limits: { maxInputBytes: bytes } }).status).toBe('matched');
    expect(issuesOf(evaluate(rule(), input, { limits: { maxInputBytes: bytes - 1 } }))).toEqual([
      { code: 'limit_exceeded', reason: 'too_large' },
    ]);
  });

  it('maxTraceStringLength cuts trace values only, never the evaluation', () => {
    const definition = rule({ when: { field: 'note', op: 'eq', value: 'x'.repeat(9) } });
    const traced = (note: string) => {
      const result = evaluate(definition, { delayDays: 1, note }, { trace: 'conditionsWithValues', limits: { maxTraceStringLength: 8 } });
      return { status: result.status, entry: result.trace?.conditions[0] };
    };
    expect(traced('x'.repeat(8))).toEqual({
      status: 'notMatched',
      entry: { path: '/when', op: 'eq', field: 'note', result: 'false', value: 'x'.repeat(8) },
    });
    expect(traced('x'.repeat(9))).toEqual({
      status: 'matched',
      entry: { path: '/when', op: 'eq', field: 'note', result: 'true', value: 'x'.repeat(8), truncated: true },
    });
  });
});

describe('prototype-reaching keys', () => {
  it.each([
    ['metadata', (key: string) => rule({ metadata: JSON.parse(`{"${key}": 1}`) }), (key: string) => `/metadata/${key}`],
    [
      'the output constant',
      (key: string) => rule({ outputSchema: { id: 'o', revision: 1, type: 'object', fields: {} }, then: JSON.parse(`{"${key}": 1}`) }),
      (key: string) => `/then/${key}`,
    ],
  ])('are rejected in %s', (_, build, path) => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(definitionIssues(build(key), {})).toEqual([{ code: 'invalid_definition', reason: 'dangerous_key', path: path(key) }]);
    }
  });

  it('are rejected in the input', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(issuesOf(evaluate(rule(), JSON.parse(`{"delayDays": 1, "${key}": 1}`), {}))).toEqual([
        { code: 'invalid_input', reason: 'dangerous_key', field: key },
      ]);
    }
  });
});
