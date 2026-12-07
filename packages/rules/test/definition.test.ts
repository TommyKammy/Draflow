import { describe, expect, it } from 'vitest';
import { type DecisionIssue, type ResolvedRuleDefinition, validateRuleDefinition } from '../src/index.js';

type Json = Record<string, unknown>;

/** The proposal's due-date change rule, with a few more fields to compare against. */
function rule(overrides: Json = {}): Json {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'due-change.long-delay-route',
    revision: 1,
    semanticsVersion: 'strict/1',
    inputSchema: {
      id: 'due-change.approval-facts',
      revision: 1,
      fields: {
        delayDays: { type: 'number', integer: true, required: true, nullable: false },
        ratio: { type: 'number', required: false, nullable: false },
        priority: { type: 'string', required: true, nullable: true },
        milestone: { type: 'boolean', required: false, nullable: true },
      },
    },
    outputSchema: {
      id: 'due-change.approval-route',
      revision: 1,
      type: 'object',
      fields: { approvalRoute: { type: 'string', required: true, nullable: false } },
    },
    when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] },
    then: { approvalRoute: 'projectAdmin' },
    ...overrides,
  };
}

function resolved(definition: unknown, extra: Json = {}): ResolvedRuleDefinition {
  return { definition, contentDigest: 'sha256:test', dependencies: [], ...extra } as unknown as ResolvedRuleDefinition;
}

function issuesOf(definition: unknown, options?: Parameters<typeof validateRuleDefinition>[1], extra?: Json): DecisionIssue[] {
  const result = validateRuleDefinition(resolved(definition, extra), options);
  return result.ok ? [] : result.issues;
}

const reasons = (issues: DecisionIssue[]) => issues.map((issue) => `${issue.reason} ${issue.path ?? ''}`.trim());

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

describe('valid definitions', () => {
  it('accepts the rule with a constant output', () => {
    expect(validateRuleDefinition(resolved(rule()))).toEqual({ ok: true });
  });

  it('accepts a predicate without then and outputSchema', () => {
    const { then: _then, outputSchema: _output, ...predicate } = rule();
    expect(issuesOf(predicate)).toEqual([]);
  });

  it('accepts a leaf as the root condition, every operator on its applicable fields, and in: []', () => {
    expect(issuesOf(rule({ when: { field: 'delayDays', op: 'lt', value: 3 } }))).toEqual([]);
    const when = {
      any: [
        { field: 'delayDays', op: 'eq', value: 7 },
        { field: 'priority', op: 'neq', value: 'low' },
        { field: 'ratio', op: 'lte', value: 0.5 },
        { field: 'milestone', op: 'in', value: [true] },
        { field: 'priority', op: 'in', value: [] },
        { all: [{ field: 'ratio', op: 'hasField' }, { field: 'ratio', op: 'gt', value: -0 }] },
        { field: 'milestone', op: 'isMissing' },
        { field: 'priority', op: 'isNull' },
        { field: 'milestone', op: 'isNotNull' },
      ],
    };
    expect(issuesOf(rule({ when }))).toEqual([]);
  });

  // R-05: false, 0, the empty string and null are valid constants.
  it('accepts false, 0, empty string and null as constant outputs', () => {
    for (const [type, then] of [['boolean', false], ['number', 0], ['string', '']] as const) {
      expect(issuesOf(rule({ outputSchema: { id: 'out', revision: 1, type }, then }))).toEqual([]);
    }
    expect(issuesOf(rule({ outputSchema: { id: 'out', revision: 1, type: 'string', nullable: true }, then: null }))).toEqual([]);
  });

  it('accepts nested object and array outputs, title, description and metadata', () => {
    const outputSchema = {
      id: 'out', revision: 1, type: 'object',
      fields: {
        steps: { type: 'array', required: true, nullable: false, maxItems: 2, items: { type: 'string' } },
        note: { type: 'string', required: false, nullable: true },
      },
    };
    const definition = rule({ title: 'Long delay', description: '14 days or more', metadata: { owner: { team: 'pm' } }, outputSchema, then: { steps: ['a', 'b'] } });
    expect(issuesOf(definition)).toEqual([]);
  });

  it('does not modify the definition', () => {
    const definition = deepFreeze(rule());
    const copy = JSON.stringify(definition);
    expect(issuesOf(definition)).toEqual([]);
    expect(JSON.stringify(definition)).toBe(copy);
  });
});

