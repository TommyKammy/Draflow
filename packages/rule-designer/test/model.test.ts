/// <reference types="node" />
/**
 * R1c-01: the document model (docs/rules-r1c-plan.md section 4, ADR 0006 section 4).
 * A draft keeps what it did not edit, edits change only the part they name, every result
 * is checked like `@draflow/rules` checks it, and content the designer cannot read is
 * opened read-only and never written (R-09).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Condition, RuleDefinition } from '@draflow/rules';
import { canonicalJson, diffDefinitions } from '@draflow/rules/manage';
import type { DecisionTableDefinition } from '@draflow/rules/table';
import { applyEdit, formatPointer, openDraft, operatorsFor, parsePointer, type Draft, type Edit } from '../src/index.js';

const table = (JSON.parse(readFileSync(new URL('../../rules/test/fixtures/approval-route-table.json', import.meta.url), 'utf8')) as {
  definition: DecisionTableDefinition;
}).definition;

/** A rule with nested groups, metadata and keys in a non-alphabetical order. */
function rule(): RuleDefinition {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'due-change.needs-review',
    revision: 3,
    semanticsVersion: 'strict/1',
    title: 'Needs review',
    metadata: { owner: 'ops', z: 1, a: [2, { nested: true }] },
    inputSchema: {
      id: 'due-change.facts',
      revision: 1,
      fields: {
        delayDays: { type: 'number', integer: true, required: true, nullable: false },
        priority: { type: 'string', required: true, nullable: false },
        ratio: { type: 'number', required: false, nullable: false },
        note: { type: 'string', required: false, nullable: true },
      },
    },
    outputSchema: { id: 'due-change.review', revision: 1, type: 'object', fields: { level: { type: 'string', required: true, nullable: false } } },
    when: {
      all: [
        { field: 'delayDays', op: 'gte', value: 7 },
        { any: [{ field: 'priority', op: 'eq', value: 'high' }, { field: 'priority', op: 'in', value: ['urgent', 'blocker'] }] },
      ],
    },
    then: { level: 'manager' },
  };
}

/** Freezes every object and array, so any write to the value throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

const canonical = (value: unknown) => {
  const result = canonicalJson(value);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.json;
};

function changes(before: unknown, after: unknown) {
  const result = diffDefinitions(before, after);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return result.changes.map(({ part, change, path }) => ({ part, change, path }));
}

/** Applies edits in turn, failing the test on a refusal. */
function edit(draft: Draft, ...edits: Edit[]): Draft {
  for (const one of edits) {
    const result = applyEdit(draft, one);
    if (!result.ok) throw new Error(`${one.type} was refused: ${result.reason}`);
    draft = result.draft;
  }
  return draft;
}

const reasons = (draft: Draft) => draft.issues.map((issue) => `${issue.reason} ${issue.path ?? ''}`.trim());
const leaf = (field: string, op: string, value?: unknown) => (value === undefined ? { field, op } : { field, op, value }) as Condition;

