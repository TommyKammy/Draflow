import { expect, it } from 'vitest';
import type { NodeType } from '@draflow/core';
import { parameterSetLists, readEntries } from '../src/details/sets.js';

const type: NodeType = {
  type: 'test.pinned',
  version: 2,
  meta: { label: 'Pinned', category: 'flow' },
  ports: { inputs: [{ type: 'main' }], outputs: [{ type: 'main' }] },
  parameters: [
    { name: 'id', label: 'ID', type: 'string', noExpression: true, required: true },
    { name: 'revision', label: 'Revision', type: 'number', min: 1, precision: 0 },
    { name: 'kind', label: 'Kind', type: 'select', options: [{ label: 'Rule', value: 'rule' }, { label: 'Odd', value: '=rule' }] },
    { name: 'extra', label: 'Extra', type: 'json' },
    { name: 'rate', label: 'Rate', type: 'number', min: 0.5, precision: 2 },
    { name: 'config', label: 'Config', type: 'json' },
  ],
  parameterSets: [{ name: 'pin', label: 'Pin', parameters: ['id', 'revision', 'kind'] }],
};
const set = type.parameterSets![0]!;
const entry = (values: Record<string, unknown>, label: unknown = 'Routing r2') => ({ label, values });

it('keeps the entries that give every parameter of the set a value its field takes', () => {
  const good = entry({ id: 'routing', revision: 2, kind: 'rule' });
  const list = readEntries([
    { ...good, description: 'Published by kim' },
    entry({ id: 'routing', revision: 0, kind: 'rule' }),
    entry({ id: 'routing', revision: 1.5, kind: 'rule' }),
    entry({ id: 'routing', revision: '2', kind: 'rule' }),
    entry({ id: '={{ $json.rule }}', revision: 2, kind: 'rule' }),
    entry({ id: 'routing', revision: 2, kind: 'table' }),
    entry({ id: 'routing', revision: 2 }),
    entry({ id: 'routing', revision: 2, kind: 'rule', extra: {} }),
    entry({ id: 'routing', revision: 2, kind: 'rule' }, ''),
    entry({ id: '', revision: 2, kind: 'rule' }),
    // Even an option's own value is refused when it would be read as an expression.
    entry({ id: 'routing', revision: 2, kind: '=rule' }),
    { label: 'No values' },
    null,
  ], type, set);
  expect(list).toEqual({ state: 'done', entries: [{ label: 'Routing r2', description: 'Published by kim', values: good.values }], ignored: 12 });
  // The entry is a copy: the host changing its list later changes nothing chosen from it.
  expect(list.state === 'done' && list.entries[0]!.values).not.toBe(good.values);
  expect(readEntries({ length: 0 }, type, set)).toEqual({ state: 'failed' });
  expect(readEntries([], type, set)).toEqual({ state: 'done', entries: [], ignored: 0 });
});

it('takes numbers on the step the field renders and no expression nested in a structured value', () => {
  const other = { name: 'other', label: 'Other', parameters: ['rate', 'config'] };
  const read = (rate: unknown, config: unknown) => readEntries([entry({ rate, config })], type, other);
  expect(read(1.25, { destination: 'queue', tags: ['a'] })).toMatchObject({ entries: [{ values: { rate: 1.25 } }], ignored: 0 });
  // The input's step is 0.01 counted from min (0.5): 0.51 and 2 are on it, 1.234 is not.
  expect(read(0.51, null)).toMatchObject({ ignored: 0 });
  expect(read(2, null)).toMatchObject({ ignored: 0 });
  expect(read(1.234, null)).toMatchObject({ entries: [], ignored: 1 });
  // Large values get no wider tolerance: half a step is still off it.
  expect(read(50000.005, null)).toMatchObject({ entries: [], ignored: 1 });
  expect(read(50000.01, null)).toMatchObject({ ignored: 0 });
  expect(read(1e9 + 0.53, null)).toMatchObject({ ignored: 0 });
  expect(read(1.25, { destination: '={{ $json.destination }}' })).toMatchObject({ entries: [], ignored: 1 });
  expect(read(1.25, ['plain', ['={{ 1 }}']])).toMatchObject({ entries: [], ignored: 1 });
});

it('asks the host once per opened node, after the render, and drops an answer for an older list', async () => {
  const requests: unknown[] = [];
  let answer: (value: unknown) => void = () => {};
  let loaded = 0;
  const lists = parameterSetLists(() => (request) => {
    requests.push(request);
    return new Promise((resolve) => { answer = resolve as (value: unknown) => void; }) as never;
  }, () => loaded++);
  expect(lists.get(type, set)).toEqual({ state: 'loading' });
  expect(requests).toEqual([]);
  await Promise.resolve();
  expect(requests).toEqual([{ nodeType: 'test.pinned', typeVersion: 2, set: 'pin' }]);
  expect(lists.get(type, set)).toEqual({ state: 'loading' });
  const stale = answer;
  lists.reset();
  lists.get(type, set);
  await Promise.resolve();
  stale([entry({ id: 'old', revision: 1, kind: 'rule' })]);
  answer([entry({ id: 'new', revision: 1, kind: 'rule' })]);
  await new Promise((resolve) => setTimeout(resolve));
  expect(loaded).toBe(1);
  expect(lists.get(type, set)).toMatchObject({ state: 'done', entries: [{ values: { id: 'new' } }] });

  const failing = parameterSetLists(() => () => { throw new Error('offline'); }, () => loaded++);
  failing.get(type, set);
  await new Promise((resolve) => setTimeout(resolve));
  expect(failing.get(type, set)).toEqual({ state: 'failed' });
  expect(parameterSetLists(() => undefined, () => {}).get(type, set)).toBeUndefined();
});
