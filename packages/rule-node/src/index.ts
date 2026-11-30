/**
 * @draflow/rule-node — the optional Rule Evaluate node (R1b).
 *
 * Hosts opt in by registering the node; it is not part of `standardNodes`. The node
 * resolves a pinned rule definition through the host and evaluates it with
 * @draflow/rules. It uses @draflow/core for types only. See docs/rules-r1b-plan.md.
 */

/** Node type of the Rule Evaluate node in workflow JSON. */
export const RULE_EVALUATE_NODE_TYPE = 'draflow.ruleEvaluate';
