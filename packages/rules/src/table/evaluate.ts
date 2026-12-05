import { Collector } from '../collector.js';
import { type DecisionEvidence, type EvaluationOptions, Evaluator, evidenceOf, type ConditionOutcome, type TraceEntry } from '../evaluate.js';
import { readInput } from '../input.js';
import type { DecisionIssue, IssueReason } from '../issues.js';
import { copyJson } from '../output.js';
import type { JsonObject, JsonValue } from '../types.js';
import { checkTable, resolveTableOptions } from './definition.js';
import type { ResolvedDecisionTable, TableLimits } from './types.js';

export interface TableEvaluationOptions extends EvaluationOptions {
  tableLimits?: Partial<TableLimits>;
}

/** What a match came from: a row, by its ID and position, or the table's default. */
export type TableHit = { kind: 'row'; id: string; index: number } | { kind: 'default' };

/** One row's evaluation. `skipped`: a FIRST table stopped before the row, or an earlier row was invalid. */
export interface RowTrace {
  row: string;
  result: ConditionOutcome;
  /** The row's conditions in document order, with paths into the table (`/rows/0/when/...`). */
  conditions: TraceEntry[];
}

export interface TableTrace {
  /** Every row, in definition order. */
  rows: RowTrace[];
}

/**
 * The outcome of one table evaluation. A default is a match (`hit.kind: 'default'`); only
 * a table without a default can be `notMatched`. A UNIQUE table that matches more than
 * one row is `invalid` with a `conflict` issue, never a match. `output` is a copy of the
 * hit's `then`.
 */
export type TableResult =
  | { status: 'matched'; value: true; hit: TableHit; output: JsonValue; evidence: DecisionEvidence; trace?: TableTrace }
  | { status: 'notMatched'; value: false; output?: never; evidence: DecisionEvidence; trace?: TableTrace }
  | { status: 'invalid'; issues: DecisionIssue[]; output?: never; evidence?: DecisionEvidence; trace?: TableTrace };

/**
 * Evaluates a decision table purely: checks the whole table, then the whole input, then
 * the rows in definition order. FIRST stops at the first matching row; UNIQUE evaluates
 * every row to find conflicts. Either stops at the first invalid row. Reads only its
 * arguments, never changes them, and never throws: anything unexpected becomes `invalid`.
 */
export function evaluateDecisionTable(resolved: ResolvedDecisionTable, input: JsonObject, options: TableEvaluationOptions = {}): TableResult {
  const issues = new Collector();
  let stage: 'options' | 'definition' | 'input' = 'options';
  try {
    const limits = resolveTableOptions(options);
    const mode = limits ? (options.trace ?? 'conditions') : undefined;
    if (!limits || (mode !== 'none' && mode !== 'conditions' && mode !== 'conditionsWithValues')) {
      issues.add('invalid_input', 'invalid_options');
      return { status: 'invalid', issues: issues.issues };
    }
    stage = 'definition';
    const checked = checkTable(resolved, limits.rule, limits.table, issues);
    if (!checked) return { status: 'invalid', issues: issues.issues };
    const evidence = evidenceOf(checked);
    stage = 'input';
    const { definition } = checked;
    const values = readInput(input, definition.inputSchema.fields, limits.rule, issues);
    if (!values) return { status: 'invalid', issues: issues.issues, evidence };

    const rows: RowTrace[] | undefined = mode === 'none' ? undefined : [];
    const matched: number[] = [];
    let invalid = false;
    definition.rows.forEach((row, index) => {
      const evaluator = new Evaluator(values, mode, limits.rule.maxTraceStringLength, issues);
      const path = `/rows/${index}/when`;
      let result: ConditionOutcome = 'skipped';
      if (invalid || (definition.hitPolicy === 'first' && matched.length > 0)) evaluator.skip(row.when, path);
      else {
        result = evaluator.condition(row.when, path);
        if (result === 'invalid') invalid = true;
        else if (result === 'true') matched.push(index);
      }
      rows?.push({ row: row.id, result, conditions: evaluator.trace! });
    });
    const trace = rows ? { trace: { rows } } : {};
    if (invalid) return { status: 'invalid', issues: issues.issues, evidence, ...trace };
    if (matched.length > 1) {
      const reason: IssueReason = 'multiple_rows_matched';
      const issue = issues.add('conflict', reason, ['rows'])!;
      issue.rows = matched.map((index) => definition.rows[index]!.id);
      return { status: 'invalid', issues: issues.issues, evidence, ...trace };
    }
    const index = matched[0];
    if (index !== undefined) {
      const row = definition.rows[index]!;
      return { status: 'matched', value: true, hit: { kind: 'row', id: row.id, index }, output: copyJson(row.then), evidence, ...trace };
    }
    if (definition.default) {
      return { status: 'matched', value: true, hit: { kind: 'default' }, output: copyJson(definition.default.then), evidence, ...trace };
    }
    return { status: 'notMatched', value: false, evidence, ...trace };
  } catch {
    // As for rules: reachable only through data that is not plain or limits that exhaust the stack.
    return { status: 'invalid', issues: [{ code: stage === 'definition' ? 'invalid_definition' : 'invalid_input', reason: 'unexpected_error' }] };
  }
}
