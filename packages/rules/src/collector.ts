import { type DecisionIssue, type IssueCode, type IssueReason, type Path, pointer } from './issues.js';
import { MAX_ISSUES } from './limits.js';

/** Collects issues in the order they are found, up to MAX_ISSUES. */
export class Collector {
  readonly issues: DecisionIssue[] = [];

  add(code: IssueCode, reason: IssueReason, path?: Path | string, field?: string): void {
    if (this.issues.length > MAX_ISSUES) return;
    if (this.issues.length === MAX_ISSUES) {
      this.issues.push({ code: 'limit_exceeded', reason: 'too_many_issues' });
      return;
    }
    const issue: DecisionIssue = { code, reason };
    if (path !== undefined) issue.path = typeof path === 'string' ? path : pointer(path);
    if (field !== undefined) issue.field = field;
    this.issues.push(issue);
  }

  /** Definition issues are the common case. */
  definition(reason: IssueReason, path?: Path, field?: string): void {
    this.add('invalid_definition', reason, path, field);
  }

  get count(): number {
    return this.issues.length;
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
