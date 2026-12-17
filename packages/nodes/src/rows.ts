import {
  isPlainObject, isUnsafeObjectKey, parseExpressionSource,
  type Item, type JsonValue, type NodeType, type StringParam,
} from '@draflow/core';
import { pairing } from './helpers.js';

const ports: NodeType['ports'] = { inputs: [{ type: 'main', required: true }], outputs: [{ type: 'main' }] };
const field: StringParam = {
  name: 'field', label: 'Field path', type: 'string', required: true,
  noExpression: true, requiresDataPath: 'single', placeholder: 'customer.id',
};

// Parse the same dot and bracket paths the editor inserts, without evaluating code.
function accessor(path: string) {
  let node = parseExpressionSource('$json' + (path.startsWith('[') ? '' : '.') + path);
  const keys: string[] = [];
  while (node.type === 'Member' && !node.optional) {
    const key = node.computed && node.property.type === 'Literal' ? node.property.value
      : !node.computed && node.property.type === 'Identifier' ? node.property.name : undefined;
    if (!(typeof key === 'string' || (typeof key === 'number' && Number.isSafeInteger(key) && key >= 0)) ||
        isUnsafeObjectKey(String(key))) throw new Error('Invalid field path: ' + path);
    keys.push(String(key));
    node = node.object;
  }
  if (!keys.length || node.type !== 'Identifier' || node.name !== '$json') throw new Error('Invalid field path: ' + path);
  keys.reverse();
  return (item: Item): JsonValue | undefined => {
    let value: JsonValue | undefined = item.json;
    for (const key of keys) {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
      value = Array.isArray(value) ? value[Number(key)] : value[key];
    }
    return value;
  };
}

function fields(value: unknown) {
  if (!Array.isArray(value)) throw new Error('Expected a list of fields');
  return value.map(entry => {
    if (!isPlainObject(entry) || typeof entry.field !== 'string' || !entry.field.trim()) {
      throw new Error('A field path is required');
    }
    const direction = entry.direction ?? 'asc';
    if (direction !== 'asc' && direction !== 'desc') throw new Error('Invalid sort direction');
    return { name: entry.field, read: accessor(entry.field), order: direction === 'asc' ? 1 : -1 };
  });
}

function paired(item: Item, index: number): Item {
  return { ...item, pairedItem: pairing(item, index) };
}

export const sortNode: NodeType = {
  type: 'draflow.sort', version: 1, ports,
  determinism: { kind: 'pure', implementationId: 'draflow/v1' },
  meta: { label: 'Sort', category: 'transform', description: 'Order items by one or more fields' },
  parameters: [{
    name: 'fields', label: 'Sort fields', type: 'fixedCollection', multiple: true, min: 1,
    literal: true, noExpression: true, default: [{ field: '', direction: 'asc' }],
    fields: [field, {
      name: 'direction', label: 'Direction', type: 'select', default: 'asc', noExpression: true,
      options: [{ label: 'Ascending', value: 'asc' }, { label: 'Descending', value: 'desc' }],
    }],
  }],
  execute(ctx) {
    const keys = fields(ctx.param('fields'));
    if (!keys.length) throw new Error('Sort requires at least one field');
    const rows = ctx.items.map((item, index) => ({
      index, item, values: keys.map(key => {
        const value = key.read(item);
        if (value != null && typeof value === 'object') throw new Error('Sort requires a scalar field: ' + key.name);
        return value;
      }),
    }));
    rows.sort((a, b) => {
      for (const [i, key] of keys.entries()) {
        const x = a.values[i], y = b.values[i];
        if (x == null && y == null) continue;
        if (x == null) return 1;
        if (y == null) return -1;
        if (x === y) continue;
        // No coercion. Type groups are boolean, number, string in ascending order.
        if (typeof x !== typeof y) return (typeof x < typeof y ? -1 : 1) * key.order;
        return (x < y ? -1 : 1) * key.order;
      }
      return 0;
    });
    return rows.map(row => paired(row.item, row.index));
  },
};

export const limitNode: NodeType = {
  type: 'draflow.limit', version: 1, ports,
  determinism: { kind: 'pure', implementationId: 'draflow/v1' },
  meta: { label: 'Limit', category: 'transform', description: 'Keep the first or last items' },
  parameters: [
    { name: 'count', label: 'Max items', type: 'number', min: 0, precision: 0, default: 1, required: true },
    { name: 'keep', label: 'Keep', type: 'select', default: 'first', noExpression: true, literal: true,
      options: [{ label: 'First items', value: 'first' }, { label: 'Last items', value: 'last' }] },
  ],
  execute(ctx) {
    const count = ctx.param<number>('count');
    const keep = ctx.param('keep');
    if (!Number.isSafeInteger(count) || count < 0) throw new Error('Limit requires a non-negative integer');
    if (keep !== 'first' && keep !== 'last') throw new Error('Invalid Limit selection');
    const start = keep === 'last' ? Math.max(0, ctx.items.length - count) : 0;
    return ctx.items.slice(start, start + count).map((item, i) => paired(item, start + i));
  },
};

export const removeDuplicatesNode: NodeType = {
  type: 'draflow.removeDuplicates', version: 1, ports,
  determinism: { kind: 'pure', implementationId: 'draflow/v1' },
  meta: { label: 'Remove Duplicates', category: 'transform', description: 'Keep the first item for each key in this input' },
  parameters: [{
    name: 'fields', label: 'Key fields (empty = entire JSON)', type: 'fixedCollection', multiple: true,
    literal: true, noExpression: true, default: [], fields: [field],
  }],
  execute(ctx) {
    const keys = fields(ctx.param('fields'));
    const seen = new Set<string>();
    const output: Item[] = [];
    ctx.items.forEach((item, index) => {
      const values = keys.length ? keys.map(key => {
        const value = key.read(item);
        if (value === undefined) throw new Error('Missing duplicate key on item ' + (index + 1) + ': ' + key.name);
        return value;
      }) : item.json;
      // Sort object keys recursively while preserving JSON types and array order.
      const id = JSON.stringify(values, (_, v: unknown) => isPlainObject(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
      if (seen.has(id)) return;
      seen.add(id);
      output.push(paired(item, index));
    });
    return output;
  },
};
