import { Collector } from '../collector.js';
import type { DecisionIssue } from '../issues.js';
import { maxNesting, type RuleLimits, resolveLimits } from '../limits.js';
import { checkPlainData, isPlainObject } from '../plain.js';
import type { JsonValue } from '../types.js';

/**
 * What part of a definition a change is in (ADR 0005 section 7):
 * - `document`: the document kind (`schema`) differs; the diff is then this one change.
 * - `header`: `schemaVersion`, `id`, `revision`, `title`, `description` or `metadata`.
 * - `semantics`, `hitPolicy`, `default`: those properties.
 * - `inputSchema` / `outputSchema`: a schema's ID or revision, or a whole output schema
 *   that is not an object or changed type.
 * - `inputField` / `outputField`: one field of the input schema, or one property of an
 *   object output schema, compared whole.
 * - `when` / `then`: a rule's condition or output, compared whole.
 * - `row`, `rowCondition`, `rowOutput`: a decision table row, matched by ID.
 * - `other`: any other top-level property, such as a state machine's states.
 */
export type ChangePart =
  | 'document' | 'header' | 'semantics' | 'hitPolicy' | 'default'
  | 'inputSchema' | 'inputField' | 'outputSchema' | 'outputField'
  | 'when' | 'then' | 'row' | 'rowCondition' | 'rowOutput' | 'other';

/** `moved`: a row kept its ID and content but changed place relative to the other rows. */
export type ChangeKind = 'added' | 'removed' | 'changed' | 'moved';

export interface DefinitionChange {
  part: ChangePart;
  change: ChangeKind;
  /** JSON Pointer into `after`, or into `before` for what was removed. */
  path: string;
  /** The row's ID, for row changes. */
  row?: string;
  /** The field or output property ID, for field changes. */
  field?: string;
  /** Absent when added. For `moved`, the row's index in `before`. */
  before?: JsonValue;
  /** Absent when removed. For `moved`, the row's index in `after`. */
  after?: JsonValue;
}

export interface DiffOptions {
  /** Limits on each document, as for validation. */
  limits?: Partial<RuleLimits>;
}

export type DiffResult = { ok: true; changes: DefinitionChange[] } | { ok: false; issues: DecisionIssue[] };

type Doc = Record<string, JsonValue>;

const HEADER = ['schemaVersion', 'id', 'revision', 'title', 'description', 'metadata'];
const KNOWN = new Set(['schema', 'semanticsVersion', 'hitPolicy', 'inputSchema', 'outputSchema', 'when', 'then', 'rows', 'default', ...HEADER]);

/**
 * The changes from `before` to `after`, two revisions of one definition, in a fixed order:
 * header, semantics, hit policy, input schema, output schema, `when`, `then`, rows (removed
 * rows first, then the rows of `after` in order), default, other properties. Each document
 * must be plain data; nothing else about it is validated, so a candidate that fails
 * validation can still be compared. Says what changed, not whether the change is
 * compatible. Never throws.
 */
export function diffDefinitions(before: unknown, after: unknown, options: DiffOptions = {}): DiffResult {
  const issues = new Collector();
  const limits = typeof options === 'object' && options !== null ? resolveLimits(options.limits) : undefined;
  if (!limits) {
    issues.add('invalid_input', 'invalid_options');
    return { ok: false, issues: issues.issues };
  }
  try {
    const plain = { maxStringLength: limits.maxStringLength, maxNesting: maxNesting(limits), maxBytes: limits.maxDefinitionBytes };
    for (const [side, value] of [['before', before], ['after', after]] as const) {
      if (!checkPlainData(value, [side], plain, (code, reason, path) => issues.add(code, reason, path), 'invalid_definition')) continue;
      if (!isPlainObject(value)) issues.definition('invalid_type', [side]);
    }
    if (issues.count > 0) return { ok: false, issues: issues.issues };
    return { ok: true, changes: diff(before as Doc, after as Doc) };
  } catch {
    return { ok: false, issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }] };
  }
}

function diff(before: Doc, after: Doc): DefinitionChange[] {
  const changes: DefinitionChange[] = [];
  const both = (key: string) => [own(before, key), own(after, key)] as const;
  if (!equal(...both('schema'))) {
    compare(changes, 'document', '/schema', ...both('schema'));
    return changes;
  }
  for (const key of HEADER) compare(changes, 'header', '/' + key, ...both(key));
  compare(changes, 'semantics', '/semanticsVersion', ...both('semanticsVersion'));
  compare(changes, 'hitPolicy', '/hitPolicy', ...both('hitPolicy'));
  schema(changes, 'input', ...both('inputSchema'));
  schema(changes, 'output', ...both('outputSchema'));
  compare(changes, 'when', '/when', ...both('when'));
  compare(changes, 'then', '/then', ...both('then'));
  rows(changes, ...both('rows'));
  compare(changes, 'default', '/default', ...both('default'));
  const others = new Set([...Object.keys(before), ...Object.keys(after)].filter((key) => !KNOWN.has(key)));
  for (const key of [...others].sort()) compare(changes, 'other', pointer(key), ...both(key));
  return changes;
}

/**
 * An own property's value, `undefined` when absent. Never an inherited one: a field named
 * `toString` is absent from an object that does not have it.
 */
function own(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return isPlainObject(value) && Object.hasOwn(value, key) ? (value as Doc)[key] : undefined;
}

/**
 * Adds one change when the values differ; `undefined` stands for an absent property. A
 * removal's path is `removedPath` when given (where the value was in `before`).
 */
