/// <reference types="node" />
/**
 * R2-03: the content digest rule (ADR 0005 section 3). The vectors in
 * fixtures/digest-vectors.json were hashed with node:crypto, independently of the
 * WebCrypto path under test; the Chromium equivalence test checks the same vectors.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, computeContentDigest } from '../src/manage/index.js';
import { utf8 } from '../src/manage/digest.js';

interface Vector {
  name: string;
  /** JSON text, parsed with JSON.parse so `-0` and key order reach the function as written. */
  value: string;
  canonical: string;
  contentDigest: string;
}

const vectors = JSON.parse(readFileSync(new URL('./fixtures/digest-vectors.json', import.meta.url), 'utf8')) as Vector[];

afterEach(() => vi.unstubAllGlobals());

describe('content digest vectors', () => {
  it.each(vectors.map((vector) => [vector.name, vector] as const))('%s', async (_, vector) => {
    expect(canonicalJson(JSON.parse(vector.value))).toEqual({ ok: true, json: vector.canonical });
    expect(await computeContentDigest(JSON.parse(vector.value))).toEqual({ ok: true, contentDigest: vector.contentDigest });
  });

  it('give the same digest to the same content in any key order, and another to changed content', () => {
    const byName = Object.fromEntries(vectors.map((vector) => [vector.name, vector.contentDigest]));
    expect(byName['the same table with every key in reverse order has the same digest']).toBe(byName['the approval route table fixture']);
    expect(byName['one changed constant changes the digest']).not.toBe(byName['agent-change.route revision 1 as Prood publishes it']);
    expect(new Set(vectors.map((vector) => vector.contentDigest)).size).toBe(vectors.length - 1);
  });
});

describe('what cannot be digested', () => {
  const reasons = (value: unknown, options?: Parameters<typeof canonicalJson>[1]) => {
    const result = canonicalJson(value, options);
    if (result.ok) throw new Error('expected issues');
    return result.issues.map(({ code, reason, path }) => ({ code, reason, path }));
  };

  it('refuses data that is not plain JSON, as validation does', () => {
    const getter = Object.defineProperty({}, 'a', { enumerable: true, get: () => 1 });
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(reasons({ a: getter })).toEqual([{ code: 'invalid_definition', reason: 'not_plain_data', path: '/a/a' }]);
    expect(reasons({ a: undefined })).toEqual([{ code: 'invalid_definition', reason: 'not_plain_data', path: '/a' }]);
    expect(reasons({ a: Number.NaN })).toEqual([{ code: 'invalid_definition', reason: 'not_finite', path: '/a' }]);
    expect(reasons({ a: new Map() })).toEqual([{ code: 'invalid_definition', reason: 'not_plain_data', path: '/a' }]);
    expect(reasons(circular)).toEqual([{ code: 'invalid_definition', reason: 'circular_reference', path: '/self' }]);
    expect(reasons(JSON.parse('{"__proto__":1}'))).toEqual([{ code: 'invalid_definition', reason: 'dangerous_key', path: '/__proto__' }]);
  });

  it('refuses a lone surrogate in a value or a key, which canonical JSON cannot write', () => {
    expect(reasons({ a: ['ok', 'x\ud800'], ['\udc00']: 1 })).toEqual([
      { code: 'invalid_definition', reason: 'lone_surrogate', path: '/a/1' },
      { code: 'invalid_definition', reason: 'lone_surrogate', path: '/\udc00' },
    ]);
    expect(canonicalJson({ a: '😀' })).toEqual({ ok: true, json: '{"a":"😀"}' });
  });

  it('applies the limits it is given, and refuses invalid options', () => {
    expect(reasons({ a: 'x'.repeat(40) }, { limits: { maxDefinitionBytes: 32 } })).toEqual([{ code: 'limit_exceeded', reason: 'too_large', path: '' }]);
    expect(reasons({ a: 'x' }, { limits: { maxStringLength: 0 } })).toEqual([{ code: 'invalid_input', reason: 'invalid_options', path: undefined }]);
    expect(reasons({ a: 'x' }, null as never)).toEqual([{ code: 'invalid_input', reason: 'invalid_options', path: undefined }]);
  });

  it('returns the issues from computeContentDigest instead of a digest', async () => {
    expect(await computeContentDigest({ a: Number.POSITIVE_INFINITY })).toEqual({
      ok: false,
      issues: [{ code: 'invalid_definition', reason: 'not_finite', path: '/a' }],
    });
  });

  it('rejects only when there is no WebCrypto; canonicalJson still works', async () => {
    vi.stubGlobal('crypto', undefined);
    await expect(computeContentDigest({ a: 1 })).rejects.toThrow(/WebCrypto/);
    expect(canonicalJson({ a: 1 })).toEqual({ ok: true, json: '{"a":1}' });
  });

  it('never throws from canonicalJson: data that throws when read becomes unexpected_error', () => {
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error('boom'); } });
    expect(canonicalJson(throwing)).toEqual({ ok: false, issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }] });
  });
});

describe('canonical JSON details', () => {
  it('leaves its argument unchanged', () => {
    const value = JSON.parse(vectors[1]!.value);
    const before = JSON.stringify(value);
    canonicalJson(value);
    expect(JSON.stringify(value)).toBe(before);
  });

  it('encodes UTF-8 exactly as Node does, across one- to four-byte characters', () => {
    const text = 'a\u007f\u0080é߿ࠀ€￿𐀀😀􏿿';
    expect(Buffer.from(utf8(text)).equals(Buffer.from(text, 'utf8'))).toBe(true);
  });
});
