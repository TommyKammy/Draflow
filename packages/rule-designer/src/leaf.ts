import type { DecisionIssue, FieldSchema, FieldType, LeafCondition, Operator, Scalar } from '@draflow/rules';
import { operatorsFor } from './operators.js';

/**
 * What the condition builder needs to edit one condition, without a DOM: the fields a
 * definition's input schema declares, the operators and values that suit them, and where
 * an issue belongs. Pure functions, tested in Node (R1c-02).
 */

export type Fields = Readonly<Record<string, FieldSchema>>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const FIELD_TYPES = new Set<string>(['boolean', 'number', 'string']);

/** The fields of a definition's input schema, in their order; only well-formed ones. */
export function fieldsOf(definition: unknown): Fields {
  const schema = isObject(definition) ? definition['inputSchema'] : undefined;
  const fields = isObject(schema) ? schema['fields'] : undefined;
  const result: Record<string, FieldSchema> = {};
  if (!isObject(fields)) return result;
  for (const [id, field] of Object.entries(fields)) {
    if (isObject(field) && typeof field['type'] === 'string' && FIELD_TYPES.has(field['type'])) result[id] = field as unknown as FieldSchema;
  }
  return result;
}

const VALUE_OPERATORS = new Set<string>(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in']);
const ORDER_OPERATORS = new Set<string>(['gt', 'gte', 'lt', 'lte']);

/** Whether `op` compares against a value, and so has a value to edit. */
export const hasValue = (op: string): boolean => VALUE_OPERATORS.has(op);

/**
 * The field a condition names. A field the schema does not declare (an issue the designer
 * shows, `unknown_field`) is treated as an optional, nullable field of its value's type, so
 * the condition can still be shown and changed to a declared field.
 */
export function fieldFor(leaf: LeafCondition, fields: Fields): FieldSchema {
  if (Object.hasOwn(fields, leaf.field)) return fields[leaf.field]!;
  const sample = 'value' in leaf ? (Array.isArray(leaf.value) ? leaf.value[0] : leaf.value) : undefined;
  const type: FieldType = typeof sample === 'number' ? 'number' : typeof sample === 'boolean' ? 'boolean' : 'string';
  return { type, required: false, nullable: true };
}

/** The operators to offer for `leaf`: those that suit its field, and its own if it is another. */
export function operatorChoices(leaf: LeafCondition, fields: Fields): Operator[] {
  const choices = operatorsFor(fieldFor(leaf, fields));
  return choices.includes(leaf.op) ? choices : [...choices, leaf.op];
}

/** The value a new condition on `field` starts with. */
export function defaultValue(field: FieldSchema): Scalar {
  return field.type === 'number' ? 0 : field.type === 'boolean' ? true : '';
}

const ofType = (value: unknown, field: FieldSchema): value is Scalar =>
  typeof value === field.type && (typeof value !== 'number' || Number.isFinite(value));

/** A condition on the first field of the schema; `undefined` when the schema has none. */
export function newLeaf(fields: Fields): LeafCondition | undefined {
  const id = Object.keys(fields)[0];
  return id === undefined ? undefined : { field: id, op: 'eq', value: defaultValue(fields[id]!) };
}

/** `leaf` with operator `op`, keeping its value when it still fits. */
export function withOperator(leaf: LeafCondition, op: Operator, fields: Fields): LeafCondition {
  const field = fieldFor(leaf, fields);
  if (!hasValue(op)) return { field: leaf.field, op } as LeafCondition;
  const current = 'value' in leaf ? leaf.value : undefined;
  const values = Array.isArray(current) ? current : current === undefined ? [] : [current];
  if (op === 'in') {
    // An empty list is a value of its own (it matches nothing), not a value that is missing.
    if (Array.isArray(current) && current.length === 0) return { field: leaf.field, op, value: [] };
    const kept = values.filter((value) => ofType(value, field));
    return { field: leaf.field, op, value: kept.length > 0 ? kept : [defaultValue(field)] };
  }
  const first = values[0];
  if (ORDER_OPERATORS.has(op)) return { field: leaf.field, op, value: typeof first === 'number' && Number.isFinite(first) ? first : 0 } as LeafCondition;
  return { field: leaf.field, op, value: ofType(first, field) ? first : defaultValue(field) } as LeafCondition;
}

/** `leaf` on field `id`, keeping its operator and value when they still fit. */
export function withField(leaf: LeafCondition, id: string, fields: Fields): LeafCondition {
  const moved = { ...leaf, field: id } as LeafCondition;
  const field = fieldFor(moved, fields);
  const choices = operatorsFor(field);
  const op = choices.includes(leaf.op) ? leaf.op : 'eq';
  if (!hasValue(op)) return { field: id, op } as LeafCondition;
  // Values of another type are replaced by the new field's default, never converted.
  const current = 'value' in leaf ? leaf.value : undefined;
  const values = (Array.isArray(current) ? current : current === undefined ? [] : [current]).filter((value) => ofType(value, field));
  // An empty list stays empty; values that were all of another type leave none, and take the default.
  const kept = values.length > 0 || (Array.isArray(current) && current.length === 0) ? { value: values } : {};
  return withOperator({ field: id, op: 'in', ...kept } as LeafCondition, op, fields);
}

export type ParseFailure = 'not_a_number' | 'not_exact' | 'not_a_boolean';
export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: ParseFailure };

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/** Whether decimal `text` (matching `NUMBER`) names an integer: no non-zero digit after its point. */
function namesInteger(text: string): boolean {
  const [, mantissa = '', exponent = '0'] = /^[+-]?([^e]*)(?:e(.*))?$/i.exec(text)!;
  const [whole = '', fraction = ''] = mantissa.split('.');
  const point = whole.length + Number(exponent);
  // An exponent too large to place the point leaves no digit after it; too small, all of them.
  if (!Number.isFinite(point)) return point > 0 || /^0*$/.test(whole + fraction);
  return /^0*$/.test((whole + fraction).slice(Math.max(point, 0)));
}

