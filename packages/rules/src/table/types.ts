import type { DecisionIssue } from '../issues.js';
import type { Condition, DefinitionRef, InputSchema, JsonObject, JsonValue, OutputSchema } from '../types.js';

/**
 * `first`: rows are tried in definition order and the first match decides.
 * `unique`: every row is tried, and more than one match is a conflict (an error).
 */
export type HitPolicy = 'first' | 'unique';

/** One row: a `strict/1` condition and the constant output of a match. */
export interface DecisionRow {
  /** Stable within the table. Traces, diffs and saved tests name the row by it. */
  id: string;
  when: Condition;
  then: JsonValue;
}

/** A `draflow.decisionTable` document as stored by the host (ADR 0005). */
export interface DecisionTableDefinition {
  schema: 'draflow.decisionTable';
  schemaVersion: 1;
  id: string;
  revision: number;
  semanticsVersion: 'strict/1';
  title?: string;
  description?: string;
  /** Host data carried with the definition. Never interpreted by the evaluator. */
  metadata?: JsonObject;
  hitPolicy: HitPolicy;
  inputSchema: InputSchema;
  /** Every row's `then`, and `default.then`, must conform to it. */
  outputSchema: OutputSchema;
  /** At least one row, in the order `first` tries them. */
  rows: DecisionRow[];
  /** The output when no row matches. Absent means no default: no match is `notMatched`. */
  default?: { then: JsonValue };
}

/** A decision table the host has fetched at a fixed revision. */
export interface ResolvedDecisionTable {
  definition: DecisionTableDefinition;
  /** Computed by the host at publication. Copied into evidence, never computed or checked here. */
  contentDigest: string;
  /** Decision tables reference no other definitions, so this must be empty. */
  dependencies: readonly DefinitionRef[];
}

/** Limits on decision tables, beside the rule limits that apply to their conditions and outputs. */
export interface TableLimits {
  /** Rows in one table. Conditions are counted across all rows against `maxConditions`. */
  maxRows: number;
}

export type TableValidationResult = { ok: true } | { ok: false; issues: DecisionIssue[] };
