import { Collector, DOCUMENT_ID } from '../collector.js';
import { checkResolved } from '../definition.js';
import { evaluateRule, type RuleResult } from '../evaluate.js';
import type { DecisionIssue, IssueCode } from '../issues.js';
import { maxNesting, type RuleLimits } from '../limits.js';
import { checkPlainData, isPlainObject } from '../plain.js';
import { evaluateDecisionTable, type TableResult } from '../table/evaluate.js';
import { checkTable, resolveTableOptions, TABLE_SCHEMA } from '../table/definition.js';
import type { ResolvedDecisionTable, TableLimits } from '../table/types.js';
import type { JsonObject, JsonValue, ResolvedRuleDefinition } from '../types.js';
import { equal, own } from './json.js';

export const RULE_TESTS_SCHEMA = 'draflow.ruleTests';

/** Limits on a saved test document. Each case's input is also checked against the rule limits. */
export interface SavedTestLimits {
  maxCases: number;
  /** UTF-8 bytes of the whole test document as compact JSON. */
  maxTestBytes: number;
}

export const DEFAULT_TEST_LIMITS: Readonly<SavedTestLimits> = Object.freeze({ maxCases: 256, maxTestBytes: 1024 * 1024 });

/** What a case expects. Only `status` is required; the rest is compared when written. */
export interface SavedTestExpectation {
  status: 'matched' | 'notMatched' | 'invalid';
  /** Only with `matched`. */
  output?: JsonValue;
  /** Only with `matched`, for decision tables: the hit as the result tags it, without its index. */
  hit?: { kind: 'row'; id: string } | { kind: 'default' };
  /** Only with `invalid`: a code some issue of the result has. */
  issueCode?: IssueCode;
}

export interface SavedTestCase {
  id: string;
  title?: string;
  input: JsonObject;
  expect: SavedTestExpectation;
}

/** A `draflow.ruleTests` document: saved tests for every revision of one definition (ADR 0005 section 8). */
export interface SavedTests {
  schema: 'draflow.ruleTests';
  schemaVersion: 1;
  /** The definition the tests are for, by ID only, so they carry over to new revisions. */
  target: { id: string };
  title?: string;
  description?: string;
  metadata?: JsonObject;
  cases: SavedTestCase[];
}

export interface SavedTestOptions {
  limits?: Partial<RuleLimits>;
  tableLimits?: Partial<TableLimits>;
  testLimits?: Partial<SavedTestLimits>;
}

/** What differed from the expectation, by expectation key. */
export type SavedTestMismatch = 'status' | 'output' | 'hit' | 'issueCode';

export interface SavedTestCaseResult {
  case: string;
  passed: boolean;
  mismatches: SavedTestMismatch[];
  /** The evaluation, with a `conditions` trace. */
  result: RuleResult | TableResult;
}

export interface SavedTestReport {
  /** Every case passed. */
  passed: boolean;
  cases: SavedTestCaseResult[];
}

export type SavedTestResult = { ok: true; report: SavedTestReport } | { ok: false; issues: DecisionIssue[] };

const STATUSES = ['matched', 'notMatched', 'invalid'];
const ISSUE_CODES: readonly string[] = ['invalid_definition', 'invalid_input', 'unsupported_version', 'limit_exceeded', 'conflict'] satisfies IssueCode[];

/**
 * Runs saved tests against a resolved rule or decision table. The definition and the test
 * document must both be valid, and the tests must target the definition's ID; otherwise the
 * issues are returned and nothing runs. Each case is evaluated with a `conditions` trace and
 * compared with what it expects. Never throws.
 */
