/**
 * @draflow/rules — pure, typed rule evaluation.
 *
 * Reads only the definition, input and options it is given: no IO, no clock, no
 * randomness, no DOM or Node APIs. See docs/rules-r1a-plan.md.
 */

export { RULE_SCHEMA, SEMANTICS_STRICT_1, validateRuleDefinition } from './definition.js';
export type { ValidationOptions, ValidationResult } from './definition.js';
export { evaluateRule } from './evaluate.js';
export type {
  ConditionOutcome,
  DecisionEvidence,
  DecisionTrace,
  EvaluationOptions,
  RuleResult,
  TraceEntry,
  TraceMode,
} from './evaluate.js';
export type { DecisionIssue, IssueCode, IssueReason } from './issues.js';
export { DEFAULT_RULE_LIMITS } from './limits.js';
export type { RuleLimits } from './limits.js';
export type * from './types.js';

/**
 * Evaluator build information, for hosts to record as audit metadata.
 * Not part of a decision's identity: the same definition, semantics and input
 * must decide the same way across builds that implement the same semantics.
 */
export const RULES_BUILD = '0.1.0';