describe('opening a draft', () => {
  it('copies a readable definition and keeps it equal to what was opened', () => {
    const original = deepFreeze(rule());
    const draft = openDraft(original);
    expect(draft).toMatchObject({ kind: 'rule', status: 'valid', changed: false, issues: [] });
    expect(draft.original).toBe(original);
    expect(draft.document).not.toBe(original);
    expect(draft.document).toEqual(original);
    expect(JSON.stringify(draft.document)).toBe(JSON.stringify(original));
    expect(canonical(draft.document)).toBe(canonical(original));
    expect(changes(original, draft.document)).toEqual([]);

    const tableDraft = openDraft(table);
    expect(tableDraft).toMatchObject({ kind: 'decisionTable', status: 'valid' });
    expect(JSON.stringify(tableDraft.document)).toBe(JSON.stringify(table));
  });

  it('keeps -0, integers and key order as they were', () => {
    const original = { ...rule(), metadata: { negative: -0, big: 9007199254740991, order: { b: 1, a: 2 } } };
    const document = openDraft(original).document as typeof original;
    expect(Object.is(document.metadata.negative, -0)).toBe(true);
    expect(document.metadata.big).toBe(9007199254740991);
    expect(Object.keys(document.metadata.order)).toEqual(['b', 'a']);
    expect(Object.keys(document)).toEqual(Object.keys(original));
  });

  it('opens a definition with issues it understands as invalid, with the issues where they are', () => {
    const mismatched = { ...rule(), when: { all: [leaf('delayDays', 'gte', 'seven'), leaf('unknownField', 'eq', 1), { any: [] }] } };
    const draft = openDraft(mismatched);
    expect(draft.status).toBe('invalid');
    expect(reasons(draft)).toEqual(['type_mismatch /when/all/0/value', 'unknown_field /when/all/1/field', 'empty_group /when/all/2/any']);

    const fraction = openDraft({ ...rule(), when: leaf('delayDays', 'eq', 1.5) });
    expect(fraction.status).toBe('invalid');
    expect(reasons(fraction)).toEqual(['not_integer /when/value']);
    expect((fraction.document as RuleDefinition).when).toEqual(leaf('delayDays', 'eq', 1.5));

    const output = openDraft({ ...rule(), then: { level: 3 } });
    expect(output.status).toBe('invalid');
    expect(reasons(output)).toEqual(['type_mismatch /then/level']);

    const duplicateRows = openDraft({ ...table, rows: [table.rows[0], { ...table.rows[1], id: 'long-delay' }] });
    expect(duplicateRows.status).toBe('invalid');
    expect(reasons(duplicateRows)).toEqual(['duplicate_id /rows/1/id']);
  });

  it("opens a definition over the host's limits as invalid, not read-only, so it can be cut down", () => {
    const draft = openDraft(rule(), { limits: { maxConditions: 2 } });
    expect(draft.status).toBe('invalid');
    expect(draft.issues[0]).toMatchObject({ code: 'limit_exceeded', reason: 'too_many_conditions' });

    const rows = openDraft(table, { tableLimits: { maxRows: 1 } });
    expect(rows.status).toBe('invalid');
    expect(reasons(rows)).toEqual(['too_many_rows /rows']);

    const long = openDraft({ ...rule(), title: 'x'.repeat(40) }, { limits: { maxStringLength: 10 } });
    expect(long.status).toBe('invalid');
    expect(long.issues[0]).toMatchObject({ code: 'limit_exceeded', reason: 'string_too_long' });
  });

  const unreadable: Array<[string, unknown]> = [
    ['a newer schema version', { ...rule(), schemaVersion: 2 }],
    ['newer semantics', { ...rule(), semanticsVersion: 'strict/2' }],
    ['an unknown operator', { ...rule(), when: { all: [leaf('priority', 'matches', 'h.*')] } }],
    ['an unknown property on a condition', { ...rule(), when: { field: 'priority', op: 'eq', value: 'high', caseSensitive: false } }],
    ['an unknown kind of condition', { ...rule(), when: { not: leaf('priority', 'eq', 'high') } }],
    ['a group with two keys', { ...rule(), when: { all: [leaf('priority', 'eq', 'high')], any: [leaf('priority', 'eq', 'low')] } }],
    ['an unknown top-level property', { ...rule(), owner: 'ops' }],
    ['an unknown field type', { ...rule(), inputSchema: { id: 'x', revision: 1, fields: { at: { type: 'date', required: true, nullable: false } } } }],
    ['a missing input schema', (({ inputSchema: _schema, ...rest }) => rest)(rule())],
    ['an unknown hit policy', { ...table, hitPolicy: 'collect' }],
    ['a row that is not an object', { ...table, rows: [table.rows[0], 'second'] }],
    ['a table without rows, which no row edit can reach', (({ rows: _rows, ...rest }) => rest)(table)],
    ['rows that are null', { ...table, rows: null }],
    ['rows that are an object', { ...table, rows: { 0: table.rows[0] } }],
    ['a state machine', { schema: 'draflow.state', schemaVersion: 1 }],
    ['something else', 'not a definition'],
    ['data that is not plain', { ...rule(), metadata: { at: new Date(0) } }],
  ];

  it.each(unreadable)('opens %s read-only, keeping the value as it was', (_label, original) => {
    const draft = openDraft(original);
    expect(draft.status).toBe('readOnly');
    expect(draft.document).toBe(original);
    expect(draft.original).toBe(original);
    expect(applyEdit(draft, { type: 'setTitle', value: 'changed' })).toEqual({ ok: false, reason: 'read_only' });
  });

  /** A rule whose metadata, or whose condition, nests `depth` levels deep. */
  function nested(depth: number, where: 'metadata' | 'when'): unknown {
    if (where === 'metadata') {
      const root: Record<string, unknown> = {};
      let level = root;
      for (let index = 0; index < depth; index++) level = level['n'] = {};
      return { ...rule(), metadata: root };
    }
    let condition: Condition = leaf('priority', 'eq', 'high');
    for (let index = 0; index < depth; index++) condition = { all: [condition] };
    return { ...rule(), when: condition };
  }

  it("opens a document nested deeper than the host's limit as invalid, so it can be flattened", () => {
    const draft = openDraft(nested(20, 'when'));
    expect(draft.status).toBe('invalid');
    expect(draft.issues[0]).toMatchObject({ code: 'limit_exceeded', reason: 'too_deep' });
    expect(openDraft(nested(200, 'metadata')).status).toBe('invalid');
  });

  it('opens a document nested past what it can read read-only, without exhausting the stack or memory', () => {
    for (const [depth, where] of [[300, 'when'], [600, 'metadata'], [5_000, 'metadata'], [50_000, 'metadata']] as const) {
      const document = nested(depth, where);
      const draft = openDraft(document);
      expect(draft.status, `${where} ${depth}`).toBe('readOnly');
      expect(draft.document).toBe(document);
    }
  });

  it('opens a circular value read-only without walking it forever', () => {
    const circular: Record<string, unknown> = rule() as never;
    (circular['metadata'] as Record<string, unknown>)['self'] = circular;
    const draft = openDraft(circular);
    expect(draft.status).toBe('readOnly');
    expect(draft.document).toBe(circular);
  });

  it('opens a document whose schema is an accessor read-only, without running it', () => {
    let calls = 0;
    const throwing = Object.defineProperty({ ...rule() }, 'schema', { get: () => { calls++; throw new Error('getter'); }, enumerable: true });
    const counting = Object.defineProperty({ ...rule() }, 'schema', { get: () => { calls++; return 'draflow.rule'; }, enumerable: true });
    for (const document of [throwing, counting]) {
      const draft = openDraft(document);
      expect(draft.status).toBe('readOnly');
      expect(draft.document).toBe(document);
    }
    expect(calls).toBe(0);
  });
});