export function runSavedTests(
  resolved: ResolvedRuleDefinition | ResolvedDecisionTable,
  tests: SavedTests,
  options: SavedTestOptions = {},
): SavedTestResult {
  const issues = new Collector();
  const limits = resolveOptions(options);
  if (!limits) {
    issues.add('invalid_input', 'invalid_options');
    return { ok: false, issues: issues.issues };
  }
  try {
    const table = own(own(resolved, 'definition'), 'schema') === TABLE_SCHEMA;
    const checked = table ? checkTable(resolved, limits.rule, limits.table, issues) : checkResolved(resolved, limits.rule, issues);
    if (!checked) return { ok: false, issues: issues.issues };
    const cases = checkTests(tests, limits, issues);
    if (!cases) return { ok: false, issues: issues.issues };
    if (tests.target.id !== checked.definition.id) {
      issues.add('invalid_input', 'target_mismatch', ['target', 'id']);
      return { ok: false, issues: issues.issues };
    }
    const evaluation = { limits: limits.rule, tableLimits: limits.table, trace: 'conditions' } as const;
    const results = cases.map((test): SavedTestCaseResult => {
      const result = table
        ? evaluateDecisionTable(resolved as ResolvedDecisionTable, test.input, evaluation)
        : evaluateRule(resolved as ResolvedRuleDefinition, test.input, evaluation);
      const mismatches = compareExpectation(test.expect, result);
      return { case: test.id, passed: mismatches.length === 0, mismatches, result };
    });
    return { ok: true, report: { passed: results.every((result) => result.passed), cases: results } };
  } catch {
    return { ok: false, issues: [{ code: 'invalid_input', reason: 'unexpected_error' }] };
  }
}

function compareExpectation(expected: SavedTestExpectation, result: RuleResult | TableResult): SavedTestMismatch[] {
  const mismatches: SavedTestMismatch[] = [];
  if (result.status !== expected.status) mismatches.push('status');
  if (Object.hasOwn(expected, 'output') && !(result.status === 'matched' && equal(result.output, expected.output))) mismatches.push('output');
  if (Object.hasOwn(expected, 'hit')) {
    const hit = result.status === 'matched' && 'hit' in result ? result.hit : undefined;
    const same = hit !== undefined && hit.kind === expected.hit!.kind && (hit.kind === 'default' || hit.id === (expected.hit as { id: string }).id);
    if (!same) mismatches.push('hit');
  }
  if (Object.hasOwn(expected, 'issueCode') && !(result.status === 'invalid' && result.issues.some((issue) => issue.code === expected.issueCode))) {
    mismatches.push('issueCode');
  }
  return mismatches;
}

interface Limits {
  rule: RuleLimits;
  table: TableLimits;
  tests: SavedTestLimits;
}

