/**
 * @draflow/rule-node — the optional Rule Evaluate node (R1b; decision tables in R2).
 *
 * Hosts opt in by registering the node; it is not part of `standardNodes`. The node
 * resolves a pinned rule or decision table through the host and evaluates it with
 * @draflow/rules and @draflow/rules/table. It uses @draflow/core for types only. See
 * docs/rules-r1b-plan.md and docs/adr/0005-decision-tables-publication.md section 10.
 */

export { createRuleEvaluateNode, createRecordedRuleNode, RULE_EVALUATE_NODE_TYPE, RuleEvaluateError } from './node.js';
export type {
  RuleEvaluateErrorCode,
  RuleEvaluateNodeOptions,
  RuleEvaluateResult,
  ResolvedDefinition,
  RuleReference,
  RuleResolver,
} from './node.js';
