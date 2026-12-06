/**
 * JSON Pointers (RFC 6901) into a definition: the same paths `@draflow/rules` puts on its
 * issues, so an edit and an issue name a place in the document the same way.
 */
export type Segment = string | number;

/** The segments of `pointer`; `undefined` when it is not a pointer. Array indexes stay strings here. */
export function parsePointer(pointer: string): string[] | undefined {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) return undefined;
  const segments: string[] = [];
  for (const raw of pointer.slice(1).split('/')) {
    if (/~(?![01])/.test(raw)) return undefined;
    segments.push(raw.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  return segments;
}

export function formatPointer(segments: readonly Segment[]): string {
  return segments.map((segment) => '/' + String(segment).replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}

/** An array index as RFC 6901 writes it: digits, without leading zeros. */
export function arrayIndex(segment: string): number | undefined {
  return /^(?:0|[1-9][0-9]*)$/.test(segment) ? Number(segment) : undefined;
}

type Container = Record<string, unknown> | unknown[];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the value at `segments`; `found` is false when some segment does not exist. */
export function readAt(document: unknown, segments: readonly string[]): { found: true; value: unknown } | { found: false } {
  let value = document;
  for (const segment of segments) {
    if (Array.isArray(value)) {
      const index = arrayIndex(segment);
      if (index === undefined || index >= value.length) return { found: false };
      value = value[index];
    } else if (isObject(value)) {
      if (!Object.hasOwn(value, segment)) return { found: false };
      value = value[segment];
    } else {
      return { found: false };
    }
  }
  return { found: true, value };
}

/**
 * Returns a copy of `document` in which the container at `segments` is replaced by
 * `update(container)`. Only the containers on the path are copied; every other part is the
 * same value as before, and object keys keep their order. `undefined` when the path does
 * not lead to a container.
 */
export function updateAt(document: unknown, segments: readonly string[], update: (container: Container) => Container): unknown {
  if (segments.length === 0) {
    return Array.isArray(document) || isObject(document) ? update(document) : undefined;
  }
  const [head, ...rest] = segments as [string, ...string[]];
  if (Array.isArray(document)) {
    const index = arrayIndex(head);
    if (index === undefined || index >= document.length) return undefined;
    const child = updateAt(document[index], rest, update);
    if (child === undefined) return undefined;
    const copy = document.slice();
    copy[index] = child;
    return copy;
  }
  if (isObject(document) && Object.hasOwn(document, head)) {
    const child = updateAt(document[head], rest, update);
    if (child === undefined) return undefined;
    return { ...document, [head]: child };
  }
  return undefined;
}

/**
 * A deep copy of plain data (already checked to be plain), keeping key order and `-0`. Only
 * readable documents are copied, so the recursion is bounded by `READABLE_NESTING`.
 */
export function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clonePlain) as T;
  if (isObject(value)) {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) copy[key] = clonePlain(value[key]);
    return copy as T;
  }
  return value;
}