function resolveOptions(options: unknown): Limits | undefined {
  const resolved = resolveTableOptions(options);
  if (!resolved) return undefined;
  const tests: SavedTestLimits = { ...DEFAULT_TEST_LIMITS };
  const overrides = (options as SavedTestOptions).testLimits;
  if (overrides !== undefined) {
    if (typeof overrides !== 'object' || overrides === null) return undefined;
    for (const key of Object.keys(overrides)) {
      if (!Object.hasOwn(DEFAULT_TEST_LIMITS, key)) return undefined;
      const value = (overrides as Record<string, unknown>)[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return undefined;
      tests[key as keyof SavedTestLimits] = value;
    }
  }
  return { rule: resolved.rule, table: resolved.table, tests };
}

const TOP_LEVEL = ['schema', 'schemaVersion', 'target', 'title', 'description', 'metadata', 'cases'];
const CASE = ['id', 'title', 'input', 'expect'];
const EXPECT = ['status', 'output', 'hit', 'issueCode'];

/**
 * Checks a saved test document, with paths into it. Inputs are only required to be objects
 * here; whether they fit the definition's input schema is what a case may test (`invalid`).
 * Returns the cases, or `undefined` when anything is wrong.
 */
function checkTests(tests: unknown, limits: Limits, issues: Collector): SavedTestCase[] | undefined {
  const before = issues.count;
  const plain = { maxStringLength: limits.rule.maxStringLength, maxNesting: maxNesting(limits.rule) + 4, maxBytes: limits.tests.maxTestBytes };
  if (!checkPlainData(tests, [], plain, (code, reason, path) => issues.add(code, reason, path), 'invalid_input')) return undefined;
  if (!isPlainObject(tests) || tests['schema'] !== RULE_TESTS_SCHEMA) {
    issues.add('invalid_input', 'not_rule_tests', isPlainObject(tests) ? ['schema'] : []);
    return undefined;
  }
  if (tests['schemaVersion'] !== 1) {
    issues.add('unsupported_version', 'unsupported_schema_version', ['schemaVersion']);
    return undefined;
  }
  const input = (reason: Parameters<Collector['add']>[1], path: (string | number)[]) => issues.add('invalid_input', reason, path);
  for (const key of Object.keys(tests)) if (!TOP_LEVEL.includes(key)) input('unknown_property', [key]);
  for (const key of ['target', 'cases']) if (!Object.hasOwn(tests, key)) input('missing_property', [key]);
  for (const key of ['title', 'description']) if (Object.hasOwn(tests, key) && typeof tests[key] !== 'string') input('invalid_type', [key]);
  if (Object.hasOwn(tests, 'metadata') && !isPlainObject(tests['metadata'])) input('invalid_type', ['metadata']);
  const target = tests['target'];
  if (Object.hasOwn(tests, 'target')) {
    if (!isPlainObject(target)) input('invalid_type', ['target']);
    else {
      for (const key of Object.keys(target)) if (key !== 'id') input('unknown_property', ['target', key]);
      if (typeof target['id'] !== 'string' || !DOCUMENT_ID.test(target['id'])) input(Object.hasOwn(target, 'id') ? 'invalid_id' : 'missing_property', ['target', 'id']);
    }
  }
  const cases = tests['cases'];
  if (Object.hasOwn(tests, 'cases')) {
    if (!Array.isArray(cases)) input('invalid_type', ['cases']);
    else if (cases.length === 0) input('no_cases', ['cases']);
    else if (cases.length > limits.tests.maxCases) issues.add('limit_exceeded', 'too_many_cases', ['cases']);
    else {
      const seen = new Set<string>();
      cases.forEach((test: unknown, index) => checkCase(test, ['cases', index], seen, issues));
    }
  }
  return issues.count === before ? (cases as SavedTestCase[]) : undefined;
}

function checkCase(test: unknown, path: (string | number)[], seen: Set<string>, issues: Collector): void {
  const input = (reason: Parameters<Collector['add']>[1], at: (string | number)[]) => issues.add('invalid_input', reason, at);
  if (!isPlainObject(test)) {
    input('invalid_type', path);
    return;
  }
  for (const key of Object.keys(test)) if (!CASE.includes(key)) input('unknown_property', [...path, key]);
  for (const key of ['id', 'input', 'expect']) if (!Object.hasOwn(test, key)) input('missing_property', [...path, key]);
  if (Object.hasOwn(test, 'id')) {
    const id = test['id'];
    if (typeof id !== 'string' || !DOCUMENT_ID.test(id)) input(typeof id === 'string' ? 'invalid_id' : 'invalid_type', [...path, 'id']);
    else if (seen.has(id)) input('duplicate_id', [...path, 'id']);
    else seen.add(id);
  }
  if (Object.hasOwn(test, 'title') && typeof test['title'] !== 'string') input('invalid_type', [...path, 'title']);
  if (Object.hasOwn(test, 'input') && !isPlainObject(test['input'])) input('invalid_type', [...path, 'input']);
  const expected = test['expect'];
  if (!Object.hasOwn(test, 'expect')) return;
  const at = [...path, 'expect'];
  if (!isPlainObject(expected)) {
    input('invalid_type', at);
    return;
  }
  for (const key of Object.keys(expected)) if (!EXPECT.includes(key)) input('unknown_property', [...at, key]);
  if (!Object.hasOwn(expected, 'status')) input('missing_property', [...at, 'status']);
  const status = expected['status'];
  if (Object.hasOwn(expected, 'status') && (typeof status !== 'string' || !STATUSES.includes(status))) input('unknown_status', [...at, 'status']);
  for (const key of ['output', 'hit']) {
    if (Object.hasOwn(expected, key) && status !== 'matched') input('expectation_not_applicable', [...at, key]);
  }
  if (Object.hasOwn(expected, 'issueCode')) {
    const code = expected['issueCode'];
    if (status !== 'invalid') input('expectation_not_applicable', [...at, 'issueCode']);
    else if (typeof code !== 'string' || !ISSUE_CODES.includes(code)) input('unknown_issue_code', [...at, 'issueCode']);
  }
  if (Object.hasOwn(expected, 'hit') && status === 'matched') {
    const hit = expected['hit'];
    const kind = own(hit, 'kind');
    const valid =
      isPlainObject(hit) &&
      ((kind === 'default' && Object.keys(hit).length === 1) ||
        (kind === 'row' && typeof hit['id'] === 'string' && DOCUMENT_ID.test(hit['id']) && Object.keys(hit).length === 2));
    if (!valid) input('invalid_hit', [...at, 'hit']);
  }
}
