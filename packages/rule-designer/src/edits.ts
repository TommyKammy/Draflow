import type { Condition, JsonValue } from '@draflow/rules';
import type { HitPolicy } from '@draflow/rules/table';
import { READABLE_NESTING, redraft, type Draft } from './draft.js';
import { arrayIndex, formatPointer, parsePointer, readAt, updateAt } from './pointer.js';

export type GroupKind = 'all' | 'any';

/**
 * An edit to a draft. Places are JSON Pointers into the definition, as on the issues of
 * `@draflow/rules`:
 * - a condition: `/when`, `/rows/2/when`, or a member of a group such as `/when/all/0`;
 * - a group: a condition that is `{ all: [...] }` or `{ any: [...] }`;
 * - an output: `/then` (rules), `/rows/2/then` or `/default/then` (decision tables).
 */
export type Edit =
  | { type: 'setTitle'; value: string | undefined }
  | { type: 'setDescription'; value: string | undefined }
  /** The revision to publish the draft as: a whole number of 1 or more (R1c-05). */
  | { type: 'setRevision'; value: number }
  /** Puts `condition` at `index` of the group at `group`, from 0 to the group's length. */
  | { type: 'insertCondition'; group: string; index: number; condition: Condition }
  /** Removes a member of a group. A rule's or row's own condition cannot be removed, only replaced. */
  | { type: 'removeCondition'; at: string }
  /** Moves a member of a group to `index` of the group at `group`, counted after it is taken out. */
  | { type: 'moveCondition'; from: string; group: string; index: number }
  | { type: 'replaceCondition'; at: string; condition: Condition }
  | { type: 'setGroupKind'; at: string; kind: GroupKind }
  /** Replaces a condition with a group of one member: the condition. */
  | { type: 'wrapCondition'; at: string; kind: GroupKind }
  /** Replaces a group of one member with that member. */
  | { type: 'unwrapCondition'; at: string }
  | { type: 'setOutput'; at: string; value: JsonValue }
  /** Rules only: removes `then`, for a rule without an output schema. */
  | { type: 'removeOutput' }
  /** Decision tables: a row with an ID no other row has, at `index` from 0 to the number of rows. */
  | { type: 'insertRow'; index: number; when: Condition; then: JsonValue }
  | { type: 'removeRow'; index: number }
  /** Moves a row to `to`, counted after it is taken out. */
  | { type: 'moveRow'; from: number; to: number }
  | { type: 'setDefault'; value: JsonValue | undefined }
  | { type: 'setHitPolicy'; value: HitPolicy };

/**
 * Why an edit was not applied:
 * - `read_only`: the draft is read-only;
 * - `not_applicable`: the edit is for the other kind of document;
 * - `not_found`: a place does not exist, or is not what the edit works on;
 * - `invalid_index`: an index is out of range;
 * - `invalid_target`: a condition would move into itself;
 * - `invalid_value`: a value is not plain data;
 * - `unreadable_result`: the edit would leave content the designer cannot read, such as an
 *   unknown operator. The designer never writes what it could not open.
 */
export type EditRefusal =
  | 'read_only'
  | 'not_applicable'
  | 'not_found'
  | 'invalid_index'
  | 'invalid_target'
  | 'invalid_value'
  | 'unreadable_result';

export type EditResult = { ok: true; draft: Draft } | { ok: false; reason: EditRefusal };

const refuse = (reason: EditRefusal): EditResult => ({ ok: false, reason });

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The group key of a condition, when it is a group. */
function groupKey(value: unknown): GroupKind | undefined {
  if (!isObject(value)) return undefined;
  const keys = Object.keys(value);
  return keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any') && Array.isArray(value[keys[0]]) ? keys[0] : undefined;
}

/**
 * The segments of a condition's place, checked against the document's kind; `undefined` when
 * it is not one. With `missingRoot`, a rule's or an existing row's own condition may be
 * absent, so that `replaceCondition` can add it.
 */
