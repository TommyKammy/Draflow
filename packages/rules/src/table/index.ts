/**
 * @draflow/rules/table — decision tables with FIRST and UNIQUE hit policies (R2, ADR 0005).
 *
 * Rows are `strict/1` conditions with constant outputs, checked against the same input
 * and output schemas and limits as rules. Reads only its arguments: no IO, no clock, no
 * randomness. See docs/rules-r2-plan.md.
 */

export { DEFAULT_TABLE_LIMITS, TABLE_SCHEMA, validateDecisionTable } from './definition.js';
export type { TableValidationOptions } from './definition.js';
export { evaluateDecisionTable } from './evaluate.js';
export type { RowTrace, TableEvaluationOptions, TableHit, TableResult, TableTrace } from './evaluate.js';
export type * from './types.js';