describe('versions and the resolved wrapper', () => {
  it('rejects documents that are not rules', () => {
    expect(reasons(issuesOf(rule({ schema: 'draflow.workflow' })))).toEqual(['not_a_rule /schema']);
    expect(reasons(issuesOf('rule'))).toEqual(['not_a_rule']);
  });

  // R-01: every branch is validated, and an unknown version is reported.
  it('reports an unknown schema or semantics version alone', () => {
    expect(issuesOf(rule({ schemaVersion: 2, when: { bogus: true } }))).toEqual([
      { code: 'unsupported_version', reason: 'unsupported_schema_version', path: '/schemaVersion' },
    ]);
    expect(issuesOf(rule({ semanticsVersion: 'strict/2', when: { bogus: true } }))).toEqual([
      { code: 'unsupported_version', reason: 'unsupported_semantics', path: '/semanticsVersion' },
    ]);
  });

  it('requires a digest and no dependencies', () => {
    expect(reasons(issuesOf(rule(), undefined, { contentDigest: '' }))).toEqual(['invalid_digest']);
    const dependency = { id: 'other', revision: 1, contentDigest: 'x' };
    expect(reasons(issuesOf(rule(), undefined, { dependencies: [dependency] }))).toEqual(['unsupported_dependency']);
  });

  it('rejects host limits that are not positive safe integers or unknown', () => {
    for (const limits of [{ maxDepth: 0 }, { maxDepth: 1.5 }, { maxDepth: Number.NaN }, { maxBytes: 1 }]) {
      expect(issuesOf(rule(), { limits } as never)).toEqual([{ code: 'invalid_input', reason: 'invalid_options' }]);
    }
  });
});

describe('document structure', () => {
  it('reports unknown and missing properties', () => {
    const { when: _when, ...rest } = rule({ extra: 1 });
    expect(reasons(issuesOf(rest))).toEqual(['unknown_property /extra', 'missing_property /when']);
  });

  it('checks IDs and revisions', () => {
    const definition = rule({ id: 'has space', revision: 0 });
    (definition['inputSchema'] as Json)['revision'] = 1.5;
    expect(reasons(issuesOf(definition))).toEqual(['invalid_id /id', 'invalid_revision /revision', 'invalid_revision /inputSchema/revision']);
  });

  it('checks input field schemas', () => {
    const fields = {
      '1bad': { type: 'number', required: true, nullable: false },
      when: { type: 'date', required: true, nullable: false },
      label: { type: 'string', integer: true, required: true, nullable: false },
      flag: { type: 'boolean', required: 'yes' },
    };
    const definition = rule({ inputSchema: { id: 'in', revision: 1, fields }, when: { field: 'label', op: 'eq', value: 'x' } });
    expect(reasons(issuesOf(definition))).toEqual([
      'invalid_id /inputSchema/fields/1bad',
      'unknown_field_type /inputSchema/fields/when/type',
      'unknown_property /inputSchema/fields/label/integer',
      'missing_property /inputSchema/fields/flag/nullable',
      'invalid_type /inputSchema/fields/flag/required',
      // The condition still names a field, but that field's schema is invalid.
      'unknown_field /when/field',
    ]);
  });
});

