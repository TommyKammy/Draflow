/// <reference types="node" />
/**
 * R2-01: decision table documents and their checks (ADR 0005 sections 1 and 9). R2-02:
 * what evaluation does beyond the shared fixtures (fixtures/table-evaluation.json): copies,
 * purity, options and unexpected data.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type DecisionIssue, evaluateRule, type ResolvedRuleDefinition } from '../src/index.js';
import { evaluateDecisionTable, type ResolvedDecisionTable, TABLE_SCHEMA, validateDecisionTable } from '../src/table/index.js';

type Json = Record<string, any>;

// Parsed fresh for every use, so no test can change another's copy.
function fixture(): Json {
  return JSON.parse(readFileSync(new URL('./fixtures/approval-route-table.json', import.meta.url), 'utf8'));
}

function table(change: (definition: Json, resolved: Json) => void = () => {}): ResolvedDecisionTable {
  const resolved = fixture();
  change(resolved.definition, resolved);
  return resolved as ResolvedDecisionTable;
}

function issuesOf(resolved: ResolvedDecisionTable, options?: Parameters<typeof validateDecisionTable>[1]): Pick<DecisionIssue, 'code' | 'reason' | 'path'>[] {
  const result = validateDecisionTable(resolved, options);
  if (result.ok) throw new Error('expected issues');
  return result.issues.map(({ code, reason, path }) => (path === undefined ? { code, reason } : { code, reason, path }));
}

const row = (id: string, value = 1) => ({ id, when: { all: [{ field: 'delayDays', op: 'gte', value }] }, then: { approvalRoute: id } });

describe('decision table documents', () => {
  it('accepts the FIRST table, a UNIQUE table and a table without a default', () => {
    expect(validateDecisionTable(table())).toEqual({ ok: true });
    expect(validateDecisionTable(table((definition) => (definition.hitPolicy = 'unique')))).toEqual({ ok: true });
    expect(validateDecisionTable(table((definition) => delete definition.default))).toEqual({ ok: true });
  });

  it('accepts a row named `default`, since hits are tagged by kind', () => {
    expect(validateDecisionTable(table((definition) => (definition.rows[1].id = 'default')))).toEqual({ ok: true });
  });

  it('is another kind of document than a rule: each check refuses the other', () => {
    expect(TABLE_SCHEMA).toBe('draflow.decisionTable');
    const refused = evaluateRule(table() as unknown as ResolvedRuleDefinition, { delayDays: 14 });
    expect(refused).toMatchObject({ status: 'invalid', issues: [{ code: 'invalid_definition', reason: 'not_a_rule', path: '/schema' }] });
    expect(issuesOf(table((definition) => (definition.schema = 'draflow.rule')))).toEqual([
      { code: 'invalid_definition', reason: 'not_a_decision_table', path: '/schema' },
    ]);
  });

  it('reports an unknown format or semantics alone', () => {
    expect(issuesOf(table((definition) => ((definition.schemaVersion = 2), (definition.hitPolicy = 'collect'))))).toEqual([
      { code: 'unsupported_version', reason: 'unsupported_schema_version', path: '/schemaVersion' },
    ]);
    expect(issuesOf(table((definition) => (definition.semanticsVersion = 'strict/2')))).toEqual([
      { code: 'unsupported_version', reason: 'unsupported_semantics', path: '/semanticsVersion' },
    ]);
  });

  it('checks the wrapper as for rules: digest and dependencies', () => {
    expect(
      issuesOf(
        table((_, resolved) => {
          resolved.contentDigest = '';
          resolved.dependencies = [{ id: 'other', revision: 1, contentDigest: 'sha256:x' }];
        }),
      ),
    ).toEqual([
      { code: 'invalid_definition', reason: 'invalid_digest' },
      { code: 'invalid_definition', reason: 'unsupported_dependency' },
    ]);
  });

  it('requires a known hit policy, an output schema and rows, and no other properties', () => {
    expect(
      issuesOf(
        table((definition) => {
          definition.hitPolicy = 'collect';
          delete definition.outputSchema;
          delete definition.rows;
          definition.when = { all: [] };
        }),
      ),
    ).toEqual([
      { code: 'invalid_definition', reason: 'unknown_property', path: '/when' },
      { code: 'invalid_definition', reason: 'missing_property', path: '/outputSchema' },
      { code: 'invalid_definition', reason: 'missing_property', path: '/rows' },
      { code: 'invalid_definition', reason: 'unknown_hit_policy', path: '/hitPolicy' },
    ]);
    expect(issuesOf(table((definition) => (definition.hitPolicy = ['first'])))).toEqual([
      { code: 'invalid_definition', reason: 'unknown_hit_policy', path: '/hitPolicy' },
    ]);
  });

  it('requires at least one row in an array', () => {
    expect(issuesOf(table((definition) => (definition.rows = [])))).toEqual([{ code: 'invalid_definition', reason: 'no_rows', path: '/rows' }]);
    expect(issuesOf(table((definition) => (definition.rows = {})))).toEqual([{ code: 'invalid_definition', reason: 'invalid_type', path: '/rows' }]);
  });

  it('requires each row to have a unique, valid ID, a condition and an output, and nothing else', () => {
    expect(
      issuesOf(
        table((definition) => {
          definition.rows = [
            row('first'),
            { id: 'first', when: row('x').when, then: { approvalRoute: 'x' } },
            { id: 'bad id', when: row('x').when, then: { approvalRoute: 'x' }, title: 'extra' },
            { id: 7, when: row('x').when },
            'not a row',
          ];
        }),
      ),
    ).toEqual([
      { code: 'invalid_definition', reason: 'duplicate_id', path: '/rows/1/id' },
      { code: 'invalid_definition', reason: 'unknown_property', path: '/rows/2/title' },
      { code: 'invalid_definition', reason: 'invalid_id', path: '/rows/2/id' },
      { code: 'invalid_definition', reason: 'missing_property', path: '/rows/3/then' },
      { code: 'invalid_definition', reason: 'invalid_type', path: '/rows/3/id' },
      { code: 'invalid_definition', reason: 'invalid_type', path: '/rows/4' },
    ]);
  });

  it('checks every row condition against the input schema, before anything is evaluated', () => {
    expect(
      issuesOf(
        table((definition) => {
          definition.rows[0].when = { all: [{ field: 'delay', op: 'gte', value: 14 }] };
          definition.rows[1].when = { any: [{ field: 'delayDays', op: 'eq', value: '1' }, { field: 'targetCount', op: 'isNull' }] };
        }),
      ),
    ).toEqual([
      { code: 'invalid_definition', reason: 'unknown_field', path: '/rows/0/when/all/0/field' },
      { code: 'invalid_definition', reason: 'type_mismatch', path: '/rows/1/when/any/0/value' },
      { code: 'invalid_definition', reason: 'operator_not_applicable', path: '/rows/1/when/any/1/op' },
    ]);
  });

  it('checks each row output and the default against the output schema', () => {
    expect(
      issuesOf(
        table((definition) => {
          definition.rows[0].then = { approvalRoute: 3 };
          definition.rows[1].then = {};
          definition.default = { then: { approvalRoute: null }, title: 'extra' };
        }),
      ),
    ).toEqual([
      { code: 'invalid_definition', reason: 'type_mismatch', path: '/rows/0/then/approvalRoute' },
      { code: 'invalid_definition', reason: 'missing_required', path: '/rows/1/then/approvalRoute' },
      { code: 'invalid_definition', reason: 'unknown_property', path: '/default/title' },
      { code: 'invalid_definition', reason: 'null_value', path: '/default/then/approvalRoute' },
    ]);
    expect(issuesOf(table((definition) => (definition.default = { approvalRoute: 'none' })))).toEqual([
      { code: 'invalid_definition', reason: 'unknown_property', path: '/default/approvalRoute' },
      { code: 'invalid_definition', reason: 'missing_property', path: '/default/then' },
    ]);
    expect(issuesOf(table((definition) => (definition.default = 'none')))).toEqual([{ code: 'invalid_definition', reason: 'invalid_type', path: '/default' }]);
  });

  it('still checks outputs for size when the output schema cannot be read', () => {
    const issues = issuesOf(
      table((definition) => {
        definition.outputSchema = { id: 'x', revision: 1, type: 'tuple' };
        definition.rows[0].then = { approvalRoute: 'x'.repeat(40) };
      }),
      { limits: { maxOutputBytes: 32 } },
    );
    expect(issues.at(-1)).toEqual({ code: 'limit_exceeded', reason: 'too_large', path: '/rows/0/then' });
  });
});

describe('decision table limits', () => {
  const rows = (count: number) => (definition: Json) => (definition.rows = Array.from({ length: count }, (_, index) => row(`row-${index}`)));

  it('accepts maxRows rows and refuses one more', () => {
    expect(validateDecisionTable(table(rows(256)), { limits: { maxConditions: 512 } })).toEqual({ ok: true });
    expect(issuesOf(table(rows(257)), { limits: { maxConditions: 1024 } })).toEqual([{ code: 'limit_exceeded', reason: 'too_many_rows', path: '/rows' }]);
    expect(validateDecisionTable(table(rows(3)), { tableLimits: { maxRows: 3 } })).toEqual({ ok: true });
    expect(issuesOf(table(rows(4)), { tableLimits: { maxRows: 3 } })).toEqual([{ code: 'limit_exceeded', reason: 'too_many_rows', path: '/rows' }]);
  });

  it('counts conditions across every row against maxConditions', () => {
    // Each row has a group and a leaf: two conditions.
    expect(validateDecisionTable(table(rows(2)), { limits: { maxConditions: 4 } })).toEqual({ ok: true });
    expect(issuesOf(table(rows(3)), { limits: { maxConditions: 4 } })).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_conditions', path: '/rows/2/when' },
    ]);
  });

  it('refuses invalid options', () => {
    for (const options of [{ tableLimits: { maxRows: 0 } }, { tableLimits: { maxColumns: 3 } }, { tableLimits: null }, { limits: { maxDepth: -1 } }]) {
      expect(issuesOf(table(), options as never)).toEqual([{ code: 'invalid_input', reason: 'invalid_options' }]);
    }
  });
});

describe('decision table data', () => {
  it('runs no getter and leaves the table unchanged', () => {
    const resolved = table();
    const before = JSON.stringify(resolved);
    let read = false;
    Object.defineProperty(resolved.definition.rows[0], 'then', { enumerable: true, get: () => ((read = true), { approvalRoute: 'x' }) });
    expect(issuesOf(resolved).map((issue) => issue.reason)).toEqual(['not_plain_data']);
    expect(read).toBe(false);

    const plain = table();
    validateDecisionTable(plain);
    expect(JSON.stringify(plain)).toBe(before);
  });
});

describe('decision table evaluation', () => {
  it('returns a copy of the output, and changes neither the table nor the input', () => {
    const resolved = table();
    const input = { delayDays: 20 };
    const before = JSON.stringify([resolved, input]);
    const result = evaluateDecisionTable(resolved, input);
    if (result.status !== 'matched') throw new Error('expected a match');
    (result.output as Json).approvalRoute = 'changed';
    expect(JSON.stringify([resolved, input])).toBe(before);
    expect(evaluateDecisionTable(resolved, input)).toMatchObject({ output: { approvalRoute: 'workspaceAdmin' } });
  });

  it('decides the same way on every call', () => {
    const results = [0, 3, 14, 20].map((delayDays) => JSON.stringify(evaluateDecisionTable(table(), { delayDays })));
    expect([0, 3, 14, 20].map((delayDays) => JSON.stringify(evaluateDecisionTable(table(), { delayDays })))).toEqual(results);
  });

  it('applies the table limits it is given', () => {
    expect(evaluateDecisionTable(table(), { delayDays: 20 }, { tableLimits: { maxRows: 1 } })).toEqual({
      status: 'invalid',
      issues: [{ code: 'limit_exceeded', reason: 'too_many_rows', path: '/rows' }],
    });
    expect(evaluateDecisionTable(table(), { delayDays: 20 }, { tableLimits: { maxRows: 0 } })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'invalid_options' }],
    });
    expect(evaluateDecisionTable(table(), { delayDays: 20 }, null as never)).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'invalid_options' }],
    });
  });

  it('runs no getter in the input', () => {
    let read = false;
    const input = Object.defineProperty({}, 'delayDays', { enumerable: true, get: () => ((read = true), 20) });
    expect(evaluateDecisionTable(table(), input)).toMatchObject({ status: 'invalid', issues: [{ code: 'invalid_input' }] });
    expect(read).toBe(false);
  });

  it('never throws: data that throws when read becomes unexpected_error', () => {
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error('boom'); } });
    expect(evaluateDecisionTable(table(), throwing)).toEqual({ status: 'invalid', issues: [{ code: 'invalid_input', reason: 'unexpected_error' }] });
    const wrapper = new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error('boom'); } });
    expect(evaluateDecisionTable(wrapper as never, { delayDays: 1 })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }],
    });
  });

  it('keeps no match, a default, a conflict and an error apart (R-10)', () => {
    const statuses = (resolved: ResolvedDecisionTable, delayDays: unknown) => {
      const result = evaluateDecisionTable(resolved, { delayDays } as never);
      return result.status === 'matched' ? result.hit.kind : result.status === 'invalid' ? result.issues[0]!.code : result.status;
    };
    expect(statuses(table(), 20)).toBe('row');
    expect(statuses(table(), 0)).toBe('default');
    expect(statuses(table((definition) => delete definition.default), 0)).toBe('notMatched');
    expect(statuses(table((definition) => (definition.hitPolicy = 'unique')), 20)).toBe('conflict');
    expect(statuses(table(), -1.5)).toBe('invalid_input');
  });
});
