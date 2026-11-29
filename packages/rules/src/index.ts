/**
 * @draflow/rules — pure, typed rule evaluation.
 *
 * Reads only the definition, input and options it is given: no IO, no clock, no
 * randomness, no DOM or Node APIs. See docs/rules-r1a-plan.md.
 */

/** The `schema` value every rule definition carries. */
export const RULE_SCHEMA = 'draflow.rule';

/** The only evaluation semantics this build implements. */
export const SEMANTICS_STRICT_1 = 'strict/1';

/**
 * Evaluator build information, for hosts to record as audit metadata.
 * Not part of a decision's identity: the same definition, semantics and input
 * must decide the same way across builds that implement the same semantics.
 */
export const RULES_BUILD = '0.1.0';
