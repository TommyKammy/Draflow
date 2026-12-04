import { checkKeys, Collector } from '../collector.js';
import { evaluateRule, type TraceMode } from '../evaluate.js';
import type { RuleLimits } from '../limits.js';
import { checkPlainData, isPlainObject } from '../plain.js';
import type { JsonObject, JsonValue } from '../types.js';
import { type CheckedState, checkState, guardKey, resolveOptions, type StateValidationOptions } from './definition.js';
import type { DomainSnapshot, ResolvedStateDefinition, StateEvent, TransitionDecision, TransitionEvidence } from './types.js';

export interface PlanOptions extends StateValidationOptions {
  /** Trace of the guard rule's evaluation; `conditions` by default, as for `evaluateRule`. */
  trace?: TraceMode;
}

/**
 * Plans one transition purely: checks the whole definition and its guards, then the
 * snapshot and event, then finds the one transition leaving the snapshot's state on the
 * event and evaluates its guard against the snapshot's facts. Only a `matched` guard allows
 * the transition: `notMatched` is not allowed, `invalid` is an error, and a guard's output
 * never matters. Reads only its arguments, never changes them, and never throws.
 */
export function planTransition(
  resolved: ResolvedStateDefinition,
  snapshot: DomainSnapshot,
  event: StateEvent,
  options: PlanOptions = {},
): TransitionDecision {
  const issues = new Collector();
  let stage: 'definition' | 'input' = 'definition';
  try {
    const limits = resolveOptions(options);
    const trace = (options as PlanOptions | null)?.trace ?? 'conditions';
    if (!limits || (trace !== 'none' && trace !== 'conditions' && trace !== 'conditionsWithValues')) {
      issues.add('invalid_input', 'invalid_options');
      return { status: 'invalid', issues: issues.issues };
    }
    const checked = checkState(resolved, limits.rule, limits.state, issues);
    if (!checked) return { status: 'invalid', issues: issues.issues };
    stage = 'input';
    const input = readInput(snapshot, event, checked, limits.rule, issues);
    if (!input) return { status: 'invalid', issues: issues.issues };

    const { definition } = checked;
    const index = definition.transitions.findIndex((item) => item.from === input.state && item.event === input.event);
    const evidence: TransitionEvidence = {
      definition: { id: definition.id, revision: definition.revision, contentDigest: checked.contentDigest },
      semanticsVersion: definition.semanticsVersion,
      event: input.event,
    };
    const from = input.state;
    if (index < 0) return { status: 'notAllowed', reason: 'noTransition', from, event: input.event, evidence };
    const transition = definition.transitions[index]!;
    evidence.transition = `/transitions/${index}`;
    const planned = {
      status: 'planned', from, to: transition.to, event: input.event, expectedRecordVersion: input.recordVersion, evidence,
    } as const;
    if (!transition.guard) return planned;

    const guard = checked.guards.get(guardKey(transition.guard.id, transition.guard.revision))!;
    const fields = guard.resolved.definition.inputSchema.fields;
    // Each guard reads the facts its own schema declares, so other guards' facts are not unknown fields.
    const facts: JsonObject = {};
    for (const key of Object.keys(input.facts)) {
      if (Object.hasOwn(fields, key)) facts[key] = input.facts[key] as JsonValue;
    }
    const result = evaluateRule(guard.resolved, facts, { limits: limits.rule, trace });
    if (result.status === 'invalid') {
      issues.adopt(result.issues, guard.index);
      return { status: 'invalid', issues: issues.issues };
    }
    evidence.guard = { evidence: result.evidence, ...(result.trace ? { trace: result.trace } : {}) };
    if (result.status === 'notMatched') return { status: 'notAllowed', reason: 'guardNotMatched', from, event: input.event, evidence };
    return planned;
  } catch {
    return { status: 'invalid', issues: [{ code: stage === 'definition' ? 'invalid_definition' : 'invalid_input', reason: 'unexpected_error' }] };
  }
}

/** Checks the snapshot and event against the definition. Paths point into `{ snapshot, event }`. */
function readInput(
  snapshot: unknown,
  event: unknown,
  checked: CheckedState,
  limits: RuleLimits,
  issues: Collector,
): { state: string; recordVersion: number; event: string; facts: JsonObject } | undefined {
  const before = issues.count;
  const states = new Set(checked.definition.states.map((state) => state.id));
  const events = new Set(checked.definition.transitions.map((transition) => transition.event));
  const plain = { maxStringLength: limits.maxStringLength, maxNesting: 2, maxBytes: limits.maxInputBytes };
  const report = (code: Parameters<Collector['add']>[0], reason: Parameters<Collector['add']>[1], path: string) => issues.add(code, reason, path);

  let facts: JsonObject = {};
  if (!checkPlainData(snapshot, ['snapshot'], plain, report, 'invalid_input') || !isPlainObject(snapshot)) {
    if (!isPlainObject(snapshot)) issues.add('invalid_input', 'not_plain_data', '/snapshot');
  } else {
    inputKeys(snapshot, ['state', 'recordVersion', 'facts'], ['state', 'recordVersion'], 'snapshot', issues);
    const state = snapshot['state'];
    if (Object.hasOwn(snapshot, 'state')) {
      if (typeof state !== 'string') issues.add('invalid_input', 'invalid_type', '/snapshot/state');
      else if (!states.has(state)) issues.add('invalid_input', 'unknown_state', '/snapshot/state');
    }
    const version = snapshot['recordVersion'];
    if (Object.hasOwn(snapshot, 'recordVersion') && !(typeof version === 'number' && Number.isSafeInteger(version) && version >= 0)) {
      issues.add('invalid_input', 'invalid_type', '/snapshot/recordVersion');
    }
    if (Object.hasOwn(snapshot, 'facts')) {
      if (isPlainObject(snapshot['facts'])) facts = snapshot['facts'] as JsonObject;
      else issues.add('invalid_input', 'invalid_type', '/snapshot/facts');
    }
  }
  if (!checkPlainData(event, ['event'], plain, report, 'invalid_input') || !isPlainObject(event)) {
    if (!isPlainObject(event)) issues.add('invalid_input', 'not_plain_data', '/event');
  } else {
    inputKeys(event, ['type'], ['type'], 'event', issues);
    const type = event['type'];
    if (Object.hasOwn(event, 'type')) {
      if (typeof type !== 'string') issues.add('invalid_input', 'invalid_type', '/event/type');
      else if (!events.has(type)) issues.add('invalid_input', 'unknown_event', '/event/type');
    }
  }
  if (issues.count !== before) return undefined;
  const { state, recordVersion } = snapshot as DomainSnapshot;
  return { state, recordVersion, event: (event as StateEvent).type, facts };
}

/** `checkKeys` for input: the same checks, reported as input issues under `root`. */
function inputKeys(value: Record<string, unknown>, allowed: readonly string[], required: readonly string[], root: string, issues: Collector): void {
  const own = new Collector();
  checkKeys(value, allowed, required, [root], own);
  for (const issue of own.issues) issues.add('invalid_input', issue.reason, issue.path);
}
