import { RULE_SCHEMA, validateRuleDefinition, type DecisionIssue, type RuleLimits } from '@draflow/rules';
import { TABLE_SCHEMA, validateDecisionTable, type TableLimits } from '@draflow/rules/table';
import { clonePlain } from './pointer.js';

/** The kind of document a draft holds, by its `schema`. */
export type DraftKind = 'rule' | 'decisionTable' | 'unknown';

/**
 * - `valid`: the document passes the headless check and can be edited.
 * - `invalid`: every issue is one this version understands (a type mismatch, an empty group,
 *   an unknown field, a limit). The issues are shown where they are and can be fixed.
 * - `readOnly`: the document has content this version cannot read: an unsupported version
 *   or semantics, an unknown operator, property or hit policy, or a malformed document.
 *   It is shown as it is and never edited (ADR 0006 section 4).
 */
export type DraftStatus = 'valid' | 'invalid' | 'readOnly';

/** Limits the host checks definitions with, as `@draflow/rules` takes them. */
export interface DraftOptions {
  limits?: Partial<RuleLimits>;
  /** Decision tables only. */
  tableLimits?: Partial<TableLimits>;
}

/**
 * A definition opened in the designer. Immutable: edits return a new draft.
 *
 * `document` is what the host saves. Until an edit is applied it equals what was opened:
 * a copy for documents that can be edited, the very value for read-only ones. Edits copy
 * only the parts they change; the rest of the document, `metadata` included, stays as it
 * was opened, in the same key order.
 */
export interface Draft {
  readonly kind: DraftKind;
  readonly status: DraftStatus;
  readonly document: unknown;
  /** The value the host opened, never changed. */
  readonly original: unknown;
  /** Whether any edit has been applied. */
  readonly changed: boolean;
  /** The headless check's issues under the host's limits, with paths into `document`. */
  readonly issues: readonly DecisionIssue[];
  readonly options: DraftOptions;
}

/**
 * Issues that mean the document has content this version cannot read, wherever they are.
 * Anything else outside the parts the designer edits makes a document read-only too.
 */
const UNREADABLE = new Set<string>([
  'not_a_rule',
  'not_a_decision_table',
  'not_plain_data',
  'dangerous_key',
  'circular_reference',
  'shared_reference',
  'not_finite',
  'unknown_property',
  'unknown_operator',
  'unknown_hit_policy',
  'unknown_field_type',
  'invalid_condition',
  'invalid_options',
  'unexpected_error',
  'too_many_issues',
]);

/** The parts of a document the designer edits (ADR 0006 section 3); issues there can be fixed. */
const EDITABLE: Record<Exclude<DraftKind, 'unknown'>, RegExp[]> = {
  rule: [/^\/when(?:\/|$)/, /^\/then(?:\/|$)/, /^\/(?:title|description)$/],
  decisionTable: [
    /^\/rows\/(?:0|[1-9][0-9]*)\/(?:when|then)(?:\/|$)/,
    /^\/rows\/(?:0|[1-9][0-9]*)\/id$/,
    /^\/default\/then(?:\/|$)/,
    /^\/(?:title|description)$/,
  ],
};

/** Reasons the designer fixes by adding or removing a rule's output, though they point at the schema. */
const OUTPUT_PRESENCE = new Set<string>(['output_schema_without_then', 'then_without_output_schema']);

/**
 * The one issue on a table's `rows` itself that an edit fixes: an empty array, by inserting
 * a row. Missing or non-array rows cannot be reached by the row edits, so they are read-only.
 */
const ROWS_FIXABLE = 'no_rows';

/**
 * Condition depth up to which a document can be read: 16 times the default limit. Deeper
 * documents, conditions or other nesting alike, open read-only. The bound keeps the checks
 * and copies of a draft finite (`@draflow/rules` walks nesting up to `2 * maxDepth + 8`
 * levels), so an unbounded document cannot exhaust the stack or memory.
 */