function conditionPlace(draft: Draft, pointer: string, missingRoot = false): string[] | undefined {
  const segments = parsePointer(pointer);
  if (!segments || segments.length === 0) return undefined;
  let rest: string[];
  if (draft.kind === 'rule' && segments[0] === 'when') rest = segments.slice(1);
  else if (draft.kind === 'decisionTable' && segments[0] === 'rows' && segments.length >= 3 && arrayIndex(segments[1]!) !== undefined && segments[2] === 'when') {
    rest = segments.slice(3);
  } else return undefined;
  // Below the root condition, a place alternates a group key and an index.
  if (rest.length % 2 !== 0) return undefined;
  for (let index = 0; index < rest.length; index += 2) {
    if ((rest[index] !== 'all' && rest[index] !== 'any') || arrayIndex(rest[index + 1]!) === undefined) return undefined;
  }
  if (readAt(draft.document, segments).found) return segments;
  // A missing root condition can be added where its parent (the document or the row) is an object.
  if (!missingRoot || rest.length > 0) return undefined;
  const parent = readAt(draft.document, segments.slice(0, -1));
  return parent.found && typeof parent.value === 'object' && parent.value !== null && !Array.isArray(parent.value) ? segments : undefined;
}

/** A condition's place that is a member of a group: the group's array and the member's index. */
function memberPlace(draft: Draft, pointer: string): { array: string[]; index: number } | undefined {
  const segments = conditionPlace(draft, pointer);
  if (!segments) return undefined;
  const last = segments.at(-1)!;
  const index = arrayIndex(last);
  return index === undefined || segments.length < 2 ? undefined : { array: segments.slice(0, -1), index };
}

/** The segments of the array of the group at `pointer`. */
function groupArray(draft: Draft, pointer: string): string[] | undefined {
  const segments = conditionPlace(draft, pointer);
  if (!segments) return undefined;
  const found = readAt(draft.document, segments);
  const key = found.found ? groupKey(found.value) : undefined;
  return key ? [...segments, key] : undefined;
}

/**
 * Keys that could reach an object's prototype, as `@draflow/rules` refuses them
 * (`dangerous_key`). Assigning `__proto__` would set the copy's prototype instead of keeping
 * the key, so the value would lose it silently and pass the check.
 */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Copies an edit's value, so later changes to the caller's object do not reach the draft;
 * `undefined` when it is not plain JSON data, so nothing is turned into something else
 * silently. Not plain: a class instance, a function, `undefined`, a number that is not
 * finite, a symbol key, a key that could reach a prototype (`DANGEROUS_KEYS`), an accessor or a property that is not enumerable, an array with a
 * hole or an extra property, a value that contains itself or the same object twice, or
 * nesting past what a draft can read (`READABLE_NESTING`). `seen` holds every object of the
 * value, not only those on the path: a shared object would be copied once per reference, so a
 * small graph could expand exponentially (the headless check refuses shared references too).
 */
function copyValue<T>(value: T, seen = new Set<unknown>(), depth = 1): T | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'object' || seen.has(value) || depth > READABLE_NESTING) return undefined;
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== (array ? Array.prototype : Object.prototype) && !(prototype === null && !array)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) return undefined; // the indexes and `length`
  seen.add(value);
  const copy: Record<string, unknown> | unknown[] = array ? [] : {};
  for (const key of keys) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || DANGEROUS_KEYS.has(key) || (array && arrayIndex(key) === undefined)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor) || !descriptor.enumerable) return undefined;
    const item = copyValue(descriptor.value, seen, depth + 1);
    if (item === undefined) return undefined;
    (copy as Record<string, unknown>)[key] = item;
  }
  return copy as T;
}

/** Sets or removes an own key of the object at `segments`, keeping the order of the others. */
function setKey(document: unknown, segments: string[], key: string, value: unknown): unknown {
  return updateAt(document, segments, (container) => {
    if (Array.isArray(container)) return container;
    if (value === undefined) {
      const { [key]: _removed, ...rest } = container;
      return rest;
    }
    return { ...container, [key]: value };
  });
}

