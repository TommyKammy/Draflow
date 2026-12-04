/**
 * @draflow/rules/state — pure planning for flat state machines with Rule guards (S1a).
 *
 * Plans a transition and checks definitions; never writes. The host builds the snapshot
 * from its current data and commits the update, its evidence and its outbox together,
 * checking authority, the guard and the record version again (extension proposal 8.2).
 * Reads only its arguments: no IO, no clock, no randomness. See docs/i1a-plan.md.
 */

export { DEFAULT_STATE_LIMITS, SEMANTICS_FLAT_1, STATE_SCHEMA, validateStateDefinition } from './definition.js';
export type { StateValidationOptions } from './definition.js';
export { planTransition } from './plan.js';
export type { PlanOptions } from './plan.js';
export type * from './types.js';