function compare(
  changes: DefinitionChange[],
  part: ChangePart,
  path: string,
  before: JsonValue | undefined,
  after: JsonValue | undefined,
  extra: Partial<DefinitionChange> = {},
  removedPath = path,
): void {
  if (equal(before, after)) return;
  const kind: ChangeKind = before === undefined ? 'added' : after === undefined ? 'removed' : 'changed';
  const change: DefinitionChange = { part, change: kind, path: kind === 'removed' ? removedPath : path, ...extra };
  if (before !== undefined) change.before = before;
  if (after !== undefined) change.after = after;
  changes.push(change);
}

/**
 * An input schema, or an object output schema, by its identity and then field by field.
 * Any other output schema, or one whose type changed, is compared whole.
 */
function schema(changes: DefinitionChange[], kind: 'input' | 'output', before: JsonValue | undefined, after: JsonValue | undefined): void {
  const key = kind + 'Schema';
  const part = kind === 'input' ? 'inputSchema' : 'outputSchema';
  const fieldsOf = (value: JsonValue | undefined) => {
    const fields = own(value, 'fields');
    return isPlainObject(fields) && (kind === 'input' || own(value, 'type') === 'object') ? (fields as Doc) : undefined;
  };
  const beforeFields = fieldsOf(before);
  const afterFields = fieldsOf(after);
  if (!beforeFields || !afterFields) {
    compare(changes, part, '/' + key, before, after);
    return;
  }
  for (const property of new Set([...Object.keys(before as Doc), ...Object.keys(after as Doc)])) {
    if (property !== 'fields') compare(changes, part, `/${key}${pointer(property)}`, own(before, property), own(after, property));
  }
  // Fields in the order of `after`, then those only `before` had.
  const ids = [...Object.keys(afterFields), ...Object.keys(beforeFields).filter((id) => !Object.hasOwn(afterFields, id))];
  for (const id of ids) {
    compare(changes, kind === 'input' ? 'inputField' : 'outputField', `/${key}/fields${pointer(id)}`, own(beforeFields, id), own(afterFields, id), { field: id });
  }
}

interface Row {
  id: string;
  index: number;
  value: Doc;
}

/** Rows matched by ID. Rows without a readable, unique ID are compared together as one value. */
function rows(changes: DefinitionChange[], before: JsonValue | undefined, after: JsonValue | undefined): void {
  const read = (value: JsonValue | undefined): Row[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const found: Row[] = [];
    const ids = new Set<string>();
    for (const [index, row] of value.entries()) {
      const id = own(row, 'id');
      if (typeof id !== 'string' || ids.has(id)) return undefined;
      ids.add(id);
      found.push({ id, index, value: row as Doc });
    }
    return found;
  };
  const b = read(before);
  const a = read(after);
  if (!b || !a) {
    compare(changes, 'row', '/rows', before, after);
    return;
  }
  const byId = new Map(b.map((row) => [row.id, row]));
  const kept = new Set(a.filter((row) => byId.has(row.id)).map((row) => row.id));
  for (const row of b) {
    if (!kept.has(row.id)) changes.push({ part: 'row', change: 'removed', path: `/rows/${row.index}`, row: row.id, before: row.value });
  }
  const stayed = inOrder(b.filter((row) => kept.has(row.id)).map((row) => row.id), a.filter((row) => kept.has(row.id)).map((row) => row.id));
  for (const row of a) {
    const old = byId.get(row.id);
    if (!old) {
      changes.push({ part: 'row', change: 'added', path: `/rows/${row.index}`, row: row.id, after: row.value });
      continue;
    }
    if (!stayed.has(row.id)) changes.push({ part: 'row', change: 'moved', path: `/rows/${row.index}`, row: row.id, before: old.index, after: row.index });
    // A property the row lost is found where the row was in `before`.
    const property = (part: ChangePart, key: string) =>
      compare(changes, part, `/rows/${row.index}${pointer(key)}`, own(old.value, key), own(row.value, key), { row: row.id }, `/rows/${old.index}${pointer(key)}`);
    property('rowCondition', 'when');
    property('rowOutput', 'then');
    const extra = new Set([...Object.keys(old.value), ...Object.keys(row.value)].filter((key) => key !== 'id' && key !== 'when' && key !== 'then'));
    for (const key of [...extra].sort()) property('row', key);
  }
}

/**
 * The IDs that kept their relative order: a longest common subsequence of the kept rows in
 * both orders, the others having moved. IDs are unique, so this is a longest increasing
 * subsequence of each row's position in `before`, taken in `after` order: O(n log n) time
 * and O(n) memory, whatever the row count of an unvalidated candidate.
 */
function inOrder(before: string[], after: string[]): Set<string> {
  const position = new Map(before.map((id, index) => [id, index]));
  const sequence = after.map((id) => position.get(id)!);
  /** `tails[k]`: index in `sequence` of the smallest last value of an increasing run of length k + 1. */
  const tails: number[] = [];
  const previous: number[] = new Array<number>(sequence.length).fill(-1);
  sequence.forEach((value, index) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sequence[tails[middle]!]! < value) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1]!;
    tails[low] = index;
  });
  const stayed = new Set<string>();
  for (let index = tails.length > 0 ? tails[tails.length - 1]! : -1; index >= 0; index = previous[index]!) stayed.add(after[index]!);
  return stayed;
}

/** Equality of JSON values; object key order does not matter, array order does. */
function equal(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => equal(item, b[index]));
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

function pointer(key: string): string {
  return '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
}