describe('conditions', () => {
  const leaf = (condition: Json) => reasons(issuesOf(rule({ when: { any: [{ field: 'delayDays', op: 'gt', value: 0 }, condition] } })));

  it('validates branches that short-circuiting would never reach', () => {
    expect(leaf({ field: 'missingField', op: 'eq', value: 1 })).toEqual(['unknown_field /when/any/1/field']);
  });

  it('rejects unknown operators and malformed leaves', () => {
    expect(leaf({ field: 'delayDays', op: 'between', value: 1 })).toEqual(['unknown_operator /when/any/1/op']);
    expect(leaf({ field: 'delayDays', op: 'eq' })).toEqual(['missing_property /when/any/1/value']);
    expect(leaf({ field: 'ratio', op: 'hasField', value: true })).toEqual(['unknown_property /when/any/1/value']);
    expect(leaf({ field: 7, op: 'eq', value: 1 })).toEqual(['invalid_type /when/any/1/field']);
    expect(leaf({ value: 1 })).toEqual(['invalid_condition /when/any/1']);
    expect(leaf({ all: [{ field: 'delayDays', op: 'gt', value: 0 }], any: [] })).toEqual(['unknown_property /when/any/1/any']);
  });

  it('rejects empty groups', () => {
    expect(reasons(issuesOf(rule({ when: { all: [] } })))).toEqual(['empty_group /when/all']);
    expect(leaf({ any: [] })).toEqual(['empty_group /when/any/1/any']);
  });

  // R-11: integer fields take safe integers only, never rounded.
  it('requires constants of the field type, never null, and safe integers for integer fields', () => {
    expect(leaf({ field: 'delayDays', op: 'eq', value: '14' })).toEqual(['type_mismatch /when/any/1/value']);
    expect(leaf({ field: 'priority', op: 'eq', value: null })).toEqual(['null_value /when/any/1/value']);
    expect(leaf({ field: 'delayDays', op: 'gte', value: 1.5 })).toEqual(['not_integer /when/any/1/value']);
    expect(leaf({ field: 'delayDays', op: 'gte', value: 2 ** 53 })).toEqual(['not_integer /when/any/1/value']);
    expect(leaf({ field: 'ratio', op: 'gte', value: 1.5 })).toEqual([]);
  });

  it('allows order operators on numbers only', () => {
    expect(leaf({ field: 'priority', op: 'gt', value: 'a' })).toEqual(['operator_not_applicable /when/any/1/op']);
  });

  it('checks in lists', () => {
    expect(leaf({ field: 'priority', op: 'in', value: 'high' })).toEqual(['type_mismatch /when/any/1/value']);
    expect(leaf({ field: 'priority', op: 'in', value: ['high', 3, null] })).toEqual([
      'type_mismatch /when/any/1/value/1',
      'null_value /when/any/1/value/2',
    ]);
  });

  it('rejects presence checks that cannot vary on valid input', () => {
    expect(leaf({ field: 'delayDays', op: 'hasField' })).toEqual(['operator_not_applicable /when/any/1/op']);
    expect(leaf({ field: 'priority', op: 'isMissing' })).toEqual(['operator_not_applicable /when/any/1/op']);
    expect(leaf({ field: 'ratio', op: 'isNull' })).toEqual(['operator_not_applicable /when/any/1/op']);
    expect(leaf({ field: 'delayDays', op: 'isNotNull' })).toEqual(['operator_not_applicable /when/any/1/op']);
  });

  it('carries the field ID, never the value, in issues', () => {
    const [issue] = issuesOf(rule({ when: { field: 'priority', op: 'eq', value: 404 } }));
    expect(issue).toEqual({ code: 'invalid_definition', reason: 'type_mismatch', path: '/when/value', field: 'priority' });
  });
});

describe('constant output', () => {
  it('requires then and outputSchema together', () => {
    const { outputSchema: _output, ...withoutSchema } = rule();
    expect(reasons(issuesOf(withoutSchema))).toEqual(['then_without_output_schema /then']);
    const { then: _then, ...withoutThen } = rule();
    expect(reasons(issuesOf(withoutThen))).toEqual(['output_schema_without_then /outputSchema']);
  });

  it('checks the constant against its schema', () => {
    expect(reasons(issuesOf(rule({ then: { approvalRoute: 1 } })))).toEqual(['type_mismatch /then/approvalRoute']);
    expect(reasons(issuesOf(rule({ then: {} })))).toEqual(['missing_required /then/approvalRoute']);
    expect(reasons(issuesOf(rule({ then: { approvalRoute: 'a', extra: true } })))).toEqual(['unknown_property /then/extra']);
    expect(reasons(issuesOf(rule({ then: { approvalRoute: null } })))).toEqual(['null_value /then/approvalRoute']);
    expect(reasons(issuesOf(rule({ then: 'projectAdmin' })))).toEqual(['type_mismatch /then']);
    const list = { id: 'out', revision: 1, type: 'array', maxItems: 1, items: { type: 'number', integer: true } };
    expect(reasons(issuesOf(rule({ outputSchema: list, then: [1.5, 2] })))).toEqual(['too_many_items /then', 'not_integer /then/0']);
  });

  it('checks the output schema itself', () => {
    const outputSchema = {
      id: 'out', revision: 1, type: 'object',
      fields: { a: { type: 'string' }, b: { type: 'array', required: true, nullable: false, maxItems: 0, items: { type: 'map' } } },
    };
    expect(reasons(issuesOf(rule({ outputSchema, then: {} })))).toEqual([
      'missing_property /outputSchema/fields/a/required',
      'missing_property /outputSchema/fields/a/nullable',
      'invalid_max_items /outputSchema/fields/b/maxItems',
      'unknown_field_type /outputSchema/fields/b/items/type',
    ]);
  });
});

