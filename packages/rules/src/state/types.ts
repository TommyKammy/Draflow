import type { DecisionEvidence, DecisionTrace } from '../evaluate.js';
import type { DecisionIssue } from '../issues.js';
import type { JsonObject, ResolvedRuleDefinition } from '../types.js';

/** A guard: the Rule a transition requires to match, pinned to one revision. */
export interface GuardRef {
  id: string;
  revision: number;
}

export interface StateDeclaration {
  /** Stable state ID, such as `Requested`. */
  id: string;
  /** No transition leaves a terminal state. A state a record can resume from must not be terminal. */
  terminal?: boolean;
  title?: string;
}

/**
 * One transition. At most one transition may leave a state on an event: when its
 * guard does not match, the event is not allowed, and no other transition is tried.
 */
export interface TransitionDeclaration {
  from: string;
  event: string;
  to: string;
  guard?: GuardRef;
}

/** A `draflow.state` document as stored by the host: a flat finite state machine. */
export interface StateDefinition {
  schema: 'draflow.state';
  schemaVersion: 1;
  id: string;
  revision: number;
  semanticsVersion: 'flat/1';
  title?: string;
  description?: string;
  /** Host data carried with the definition. Never interpreted here. */
  metadata?: JsonObject;
  initial: string;
  states: StateDeclaration[];
  transitions: TransitionDeclaration[];
}

/** A state definition the host has fetched at a fixed revision, with its guard rules. */
export interface ResolvedStateDefinition {
  definition: StateDefinition;
  /** Computed by the host at publication. Copied into evidence, never computed or checked here. */
  contentDigest: string;
  /**
   * Every Rule a transition's guard references, each once, at the referenced revision.
   * The host resolves them; nothing is fetched here.
   */
  guards: readonly ResolvedRuleDefinition[];
}

/**
 * Limits the host sets through options. A definition can never change them. Guard rules
 * and the snapshot's facts are checked against the Rule limits.
 */
export interface StateLimits {
  maxStates: number;
  maxTransitions: number;
  /** UTF-8 bytes of the state definition as compact JSON. */
  maxDefinitionBytes: number;
}

/**
 * The host's view of one record, read from its current data. `recordVersion` comes back as
 * `expectedRecordVersion` for the host's compare-and-set; the record's other rows that a
 * guard relied on are the host's to protect (extension proposal 8.2).
 */
export interface DomainSnapshot {
  state: string;
  recordVersion: number;
  /**
   * Flat facts for guards. Each guard reads the fields its input schema declares and
   * nothing else, so one snapshot serves guards with different schemas.
   */
  facts?: JsonObject;
}

export interface StateEvent {
  type: string;
}

/** A state machine check that is not an error but may be a mistake. */
export interface StateWarning {
  /** Static reachability ignores guards: a reachable state's guards may never match. */
  reason: 'unreachable_state';
  /** JSON Pointer of the state in the definition. */
  path: string;
}

export type StateValidationResult =
  | { ok: true; warnings: StateWarning[] }
  | { ok: false; issues: DecisionIssue[] };

/** What a decision was made with. Diagnostic and audit data, not authority to update. */
export interface TransitionEvidence {
  definition: { id: string; revision: number; contentDigest: string };
  semanticsVersion: 'flat/1';
  event: string;
  /** JSON Pointer of the transition in the definition. Absent when none leaves the state on the event. */
  transition?: string;
  /** The guard's evaluation, when the transition has one. */
  guard?: { evidence: DecisionEvidence; trace?: DecisionTrace };
}

/**
 * `planned` is a proposed update, not permission or a write: the host still checks
 * authority, the guard, the record version and related rows when it commits.
 * `notAllowed` changes nothing. `invalid` is never a kind of `notAllowed`.
 */
export type TransitionDecision =
  | { status: 'planned'; from: string; to: string; event: string; expectedRecordVersion: number; evidence: TransitionEvidence }
  | { status: 'notAllowed'; reason: 'noTransition' | 'guardNotMatched'; from: string; event: string; evidence: TransitionEvidence }
  | { status: 'invalid'; issues: DecisionIssue[] };
