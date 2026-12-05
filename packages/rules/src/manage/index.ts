/**
 * @draflow/rules/manage — what a host needs to publish definitions (R2, ADR 0005).
 *
 * R2-03: the content digest rule. R2-04: diffs between revisions. R2-05: saved tests and the
 * check before publishing. `canonicalJson` is pure and synchronous;
 * `computeContentDigest` hashes it with WebCrypto, the only host global this package reads.
 * The evaluators never compute or check digests. See docs/rules-r2-plan.md.
 */

export { canonicalJson } from './canonical.js';
export type { CanonicalOptions, CanonicalResult } from './canonical.js';
export { computeContentDigest } from './digest.js';
export type { DigestResult } from './digest.js';
export { diffDefinitions } from './diff.js';
export type { ChangeKind, ChangePart, DefinitionChange, DiffOptions, DiffResult } from './diff.js';
export { DEFAULT_TEST_LIMITS, RULE_TESTS_SCHEMA, runSavedTests } from './tests.js';
export type {
  SavedTestCase,
  SavedTestCaseResult,
  SavedTestExpectation,
  SavedTestLimits,
  SavedTestMismatch,
  SavedTestOptions,
  SavedTestReport,
  SavedTestResult,
  SavedTests,
} from './tests.js';
export { checkPublication } from './publication.js';
export type { PublicationCheck, PublicationReason, PublicationRequest } from './publication.js';
