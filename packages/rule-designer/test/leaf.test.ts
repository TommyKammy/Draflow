import { describe, expect, it } from 'vitest';
import type { FieldSchema, LeafCondition } from '@draflow/rules';
import { fieldFor, fieldsOf, formatScalar, newLeaf, operatorChoices, parseScalar, parseValues, placeIssues, withField, withOperator } from '../src/leaf.js';

const fields: Record<string, FieldSchema> = {
  priority: { type: 'string', required: true, nullable: false },
  amount: { type: 'number', required: true, nullable: false, integer: true },
  urgent: { type: 'boolean', required: false, nullable: true },
  note: { type: 'string', required: false, nullable: true },
};

describe('fields', () => {
  it('reads the well-formed fields of an input schema, in order', () => {
    const definition = { inputSchema: { id: 's', revision: 1, fields: { ...fields, broken: { type: 'date' }, odd: 3 } } };
    expect(Object.keys(fieldsOf(definition))).toEqual(['priority', 'amount', 'urgent', 'note']);
    expect(fieldsOf({})).toEqual({});
    expect(fieldsOf(null)).toEqual({});
  });

  it('treats a field the schema does not declare as optional and nullable, of its value type', () => {
    expect(fieldFor({ field: 'gone', op: 'gt', value: 3 }, fields)).toEqual({ type: 'number', required: false, nullable: true });
    expect(fieldFor({ field: 'gone', op: 'in', value: [true] }, fields).type).toBe('boolean');
    expect(fieldFor({ field: 'gone', op: 'hasField' }, fields).type).toBe('string');
  });

  it('offers the operators that suit the field, and keeps a condition its own operator', () => {
    expect(operatorChoices({ field: 'priority', op: 'eq', value: 'x' }, fields)).toEqual(['eq', 'neq', 'in']);
    expect(operatorChoices({ field: 'amount', op: 'gte', value: 1 }, fields)).toEqual(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in']);
    expect(operatorChoices({ field: 'urgent', op: 'isNull' }, fields)).toEqual(['eq', 'neq', 'in', 'hasField', 'isMissing', 'isNull', 'isNotNull']);
    // Not applicable to a required field, but shown so the issue can be seen and fixed.
    expect(operatorChoices({ field: 'priority', op: 'isMissing' }, fields)).toEqual(['eq', 'neq', 'in', 'isMissing']);
  });

  it('starts a new condition on the first field', () => {
    expect(newLeaf(fields)).toEqual({ field: 'priority', op: 'eq', value: '' });
    expect(newLeaf({ amount: fields['amount']! })).toEqual({ field: 'amount', op: 'eq', value: 0 });
    expect(newLeaf({})).toBeUndefined();
  });
});

describe('changing a condition', () => {
  it('keeps the value across operators when it still fits', () => {
    const leaf: LeafCondition = { field: 'amount', op: 'eq', value: 5 };
    expect(withOperator(leaf, 'gte', fields)).toEqual({ field: 'amount', op: 'gte', value: 5 });
    expect(withOperator(leaf, 'in', fields)).toEqual({ field: 'amount', op: 'in', value: [5] });
    expect(withOperator({ field: 'amount', op: 'in', value: [7, 8] }, 'neq', fields)).toEqual({ field: 'amount', op: 'neq', value: 7 });
    expect(withOperator({ field: 'urgent', op: 'eq', value: true }, 'isNull', fields)).toEqual({ field: 'urgent', op: 'isNull' });
    expect(withOperator({ field: 'urgent', op: 'isNull' }, 'eq', fields)).toEqual({ field: 'urgent', op: 'eq', value: true });
  });

  it('replaces a value of another type with the default instead of converting it', () => {
    expect(withOperator({ field: 'priority', op: 'eq', value: 3 }, 'neq', fields)).toEqual({ field: 'priority', op: 'neq', value: '' });
    expect(withOperator({ field: 'priority', op: 'in', value: [3, 'a'] }, 'in', fields)).toEqual({ field: 'priority', op: 'in', value: ['a'] });
  });

  it('keeps the operator and value across fields when they fit, and resets them otherwise', () => {
    expect(withField({ field: 'priority', op: 'in', value: ['a', 'b'] }, 'note', fields)).toEqual({ field: 'note', op: 'in', value: ['a', 'b'] });
    expect(withField({ field: 'priority', op: 'eq', value: 'a' }, 'amount', fields)).toEqual({ field: 'amount', op: 'eq', value: 0 });
    expect(withField({ field: 'amount', op: 'gt', value: 3 }, 'priority', fields)).toEqual({ field: 'priority', op: 'eq', value: '' });
    expect(withField({ field: 'note', op: 'isNull' }, 'urgent', fields)).toEqual({ field: 'urgent', op: 'isNull' });
    expect(withField({ field: 'note', op: 'isNull' }, 'priority', fields)).toEqual({ field: 'priority', op: 'eq', value: '' });
  });
});

describe('values from inputs', () => {
  it('reads numbers without rounding them (R-11)', () => {
    expect(parseScalar('1.5', 'number')).toEqual({ ok: true, value: 1.5 });
    expect(parseScalar(' -12 ', 'number')).toEqual({ ok: true, value: -12 });
    expect(parseScalar('1e3', 'number')).toEqual({ ok: true, value: 1000 });
    expect(parseScalar('9007199254740991', 'number')).toEqual({ ok: true, value: 9007199254740991 });
    expect(parseScalar('9007199254740993', 'number')).toEqual({ ok: false, reason: 'not_exact' });
    for (const text of ['', 'abc', '0x10', '1,000', 'Infinity', 'NaN', '1e999']) expect(parseScalar(text, 'number'), text).toEqual({ ok: false, reason: 'not_a_number' });
    expect(Object.is((parseScalar('-0', 'number') as { value: number }).value, -0)).toBe(true);
    expect(Object.is((parseScalar('0', 'number') as { value: number }).value, 0)).toBe(true);
  });

  it('keeps text as typed, and reads booleans only as true or false', () => {
    expect(parseScalar('  spaced ', 'string')).toEqual({ ok: true, value: '  spaced ' });
    expect(parseScalar('true', 'boolean')).toEqual({ ok: true, value: true });
    expect(parseScalar('yes', 'boolean')).toEqual({ ok: false, reason: 'not_a_boolean' });
  });

  it('reads the values of an "in" condition one per line', () => {
    expect(parseValues('high\n\n  low\n', 'string')).toEqual({ ok: true, value: ['high', '  low'] });
    expect(parseValues('1\r\n2.5', 'number')).toEqual({ ok: true, value: [1, 2.5] });
    expect(parseValues('1\ntwo', 'number')).toEqual({ ok: false, reason: 'not_a_number' });
  });

  it('shows values as their inputs hold them', () => {
    expect([formatScalar(-0), formatScalar(1.5), formatScalar(false), formatScalar('a'), formatScalar(null)]).toEqual(['-0', '1.5', 'false', 'a', '']);
  });
});

describe('placing issues', () => {
  it('puts an issue at the deepest condition its path is in, and the rest under ""', () => {
    const issue = (path: string | undefined) => ({ code: 'invalid_definition' as const, reason: 'type_mismatch' as const, ...(path === undefined ? {} : { path }) });
    const placed = placeIssues([issue('/when/all/1/value'), issue('/when/all'), issue('/when/all/10/op'), issue('/then'), issue(undefined)], ['/when', '/when/all/0', '/when/all/1']);
    expect(placed.get('/when/all/1')?.map((i) => i.path)).toEqual(['/when/all/1/value']);
    // `/when/all/10` is not inside `/when/all/1`.
    expect(placed.get('/when')?.map((i) => i.path)).toEqual(['/when/all', '/when/all/10/op']);
    expect(placed.get('')?.map((i) => i.path)).toEqual(['/then', undefined]);
  });
});
