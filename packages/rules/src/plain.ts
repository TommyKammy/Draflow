import { type IssueCode, type IssueReason, type Path, pointer } from './issues.js';

/** Keys that could reach or replace an object's prototype when data is merged or copied. */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isDangerousKey(key: string): boolean {
  return DANGEROUS_KEYS.has(key);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Checks, without reading any property through a getter, that `root` is JSON data:
 * plain objects and dense arrays of own enumerable data properties, finite numbers,
 * strings no longer than `maxStringLength`, no prototype-reaching keys, and a tree:
 * an object or array reached twice is a cycle or a shared reference. Data parsed
 * from JSON never shares values, and rejecting sharing keeps every later walk over
 * the definition linear in its size instead of exponential in its depth.
 * Values nested more than `maxNesting` levels below `root` are reported and not
 * visited, so a hostile document costs time and memory in proportion to that
 * bound. Iterative, so deep nesting cannot overflow the stack.
 *
 * Proxies cannot be told apart from plain objects in JavaScript; callers pass data
 * they parsed or built themselves.
 */
export function checkPlainData(
  root: unknown,
  rootPath: Path,
  maxStringLength: number,
  maxNesting: number,
  report: (code: IssueCode, reason: IssueReason, path: string) => void,
  code: IssueCode,
): boolean {
  let ok = true;
  const fail = (reason: IssueReason, path: Path) => {
    ok = false;
    report(reason === 'string_too_long' || reason === 'too_deep' ? 'limit_exceeded' : code, reason, pointer(path));
  };
  const onPath = new Set<object>();
  const seen = new Set<object>();
  const stack: { value: unknown; path: Path; exit?: object }[] = [{ value: root, path: rootPath }];
  while (stack.length > 0) {
    const { value, path, exit } = stack.pop()!;
    if (exit) {
      onPath.delete(exit);
      continue;
    }
    switch (typeof value) {
      case 'boolean':
        continue;
      case 'string':
        if (value.length > maxStringLength) fail('string_too_long', path);
        continue;
      case 'number':
        if (!Number.isFinite(value)) fail('not_finite', path);
        continue;
      case 'object':
        break;
      default:
        fail('not_plain_data', path);
        continue;
    }
    if (value === null) continue;
    if (path.length - rootPath.length > maxNesting) {
      fail('too_deep', path);
      continue;
    }
    if (seen.has(value)) {
      fail(onPath.has(value) ? 'circular_reference' : 'shared_reference', path);
      continue;
    }
    seen.add(value);
    const array = Array.isArray(value);
    if (array ? Object.getPrototypeOf(value) !== Array.prototype : !isPlainObject(value)) {
      fail('not_plain_data', path);
      continue;
    }
    const keys = Reflect.ownKeys(value);
    const length = array ? (value as unknown[]).length : 0;
    const children: { value: unknown; path: Path }[] = [];
    let valid = true;
    for (const key of keys) {
      if (typeof key !== 'string') {
        fail('not_plain_data', path);
        valid = false;
        break;
      }
      if (array && key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor) || !descriptor.enumerable) {
        fail('not_plain_data', [...path, key]);
        valid = false;
        continue;
      }
      if (array) {
        // Dense arrays only: own keys are exactly the indices 0..length-1 plus length.
        // A numeric-looking key at or past length is not an index and cannot fill a hole.
        if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= length) {
          fail('not_plain_data', [...path, key]);
          valid = false;
          continue;
        }
      } else if (isDangerousKey(key)) {
        fail('dangerous_key', [...path, key]);
        valid = false;
        continue;
      } else if (key.length > maxStringLength) {
        fail('string_too_long', [...path, key]);
        valid = false;
        continue;
      }
      children.push({ value: descriptor.value, path: [...path, array ? Number(key) : key] });
    }
    if (array && keys.length - 1 !== length) {
      fail('not_plain_data', path);
      valid = false;
    }
    if (!valid) continue;
    onPath.add(value);
    stack.push({ value: undefined, path, exit: value });
    // Reverse so children are visited, and their issues reported, in key order.
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!);
  }
  return ok;
}
