/**
 * The one place @draflow/rules reads a host global: WebCrypto's SHA-256, for content
 * digests (ADR 0005 section 9). The boundary test allows exactly this access, in this file
 * only. Typed here, so the package needs no DOM library.
 */
export interface SubtleDigest {
  digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer>;
}

/**
 * `crypto.subtle` when the environment has it, else `undefined`. Node 20 and later have it;
 * browsers have it only in secure contexts (HTTPS or localhost).
 */
export function subtleCrypto(): SubtleDigest | undefined {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleDigest } }).crypto?.subtle;
  return subtle && typeof subtle.digest === 'function' ? subtle : undefined;
}