/**
 * The value `text` stands for, as a field of `type` takes it. Numbers are never rounded:
 * an integer written past the safe range, or a fraction that would round to an integer,
 * would change on the way to a number, so it is refused rather than stored as another value. Whether a number suits an integer field is
 * the check's to say (`not_integer`), at the condition (R-11).
 */
export function parseScalar(text: string, type: FieldType): Parsed<Scalar> {
  if (type === 'string') return { ok: true, value: text };
  const trimmed = text.trim();
  if (type === 'boolean') {
    return trimmed === 'true' || trimmed === 'false' ? { ok: true, value: trimmed === 'true' } : { ok: false, reason: 'not_a_boolean' };
  }
  if (!NUMBER.test(trimmed)) return { ok: false, reason: 'not_a_number' };
  const value = Number(trimmed);
  if (!Number.isFinite(value)) return { ok: false, reason: 'not_a_number' };
  // Past the safe range, neighbouring integers share one number, however the value is written
  // (`9007199254740993`, `9007199254740993.0`, `9.007199254740993e15`). And a fraction can round
  // to an integer (`9007199254740990.5`, `1e-400`): the check would then take it as one, with
  // another threshold than was written, instead of reporting `not_integer`.
  if (Number.isInteger(value) && (!Number.isSafeInteger(value) || !namesInteger(trimmed))) return { ok: false, reason: 'not_exact' };
  return { ok: true, value: Object.is(value, -0) && !trimmed.startsWith('-') ? 0 : value };
}

/**
 * A condition as the builder shows it: any object that is not a group. What it lacks, or has
 * in the wrong type, is shown empty (`field` and `op` as `''`), so a condition the check
 * finds incomplete (`missing_property`, `invalid_type`) can still be completed. A value of
 * an `in` condition that is not a list is shown as a list of one.
 */
export function asLeaf(value: unknown): LeafCondition | undefined {
  if (!isObject(value) || Object.hasOwn(value, 'all') || Object.hasOwn(value, 'any')) return undefined;
  const leaf: Record<string, unknown> = {
    field: typeof value['field'] === 'string' ? value['field'] : '',
    op: typeof value['op'] === 'string' ? value['op'] : '',
  };
  if (Object.hasOwn(value, 'value')) leaf['value'] = leaf['op'] === 'in' && !Array.isArray(value['value']) ? [value['value']] : value['value'];
  return leaf as unknown as LeafCondition;
}

/**
 * `text`, read from a text area, with the line breaks of `stored` (the value it was showing)
 * put back. A text area holds every line break as `\n`, so a value with `\r\n` or `\r` would
 * otherwise change on the way back though nobody touched it, and match other inputs (strings
 * are compared exactly). A value whose breaks are all `\r\n`, or all `\r`, keeps that break in
 * every line; one with mixed breaks is kept when its text is unchanged, and takes the text's
 * `\n` once edited.
 */
export function withLineBreaks(text: string, stored: unknown): string {
  if (typeof stored !== 'string' || !stored.includes('\r')) return text;
  const breaks = new Set(stored.match(/\r\n|\r|\n/g));
  if (breaks.size === 1) return text.replace(/\n/g, [...breaks][0]!);
  return text === stored.replace(/\r\n?/g, '\n') ? stored : text;
}

/** A value as its input shows it; `-0` keeps its sign. */
export function formatScalar(value: unknown): string {
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  return typeof value === 'string' ? value : typeof value === 'boolean' ? String(value) : '';
}

/**
 * Where each issue is shown: the deepest of `places` (pointers of the conditions on screen)
 * its path is in. Issues in none of them are listed under `''`.
 */
export function placeIssues(issues: readonly DecisionIssue[], places: readonly string[]): Map<string, DecisionIssue[]> {
  const placed = new Map<string, DecisionIssue[]>();
  for (const issue of issues) {
    let best = '';
    const path = issue.path ?? '';
    for (const place of places) {
      if ((path === place || path.startsWith(place + '/')) && place.length > best.length) best = place;
    }
    placed.set(best, [...(placed.get(best) ?? []), issue]);
  }
  return placed;
}