export const READABLE_DEPTH = 256;
/** JSON nesting allowed at `READABLE_DEPTH`, as `@draflow/rules` derives it. */
export const READABLE_NESTING = 2 * READABLE_DEPTH + 8;

/**
 * Limits high enough that only the document's shape is checked. Whether a document can be
 * read must not depend on the host's limits: a definition over a lowered limit is still
 * shown and can be cut down (D-R1c-4). Only nesting stays bounded (`READABLE_DEPTH`).
 */
const MAX = Number.MAX_SAFE_INTEGER;
const OPEN: DraftOptions = {
  limits: {
    maxDepth: READABLE_DEPTH,
    maxConditions: MAX,
    maxInValues: MAX,
    maxStringLength: MAX,
    maxInputFields: MAX,
    maxDefinitionBytes: MAX,
    maxOutputBytes: MAX,
  },
  tableLimits: { maxRows: MAX },
};

/**
 * The kind of `document`, by its own `schema` data property. The descriptor is read rather
 * than the property, so an accessor is never run: a document whose `schema` is a getter is
 * not plain data, and the check then opens it read-only.
 */
export function kindOf(document: unknown): DraftKind {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) return 'unknown';
  const descriptor = Object.getOwnPropertyDescriptor(document, 'schema');
  const schema = descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
  return schema === RULE_SCHEMA ? 'rule' : schema === TABLE_SCHEMA ? 'decisionTable' : 'unknown';
}

/** The headless check of `document` as `kind`, with the issues it found. */
export function check(kind: DraftKind, document: unknown, options: DraftOptions): DecisionIssue[] {
  // The check takes a resolved definition; the digest is the host's and is not part of a draft.
  const resolved = { definition: document, contentDigest: 'draft', dependencies: [] };
  const result =
    kind === 'decisionTable'
      ? validateDecisionTable(resolved as never, options)
      : validateRuleDefinition(resolved as never, options.limits === undefined ? {} : { limits: options.limits });
  return result.ok ? [] : result.issues;
}

/**
 * Whether an issue the shape check found means the document cannot be read. Under the open
 * limits only nesting can exceed a limit, and the check stops walking there, so any limit
 * issue means the document was not fully read.
 */
function unreadable(kind: DraftKind, issue: DecisionIssue): boolean {
  if (kind === 'unknown' || issue.code === 'unsupported_version' || issue.code === 'limit_exceeded' || UNREADABLE.has(issue.reason)) return true;
  if (kind === 'rule' && OUTPUT_PRESENCE.has(issue.reason)) return false;
  if (kind === 'decisionTable' && issue.path === '/rows') return issue.reason !== ROWS_FIXABLE;
  return issue.path === undefined || !EDITABLE[kind].some((pattern) => pattern.test(issue.path!));
}

/** Whether the designer can read `document` as `kind`. */
export function readable(kind: DraftKind, document: unknown): boolean {
  return !check(kind, document, OPEN).some((issue) => unreadable(kind, issue));
}

/**
 * Opens a definition the host loaded. A `draflow.rule` or `draflow.decisionTable` the
 * designer can read is copied; anything else is kept as it is and opened read-only.
 */
export function openDraft(document: unknown, options: DraftOptions = {}): Draft {
  const kind = kindOf(document);
  const options_ = { ...options };
  if (!readable(kind, document)) {
    return { kind, status: 'readOnly', document, original: document, changed: false, issues: check(kind, document, options_), options: options_ };
  }
  const copy = clonePlain(document);
  const issues = check(kind, copy, options_);
  return { kind, status: issues.length === 0 ? 'valid' : 'invalid', document: copy, original: document, changed: false, issues, options: options_ };
}

/** The draft of an edited document, or `undefined` when the edit made it unreadable. */
export function redraft(draft: Draft, document: unknown): Draft | undefined {
  if (!readable(draft.kind, document)) return undefined;
  const issues = check(draft.kind, document, draft.options);
  return { ...draft, status: issues.length === 0 ? 'valid' : 'invalid', document, changed: true, issues };
}
