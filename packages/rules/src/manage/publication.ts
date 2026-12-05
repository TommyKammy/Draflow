import type { ResolvedRuleDefinition } from '../types.js';
import type { DecisionIssue } from '../issues.js';
import { validateRuleDefinition } from '../definition.js';
import { TABLE_SCHEMA, validateDecisionTable } from '../table/definition.js';
import type { ResolvedDecisionTable } from '../table/types.js';
import { canonicalJson } from './canonical.js';
import { digestOf } from './digest.js';
import { type DefinitionChange, diffDefinitions } from './diff.js';
import { equal, own } from './json.js';
import { runSavedTests, type SavedTestOptions, type SavedTestReport, type SavedTests } from './tests.js';

/**
 * Why a candidate may not be published:
 * - `invalid_definition`: it does not validate as a rule or decision table (see `issues`);
 * - `id_mismatch`: its ID is not the previous revision's;
 * - `already_published`: it is the previous revision, unchanged: nothing to publish;
 * - `revision_conflict`: it reuses the previous revision with other content;
 * - `revision_not_newer`: its revision is below the previous one;
 * - `invalid_tests`: the saved tests do not validate or target another definition (see `issues`);
 * - `tests_failed`: a saved test case did not pass (see `tests`).
 */
export type PublicationReason =
  | 'invalid_definition' | 'id_mismatch' | 'already_published' | 'revision_conflict' | 'revision_not_newer'
  | 'invalid_tests' | 'tests_failed';

export interface PublicationRequest {
  /** The definition document to publish: a `draflow.rule` or `draflow.decisionTable`, without a wrapper. */
  candidate: unknown;
  /** The latest published revision of the same definition, as the host stores it. Absent for a first revision. */
  previous?: ResolvedRuleDefinition | ResolvedDecisionTable;
  /** The definition's saved tests, run against the candidate. */
  tests?: SavedTests;
}

export interface PublicationCheck {
  publishable: boolean;
  /** Empty exactly when publishable, in the order of `PublicationReason`. */
  reasons: PublicationReason[];
  /** The candidate's digest by the published rule, when it could be computed. */
  contentDigest?: string;
  /** Issues behind `invalid_definition` and `invalid_tests`. */
  issues: DecisionIssue[];
  /** From `previous` to the candidate, when there is a previous revision. */
  changes?: DefinitionChange[];
  /** The saved tests' results, when they ran. */
  tests?: SavedTestReport;
}

/**
 * Everything a host checks before it publishes a new revision (ADR 0005 section 5): that it
 * validates, its digest, that it follows the previous revision (same ID, a higher revision,
 * and never other content under a revision already used), the diff from that revision, and
 * the saved tests. Stores nothing: publishing, and keeping revisions immutable, are the
 * host's. Same content under the previous revision is compared by content, not by digest,
 * since revisions published before the rule keep their stored digests (ADR 0005 section 4).
 * `previous` and `tests` are read after the digest, the candidate is checked as it was
 * when the call began. Rejects only when there is no WebCrypto.
 */
export async function checkPublication(request: PublicationRequest, options: SavedTestOptions = {}): Promise<PublicationCheck> {
  const reasons = new Set<PublicationReason>();
  const ruleLimits = typeof options === 'object' && options !== null && options.limits !== undefined ? { limits: options.limits } : {};
  const issues: DecisionIssue[] = [];
  const check: PublicationCheck = { publishable: false, reasons: [], issues };
  const given = own(request, 'candidate');
  const canonical = canonicalJson(given, ruleLimits);
  if (!canonical.ok) {
    issues.push(...canonical.issues);
    reasons.add('invalid_definition');
    return finish(check, reasons);
  }
  // Everything after the await checks a private copy taken with the digest's text, so a
  // caller editing the candidate meanwhile cannot make the digest describe other content.
  // The copy is the checked plain data written back, in its own key order for issue paths.
  const candidate: unknown = JSON.parse(JSON.stringify(given));
  check.contentDigest = await digestOf(canonical.json);
  const resolved = { definition: candidate, contentDigest: check.contentDigest, dependencies: [] } as unknown as ResolvedRuleDefinition & ResolvedDecisionTable;
  const valid = own(candidate, 'schema') === TABLE_SCHEMA ? validateDecisionTable(resolved, options) : validateRuleDefinition(resolved, options);
  if (!valid.ok) {
    issues.push(...valid.issues);
    reasons.add('invalid_definition');
  }

  const previous = own(request, 'previous');
  if (previous !== undefined) {
    const before = own(previous, 'definition');
    if (own(before, 'id') !== own(candidate, 'id')) reasons.add('id_mismatch');
    const was = own(before, 'revision');
    const now = own(candidate, 'revision');
    if (typeof was === 'number' && typeof now === 'number') {
      if (now === was) reasons.add(sameContent(before, candidate) ? 'already_published' : 'revision_conflict');
      else if (now < was) reasons.add('revision_not_newer');
    }
    const diff = diffDefinitions(before, candidate, ruleLimits);
    if (diff.ok) check.changes = diff.changes;
  }

  const tests = own(request, 'tests');
  if (tests !== undefined && valid.ok) {
    const ran = runSavedTests(resolved, tests as unknown as SavedTests, options);
    if (!ran.ok) {
      issues.push(...ran.issues);
      reasons.add('invalid_tests');
    } else {
      check.tests = ran.report;
      if (!ran.report.passed) reasons.add('tests_failed');
    }
  }
  return finish(check, reasons);
}

/** Same content: equal canonical JSON, whatever digest either side was stored with. */
function sameContent(a: unknown, b: unknown): boolean {
  const left = canonicalJson(a);
  const right = canonicalJson(b);
  return left.ok && right.ok ? left.json === right.json : equal(a as never, b as never);
}

const ORDER: readonly PublicationReason[] = [
  'invalid_definition', 'id_mismatch', 'already_published', 'revision_conflict', 'revision_not_newer', 'invalid_tests', 'tests_failed',
];

function finish(check: PublicationCheck, reasons: Set<PublicationReason>): PublicationCheck {
  check.reasons = ORDER.filter((reason) => reasons.has(reason));
  check.publishable = check.reasons.length === 0;
  return check;
}
