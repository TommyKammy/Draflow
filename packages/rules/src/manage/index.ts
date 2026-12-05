/**
 * @draflow/rules/manage — what a host needs to publish definitions (R2, ADR 0005).
 *
 * R2-03: the content digest rule. `canonicalJson` is pure and synchronous;
 * `computeContentDigest` hashes it with WebCrypto, the only host global this package reads.
 * The evaluators never compute or check digests. See docs/rules-r2-plan.md.
 */

export { canonicalJson } from './canonical.js';
export type { CanonicalOptions, CanonicalResult } from './canonical.js';
export { computeContentDigest } from './digest.js';
export type { DigestResult } from './digest.js';
