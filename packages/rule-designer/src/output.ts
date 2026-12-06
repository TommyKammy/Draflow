import type { JsonValue, ValueSchema } from '@draflow/rules';
import { arrayIndex, formatPointer, parsePointer } from './pointer.js';

/**
 * What the output editor needs, without a DOM (R1c-03): where an output and its parts are,
 * the schema of a part, the value a new part starts with, and an output with one part
 * changed. One editor serves a rule's `then`, a row's `then` and a table's `default.then`.
 */

/** An output part: the output it belongs to (`/then`, `/rows/2/then`, `/default/then`) and its path in it. */
export interface OutputPlace {
  root: string;
  path: string[];
}

/** The output `pointer` is in, and the path of the part it names; `undefined` when it is in none. */
export function outputPlace(pointer: string): OutputPlace | undefined {
  const segments = parsePointer(pointer);
  if (!segments) return undefined;
  const size =
    segments[0] === 'then'
      ? 1
      : segments[0] === 'default' && segments[1] === 'then'
        ? 2
        : segments[0] === 'rows' && segments[1] !== undefined && arrayIndex(segments[1]) !== undefined && segments[2] === 'then'
          ? 3
          : 0;
  if (size === 0) return undefined;
  return { root: formatPointer(segments.slice(0, size)), path: segments.slice(size) };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The schema of the part at `path` under `schema`; `undefined` when the schema has no such part. */
export function schemaAt(schema: ValueSchema, path: readonly string[]): ValueSchema | undefined {
  let current: ValueSchema = schema;
  for (const segment of path) {
    if (current.type === 'object' && Object.hasOwn(current.fields, segment)) current = current.fields[segment]!;
    else if (current.type === 'array' && arrayIndex(segment) !== undefined) current = current.items;
    else return undefined;
  }
  return current;
}

/**
 * The value a new output, property or item starts with: `''`, `0` or `false`; an object with
 * its required properties, in the schema's order (optional ones are added when wanted); an
 * empty array. Never `null`, so a new value is one the schema always accepts.
 */
export function defaultOutput(schema: ValueSchema): JsonValue {
  switch (schema.type) {
    case 'string':
      return '';
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'object': {
      const value: Record<string, JsonValue> = {};
      for (const [key, property] of Object.entries(schema.fields)) {
        if (property.required) Object.defineProperty(value, key, { value: defaultOutput(property), enumerable: true, writable: true, configurable: true });
      }
      return value;
    }
  }
}

/** The part of `value` at `path`; `found: false` when there is none. */
export function partAt(value: unknown, path: readonly string[]): { found: true; value: unknown } | { found: false } {
  let current = value;
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = arrayIndex(segment);
      if (index === undefined || index >= current.length) return { found: false };
      current = current[index];
    } else if (isObject(current) && Object.hasOwn(current, segment)) {
      current = current[segment];
    } else return { found: false };
  }
  return { found: true, value: current };
}

/**
 * `value` with the part at `path` set to `part`, or removed when `part` is `undefined` (a
 * property is deleted, an item spliced out). Only the containers on the path are copied;
 * keys keep their order, and a new property goes last. A container missing on the path is
 * made (an object, or an array for an index).
 */
export function withPart(value: unknown, path: readonly string[], part: unknown): unknown {
  if (path.length === 0) return part;
  const [head, ...rest] = path as [string, ...string[]];
  if (Array.isArray(value)) {
    const index = arrayIndex(head);
    if (index === undefined) return value;
    const copy = [...value];
    if (rest.length === 0 && part === undefined) copy.splice(index, 1);
    else copy[index] = withPart(value[index], rest, part);
    return copy;
  }
  const object = isObject(value) ? value : {};
  const copy: Record<string, unknown> = {};
  for (const key of Object.keys(object)) Object.defineProperty(copy, key, { value: object[key], enumerable: true, writable: true, configurable: true });
  if (rest.length === 0 && part === undefined) delete copy[head];
  else Object.defineProperty(copy, head, { value: withPart(object[head], rest, part), enumerable: true, writable: true, configurable: true });
  return copy;
}

/** `value` with the item of the array at `path` moved from index `from` to index `to`. */
export function withItemMoved(value: unknown, path: readonly string[], from: number, to: number): unknown {
  const found = partAt(value, path);
  if (!found.found || !Array.isArray(found.value)) return value;
  const items = [...found.value];
  if (from < 0 || from >= items.length || to < 0 || to >= items.length) return value;
  items.splice(to, 0, ...items.splice(from, 1));
  return withPart(value, path, items);
}

/** The pointers of `value`'s parts under `pointer`, the output itself included: where issues are shown. */
export function outputPlaces(value: unknown, pointer: string, into: string[] = []): string[] {
  into.push(pointer);
  if (Array.isArray(value)) value.forEach((item, index) => outputPlaces(item, `${pointer}/${index}`, into));
  else if (isObject(value)) for (const key of Object.keys(value)) outputPlaces(value[key], `${pointer}/${formatPointer([key]).slice(1)}`, into);
  return into;
}
