import type { JsonValue } from './types.js';

/**
 * Copies a checked constant, so a host that changes an output cannot change the
 * definition it came from or another evaluation's output. The constant is plain
 * JSON data with no shared values, nested no deeper than the definition limits.
 */
export function copyJson(value: JsonValue): JsonValue {
  if (typeof value !== 'object' || value === null) return value;
  if (Array.isArray(value)) return value.map(copyJson);
  const copy: { [key: string]: JsonValue } = {};
  for (const key of Object.keys(value)) copy[key] = copyJson(value[key]!);
  return copy;
}