describe('plain data', () => {
  it('never runs getters and rejects accessors', () => {
    let reads = 0;
    const definition = rule();
    Object.defineProperty(definition, 'title', { enumerable: true, get: () => { reads++; return 'x'; } });
    expect(reasons(issuesOf(definition))).toEqual(['not_plain_data /title']);
    expect(reads).toBe(0);
  });

  it('rejects class instances, functions, undefined, non-finite numbers and sparse arrays', () => {
    expect(reasons(issuesOf(rule({ metadata: { at: new Date(0) } })))).toEqual(['not_plain_data /metadata/at']);
    expect(reasons(issuesOf(rule({ metadata: { run: () => 1, gone: undefined } })))).toEqual([
      'not_plain_data /metadata/run',
      'not_plain_data /metadata/gone',
    ]);
    expect(reasons(issuesOf(rule({ metadata: { n: Number.POSITIVE_INFINITY } })))).toEqual(['not_finite /metadata/n']);
    // eslint-disable-next-line no-sparse-arrays
    expect(reasons(issuesOf(rule({ metadata: { list: [1, , 3] } })))).toEqual(['not_plain_data /metadata/list']);
  });

  it('rejects prototype-reaching keys, including one parsed from JSON', () => {
    const parsed = JSON.parse('{"__proto__": {"polluted": true}}') as Json;
    expect(reasons(issuesOf(rule({ metadata: parsed })))).toEqual(['dangerous_key /metadata/__proto__']);
    expect(({} as Json)['polluted']).toBeUndefined();
    expect(reasons(issuesOf(rule({ metadata: { constructor: 1 } })))).toEqual(['dangerous_key /metadata/constructor']);
  });

  it('rejects cycles and shared references, as JSON cannot express either', () => {
    const shared = { a: 1 };
    expect(reasons(issuesOf(rule({ metadata: { x: shared, y: shared } })))).toEqual(['shared_reference /metadata/y']);
    const cyclic: Json = {};
    cyclic['self'] = cyclic;
    expect(reasons(issuesOf(rule({ metadata: cyclic })))).toEqual(['circular_reference /metadata/self']);
  });

  it('stays linear on graphs that share values at every level', () => {
    // 35 levels of { a: node, b: node }: 36 objects, but 2^35 paths if sharing were walked.
    let node: Json = { leaf: true };
    for (let level = 0; level < 35; level++) node = { a: node, b: node };
    const started = Date.now();
    const found = reasons(issuesOf(rule({ metadata: node })));
    expect(found[0]).toMatch(/^shared_reference \/metadata(\/a)+\/b$/);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('accepts only real indices as array keys', () => {
    // A numeric-looking key past length is a plain property, not an index, and cannot fill the hole.
    const holed = new Array(1) as unknown as Json;
    holed['4294967295'] = { field: 'delayDays', op: 'gt', value: 0 };
    expect(reasons(issuesOf(rule({ when: { all: holed } })))).toEqual(['not_plain_data /when/all/4294967295']);
    const extra = [{ field: 'delayDays', op: 'gt', value: 0 }] as unknown as Json;
    extra['1'] = undefined;
    expect(issuesOf(rule({ when: { all: extra } }))).not.toEqual([]);
  });

  it('escapes JSON Pointer segments', () => {
    expect(reasons(issuesOf(rule({ metadata: { 'a/b~c': undefined } })))).toEqual(['not_plain_data /metadata/a~1b~0c']);
  });
});

describe('limits', () => {
  const nested = (levels: number): Json =>
    levels === 0 ? { field: 'delayDays', op: 'gt', value: 0 } : { all: [nested(levels - 1)] };

  it('accepts definitions at the default depth limit', () => {
    let when: Json = { field: 'delayDays', op: 'in', value: [1, 2] };
    for (let level = 0; level < 16; level++) when = { all: [when] };
    let schema: Json = { type: 'string', required: true, nullable: false };
    let then: unknown = 'x';
    for (let level = 0; level < 15; level++) {
      schema = { type: 'object', required: true, nullable: false, fields: { next: schema } };
      then = { next: then };
    }
    const { required: _required, nullable: _nullable, ...root } = schema;
    expect(issuesOf(rule({ when, outputSchema: { id: 'out', revision: 1, ...root }, then }))).toEqual([]);
    expect(reasons(issuesOf(rule({ when: { all: [when] } })))).toEqual(['too_deep /when' + '/all/0'.repeat(16) + '/all']);
  });

  it('limits JSON nesting in metadata as well', () => {
    let deep: Json = {};
    for (let level = 0; level < 12; level++) deep = { next: deep };
    expect(reasons(issuesOf(rule({ metadata: deep }), { limits: { maxDepth: 1 } }))).toEqual([
      'too_deep /metadata' + '/next'.repeat(10),
    ]);
  });

  it('limits group depth', () => {
    expect(issuesOf(rule({ when: nested(2) }), { limits: { maxDepth: 2 } })).toEqual([]);
    expect(issuesOf(rule({ when: nested(3) }), { limits: { maxDepth: 2 } })).toEqual([
      { code: 'limit_exceeded', reason: 'too_deep', path: '/when/all/0/all/0/all' },
    ]);
  });

  it('survives definitions nested far beyond the limit', () => {
    let when: Json = { field: 'delayDays', op: 'gt', value: 0 };
    for (let level = 0; level < 20_000; level++) when = { all: [when] };
    // Stopped by the JSON nesting bound (2 × 16 + 8 levels) before any condition is read.
    expect(reasons(issuesOf(rule({ when })))).toEqual(['too_deep /when' + '/all/0'.repeat(20)]);
  });

  it('limits the number of conditions', () => {
    const leaves = (count: number) => Array.from({ length: count }, () => ({ field: 'delayDays', op: 'gt', value: 0 }));
    expect(issuesOf(rule({ when: { all: leaves(3) } }), { limits: { maxConditions: 4 } })).toEqual([]);
    expect(reasons(issuesOf(rule({ when: { all: leaves(6) } }), { limits: { maxConditions: 4 } }))).toEqual([
      'too_many_conditions /when/all/3',
    ]);
  });

  it('limits in lists, input fields and string length', () => {
    expect(reasons(issuesOf(rule({ when: { field: 'delayDays', op: 'in', value: [1, 2, 3] } }), { limits: { maxInValues: 2 } }))).toEqual([
      'too_many_values /when/value',
    ]);
    expect(reasons(issuesOf(rule(), { limits: { maxInputFields: 3 } }))).toEqual(['too_many_fields /inputSchema/fields']);
    expect(issuesOf(rule({ description: 'x'.repeat(8) }), { limits: { maxStringLength: 30 } })).toEqual([]);
    expect(issuesOf(rule({ description: 'x'.repeat(31) }), { limits: { maxStringLength: 30 } })).toEqual([
      { code: 'limit_exceeded', reason: 'string_too_long', path: '/description' },
    ]);
  });

  it('caps the number of issues', () => {
    const leaves = Array.from({ length: 150 }, (_, index) => ({ field: 'f' + index, op: 'eq', value: 1 }));
    const issues = issuesOf(rule({ when: { all: leaves } }));
    expect(issues).toHaveLength(101);
    expect(issues[100]).toEqual({ code: 'limit_exceeded', reason: 'too_many_issues' });
  });

  it('still rejects an invalid part found after the cap, without throwing', () => {
    // Before counting issues past the cap, an invalid output schema found here looked
    // valid and the constant check then read its missing items.
    const extra = Object.fromEntries(Array.from({ length: 101 }, (_, index) => ['x' + index, 1]));
    const definition = rule({ ...extra, outputSchema: { id: 'out', revision: 1, type: 'array', maxItems: 2 }, then: [1] });
    const result = validateRuleDefinition(resolved(definition));
    expect(result.ok).toBe(false);
    expect(result.ok ? [] : result.issues.at(-1)).toEqual({ code: 'limit_exceeded', reason: 'too_many_issues' });
  });

  it('returns the same issues every time', () => {
    const definition = rule({ id: '!', when: { any: [{ field: 'x', op: 'eq', value: 1 }, { all: [] }] } });
    expect(issuesOf(definition)).toEqual(issuesOf(definition));
  });
});
