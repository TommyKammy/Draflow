import { type Collector, FIELD_ID } from './collector.js';
import type { RuleLimits } from './limits.js';
import { isDangerousKey, isPlainObject } from './plain.js';
import type { FieldSchema, Scalar } from './types.js';
import { jsonContainerBytes, jsonScalarBytes, jsonStringBytes } from './utf8.js';

/** Input values by field ID. A field is absent from the map exactly when it is missing from the input. */
export type InputValues = ReadonlyMap<string, Scalar | null>;

/**
 * Checks the whole input against the input schema before any condition is
 * evaluated, so a wrong value in a field no branch reads is still an error.
 * Reads own data properties only, so no getter runs, and copies the values out:
 * evaluation never touches `input` again. Returns the values, or `undefined` when
 * anything is wrong. Issues name the field when its key is a valid field ID and
 * never carry a value.
 */
export function readInput(
  input: unknown,
  fields: { readonly [id: string]: FieldSchema },
  limits: RuleLimits,
  issues: Collector,
): InputValues | undefined {
  const before = issues.count;
  if (!isPlainObject(input)) {
    issues.add('invalid_input', 'not_plain_data');
    return undefined;
  }
  const keys = Reflect.ownKeys(input);
  // Every schema field fits under the limit, so a longer input has unknown keys; stop before reading them.
  if (keys.length > limits.maxInputFields) {
    issues.add('limit_exceeded', 'too_many_fields');
    return undefined;
  }
  const values = new Map<string, Scalar | null>();
  const present = new Set<string>();
  // Compact JSON size of the input. Values that fail their checks are not counted: the input is invalid anyway.
  let bytes = jsonContainerBytes(keys.length);
  for (const key of keys) {
    if (typeof key !== 'string') {
      issues.add('invalid_input', 'not_plain_data');
      continue;
    }
    present.add(key);
    const field = FIELD_ID.test(key) ? key : undefined;
    if (key.length > limits.maxStringLength) {
      issues.add('limit_exceeded', 'string_too_long');
      continue;
    }
    bytes += jsonStringBytes(key) + 1;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) {
      issues.add('invalid_input', 'not_plain_data', undefined, field);
      continue;
    }
    if (isDangerousKey(key)) {
      issues.add('invalid_input', 'dangerous_key', undefined, field);
      continue;
    }
    if (!Object.hasOwn(fields, key)) {
      issues.add('invalid_input', 'unknown_property', undefined, field);
      continue;
    }
    const value: unknown = descriptor.value;
    if (checkValue(value, fields[key]!, key, limits, issues)) {
      values.set(key, value as Scalar | null);
      bytes += jsonScalarBytes(value as Scalar | null);
    }
  }
  if (bytes > limits.maxInputBytes) issues.add('limit_exceeded', 'too_large');
  for (const [id, schema] of Object.entries(fields)) {
    if (schema.required && !present.has(id)) issues.add('invalid_input', 'missing_required', undefined, id);
  }
  return issues.count === before ? values : undefined;
}

function checkValue(value: unknown, schema: FieldSchema, id: string, limits: RuleLimits, issues: Collector): boolean {
  switch (typeof value) {
    case 'object':
      if (value === null) {
        if (schema.nullable) return true;
        issues.add('invalid_input', 'null_value', undefined, id);
      } else {
        // Objects and arrays are JSON, but no field holds one.
        issues.add('invalid_input', 'type_mismatch', undefined, id);
      }
      return false;
    case 'boolean':
    case 'number':
    case 'string':
      break;
    default:
      issues.add('invalid_input', 'not_plain_data', undefined, id);
      return false;
  }
  if (typeof value !== schema.type) {
    issues.add('invalid_input', 'type_mismatch', undefined, id);
    return false;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      issues.add('invalid_input', 'not_finite', undefined, id);
      return false;
    }
    if (schema.integer === true && !Number.isSafeInteger(value)) {
      issues.add('invalid_input', 'not_integer', undefined, id);
      return false;
    }
  }
  if (typeof value === 'string' && value.length > limits.maxStringLength) {
    issues.add('limit_exceeded', 'string_too_long', undefined, id);
    return false;
  }
  return true;
}
