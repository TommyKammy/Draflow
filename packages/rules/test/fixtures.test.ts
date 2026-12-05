/// <reference types="node" />
/**
 * Runs the shared evaluation fixtures (R-02), and the decision table fixtures (R-10, R2-02).
 * The Chromium equivalence test evaluates the same files and compares. Each case's `expected` lists the result keys it checks,
 * and `absent` the keys the result must not have.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type EvaluationOptions, evaluateRule, type JsonObject, type ResolvedRuleDefinition } from '../src/index.js';
import { evaluateDecisionTable, type ResolvedDecisionTable, type TableEvaluationOptions } from '../src/table/index.js';

interface Fixture {
  name: string;
  definition: ResolvedRuleDefinition;
  input: JsonObject;
  options?: EvaluationOptions;
  expected: Record<string, unknown>;
  absent?: string[];
}

// Parsed with JSON.parse, not imported, so keys such as `__proto__` stay own data properties.
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/evaluation.json', import.meta.url), 'utf8')) as Fixture[];

describe('evaluation fixtures', () => {
  it('have unique names', () => {
    expect(new Set(fixtures.map((fixture) => fixture.name)).size).toBe(fixtures.length);
  });

  it.each(fixtures.map((fixture) => [fixture.name, fixture] as const))('%s', (_, fixture) => {
    const result = evaluateRule(fixture.definition, fixture.input, fixture.options) as unknown as Record<string, unknown>;
    const checked = Object.fromEntries(Object.keys(fixture.expected).map((key) => [key, result[key]]));
    expect(checked).toEqual(fixture.expected);
    for (const key of fixture.absent ?? []) expect(Object.hasOwn(result, key), key).toBe(false);
  });
});

interface TableFixture {
  name: string;
  definition: ResolvedDecisionTable;
  input: JsonObject;
  options?: TableEvaluationOptions;
  expected: Record<string, unknown>;
  absent?: string[];
}

const tableFixtures = JSON.parse(readFileSync(new URL('./fixtures/table-evaluation.json', import.meta.url), 'utf8')) as TableFixture[];

describe('decision table fixtures', () => {
  it('have unique names', () => {
    expect(new Set(tableFixtures.map((fixture) => fixture.name)).size).toBe(tableFixtures.length);
  });

  it.each(tableFixtures.map((fixture) => [fixture.name, fixture] as const))('%s', (_, fixture) => {
    const result = evaluateDecisionTable(fixture.definition, fixture.input, fixture.options) as unknown as Record<string, unknown>;
    const checked = Object.fromEntries(Object.keys(fixture.expected).map((key) => [key, result[key]]));
    expect(checked).toEqual(fixture.expected);
    for (const key of fixture.absent ?? []) expect(Object.hasOwn(result, key), key).toBe(false);
  });
});
