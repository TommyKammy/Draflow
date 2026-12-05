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
  if (!equal(before['schema'], after['schema'])) {
    compare(changes, 'document', '/schema', before['schema'], after['schema']);
    return changes;
  }
  for (const key of HEADER) compare(changes, 'header', '/' + key, before[key], after[key]);
  compare(changes, 'semantics', '/semanticsVersion', before['semanticsVersion'], after['semanticsVersion']);
  compare(changes, 'hitPolicy', '/hitPolicy', before['hitPolicy'], after['hitPolicy']);
  schema(changes, 'input', before['inputSchema'], after['inputSchema']);
  schema(changes, 'output', before['outputSchema'], after['outputSchema']);
  compare(changes, 'when', '/when', before['when'], after['when']);
  compare(changes, 'then', '/then', before['then'], after['then']);
  rows(changes, before['rows'], after['rows']);
  compare(changes, 'default', '/default', before['default'], after['default']);
  const others = new Set([...Object.keys(before), ...Object.keys(after)].filter((key) => !KNOWN.has(key)));
  for (const key of [...others].sort()) compare(changes, 'other', pointer(key), before[key], after[key]);
  return changes;
}

/** Adds one change when the values differ; `undefined` stands for an absent property. */
function compare(changes: DefinitionChange[], part: ChangePart, path: string, before: JsonValue | undefined, after: JsonValue | undefined, extra: Partial<DefinitionChange> = {}): void {
  if (equal(before, after)) return;
  const change: DefinitionChange = { part, change: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed', path, ...extra };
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
  const fieldsOf = (value: JsonValue | undefined) =>
    isPlainObject(value) && isPlainObject(value['fields']) && (kind === 'input' || value['type'] === 'object') ? (value['fields'] as Doc) : undefined;
  const beforeFields = fieldsOf(before);
  const afterFields = fieldsOf(after);
  if (!beforeFields || !afterFields) {
    compare(changes, part, '/' + key, before, after);
    return;
  }
  const b = before as Doc;
  const a = after as Doc;
  for (const property of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (property !== 'fields') compare(changes, part, `/${key}/${pointer(property).slice(1)}`, b[property], a[property]);
  }
  // Fields in the order of `after`, then those only `before` had.
  const ids = [...Object.keys(afterFields), ...Object.keys(beforeFields).filter((id) => !Object.hasOwn(afterFields, id))];
  for (const id of ids) {
    compare(changes, kind === 'input' ? 'inputField' : 'outputField', `/${key}/fields${pointer(id)}`, beforeFields[id], afterFields[id], { field: id });
  }
}

interface Row {
  id: string;
  index: number;
  value: Doc;
}

/** Rows matched by ID. Rows without a readable ID are compared by position as whole values. */
function rows(changes: DefinitionChange[], before: JsonValue | undefined, after: JsonValue | undefined): void {
  const read = (value: JsonValue | undefined): Row[] | undefined => {
    if (!Array.isArray(value)) return undefined;
    const found: Row[] = [];
    const ids = new Set<string>();
    for (const [index, row] of value.entries()) {
      const id = isPlainObject(row) ? row['id'] : undefined;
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
    compare(changes, 'rowCondition', `/rows/${row.index}/when`, old.value['when'], row.value['when'], { row: row.id });
    compare(changes, 'rowOutput', `/rows/${row.index}/then`, old.value['then'], row.value['then'], { row: row.id });
    const extra = new Set([...Object.keys(old.value), ...Object.keys(row.value)].filter((key) => key !== 'id' && key !== 'when' && key !== 'then'));
    for (const key of [...extra].sort()) compare(changes, 'row', `/rows/${row.index}${pointer(key)}`, old.value[key], row.value[key], { row: row.id });
  }
}

/**
 * The IDs that kept their relative order: a longest common subsequence of the kept rows in
 * both orders. The others moved. Tables have at most a few hundred rows, so O(n²) is fine.
 */
function inOrder(before: string[], after: string[]): Set<string> {
  const n = before.length;
  const m = after.length;
  const lengths: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i]![j] = before[i] === after[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }
  const stayed = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) {
      stayed.add(before[i]!);
      i++;
      j++;
    } else if (lengths[i + 1]![j]! >= lengths[i]![j + 1]!) i++;
    else j++;
  }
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
