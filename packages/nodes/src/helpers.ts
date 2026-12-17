import {
  isPlainObject,
  isUnsafeObjectKey,
  toJsonValue,
  type FilterCondition,
  type FilterOperator,
  type FilterValue,
  type Item,
  type JsonObject,
  type JsonValue,
  type NodeContext,
  type PairedItem,
} from '@draflow/core';

export function pairing(_item: Item, index: number, input = 0): PairedItem {
  return { item: index, input };
}

export function item(json: unknown, pairedItem?: PairedItem | PairedItem[]): Item {
  const result: Item = { json: toJsonObject(json) };
  if (pairedItem !== undefined) result.pairedItem = pairedItem;
  return result;
}

export function toJsonObject(value: unknown): JsonObject {
  if (isPlainObject(value)) return toJsonValue(value) as JsonObject;
  return { data: toJsonValue(value) };
}

export function toJson(value: unknown): JsonValue {
  return toJsonValue(value);
}

export function getPath(value: unknown, path: string): unknown {
  const parts = path.split('.').filter((part) => part !== '');
  let current: unknown = value;
  for (const part of parts) {
    if (isUnsafeObjectKey(part)) return undefined;
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index)) return undefined;
      current = current[index];
      continue;
    }
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, part)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

export function setPath(target: JsonObject, path: string, value: JsonValue): void {
  const parts = path.split('.').filter((part) => part !== '');
  if (parts.length === 0) return;

  for (const part of parts) {
    if (isUnsafeObjectKey(part)) {
      throw new Error(`Unsafe field path segment "${part}"`);
    }
  }

  let current: JsonObject = target;
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index];
    if (part === undefined) return;
    const existing = Object.prototype.hasOwnProperty.call(current, part)
      ? current[part]
      : undefined;
    if (!isPlainObject(existing)) {
      const next: JsonObject = {};
      current[part] = next;
      current = next;
    } else {
      current = existing;
    }
  }

  const last = parts[parts.length - 1];
  if (last !== undefined) current[last] = value;
}

export function fixedValues(value: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(value)) {
    return value.filter((entry) => isPlainObject(entry)) as Array<Record<string, unknown>>;
  }
  if (isPlainObject(value) && Array.isArray(value.values)) {
    return value.values.filter((entry) => isPlainObject(entry)) as Array<Record<string, unknown>>;
  }
  if (isPlainObject(value)) return [value as Record<string, unknown>];
  return [];
}

export interface ConditionTrace {
  /** Resolved operands; omitted when the value was undefined. Long values are shortened. */
  left?: JsonValue;
  operator: FilterOperator;
  right?: JsonValue;
  passed: boolean;
}

export interface FilterTrace {
  combinator: 'and' | 'or';
  passed: boolean;
  conditions: ConditionTrace[];
}

/** Operators that only read the left operand. */
const unaryOperators = new Set<FilterOperator>(['isEmpty', 'isNotEmpty', 'isTrue', 'isFalse', 'exists', 'notExists']);

function rightOperand(condition: FilterCondition, version: 1 | 2, resolve: (value: unknown) => unknown) {
  if (version === 2 && (unaryOperators.has(condition.operator) || condition.right === undefined)) return undefined;
  return resolve(condition.right === undefined ? '' : condition.right);
}

/** Evaluates every condition (no short-circuit) and records the operands each one compared. */
export function explainFilter(
  filter: FilterValue | undefined,
  loose: boolean,
  resolve: (value: unknown) => unknown = (value) => value,
  version: 1 | 2 = 1,
): FilterTrace {
  const combinator = filter?.combinator === 'or' ? 'or' : 'and';
  const conditions = (filter?.conditions ?? []).map((condition): ConditionTrace => {
    const left = resolve(condition.left);
    const right = rightOperand(condition, version, resolve);
    const passed = matchCondition(condition, left, right, loose, version);
    const leftValue = snapshot(left), rightValue = snapshot(right);
    return {
      ...(leftValue === undefined ? {} : { left: leftValue }),
      operator: condition.operator,
      ...(rightValue === undefined || unaryOperators.has(condition.operator) ? {} : { right: rightValue }),
      passed,
    };
  });
  return { combinator, passed: combine(combinator, conditions.map((condition) => condition.passed)), conditions };
}

