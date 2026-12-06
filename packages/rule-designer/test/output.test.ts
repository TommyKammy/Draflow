import { describe, expect, it } from 'vitest';
import type { ValueSchema } from '@draflow/rules';
import { defaultOutput, outputPlace, outputPlaces, partAt, schemaAt, withItemMoved, withPart } from '../src/output.js';

const schema: ValueSchema = {
  type: 'object',
  fields: {
    route: { type: 'string', required: true, nullable: false },
    level: { type: 'number', integer: true, required: true, nullable: false },
    note: { type: 'string', required: false, nullable: true },
    tags: { type: 'array', items: { type: 'string' }, maxItems: 3, required: false, nullable: false },
    escalate: { type: 'boolean', required: true, nullable: false },
    owner: { type: 'object', fields: { team: { type: 'string', required: true, nullable: false } }, required: true, nullable: true },
  },
};

describe('output places', () => {
  it('finds the output a pointer is in: a rule, a row or the default', () => {
    expect(outputPlace('/then')).toEqual({ root: '/then', path: [] });
    expect(outputPlace('/then/tags/1')).toEqual({ root: '/then', path: ['tags', '1'] });
    expect(outputPlace('/rows/12/then/a~1b')).toEqual({ root: '/rows/12/then', path: ['a/b'] });
    expect(outputPlace('/default/then')).toEqual({ root: '/default/then', path: [] });
    for (const pointer of ['/when', '/rows/x/then', '/rows/01/then', '/default', '/rows/2', 'then', '']) expect(outputPlace(pointer), pointer).toBeUndefined();
  });

  it('lists the pointers of every part, for placing issues', () => {
    expect(outputPlaces({ a: [1, { 'b/c': 2 }], d: null }, '/then')).toEqual(['/then', '/then/a', '/then/a/0', '/then/a/1', '/then/a/1/b~1c', '/then/d']);
    expect(outputPlaces(3, '/default/then')).toEqual(['/default/then']);
  });
});

describe('output schemas and values', () => {
  it('reads the schema of a part', () => {
    expect(schemaAt(schema, [])).toBe(schema);
    expect(schemaAt(schema, ['tags', '2'])).toEqual({ type: 'string' });
    expect(schemaAt(schema, ['owner', 'team'])).toEqual({ type: 'string', required: true, nullable: false });
    expect(schemaAt(schema, ['missing'])).toBeUndefined();
    expect(schemaAt(schema, ['tags', 'x'])).toBeUndefined();
    expect(schemaAt(schema, ['route', 'x'])).toBeUndefined();
  });

  it('starts a value with what the schema requires, never null', () => {
    expect(defaultOutput(schema)).toEqual({ route: '', level: 0, escalate: false, owner: { team: '' } });
    expect(Object.keys(defaultOutput(schema) as object)).toEqual(['route', 'level', 'escalate', 'owner']);
    expect(defaultOutput({ type: 'array', items: { type: 'number' }, maxItems: 2, nullable: true })).toEqual([]);
    expect(defaultOutput({ type: 'boolean', nullable: true })).toBe(false);
  });

  it('changes one part and copies only the containers on its path', () => {
    const value = { route: 'a', tags: ['x', 'y'], owner: { team: 't' }, meta: { kept: true } };
    const changed = withPart(value, ['tags', '1'], 'z') as typeof value;
    expect(changed).toEqual({ route: 'a', tags: ['x', 'z'], owner: { team: 't' }, meta: { kept: true } });
    expect(changed.owner).toBe(value.owner);
    expect(value.tags).toEqual(['x', 'y']);
    // A new property goes last; removing keeps the others in order.
    expect(Object.keys(withPart(value, ['note'], null) as object)).toEqual(['route', 'tags', 'owner', 'meta', 'note']);
    expect(withPart(value, ['tags', '0'], undefined)).toEqual({ ...value, tags: ['y'] });
    expect(Object.keys(withPart(value, ['tags'], undefined) as object)).toEqual(['route', 'owner', 'meta']);
    expect(withPart(value, ['tags', '2'], 'w')).toEqual({ ...value, tags: ['x', 'y', 'w'] });
    expect(withPart(value, [], 7)).toBe(7);
    // A key that names the prototype stays a plain key.
    const odd = withPart({}, ['__proto__'], 1) as Record<string, unknown>;
    expect(Object.getPrototypeOf(odd)).toBe(Object.prototype);
    expect(Object.keys(odd)).toEqual(['__proto__']);
  });

  it('reads parts and moves items', () => {
    expect(partAt({ a: [1, 2] }, ['a', '1'])).toEqual({ found: true, value: 2 });
    expect(partAt({ a: [1, 2] }, ['a', '2'])).toEqual({ found: false });
    expect(partAt({ a: null }, ['a'])).toEqual({ found: true, value: null });
    expect(partAt({}, ['a'])).toEqual({ found: false });
    expect(withItemMoved({ tags: ['a', 'b', 'c'] }, ['tags'], 0, 2)).toEqual({ tags: ['b', 'c', 'a'] });
    expect(withItemMoved(['a', 'b'], [], 1, 0)).toEqual(['b', 'a']);
    const same = { tags: ['a'] };
    expect(withItemMoved(same, ['tags'], 0, 1)).toBe(same);
  });
});
