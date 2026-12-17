export type FieldPath = (string | number)[];
export interface Mapping {
  path: FieldPath;
  ancestor?: string;
  input?: { port: string; slot: number };
}

function quoted(text: string) {
  return "'" + JSON.stringify(text).slice(1, -1).replaceAll("'", "\\'") + "'";
}

export function fieldPath(path: FieldPath) {
  return path.map((key, i) => {
    if (typeof key === 'number') return '[' + key + ']';
    if (/^[A-Za-z_$][\w$]*$/.test(key)) return (i ? '.' : '') + key;
    return '[' + quoted(key) + ']';
  }).join('');
}

export function itemAccessor(input?: Mapping['input']) {
  return input ? '.itemFrom(' + quoted(input.port) + ', ' + input.slot + ', $itemIndex).json' : '.item.json';
}

export function mappingRoot(ancestor?: string, input?: Mapping['input']) {
  if (ancestor !== undefined) return '$(' + quoted(ancestor) + ')' + itemAccessor(input);
  return input ? '$input' + itemAccessor(input) : '$json';
}

export function insertMapping(mapping: Mapping, original: string, range?: [number, number], dataPath?: 'single' | 'multiple') {
  const path = fieldPath(mapping.path);
  if (dataPath) return dataPath === 'multiple' && original && range ? original + ', ' + path : path;
  const root = mappingRoot(mapping.ancestor, mapping.input);
  const token = '{{ ' + root + (path.startsWith('[') ? '' : '.') + path + ' }}';
  if (!range) return '=' + token;
  const [start, end] = range;
  const prefix = original.startsWith('=') ? 1 : 0;
  return '=' + original.slice(prefix, Math.max(prefix, start)) + token + original.slice(Math.max(prefix, end));
}

/** Work in the textarea's coordinates, including indentation and JSON escapes. */
export function insertJsonMapping(mapping: Mapping, source: string, [start, end]: [number, number]) {
  const before = source.slice(0, start);
  const after = source.slice(end);
  const token = JSON.stringify(insertMapping(mapping, ''));
  try {
    for (const match of source.matchAll(/"(?:\\.|[^"\\])*"/g)) {
      const left = match.index, right = left + match[0].length;
      if (left >= start) break;
      if (right <= start) continue;
      // Do not rewrite object keys, cross string boundaries or split an escape sequence.
      if (end >= right || /^\s*:/.test(source.slice(right))) return;
      const prefix: string = JSON.parse(before.slice(left) + '"');
      const suffix: string = JSON.parse('"' + source.slice(end, right));
      const value = insertMapping(mapping, prefix + suffix, [prefix.length, prefix.length]);
      return source.slice(0, left) + JSON.stringify(value) + source.slice(right);
    }
    if (start === end && /\{\s*$/.test(before) && /^\s*}/.test(after)) {
      return before + JSON.stringify(String(mapping.path.at(-1))) + ': ' + token + after;
    }
    if (start !== end) JSON.parse(source.slice(start, end));
    if (/^\s*:/.test(after)) return;
    const next = before + token + after;
    JSON.parse(next);
    return next;
  } catch {
    return;
  }
}
