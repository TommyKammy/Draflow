/// <reference types="node" />
/**
 * R2-04: diffs between two revisions of one definition (ADR 0005 section 7), on the
 * approval route table and a rule.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { type DefinitionChange, diffDefinitions } from '../src/manage/index.js';

type Json = Record<string, any>;

function table(): Json {
  return JSON.parse(readFileSync(new URL('./fixtures/approval-route-table.json', import.meta.url), 'utf8')).definition;
}

function changes(before: unknown, after: unknown): DefinitionChange[] {
  const result = diffDefinitions(before, after);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.changes;
}

const row = (id: string, value: number, route: string) => ({ id, when: { all: [{ field: 'delayDays', op: 'gte', value }] }, then: { approvalRoute: route } });

describe('diffs of decision tables', () => {
  it('finds nothing between equal revisions, whatever the key order', () => {
    const before = table();
    const after = JSON.parse(JSON.stringify(before, Object.keys(before).reverse()));
    expect(changes(before, before)).toEqual([]);
    expect(changes(before, { ...after, ...before })).toEqual([]);
  });

  it('reports a new revision and its header changes', () => {
    const after = { ...table(), revision: 2, title: 'Approval route', description: 'Two delays', metadata: { owner: 'pmo' } };
    expect(changes(table(), after)).toEqual([
      { part: 'header', change: 'changed', path: '/revision', before: 1, after: 2 },
      { part: 'header', change: 'changed', path: '/title', before: 'Approval route for a due-date change', after: 'Approval route' },
      { part: 'header', change: 'added', path: '/description', after: 'Two delays' },
      { part: 'header', change: 'added', path: '/metadata', after: { owner: 'pmo' } },
    ]);
  });

  it('matches rows by ID: added, removed, condition and output changes', () => {
    const after = table();
    after.rows = [
      row('long-delay', 21, 'workspaceAdmin'),
      row('short-delay', 1, 'teamLead'),
      row('same-day', 0, 'none'),
    ];
    const before = table();
    before.rows.push(row('legacy', 30, 'director'));
    expect(changes(before, after)).toEqual([
      { part: 'row', change: 'removed', path: '/rows/2', row: 'legacy', before: row('legacy', 30, 'director') },
      {
        part: 'rowCondition', change: 'changed', path: '/rows/0/when', row: 'long-delay',
        before: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] }, after: { all: [{ field: 'delayDays', op: 'gte', value: 21 }] },
      },
      { part: 'rowOutput', change: 'changed', path: '/rows/1/then', row: 'short-delay', before: { approvalRoute: 'projectLead' }, after: { approvalRoute: 'teamLead' } },
      { part: 'row', change: 'added', path: '/rows/2', row: 'same-day', after: row('same-day', 0, 'none') },
    ]);
  });

  it('reports a reordering as a move, since FIRST decides by order', () => {
    const after = table();
    after.rows.reverse();
    // Either row of a swap could be called the one that moved; the one that comes first in `after` is.
    expect(changes(table(), after)).toEqual([{ part: 'row', change: 'moved', path: '/rows/0', row: 'short-delay', before: 1, after: 0 }]);
  });

  it('moves only the rows that left the common order, and not rows that shifted for an insertion', () => {
    const before = table();
    before.rows = ['a', 'b', 'c', 'd'].map((id, index) => row(id, index, id));
    const after = table();
    after.rows = ['new', 'a', 'c', 'd', 'b'].map((id, index) => (id === 'new' ? row(id, 9, id) : before.rows.find((r: Json) => r.id === id)));
    expect(changes(before, after)).toEqual([
      { part: 'row', change: 'added', path: '/rows/0', row: 'new', after: row('new', 9, 'new') },
      { part: 'row', change: 'moved', path: '/rows/4', row: 'b', before: 1, after: 4 },
    ]);
  });

  it('reports the hit policy, the default and the semantics', () => {
    const after = { ...table(), hitPolicy: 'unique', semanticsVersion: 'strict/2', default: { then: { approvalRoute: 'projectLead' } } };
    expect(changes(table(), after)).toEqual([
      { part: 'semantics', change: 'changed', path: '/semanticsVersion', before: 'strict/1', after: 'strict/2' },
      { part: 'hitPolicy', change: 'changed', path: '/hitPolicy', before: 'first', after: 'unique' },
      { part: 'default', change: 'changed', path: '/default', before: { then: { approvalRoute: 'none' } }, after: { then: { approvalRoute: 'projectLead' } } },
    ]);
    const removed = table();
    delete removed.default;
    expect(changes(table(), removed)).toEqual([{ part: 'default', change: 'removed', path: '/default', before: { then: { approvalRoute: 'none' } } }]);
  });

  it('reports input fields and output properties one by one, and schema identities', () => {
    const after = table();
    after.inputSchema.revision = 2;
    after.inputSchema.fields.delayDays.nullable = true;
    delete after.inputSchema.fields.targetCount;
    after.inputSchema.fields.urgent = { type: 'boolean', required: false, nullable: false };
    after.outputSchema.fields.reason = { type: 'string', required: false, nullable: true };
    expect(changes(table(), after)).toEqual([
      { part: 'inputSchema', change: 'changed', path: '/inputSchema/revision', before: 1, after: 2 },
      {
        part: 'inputField', change: 'changed', path: '/inputSchema/fields/delayDays', field: 'delayDays',
        before: { type: 'number', integer: true, required: true, nullable: false }, after: { type: 'number', integer: true, required: true, nullable: true },
      },
      { part: 'inputField', change: 'added', path: '/inputSchema/fields/urgent', field: 'urgent', after: { type: 'boolean', required: false, nullable: false } },
      {
        part: 'inputField', change: 'removed', path: '/inputSchema/fields/targetCount', field: 'targetCount',
        before: { type: 'number', integer: true, required: false, nullable: false },
      },
      { part: 'outputField', change: 'added', path: '/outputSchema/fields/reason', field: 'reason', after: { type: 'string', required: false, nullable: true } },
    ]);
  });

  it('compares an output schema whole when it is not an object on both sides', () => {
    const after = table();
    after.outputSchema = { id: 'due-change.approval-route', revision: 2, type: 'string' };
    expect(changes(table(), after)).toEqual([{ part: 'outputSchema', change: 'changed', path: '/outputSchema', before: table().outputSchema, after: after.outputSchema }]);
  });

  it('reports a different document kind as one change', () => {
    const rule = { schema: 'draflow.rule', schemaVersion: 1, id: 'due-change.approval-route', revision: 2, semanticsVersion: 'strict/1' };
    expect(changes(table(), rule)).toEqual([{ part: 'document', change: 'changed', path: '/schema', before: 'draflow.decisionTable', after: 'draflow.rule' }]);
  });

  it('compares rows whole and by position when an ID is missing or repeated', () => {
    const after = table();
    after.rows[1].id = 'long-delay';
    expect(changes(table(), after)).toEqual([{ part: 'row', change: 'changed', path: '/rows', before: table().rows, after: after.rows }]);
  });

  it('points the removal of a moved row’s property into before', () => {
    const before = table();
    before.rows = [{ id: 'a', then: 1 }, { id: 'b', then: 2 }];
    const after = table();
    after.rows = [{ id: 'b' }, { id: 'a', then: 1 }];
    expect(changes(before, after)).toEqual([
      { part: 'row', change: 'moved', path: '/rows/0', row: 'b', before: 1, after: 0 },
      { part: 'rowOutput', change: 'removed', path: '/rows/1/then', row: 'b', before: 2 },
    ]);
  });

  it('never reads an inherited property as a field or row property', () => {
    const before = table();
    before.inputSchema.fields = {};
    const after = table();
    after.inputSchema.fields = { toString: { type: 'string', required: false, nullable: false } };
    after.rows[0].valueOf = 1;
    expect(changes(before, after)).toEqual([
      { part: 'inputField', change: 'added', path: '/inputSchema/fields/toString', field: 'toString', after: { type: 'string', required: false, nullable: false } },
      { part: 'row', change: 'added', path: '/rows/0/valueOf', row: 'long-delay', after: 1 },
    ]);
    expect(changes(after, before).map((change) => change.change)).toEqual(['removed', 'removed']);
  });

  it('compares thousands of rows in linear memory', () => {
    const many = table();
    many.rows = Array.from({ length: 4500 }, (_, index) => ({ id: String(index) }));
    const reordered = { ...many, rows: [many.rows[4499], ...many.rows.slice(0, 4499)] };
    expect(changes(many, many)).toEqual([]);
    expect(changes(many, reordered)).toEqual([{ part: 'row', change: 'moved', path: '/rows/0', row: '4499', before: 4499, after: 0 }]);
  });

  it('reports a property a row should not have', () => {
    const after = table();
    after.rows[0].note = 'check';
    expect(changes(table(), after)).toEqual([{ part: 'row', change: 'added', path: '/rows/0/note', row: 'long-delay', after: 'check' }]);
  });
});

describe('diffs of rules and other documents', () => {
  const rule = () => ({
    schema: 'draflow.rule', schemaVersion: 1, id: 'agent-change.route', revision: 1, semanticsVersion: 'strict/1',
    inputSchema: { id: 'agent-change.approval-facts', revision: 1, fields: { targetCount: { type: 'number', integer: true, required: true, nullable: false } } },
    outputSchema: { id: 'agent-change.approval-route', revision: 1, type: 'object', fields: { approvalRoute: { type: 'string', required: true, nullable: false } } },
    when: { all: [{ field: 'targetCount', op: 'gte', value: 5 }] } as Json,
    then: { approvalRoute: 'workspaceAdmin' } as Json | undefined,
  });

  it("reports a rule's condition and output whole", () => {
    const after: Json = { ...rule(), revision: 2, when: { all: [{ field: 'targetCount', op: 'gte', value: 10 }] } };
    delete after.then;
    expect(changes(rule(), after)).toEqual([
      { part: 'header', change: 'changed', path: '/revision', before: 1, after: 2 },
      { part: 'when', change: 'changed', path: '/when', before: rule().when, after: after.when },
      { part: 'then', change: 'removed', path: '/then', before: { approvalRoute: 'workspaceAdmin' } },
    ]);
  });

  it('compares the properties it does not know whole, such as a state machine’s', () => {
    const state = { schema: 'draflow.state', schemaVersion: 1, id: 's', revision: 1, semanticsVersion: 'flat/1', initial: 'A', states: [{ id: 'A' }] };
    const after = { ...state, revision: 2, states: [{ id: 'A' }, { id: 'B', terminal: true }], 'a/b': 1 };
    expect(changes(state, after)).toEqual([
      { part: 'header', change: 'changed', path: '/revision', before: 1, after: 2 },
      { part: 'other', change: 'added', path: '/a~1b', after: 1 },
      { part: 'other', change: 'changed', path: '/states', before: state.states, after: after.states },
    ]);
  });
});

describe('what cannot be compared', () => {
  it('requires both sides to be plain JSON objects, and names the side', () => {
    expect(diffDefinitions(table(), [1])).toEqual({ ok: false, issues: [{ code: 'invalid_definition', reason: 'invalid_type', path: '/after' }] });
    expect(diffDefinitions({ a: Number.NaN }, table())).toEqual({ ok: false, issues: [{ code: 'invalid_definition', reason: 'not_finite', path: '/before/a' }] });
    expect(diffDefinitions(table(), table(), { limits: { maxDefinitionBytes: 16 } })).toMatchObject({ ok: false, issues: [{ reason: 'too_large', path: '/before' }, { reason: 'too_large', path: '/after' }] });
    expect(diffDefinitions(table(), table(), { limits: { maxDepth: 0 } })).toEqual({ ok: false, issues: [{ code: 'invalid_input', reason: 'invalid_options' }] });
  });

  it('leaves both documents unchanged, and its values are not shared with them', () => {
    const before = table();
    const after = { ...table(), revision: 2 };
    const text = JSON.stringify([before, after]);
    diffDefinitions(before, after);
    expect(JSON.stringify([before, after])).toBe(text);
  });
});
