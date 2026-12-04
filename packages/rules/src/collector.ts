import { type DecisionIssue, type IssueCode, type IssueReason, type Path, pointer } from './issues.js';
import { MAX_ISSUES } from './limits.js';

/** Collects issues in the order they are found, keeping the first MAX_ISSUES. */
export class Collector {
  readonly issues: DecisionIssue[] = [];
  #found = 0;

  /** Records an issue; returns it unless the cap left it out. */
  add(code: IssueCode, reason: IssueReason, path?: Path | string, field?: string): DecisionIssue | undefined {
    this.#found++;
    if (this.issues.length > MAX_ISSUES) return undefined;
    if (this.issues.length === MAX_ISSUES) {
      this.issues.push({ code: 'limit_exceeded', reason: 'too_many_issues' });
      return undefined;
    }
    const issue: DecisionIssue = { code, reason };
    if (path !== undefined) issue.path = typeof path === 'string' ? path : pointer(path);
    if (field !== undefined) issue.field = field;
    this.issues.push(issue);
    return issue;
  }

  /** Adds issues another check collected, marking them as found in guard rule `guard`. */
  adopt(issues: readonly DecisionIssue[], guard: number): void {
    for (const issue of issues) {
      // The other check's own cap marker; this collector adds its own when it fills up.
      if (issue.reason === 'too_many_issues') continue;
      const added = this.add(issue.code, issue.reason, issue.path, issue.field);
      if (added) added.guard = guard;
    }
  }

  /** Definition issues are the common case. */
  definition(reason: IssueReason, path?: Path, field?: string): DecisionIssue | undefined {
    return this.add('invalid_definition', reason, path, field);
  }

  /**
   * Issues found so far, including those past the cap. Callers compare counts to
   * tell whether a part was valid, so this must keep growing after the cap.
   */
  get count(): number {
    return this.#found;
  }
}

/** Reports keys outside `allowed`, and members of `required` that are absent. */
export function checkKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  path: Path,
  issues: Collector,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) issues.definition('unknown_property', [...path, key]);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) issues.definition('missing_property', [...path, key]);
  }
}

/** Definition, schema and output IDs: dotted, dashed names such as `due-change.approval-facts`. */
export const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Field and output property IDs: identifier-like, so they read the same in every host language. */
export const FIELD_ID = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
