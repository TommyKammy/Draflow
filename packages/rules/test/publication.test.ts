/// <reference types="node" />
/**
 * R2-05: saved tests (ADR 0005 section 8) and the check before publishing (section 5), on
 * the approval route table.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ResolvedRuleDefinition } from '../src/index.js';
import { checkPublication, computeContentDigest, runSavedTests, type SavedTests } from '../src/manage/index.js';
import type { ResolvedDecisionTable } from '../src/table/index.js';

type Json = Record<string, any>;

function table(): ResolvedDecisionTable & Json {
  return JSON.parse(readFileSync(new URL('./fixtures/approval-route-table.json', import.meta.url), 'utf8'));
}

function tests(cases: Json[] = passing()): SavedTests & Json {
  return { schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: 'due-change.approval-route' }, cases } as SavedTests & Json;
}

const passing = (): Json[] => [
  { id: 'two-weeks', input: { delayDays: 14 }, expect: { status: 'matched', hit: { kind: 'row', id: 'long-delay' }, output: { approvalRoute: 'workspaceAdmin' } } },
  { id: 'three-days', input: { delayDays: 3 }, expect: { status: 'matched', hit: { kind: 'row', id: 'short-delay' } } },
  { id: 'no-delay', input: { delayDays: 0 }, expect: { status: 'matched', hit: { kind: 'default' }, output: { approvalRoute: 'none' } } },
  { id: 'fraction', title: 'Not a whole day', input: { delayDays: 1.5 }, expect: { status: 'invalid', issueCode: 'invalid_input' } },
];

function report(resolved: unknown, saved: unknown, options?: Parameters<typeof runSavedTests>[2]) {
  const result = runSavedTests(resolved as ResolvedDecisionTable, saved as SavedTests, options);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.report;
}

function issues(resolved: unknown, saved: unknown, options?: Parameters<typeof runSavedTests>[2]) {
  const result = runSavedTests(resolved as ResolvedDecisionTable, saved as SavedTests, options);
  if (result.ok) throw new Error('expected issues');
  return result.issues;
}

describe('saved tests', () => {
  it('pass when every case decides as it expects, with a conditions trace', () => {
    const done = report(table(), tests());
    expect(done.passed).toBe(true);
    expect(done.cases.map((test) => [test.case, test.passed, test.mismatches])).toEqual([
      ['two-weeks', true, []], ['three-days', true, []], ['no-delay', true, []], ['fraction', true, []],
    ]);
    expect(done.cases[0]!.result).toMatchObject({ status: 'matched', trace: { rows: [{ row: 'long-delay', result: 'true' }, { row: 'short-delay', result: 'skipped' }] } });
  });

  it('name what differed in a failing case', () => {
    const done = report(table(), tests([
      { id: 'hit', input: { delayDays: 20 }, expect: { status: 'matched', hit: { kind: 'row', id: 'short-delay' } } },
      { id: 'default', input: { delayDays: 3 }, expect: { status: 'matched', hit: { kind: 'default' }, output: { approvalRoute: 'none' } } },
      { id: 'status', input: { delayDays: 0 }, expect: { status: 'notMatched' } },
      { id: 'code', input: { delayDays: 'x' }, expect: { status: 'invalid', issueCode: 'conflict' } },
      { id: 'invalid', input: { delayDays: 3 }, expect: { status: 'invalid', issueCode: 'invalid_input' } },
    ]));
    expect(done.passed).toBe(false);
    expect(done.cases.map((test) => [test.case, test.mismatches])).toEqual([
      ['hit', ['hit']],
      ['default', ['output', 'hit']],
      ['status', ['status']],
      ['code', ['issueCode']],
      ['invalid', ['status', 'issueCode']],
    ]);
  });

  it('tell a row named default from the default', () => {
    const named = table();
    named.definition.rows[0]!.id = 'default';
    const done = report(named, tests([{ id: 'row', input: { delayDays: 20 }, expect: { status: 'matched', hit: { kind: 'default' } } }]));
    expect(done.cases[0]!.mismatches).toEqual(['hit']);
  });

  it('catch a UNIQUE conflict by its issue code', () => {
    const unique = table();
    unique.definition.hitPolicy = 'unique';
    const done = report(unique, tests([{ id: 'both', input: { delayDays: 20 }, expect: { status: 'invalid', issueCode: 'conflict' } }]));
    expect(done.passed).toBe(true);
  });

  it('run against rules too, where a hit can never match', () => {
    const rule: ResolvedRuleDefinition = {
      definition: {
        schema: 'draflow.rule', schemaVersion: 1, id: 'due-change.approval-route', revision: 1, semanticsVersion: 'strict/1',
        inputSchema: table().definition.inputSchema,
        when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] },
      },
      contentDigest: 'sha256:x',
      dependencies: [],
    };
    const done = report(rule, tests([
      { id: 'long', input: { delayDays: 14 }, expect: { status: 'matched' } },
      { id: 'short', input: { delayDays: 3 }, expect: { status: 'notMatched' } },
      { id: 'hit', input: { delayDays: 14 }, expect: { status: 'matched', hit: { kind: 'default' } } },
    ]));
    expect(done.cases.map((test) => test.mismatches)).toEqual([[], [], ['hit']]);
  });

  it('run nothing for a definition that does not validate, or tests for another definition', () => {
    const broken = table();
    broken.definition.rows = [];
    expect(issues(broken, tests())).toEqual([{ code: 'invalid_definition', reason: 'no_rows', path: '/rows' }]);
    const other = tests();
    other.target.id = 'agent-change.route';
    expect(issues(table(), other)).toEqual([{ code: 'invalid_input', reason: 'target_mismatch', path: '/target/id' }]);
  });

  it('check the test document', () => {
    expect(issues(table(), { ...tests(), schema: 'draflow.rule' })).toEqual([{ code: 'invalid_input', reason: 'not_rule_tests', path: '/schema' }]);
    expect(issues(table(), { ...tests(), schemaVersion: 2 })).toEqual([{ code: 'unsupported_version', reason: 'unsupported_schema_version', path: '/schemaVersion' }]);
    const { target: _, ...untargeted } = tests();
    expect(issues(table(), { ...untargeted, note: 1 })).toEqual([
      { code: 'invalid_input', reason: 'unknown_property', path: '/note' },
      { code: 'invalid_input', reason: 'missing_property', path: '/target' },
    ]);
    expect(issues(table(), tests([]))).toEqual([{ code: 'invalid_input', reason: 'no_cases', path: '/cases' }]);
    expect(issues(table(), tests(), { testLimits: { maxCases: 3 } })).toEqual([{ code: 'limit_exceeded', reason: 'too_many_cases', path: '/cases' }]);
    expect(issues(table(), tests(), { testLimits: { maxTestBytes: 64 } })).toEqual([{ code: 'limit_exceeded', reason: 'too_large', path: '' }]);
  });

  it('check each case and its expectation', () => {
    expect(issues(table(), tests([
      { id: 'a', input: { delayDays: 1 }, expect: { status: 'matched' } },
      { id: 'a', input: [], expect: { status: 'done' }, extra: true },
      { id: 'b', input: {}, expect: { status: 'notMatched', output: 1, hit: { kind: 'default' } } },
      { id: 'c', input: {}, expect: { status: 'matched', issueCode: 'invalid_input' } },
      { id: 'd', input: {}, expect: { status: 'invalid', issueCode: 'bad' } },
      { id: 'e', input: {}, expect: { status: 'matched', hit: { kind: 'row' } } },
      { id: 'f', input: {}, expect: { status: 'matched', hit: { kind: 'default', id: 'x' } } },
      { input: {}, expect: {} },
      'case' as never,
    ]))).toEqual([
      { code: 'invalid_input', reason: 'unknown_property', path: '/cases/1/extra' },
      { code: 'invalid_input', reason: 'duplicate_id', path: '/cases/1/id' },
      { code: 'invalid_input', reason: 'invalid_type', path: '/cases/1/input' },
      { code: 'invalid_input', reason: 'unknown_status', path: '/cases/1/expect/status' },
      { code: 'invalid_input', reason: 'expectation_not_applicable', path: '/cases/2/expect/output' },
      { code: 'invalid_input', reason: 'expectation_not_applicable', path: '/cases/2/expect/hit' },
      { code: 'invalid_input', reason: 'expectation_not_applicable', path: '/cases/3/expect/issueCode' },
      { code: 'invalid_input', reason: 'unknown_issue_code', path: '/cases/4/expect/issueCode' },
      { code: 'invalid_input', reason: 'invalid_hit', path: '/cases/5/expect/hit' },
      { code: 'invalid_input', reason: 'invalid_hit', path: '/cases/6/expect/hit' },
      { code: 'invalid_input', reason: 'missing_property', path: '/cases/7/id' },
      { code: 'invalid_input', reason: 'missing_property', path: '/cases/7/expect/status' },
      { code: 'invalid_input', reason: 'invalid_type', path: '/cases/8' },
    ]);
  });

  it('refuse invalid options and never throw', () => {
    expect(issues(table(), tests(), { testLimits: { maxCases: 0 } })).toEqual([{ code: 'invalid_input', reason: 'invalid_options' }]);
    expect(issues(table(), tests(), { testLimits: { maxRuns: 1 } } as never)).toEqual([{ code: 'invalid_input', reason: 'invalid_options' }]);
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error('boom'); } });
    expect(runSavedTests(table(), throwing as never).ok).toBe(false);
  });
});

describe('the check before publishing', () => {
  const candidate = (change: (definition: Json) => void = () => {}) => {
    const definition = table().definition as Json;
    change(definition);
    return definition;
  };
  /** The table as the host stored revision 1, with a digest from before the rule (ADR 0005 section 4). */
  const published = () => ({ ...table(), contentDigest: 'sha256:stored-before-the-rule' });

  it('lets a valid first revision through, with its digest', async () => {
    const check = await checkPublication({ candidate: candidate(), tests: tests() });
    const digest = await computeContentDigest(candidate());
    expect(check).toMatchObject({ publishable: true, reasons: [], issues: [], contentDigest: digest.ok && digest.contentDigest, tests: { passed: true } });
    expect(check).not.toHaveProperty('changes');
  });

  it('lets a new revision through, with the diff from the previous one', async () => {
    const check = await checkPublication({ candidate: candidate((d) => ((d.revision = 2), d.rows.reverse())), previous: published(), tests: tests() });
    expect(check.reasons).toEqual(['tests_failed']);
    expect(check.changes).toEqual([
      { part: 'header', change: 'changed', path: '/revision', before: 1, after: 2 },
      { part: 'row', change: 'moved', path: '/rows/0', row: 'short-delay', before: 1, after: 0 },
    ]);
    expect(check.tests!.cases.filter((test) => !test.passed).map((test) => test.case)).toEqual(['two-weeks']);
    const fine = await checkPublication({ candidate: candidate((d) => (d.revision = 2)), previous: published(), tests: tests() });
    expect(fine).toMatchObject({ publishable: true, reasons: [], changes: [{ part: 'header', path: '/revision' }] });
  });

  it('refuses a candidate that does not validate, and runs no tests on it', async () => {
    const check = await checkPublication({ candidate: candidate((d) => (d.hitPolicy = 'collect')), tests: tests() });
    expect(check).toMatchObject({ publishable: false, reasons: ['invalid_definition'], issues: [{ reason: 'unknown_hit_policy', path: '/hitPolicy' }] });
    expect(check.contentDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(check).not.toHaveProperty('tests');
    const unreadable = await checkPublication({ candidate: { a: Number.NaN } });
    expect(unreadable).toEqual({ publishable: false, reasons: ['invalid_definition'], issues: [{ code: 'invalid_definition', reason: 'not_finite', path: '/a' }] });
  });

  it('refuses another ID and a lower revision', async () => {
    const check = await checkPublication({ candidate: candidate((d) => (d.id = 'other.route')), previous: { ...published(), definition: { ...table().definition, revision: 3 } } });
    expect(check.reasons).toEqual(['id_mismatch', 'revision_not_newer']);
  });

  it('tells an unchanged revision from other content under the same revision, by content not digest', async () => {
    const reordered = Object.fromEntries(Object.entries(table().definition).reverse());
    expect((await checkPublication({ candidate: reordered, previous: published() })).reasons).toEqual(['already_published']);
    const changed = await checkPublication({ candidate: candidate((d) => (d.default.then.approvalRoute = 'projectLead')), previous: published() });
    expect(changed.reasons).toEqual(['revision_conflict']);
    expect(changed.changes).toEqual([{ part: 'default', change: 'changed', path: '/default', before: { then: { approvalRoute: 'none' } }, after: { then: { approvalRoute: 'projectLead' } } }]);
  });

  it('refuses tests that do not validate or target another definition', async () => {
    const other = tests();
    other.target.id = 'agent-change.route';
    expect(await checkPublication({ candidate: candidate(), tests: other })).toMatchObject({
      publishable: false, reasons: ['invalid_tests'], issues: [{ reason: 'target_mismatch' }],
    });
  });

  it('checks rules as well as tables', async () => {
    const rule = { schema: 'draflow.rule', schemaVersion: 1, id: 'agent-change.route', revision: 1, semanticsVersion: 'strict/1', inputSchema: table().definition.inputSchema, when: { field: 'delayDays', op: 'gte', value: 5 } };
    expect(await checkPublication({ candidate: rule })).toMatchObject({ publishable: true });
    expect(await checkPublication({ candidate: { ...rule, schema: 'draflow.state' } })).toMatchObject({ reasons: ['invalid_definition'], issues: [{ reason: 'not_a_rule' }] });
  });

  it('checks the candidate as it was when the call began, whatever the caller edits meanwhile', async () => {
    const request = { candidate: candidate((d) => (d.revision = 2)), previous: published(), tests: tests() };
    const digest = await computeContentDigest(candidate((d) => (d.revision = 2)));
    const pending = checkPublication(request);
    request.candidate.revision = 1;
    request.candidate.rows.reverse();
    const check = await pending;
    expect(check).toMatchObject({ publishable: true, contentDigest: digest.ok && digest.contentDigest, tests: { passed: true } });
    expect(check.changes).toEqual([{ part: 'header', change: 'changed', path: '/revision', before: 1, after: 2 }]);
  });

  it('leaves what it is given unchanged', async () => {
    const request = { candidate: candidate((d) => (d.revision = 2)), previous: published(), tests: tests() };
    const text = JSON.stringify(request);
    await checkPublication(request);
    expect(JSON.stringify(request)).toBe(text);
  });
});
