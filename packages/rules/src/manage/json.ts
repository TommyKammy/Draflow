import { isPlainObject } from '../plain.js';
import type { JsonValue } from '../types.js';

/** Equality of JSON values; object key order does not matter, array order does. */
export function equal(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => equal(item, b[index]));
  }
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

/** An own property's value, `undefined` when absent; never an inherited one. */
export function own(value: unknown, key: string): JsonValue | undefined {
  return isPlainObject(value) && Object.hasOwn(value, key) ? (value[key] as JsonValue) : undefined;
}