/** Replaces the value at `segments`, a member of an object or an array. */
function setAt(document: unknown, segments: string[], value: unknown): unknown {
  const parent = segments.slice(0, -1);
  const last = segments.at(-1)!;
  return updateAt(document, parent, (container) => {
    if (!Array.isArray(container)) return { ...container, [last]: value };
    const copy = container.slice();
    copy[arrayIndex(last)!] = value;
    return copy;
  });
}

function arrayEdit(document: unknown, segments: string[], edit: (array: unknown[]) => unknown[]): unknown {
  return updateAt(document, segments, (container) => (Array.isArray(container) ? edit(container.slice()) : container));
}

/** A row ID no row of `rows` has: `row-1`, `row-2`, ... */
function newRowId(rows: readonly unknown[]): string {
  const taken = new Set(rows.map((row) => (isObject(row) ? row['id'] : undefined)));
  let number = rows.length + 1;
  while (taken.has(`row-${number}`)) number++;
  return `row-${number}`;
}

/** The changed document, or a refusal. */
function edited(draft: Draft, edit: Edit): unknown | EditRefusal {
  const document = draft.document;
  const table = draft.kind === 'decisionTable';
  switch (edit.type) {
    case 'setTitle':
    case 'setDescription': {
      if (edit.value !== undefined && typeof edit.value !== 'string') return 'invalid_value';
      return setKey(document, [], edit.type === 'setTitle' ? 'title' : 'description', edit.value);
    }
    case 'setRevision':
      if (!Number.isSafeInteger(edit.value) || edit.value < 1) return 'invalid_value';
      return setKey(document, [], 'revision', edit.value);
    case 'insertCondition': {
      const array = groupArray(draft, edit.group);
      if (!array) return 'not_found';
      const length = (readAt(document, array) as { value: unknown[] }).value.length;
      if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index > length) return 'invalid_index';
      const condition = copyValue(edit.condition);
      if (condition === undefined) return 'invalid_value';
      return arrayEdit(document, array, (items) => (items.splice(edit.index, 0, condition), items));
    }
    case 'removeCondition': {
      const member = memberPlace(draft, edit.at);
      if (!member) return 'not_found';
      return arrayEdit(document, member.array, (items) => (items.splice(member.index, 1), items));
    }
    case 'moveCondition': {
      const member = memberPlace(draft, edit.from);
      const target = groupArray(draft, edit.group);
      if (!member || !target) return 'not_found';
      const from = formatPointer([...member.array, member.index]);
      const to = formatPointer(target);
      if (to === from || to.startsWith(from + '/')) return 'invalid_target';
      const moving = (readAt(document, [...member.array, String(member.index)]) as { value: unknown }).value;
      const removed = arrayEdit(document, member.array, (items) => (items.splice(member.index, 1), items));
      // Taking the member out shifts later members of the same array, and the target may be among them.
      let targetPath = target;
      if (target.length > member.array.length && formatPointer(target.slice(0, member.array.length)) === formatPointer(member.array)) {
        const at = arrayIndex(target[member.array.length]!)!;
        if (at > member.index) targetPath = [...target.slice(0, member.array.length), String(at - 1), ...target.slice(member.array.length + 1)];
      }
      const length = (readAt(removed, targetPath) as { value: unknown[] }).value.length;
      if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index > length) return 'invalid_index';
      return arrayEdit(removed, targetPath, (items) => (items.splice(edit.index, 0, moving), items));
    }
    case 'replaceCondition': {
      const segments = conditionPlace(draft, edit.at, true);
      if (!segments) return 'not_found';
      const condition = copyValue(edit.condition);
      if (condition === undefined) return 'invalid_value';
      return setAt(document, segments, condition);
    }
    case 'setGroupKind': {
      const segments = conditionPlace(draft, edit.at);
      const found = segments ? readAt(document, segments) : { found: false as const };
      const key = found.found ? groupKey(found.value) : undefined;
      if (!segments || !key) return 'not_found';
      if (key === edit.kind) return document;
      return setAt(document, segments, { [edit.kind]: (found as { value: Json }).value[key] });
    }
    case 'wrapCondition': {
      const segments = conditionPlace(draft, edit.at);
      if (!segments) return 'not_found';
      if (edit.kind !== 'all' && edit.kind !== 'any') return 'invalid_value';
      return setAt(document, segments, { [edit.kind]: [(readAt(document, segments) as { value: unknown }).value] });
    }
    case 'unwrapCondition': {
      const segments = conditionPlace(draft, edit.at);
      const found = segments ? readAt(document, segments) : { found: false as const };
      const key = found.found ? groupKey(found.value) : undefined;
      const members = key ? ((found as { value: Json }).value[key] as unknown[]) : undefined;
      if (!segments || !members || members.length !== 1) return 'not_found';
      return setAt(document, segments, members[0]);
    }
    case 'setOutput': {
      const segments = parsePointer(edit.at);
      const place = segments?.join('/');
      const ok = table
        ? (segments?.length === 3 && segments[0] === 'rows' && arrayIndex(segments[1]!) !== undefined && segments[2] === 'then' && readAt(document, segments.slice(0, 2)).found) ||
          (place === 'default/then' && readAt(document, ['default']).found)
        : place === 'then';
      if (!ok) return 'not_found';
      const value = copyValue(edit.value);
      if (value === undefined) return 'invalid_value';
      return setAt(document, segments!, value);
    }
    case 'removeOutput':
      if (table) return 'not_applicable';
      return readAt(document, ['then']).found ? setKey(document, [], 'then', undefined) : 'not_found';
    case 'insertRow': {
      if (!table) return 'not_applicable';
      const rows = readAt(document, ['rows']);
      if (!rows.found || !Array.isArray(rows.value)) return 'not_found';
      if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index > rows.value.length) return 'invalid_index';
      const when = copyValue(edit.when);
      const then = copyValue(edit.then);
      if (when === undefined || then === undefined) return 'invalid_value';
      const row = { id: newRowId(rows.value), when, then };
      return arrayEdit(document, ['rows'], (items) => (items.splice(edit.index, 0, row), items));
    }
    case 'removeRow':
    case 'moveRow': {
      if (!table) return 'not_applicable';
      const rows = readAt(document, ['rows']);
      if (!rows.found || !Array.isArray(rows.value)) return 'not_found';
      const count = rows.value.length;
      const from = edit.type === 'removeRow' ? edit.index : edit.from;
      if (!Number.isInteger(from) || from < 0 || from >= count) return 'invalid_index';
      if (edit.type === 'removeRow') return arrayEdit(document, ['rows'], (items) => (items.splice(from, 1), items));
      if (!Number.isInteger(edit.to) || edit.to < 0 || edit.to >= count) return 'invalid_index';
      return arrayEdit(document, ['rows'], (items) => (items.splice(edit.to, 0, ...items.splice(from, 1)), items));
    }
    case 'setDefault': {
      if (!table) return 'not_applicable';
      if (edit.value === undefined) return setKey(document, [], 'default', undefined);
      const value = copyValue(edit.value);
      if (value === undefined) return 'invalid_value';
      const current = readAt(document, ['default']);
      return current.found && isObject(current.value) ? setKey(document, ['default'], 'then', value) : setKey(document, [], 'default', { then: value });
    }
    case 'setHitPolicy':
      if (!table) return 'not_applicable';
      return setKey(document, [], 'hitPolicy', edit.value);
    default:
      return 'not_found';
  }
}

const REFUSALS = new Set<unknown>(['read_only', 'not_applicable', 'not_found', 'invalid_index', 'invalid_target', 'invalid_value', 'unreadable_result']);

/**
 * Applies an edit and checks the result again. The draft passed in is not changed. An edit
 * that leaves content the designer cannot read is refused (`unreadable_result`).
 */
export function applyEdit(draft: Draft, edit: Edit): EditResult {
  if (draft.status === 'readOnly') return refuse('read_only');
  const document = edited(draft, edit);
  if (REFUSALS.has(document)) return refuse(document as EditRefusal);
  if (document === undefined) return refuse('not_found');
  const next = redraft(draft, document);
  return next ? { ok: true, draft: next } : refuse('unreadable_result');
}
