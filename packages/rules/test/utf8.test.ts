/// <reference types="node" />
/** The byte counts must equal what JSON.stringify writes, encoded as UTF-8. */
import { describe, expect, it } from 'vitest';
import { jsonScalarBytes, jsonStringBytes, truncate } from '../src/utf8.js';

const measured = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('JSON byte counts', () => {
  it.each([
    ['empty', ''],
    ['ASCII', 'projectAdmin'],
    ['escaped quote and backslash', 'a"b\\c'],
    ['short escapes', '\b\t\n\f\r'],
    ['other control characters', '\u0000\u0001\u001f'],
    ['DEL is not escaped', '\u007f'],
    ['two-byte characters', 'éß'],
    ['three-byte characters', '期限変更'],
    ['a surrogate pair', '😀'],
    ['a lone high surrogate', 'a\ud83d'],
    ['a lone low surrogate', '\ude00b'],
    ['reversed surrogates', '\ude00\ud83d'],
    ['mixed', 'é😀\n期"\\x\ud800'],
  ])('counts %s', (_, value) => {
    expect(jsonStringBytes(value)).toBe(measured(value));
  });

  it('counts every UTF-16 code unit the same way JSON.stringify writes it', () => {
    for (let unit = 0; unit <= 0xffff; unit++) {
      const value = String.fromCharCode(unit);
      expect(jsonStringBytes(value), unit.toString(16)).toBe(measured(value));
    }
  });

  it.each([0, -0, 1, -1, 0.1 + 0.2, 1e21, 1.5e-7, -123.456, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE, Number.MAX_VALUE])(
    'counts the number %s',
    (value) => {
      expect(jsonScalarBytes(value)).toBe(measured(value));
    },
  );

  it('counts null and booleans', () => {
    expect([null, true, false].map(jsonScalarBytes)).toEqual([4, 4, 5]);
  });
});

describe('truncate', () => {
  it('keeps strings within the length', () => {
    expect(truncate('abcd', 4)).toBe('abcd');
  });

  it('cuts longer strings to the length', () => {
    expect(truncate('abcde', 4)).toBe('abcd');
  });

  it('drops a surrogate pair rather than split it', () => {
    expect(truncate('abc😀', 4)).toBe('abc');
    expect(truncate('ab😀c', 4)).toBe('ab😀');
  });
});