/** The decision alone, without snapshots, for items past the hint limit. */
export function evaluateFilter(
  filter: FilterValue | undefined,
  loose: boolean,
  resolve: (value: unknown) => unknown = (value) => value,
  version: 1 | 2 = 1,
): boolean {
  const results = (filter?.conditions ?? []).map((condition) =>
    matchCondition(condition, resolve(condition.left), rightOperand(condition, version, resolve), loose, version));
  return combine(filter?.combinator === 'or' ? 'or' : 'and', results);
}

function combine(combinator: 'and' | 'or', results: boolean[]) {
  return results.length === 0 || (combinator === 'or' ? results.some(Boolean) : results.every(Boolean));
}

/**
 * Decides one item and, while the task still records hints, explains the decision
 * as a `condition` hint whose `branch` is `branches[0]` when it passed, else `branches[1]`.
 */
export function decideWithHint(
  ctx: NodeContext,
  filter: FilterValue | undefined,
  loose: boolean,
  itemIndex: number,
  branches: readonly [string, string],
  version: 1 | 2 = 1,
): boolean {
  let passed: boolean | undefined;
  ctx.hint(() => {
    const trace = explainFilter(filter, loose, undefined, version);
    passed = trace.passed;
    const branch = branches[trace.passed ? 0 : 1];
    return { code: 'condition', itemIndex, message: describeFilter(trace, itemIndex) + ' (' + branch + ')',
      data: { ...trace, branch } as unknown as JsonValue };
  });
  const result = passed ?? evaluateFilter(filter, loose, undefined, version);
  ctx.recordEvidence?.('decision', { itemIndex, filter, loose, result });
  return result;
}

/** `Item 2: "blue" equals "green" → false` — the English fallback for a condition hint. */
export function describeFilter(trace: FilterTrace, itemIndex: number): string {
  const parts = trace.conditions.map((c) =>
    [show(c.left), c.operator, ...(unaryOperators.has(c.operator) ? [] : [show(c.right)])].join(' ') + ' → ' + c.passed);
  return 'Item ' + (itemIndex + 1) + ': ' + (parts.length ? parts.join(trace.combinator === 'or' ? ' or ' : ' and ') : 'no conditions')
    + (parts.length > 1 || !parts.length ? ' → ' + trace.passed : '');
}

