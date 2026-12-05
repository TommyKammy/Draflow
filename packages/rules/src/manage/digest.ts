import { type CanonicalOptions, canonicalJson } from './canonical.js';
import type { DecisionIssue } from '../issues.js';
import { subtleCrypto } from './webcrypto.js';

export type DigestResult = { ok: true; contentDigest: string } | { ok: false; issues: DecisionIssue[] };

/**
 * A definition's content digest (ADR 0005 section 3):
 * `"sha256:" + lowercase hex(SHA-256(UTF-8(canonicalJson(definition))))`. Pass the
 * definition document only, not its resolved wrapper: `dependencies` are pinned by
 * reference, not digested. A definition that cannot be canonicalised yields its issues.
 * Rejects only when the environment has no WebCrypto (in a browser, a page that is not a
 * secure context); `canonicalJson` works anywhere.
 * A digest identifies content; it is never evidence of authority.
 */
export async function computeContentDigest(definition: unknown, options: CanonicalOptions = {}): Promise<DigestResult> {
  const canonical = canonicalJson(definition, options);
  if (!canonical.ok) return canonical;
  return { ok: true, contentDigest: await digestOf(canonical.json) };
}

/** The digest of canonical JSON text already written. Rejects when there is no WebCrypto. */
export async function digestOf(json: string): Promise<string> {
  const subtle = subtleCrypto();
  if (!subtle) throw new Error('computeContentDigest needs WebCrypto (crypto.subtle); use canonicalJson with your own SHA-256');
  const hash = new Uint8Array(await subtle.digest('SHA-256', utf8(json)));
  let hex = '';
  for (const byte of hash) hex += byte.toString(16).padStart(2, '0');
  return 'sha256:' + hex;
}

/** UTF-8 bytes of well-formed text (canonicalJson admits no lone surrogate). TextEncoder is not in ES2022. */
export function utf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (point < 0x80) bytes.push(point);
    else if (point < 0x800) bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f));
    else if (point < 0x10000) bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    else bytes.push(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 0x3f), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
  }
  return Uint8Array.from(bytes);
}