describe('editing a rule', () => {
  it('changes only the condition an edit names, and never the opened value', () => {
    const original = deepFreeze(rule());
    const draft = openDraft(original);
    const next = edit(draft, { type: 'replaceCondition', at: '/when/all/0', condition: leaf('delayDays', 'gte', 14) });
    expect(next).toMatchObject({ status: 'valid', changed: true });
    expect(draft.changed).toBe(false);
    expect(changes(original, next.document)).toEqual([{ part: 'when', change: 'changed', path: '/when' }]);
    const before = original as RuleDefinition;
    const after = next.document as RuleDefinition;
    expect((after.when as { all: Condition[] }).all[0]).toEqual(leaf('delayDays', 'gte', 14));
    // Everything else is the same value, in the same order.
    expect(after.metadata).toBe((draft.document as RuleDefinition).metadata);
    expect(after.inputSchema).toBe((draft.document as RuleDefinition).inputSchema);
    expect((after.when as { all: Condition[] }).all[1]).toBe(((draft.document as RuleDefinition).when as { all: Condition[] }).all[1]);
    expect(Object.keys(after)).toEqual(Object.keys(before));
  });

  it('inserts, removes and moves members of groups, keeping their order', () => {
    let draft = openDraft(rule());
    draft = edit(draft, { type: 'insertCondition', group: '/when/all/1', index: 1, condition: leaf('note', 'isNull') });
    expect(((draft.document as RuleDefinition).when as { all: [unknown, { any: Condition[] }] }).all[1].any).toEqual([
      leaf('priority', 'eq', 'high'),
      leaf('note', 'isNull'),
      leaf('priority', 'in', ['urgent', 'blocker']),
    ]);

    // Out of the nested group to the front of the root group.
    draft = edit(draft, { type: 'moveCondition', from: '/when/all/1/any/1', group: '/when', index: 0 });
    let when = (draft.document as RuleDefinition).when as { all: Condition[] };
    expect(when.all[0]).toEqual(leaf('note', 'isNull'));
    expect((when.all[2] as { any: Condition[] }).any).toHaveLength(2);

    // Into a group that comes after it in the same array: the index shift is accounted for.
    draft = edit(draft, { type: 'moveCondition', from: '/when/all/0', group: '/when/all/2', index: 2 });
    when = (draft.document as RuleDefinition).when as { all: Condition[] };
    expect(when.all).toHaveLength(2);
    expect((when.all[1] as { any: Condition[] }).any.at(-1)).toEqual(leaf('note', 'isNull'));

    draft = edit(draft, { type: 'removeCondition', at: '/when/all/1/any/2' }, { type: 'moveCondition', from: '/when/all/1', group: '/when', index: 0 });
    when = (draft.document as RuleDefinition).when as { all: Condition[] };
    expect(when.all[0]).toHaveProperty('any');
    expect(draft.status).toBe('valid');
  });

  it('changes, wraps and unwraps groups', () => {
    let draft = openDraft(rule());
    draft = edit(draft, { type: 'setGroupKind', at: '/when', kind: 'any' });
    expect(Object.keys((draft.document as RuleDefinition).when)).toEqual(['any']);
    draft = edit(draft, { type: 'wrapCondition', at: '/when/any/0', kind: 'all' });
    expect(((draft.document as RuleDefinition).when as { any: Condition[] }).any[0]).toEqual({ all: [leaf('delayDays', 'gte', 7)] });
    draft = edit(draft, { type: 'unwrapCondition', at: '/when/any/0' });
    expect(((draft.document as RuleDefinition).when as { any: Condition[] }).any[0]).toEqual(leaf('delayDays', 'gte', 7));
    expect(applyEdit(draft, { type: 'unwrapCondition', at: '/when' })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('leaves an emptied group as an issue to fix, not a refusal', () => {
    const draft = edit(openDraft(rule()), { type: 'removeCondition', at: '/when/all/1/any/1' }, { type: 'removeCondition', at: '/when/all/1/any/0' });
    expect(draft.status).toBe('invalid');
    expect(reasons(draft)).toEqual(['empty_group /when/all/1/any']);
    const fixed = edit(draft, { type: 'insertCondition', group: '/when/all/1', index: 0, condition: leaf('priority', 'eq', 'low') });
    expect(fixed.status).toBe('valid');
  });

  it('sets and removes the output, and edits the title and description', () => {
    let draft = edit(openDraft(rule()), { type: 'setOutput', at: '/then', value: { level: 'director' } });
    expect((draft.document as RuleDefinition).then).toEqual({ level: 'director' });
    draft = edit(draft, { type: 'removeOutput' });
    expect(draft.status).toBe('invalid');
    expect(reasons(draft)).toEqual(['output_schema_without_then /outputSchema']);
    draft = edit(draft, { type: 'setOutput', at: '/then', value: { level: 'lead' } });
    expect(draft.status).toBe('valid');

    draft = edit(draft, { type: 'setTitle', value: 'Review needed' }, { type: 'setDescription', value: 'Long delays' });
    expect(draft.document).toMatchObject({ title: 'Review needed', description: 'Long delays' });
    draft = edit(draft, { type: 'setTitle', value: undefined });
    expect(draft.document).not.toHaveProperty('title');
    expect(applyEdit(draft, { type: 'setTitle', value: 3 as never })).toEqual({ ok: false, reason: 'invalid_value' });
  });

  it('keeps a fraction on an integer field as an issue rather than rounding it (R-11)', () => {
    const draft = edit(openDraft(rule()), { type: 'replaceCondition', at: '/when/all/0', condition: leaf('delayDays', 'gte', 7.5) });
    expect(draft.status).toBe('invalid');
    expect(reasons(draft)).toEqual(['not_integer /when/all/0/value']);
    expect(((draft.document as RuleDefinition).when as { all: Condition[] }).all[0]).toEqual(leaf('delayDays', 'gte', 7.5));
  });

  it('refuses edits that would leave content it cannot read', () => {
    const draft = openDraft(rule());
    expect(applyEdit(draft, { type: 'replaceCondition', at: '/when/all/0', condition: leaf('priority', 'matches', 'h.*') })).toEqual({
      ok: false,
      reason: 'unreadable_result',
    });
    expect(applyEdit(draft, { type: 'insertCondition', group: '/when', index: 0, condition: { not: leaf('priority', 'eq', 'x') } as never })).toEqual({
      ok: false,
      reason: 'unreadable_result',
    });
    // A value that is not plain data is refused as it is, never turned into something else.
    expect(applyEdit(draft, { type: 'setOutput', at: '/then', value: { level: new Date(0) } as never })).toEqual({ ok: false, reason: 'invalid_value' });
    expect(applyEdit(draft, { type: 'setOutput', at: '/then', value: { level: Number.NaN } })).toEqual({ ok: false, reason: 'invalid_value' });
    const values: Array<[string, unknown]> = [
      ['a sparse array', new Array(1)],
      ['an array with a hole', [1, , 3]],
      ['an array with an extra property', Object.assign([1], { extra: true })],
      ['an accessor', Object.defineProperty({}, 'level', { get: () => 'manager', enumerable: true })],
      ['a property that is not enumerable', Object.defineProperty({}, 'level', { value: 'manager', enumerable: false })],
      ['a symbol key', { level: 'manager', [Symbol('s')]: 1 }],
      ['undefined', { level: undefined }],
      ['an own __proto__ key', JSON.parse('{"__proto__":null,"level":"director"}')],
      ['a constructor key', { constructor: 'x', level: 'director' }],
      ['a nested prototype key', { level: { prototype: 1 } }],
      ['nesting past what a draft can read', Array.from({ length: 600 }).reduce<unknown>((inner) => [inner], 1)],
    ];
    for (const [label, value] of values) {
      expect(applyEdit(draft, { type: 'setOutput', at: '/then', value: value as never }), label).toEqual({ ok: false, reason: 'invalid_value' });
    }
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    expect(applyEdit(draft, { type: 'setOutput', at: '/then', value: loop as never })).toEqual({ ok: false, reason: 'invalid_value' });

    // An object referenced twice would be copied once per reference: 2^40 copies here.
    let shared: unknown = { level: 'manager' };
    for (let index = 0; index < 40; index++) shared = { left: shared, right: shared };
    const started = Date.now();
    expect(applyEdit(draft, { type: 'setOutput', at: '/then', value: shared as never })).toEqual({ ok: false, reason: 'invalid_value' });
    expect(Date.now() - started).toBeLessThan(1_000);
    const twice = { level: 'manager' };
    expect(applyEdit(draft, { type: 'setOutput', at: '/then', value: { a: twice, b: twice } as never })).toEqual({ ok: false, reason: 'invalid_value' });
  });

  it("adds a rule's or a row's missing condition, which opened as an issue to fix", () => {
    const { when: _when, ...withoutWhen } = rule();
    const draft = openDraft(withoutWhen);
    expect(draft.status).toBe('invalid');
    expect(reasons(draft)).toEqual(['missing_property /when']);
    expect(applyEdit(draft, { type: 'insertCondition', group: '/when', index: 0, condition: leaf('priority', 'eq', 'x') })).toEqual({ ok: false, reason: 'not_found' });
    const fixed = edit(draft, { type: 'replaceCondition', at: '/when', condition: leaf('priority', 'eq', 'high') });
    expect(fixed.status).toBe('valid');
    expect(Object.keys(fixed.document as object).at(-1)).toBe('when');

    const { when: _rowWhen, ...rowWithoutWhen } = structuredClone(table.rows[0]!);
    const tableDraft = openDraft({ ...table, rows: [rowWithoutWhen, table.rows[1]] });
    expect(reasons(tableDraft)).toEqual(['missing_property /rows/0/when']);
    expect(edit(tableDraft, { type: 'replaceCondition', at: '/rows/0/when', condition: leaf('delayDays', 'gte', 14) }).status).toBe('valid');
    expect(applyEdit(tableDraft, { type: 'replaceCondition', at: '/rows/2/when', condition: leaf('delayDays', 'gte', 14) })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('refuses places that are not what the edit works on', () => {
    const draft = openDraft(rule());
    const refusals: Array<[Edit, string]> = [
      [{ type: 'removeCondition', at: '/when' }, 'not_found'],
      [{ type: 'removeCondition', at: '/when/all/5' }, 'not_found'],
      [{ type: 'removeCondition', at: '/inputSchema' }, 'not_found'],
      [{ type: 'insertCondition', group: '/when/all/0', index: 0, condition: leaf('priority', 'eq', 'x') }, 'not_found'],
      [{ type: 'insertCondition', group: '/when', index: 3, condition: leaf('priority', 'eq', 'x') }, 'invalid_index'],
      [{ type: 'insertCondition', group: '/when', index: -1, condition: leaf('priority', 'eq', 'x') }, 'invalid_index'],
      [{ type: 'replaceCondition', at: '/when/all/01', condition: leaf('priority', 'eq', 'x') }, 'not_found'],
      [{ type: 'replaceCondition', at: 'when', condition: leaf('priority', 'eq', 'x') }, 'not_found'],
      [{ type: 'moveCondition', from: '/when/all/1', group: '/when/all/1', index: 0 }, 'invalid_target'],
      [{ type: 'setOutput', at: '/metadata', value: 1 }, 'not_found'],
      [{ type: 'insertRow', index: 0, when: leaf('priority', 'eq', 'x'), then: {} }, 'not_applicable'],
      [{ type: 'setHitPolicy', value: 'first' }, 'not_applicable'],
      [{ type: 'setDefault', value: undefined }, 'not_applicable'],
    ];
    for (const [one, reason] of refusals) expect(applyEdit(draft, one), one.type).toEqual({ ok: false, reason });
  });

  it("copies an edit's values, so later changes by the caller do not reach the draft", () => {
    const condition = { field: 'priority', op: 'in', value: ['high'] } as { field: string; op: 'in'; value: string[] };
    const draft = edit(openDraft(rule()), { type: 'replaceCondition', at: '/when/all/1', condition });
    condition.value.push('low');
    expect(((draft.document as RuleDefinition).when as { all: Condition[] }).all[1]).toEqual(leaf('priority', 'in', ['high']));
  });

  it('round-trips through JSON: what the host saves opens to the same document (R-09)', () => {
    const draft = edit(
      openDraft(rule()),
      { type: 'insertCondition', group: '/when', index: 2, condition: leaf('ratio', 'hasField') },
      { type: 'setGroupKind', at: '/when/all/1', kind: 'all' },
    );
    const saved = JSON.parse(JSON.stringify(draft.document)) as unknown;
    const reopened = openDraft(saved);
    expect(reopened.status).toBe('valid');
    expect(reopened.document).toEqual(draft.document);
    expect(canonical(reopened.document)).toBe(canonical(draft.document));
    expect(changes(draft.document, reopened.document)).toEqual([]);
  });
});

describe('editing a decision table', () => {
  it('inserts rows with IDs no other row has, and keeps existing IDs', () => {
    // A copy of a row, not the same objects: a shared reference is not plain data.
    const opened = { ...table, rows: [...table.rows, { ...structuredClone(table.rows[1]!), id: 'row-4' }] };
    let draft = openDraft(opened);
    draft = edit(draft, { type: 'insertRow', index: 1, when: leaf('delayDays', 'gte', 30), then: { approvalRoute: 'director' } });
    let rows = (draft.document as DecisionTableDefinition).rows;
    expect(rows.map((row) => row.id)).toEqual(['long-delay', 'row-5', 'short-delay', 'row-4']);
    draft = edit(draft, { type: 'insertRow', index: 4, when: leaf('delayDays', 'gte', 60), then: { approvalRoute: 'board' } });
    rows = (draft.document as DecisionTableDefinition).rows;
    expect(rows.map((row) => row.id)).toEqual(['long-delay', 'row-5', 'short-delay', 'row-4', 'row-6']);
    expect(draft.status).toBe('valid');
    expect(changes(opened, draft.document).filter((change) => change.change === 'added').map((change) => change.path)).toEqual(['/rows/1', '/rows/4']);
  });

  it('moves and removes rows, and the diff names the rows by ID', () => {
    let draft = edit(openDraft(table), { type: 'moveRow', from: 1, to: 0 });
    expect((draft.document as DecisionTableDefinition).rows.map((row) => row.id)).toEqual(['short-delay', 'long-delay']);
    expect(changes(table, draft.document).map(({ part, change }) => `${part} ${change}`)).toContain('row moved');
    draft = edit(draft, { type: 'removeRow', index: 0 });
    expect((draft.document as DecisionTableDefinition).rows.map((row) => row.id)).toEqual(['long-delay']);
    draft = edit(draft, { type: 'removeRow', index: 0 });
    expect(draft.status).toBe('invalid');
    expect(reasons(draft)).toEqual(['no_rows /rows']);
    expect(applyEdit(draft, { type: 'moveRow', from: 0, to: 0 })).toEqual({ ok: false, reason: 'invalid_index' });
    // An empty table is fixed by inserting a row.
    draft = edit(draft, { type: 'insertRow', index: 0, when: leaf('delayDays', 'gte', 30), then: { approvalRoute: 'director' } });
    expect(draft.status).toBe('valid');
  });

  it("edits a row's condition and output, the default and the hit policy", () => {
    let draft = edit(
      openDraft(table),
      { type: 'replaceCondition', at: '/rows/0/when/all/0', condition: leaf('delayDays', 'gte', 21) },
      { type: 'insertCondition', group: '/rows/1/when', index: 1, condition: leaf('targetCount', 'hasField') },
      { type: 'setOutput', at: '/rows/1/then', value: { approvalRoute: 'teamLead' } },
      { type: 'setOutput', at: '/default/then', value: { approvalRoute: 'nobody' } },
      { type: 'setHitPolicy', value: 'unique' },
    );
    const document = draft.document as DecisionTableDefinition;
    expect(document.rows[0]!.when).toEqual({ all: [leaf('delayDays', 'gte', 21)] });
    expect(document.rows[1]!.when).toEqual({ all: [leaf('delayDays', 'gte', 1), leaf('targetCount', 'hasField')] });
    expect(document.rows[1]!.then).toEqual({ approvalRoute: 'teamLead' });
    expect(document.default).toEqual({ then: { approvalRoute: 'nobody' } });
    expect(document.hitPolicy).toBe('unique');
    expect(Object.keys(document)).toEqual(Object.keys(table));
    expect(draft.status).toBe('valid');

    draft = edit(draft, { type: 'setDefault', value: undefined });
    expect(draft.document).not.toHaveProperty('default');
    expect(applyEdit(draft, { type: 'setOutput', at: '/default/then', value: { approvalRoute: 'x' } })).toEqual({ ok: false, reason: 'not_found' });
    draft = edit(draft, { type: 'setDefault', value: { approvalRoute: 'none' } });
    expect((draft.document as DecisionTableDefinition).default).toEqual({ then: { approvalRoute: 'none' } });
    expect(Object.keys(draft.document as object).at(-1)).toBe('default');
  });

  it('refuses a hit policy it cannot read, and rule-only edits', () => {
    const draft = openDraft(table);
    expect(applyEdit(draft, { type: 'setHitPolicy', value: 'collect' as never })).toEqual({ ok: false, reason: 'unreadable_result' });
    expect(applyEdit(draft, { type: 'removeOutput' })).toEqual({ ok: false, reason: 'not_applicable' });
    expect(applyEdit(draft, { type: 'replaceCondition', at: '/when', condition: leaf('delayDays', 'gte', 1) })).toEqual({ ok: false, reason: 'not_found' });
    expect(applyEdit(draft, { type: 'setOutput', at: '/rows/9/then', value: {} })).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('helpers', () => {
  it('lists the operators the check accepts for a field', () => {
    expect(operatorsFor({ type: 'number', required: true, nullable: false })).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in']);
    expect(operatorsFor({ type: 'string', required: false, nullable: true })).toEqual(['eq', 'neq', 'in', 'hasField', 'isMissing', 'isNull', 'isNotNull']);
    expect(operatorsFor({ type: 'boolean', required: true, nullable: true })).toEqual(['eq', 'neq', 'in', 'isNull', 'isNotNull']);

    // Every listed operator passes the check, and every other one is refused as not applicable.
    const fields = rule().inputSchema.fields;
    for (const [id, field] of Object.entries(fields)) {
      for (const op of ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'hasField', 'isMissing', 'isNull', 'isNotNull']) {
        const scalar = field.type === 'number' ? 1 : field.type === 'string' ? 'x' : true;
        const value = op === 'in' ? [scalar] : ['hasField', 'isMissing', 'isNull', 'isNotNull'].includes(op) ? undefined : scalar;
        const draft = openDraft({ ...rule(), when: leaf(id, op, value) });
        const listed = operatorsFor(field).includes(op as never);
        expect(draft.status, `${id} ${op}`).toBe(listed ? 'valid' : 'invalid');
      }
    }
  });

  it('reads and writes JSON Pointers as the issues of @draflow/rules write them', () => {
    expect(parsePointer('/rows/0/when/all/1')).toEqual(['rows', '0', 'when', 'all', '1']);
    expect(parsePointer('/a~1b/c~0d')).toEqual(['a/b', 'c~d']);
    expect(parsePointer('')).toEqual([]);
    expect(parsePointer('rows')).toBeUndefined();
    expect(parsePointer('/a~2')).toBeUndefined();
    expect(formatPointer(['a/b', 'c~d', 0])).toBe('/a~1b/c~0d/0');
  });
});