function show(value: JsonValue | undefined) {
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

const snapshotLimit = 200;

/**
 * A JSON-safe copy of an operand, shortened so hints stay small. Serialization
 * stops once the limit is passed, so a large payload costs about as much as a small one.
 */
export function snapshot(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  const text = boundedJson(value, snapshotLimit);
  if (text === undefined) return String(value);
  if (text.length <= snapshotLimit) return JSON.parse(text) as JsonValue;
  return text.slice(0, snapshotLimit - 1) + '…';
}

/** `JSON.stringify` that writes at most a little past `limit` characters. */
function boundedJson(root: unknown, limit: number): string | undefined {
  let out = '';
  const seen = new Set<object>();
  const full = () => out.length > limit;
  function write(value: unknown, inArray: boolean): boolean {
    if (full()) return false;
    if (value !== null && typeof value === 'object' && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
      value = (value as { toJSON(): unknown }).toJSON();
    }
    switch (typeof value) {
      case 'string':
        out += JSON.stringify(value.length > limit ? value.slice(0, limit + 1) : value);
        return true;
      case 'number':
        out += Number.isFinite(value) ? String(value) : 'null';
        return true;
      case 'boolean':
        out += String(value);
        return true;
      case 'bigint':
        out += JSON.stringify(String(value));
        return true;
      case 'undefined': case 'function': case 'symbol':
        if (!inArray) return false;
        out += 'null';
        return true;
    }
    if (value === null) { out += 'null'; return true; }
    const object = value as object;
    if (seen.has(object)) { out += '"[Circular]"'; return true; }
    seen.add(object);
    if (Array.isArray(object)) {
      out += '[';
      for (let i = 0; i < object.length && !full(); i += 1) {
        if (i) out += ',';
        write(object[i], true);
      }
      out += ']';
    } else {
      out += '{';
      let first = true;
      for (const [key, entry] of Object.entries(object)) {
        if (full()) break;
        if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
        out += (first ? '' : ',') + JSON.stringify(key) + ':';
        first = false;
        write(entry, false);
      }
      out += '}';
    }
    seen.delete(object);
    return true;
  }
  return write(root, false) ? out : undefined;
}

function matchCondition(
  condition: FilterCondition,
  rawLeft: unknown,
  rawRight: unknown,
  loose: boolean,
  version: 1 | 2,
): boolean {
  if (version === 2) {
    if (unaryOperators.has(condition.operator)) {
      // A stale right operand must never change presence, emptiness or truth.
      loose = false;
    } else if (rawLeft == null || rawRight == null) {
      if (condition.operator === 'equals') return rawLeft === rawRight;
      if (condition.operator === 'notEquals') return rawLeft !== rawRight;
      return false;
    }
  }
  const [left, right] = loose ? coercePair(rawLeft, rawRight) : [rawLeft, rawRight];
  const ordering = () => version === 2 ? order(rawLeft, rawRight) : compare(left, right);

  switch (condition.operator) {
    case 'equals':
      return equals(left, right, loose);
    case 'notEquals':
      return !equals(left, right, loose);
    case 'contains':
      return contains(left, right);
    case 'notContains':
      return !contains(left, right);
    case 'startsWith':
      return String(left).startsWith(String(right));
    case 'endsWith':
      return String(left).endsWith(String(right));
    case 'regex':
      try {
        return new RegExp(String(right)).test(String(left));
      } catch {
        return false;
      }
    case 'gt':
      return ordering() > 0;
    case 'gte':
      return ordering() >= 0;
    case 'lt':
      return ordering() < 0;
    case 'lte':
      return ordering() <= 0;
    case 'isEmpty':
      return isEmpty(left);
    case 'isNotEmpty':
      return !isEmpty(left);
    case 'isTrue':
      return isTrue(left);
    case 'isFalse':
      return !isTrue(left);
    case 'exists':
      return left !== null && left !== undefined;
    case 'notExists':
      return left === null || left === undefined;
    default:
      return false;
  }
}

const OPERATORS: FilterOperator[] = [
  'equals',
  'notEquals',
  'contains',
  'notContains',
  'startsWith',
  'endsWith',
  'regex',
  'gt',
  'gte',
  'lt',
  'lte',
  'isEmpty',
  'isNotEmpty',
  'isTrue',
  'isFalse',
  'exists',
  'notExists',
];

export function isFilterOperator(value: unknown): value is FilterOperator {
  return typeof value === 'string' && (OPERATORS as string[]).includes(value);
}

function equals(left: unknown, right: unknown, loose: boolean): boolean {
  if (loose) return String(left) === String(right);
  return left === right;
}

function contains(left: unknown, right: unknown): boolean {
  if (Array.isArray(left)) return left.some((entry) => entry === right);
  if (typeof left === 'string') return left.includes(String(right));
  if (isPlainObject(left)) return Object.prototype.hasOwnProperty.call(left, String(right));
  return false;
}

// Editor literals are strings. Order decimal values numerically, text lexically,
// and return NaN for incomparable pairs so all four ordering predicates fail.
function order(left: unknown, right: unknown): number {
  const a = decimal(left), b = decimal(right);
  if (a !== undefined && b !== undefined) return a - b;
  if (typeof left === 'string' && typeof right === 'string' && a === undefined && b === undefined) {
    return compare(left, right);
  }
  return NaN;
}

function decimal(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) {
    const number = Number(value);
    return Number.isFinite(number) ? number : NaN;
  }
  return undefined;
}

function compare(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0;
}

function coercePair(left: unknown, right: unknown): [unknown, unknown] {
  if (typeof left === 'number' && typeof right === 'string' && right.trim() !== '') {
    const number = Number(right);
    if (Number.isFinite(number)) return [left, number];
  }
  if (typeof left === 'string' && typeof right === 'number' && left.trim() !== '') {
    const number = Number(left);
    if (Number.isFinite(number)) return [number, right];
  }
  if (typeof left === 'boolean' || typeof right === 'boolean') {
    return [parseBoolean(left), parseBoolean(right)];
  }
  return [left, right];
}

function parseBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on';
  }
  return Boolean(value);
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) return Object.keys(value).length === 0;
  return false;
}

function isTrue(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return parseBoolean(value);
  return false;
}
