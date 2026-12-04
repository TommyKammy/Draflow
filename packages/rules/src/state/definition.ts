import { checkKeys, Collector, DOCUMENT_ID, isRevision } from '../collector.js';
import { checkResolved } from '../definition.js';
import type { Path } from '../issues.js';
import { maxNesting, type RuleLimits, resolveLimits } from '../limits.js';
import { checkPlainData, isPlainObject } from '../plain.js';
import type { ResolvedRuleDefinition } from '../types.js';
import type { ResolvedStateDefinition, StateDefinition, StateLimits, StateValidationResult, StateWarning } from './types.js';

export const STATE_SCHEMA = 'draflow.state';
export const SEMANTICS_FLAT_1 = 'flat/1';

export const DEFAULT_STATE_LIMITS: Readonly<StateLimits> = Object.freeze({
  maxStates: 256,
  maxTransitions: 1024,
  maxDefinitionBytes: 64 * 1024,
});

export interface StateValidationOptions {
  /** Limits for guard rules and facts. */
  limits?: Partial<RuleLimits>;
  stateLimits?: Partial<StateLimits>;
}

const TOP_LEVEL = [
  'schema', 'schemaVersion', 'id', 'revision', 'semanticsVersion',
  'title', 'description', 'metadata', 'initial', 'states', 'transitions',
] as const;
const REQUIRED = ['schema', 'schemaVersion', 'id', 'revision', 'semanticsVersion', 'initial', 'states', 'transitions'] as const;

/**
 * Checks a resolved state definition and every guard rule it carries, so a wrong guard is
 * found before any record reaches its transition. Collects all issues (up to a cap) in
 * document order, then the guards' issues in `guards` order. Unreachable states are
 * warnings, never errors.
 */
export function validateStateDefinition(resolved: ResolvedStateDefinition, options: StateValidationOptions = {}): StateValidationResult {
  const issues = new Collector();
  const limits = resolveOptions(options);
  if (!limits) {
    issues.add('invalid_input', 'invalid_options');
    return { ok: false, issues: issues.issues };
  }
  try {
    const checked = checkState(resolved, limits.rule, limits.state, issues);
    return checked ? { ok: true, warnings: unreachable(checked.definition) } : { ok: false, issues: issues.issues };
  } catch {
    return { ok: false, issues: [{ code: 'invalid_definition', reason: 'unexpected_error' }] };
  }
}

export function resolveOptions(options: unknown): { rule: RuleLimits; state: StateLimits } | undefined {
  if (typeof options !== 'object' || options === null) return undefined;
  const { limits, stateLimits } = options as StateValidationOptions;
  const rule = resolveLimits(limits);
  const state: StateLimits = { ...DEFAULT_STATE_LIMITS };
  if (!rule) return undefined;
  if (stateLimits !== undefined) {
    if (typeof stateLimits !== 'object' || stateLimits === null) return undefined;
    for (const key of Object.keys(stateLimits)) {
      if (!Object.hasOwn(DEFAULT_STATE_LIMITS, key)) return undefined;
      const value = (stateLimits as Record<string, unknown>)[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) return undefined;
      state[key as keyof StateLimits] = value;
    }
  }
  return { rule, state };
}

/** A resolved state definition that passed every check, with its guards keyed by `id@revision`. */
export interface CheckedState {
  definition: StateDefinition;
  contentDigest: string;
  guards: Map<string, { resolved: ResolvedRuleDefinition; index: number }>;
}

export function guardKey(id: string, revision: number): string {
  return `${id}@${revision}`;
}

/** Checks the wrapper, the definition and every guard. Reads own data properties only. */
export function checkState(resolved: unknown, rule: RuleLimits, state: StateLimits, issues: Collector): CheckedState | undefined {
  const before = issues.count;
  if (!isPlainObject(resolved)) {
    issues.definition('not_plain_data');
    return undefined;
  }
  const contentDigest = ownData(resolved, 'contentDigest');
  if (typeof contentDigest !== 'string' || contentDigest === '') issues.definition('invalid_digest');

  const definition = ownData(resolved, 'definition');
  const plain = { maxStringLength: rule.maxStringLength, maxNesting: maxNesting(rule), maxBytes: state.maxDefinitionBytes };
  const readable = checkPlainData(definition, [], plain, (code, reason, path) => issues.add(code, reason, path), 'invalid_definition');
  const references = readable ? checkDocument(definition, state, issues) : undefined;

  const guards = new Map<string, { resolved: ResolvedRuleDefinition; index: number }>();
  const list = ownData(resolved, 'guards');
  // A valid definition needs at most one guard per transition, so a longer list is rejected
  // before any entry is copied or checked.
  const tooMany = Array.isArray(list) && (ownData(list, 'length') as number) > state.maxTransitions;
  if (tooMany) issues.add('limit_exceeded', 'too_many_guards');
  const entries = Array.isArray(list) && !tooMany ? ownEntries(list, issues) : undefined;
  if (!Array.isArray(list)) {
    issues.definition('invalid_type');
  } else if (entries) {
    entries.forEach((guard, index) => {
      const own = new Collector();
      const checked = checkResolved(guard, rule, own);
      issues.adopt(own.issues, index);
      if (!checked) return;
      const key = guardKey(checked.definition.id, checked.definition.revision);
      if (guards.has(key)) {
        const issue = issues.definition('duplicate_guard');
        if (issue) issue.guard = index;
        return;
      }
      guards.set(key, { resolved: guard as ResolvedRuleDefinition, index });
      if (references && !references.has(key)) {
        const issue = issues.definition('unused_guard');
        if (issue) issue.guard = index;
      }
    });
    // A guard whose rule failed its own checks is already reported; only absent ones are missing.
    if (references) {
      const present = new Set(entries.map((guard) => ruleKey(guard)).filter((key) => key !== undefined));
      for (const [key, paths] of references) {
        if (!present.has(key)) for (const path of paths) issues.definition('missing_guard', path);
      }
    }
  }
  return issues.count === before
    ? { definition: definition as StateDefinition, contentDigest: contentDigest as string, guards }
    : undefined;
}

/**
 * Copies an array's entries through their property descriptors, so no getter runs and
 * nothing outside the copy is read again. A hole or an accessor is not plain data.
 */
function ownEntries(list: unknown[], issues: Collector): unknown[] | undefined {
  const length = ownData(list, 'length');
  if (typeof length !== 'number') return undefined;
  const entries: unknown[] = [];
  for (let index = 0; index < length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(list, index);
    if (!descriptor || !('value' in descriptor)) {
      const issue = issues.definition('not_plain_data');
      if (issue) issue.guard = index;
      return undefined;
    }
    entries.push(descriptor.value);
  }
  return entries;
}

/** The `id@revision` a guard rule declares, when it can be read without running a getter. */
function ruleKey(guard: unknown): string | undefined {
  if (!isPlainObject(guard)) return undefined;
  const definition = ownData(guard, 'definition');
  if (!isPlainObject(definition)) return undefined;
  const id = ownData(definition, 'id');
  const revision = ownData(definition, 'revision');
  return typeof id === 'string' && isRevision(revision) ? guardKey(id, revision) : undefined;
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

/**
 * Checks the document. Returns the guards its transitions reference, with the path of each
 * reference, or `undefined` when the document is too broken to tell.
 */
function checkDocument(definition: unknown, limits: StateLimits, issues: Collector): Map<string, Path[]> | undefined {
  if (!isPlainObject(definition) || definition['schema'] !== STATE_SCHEMA) {
    issues.definition('not_a_state_machine', isPlainObject(definition) ? ['schema'] : []);
    return undefined;
  }
  if (definition['schemaVersion'] !== 1) {
    issues.add('unsupported_version', 'unsupported_schema_version', ['schemaVersion']);
    return undefined;
  }
  if (definition['semanticsVersion'] !== SEMANTICS_FLAT_1) {
    issues.add('unsupported_version', 'unsupported_semantics', ['semanticsVersion']);
    return undefined;
  }
  checkKeys(definition, TOP_LEVEL, REQUIRED, [], issues);
  const id = definition['id'];
  if (Object.hasOwn(definition, 'id')) {
    if (typeof id !== 'string') issues.definition('invalid_type', ['id']);
    else if (!DOCUMENT_ID.test(id)) issues.definition('invalid_id', ['id']);
  }
  if (Object.hasOwn(definition, 'revision') && !isRevision(definition['revision'])) issues.definition('invalid_revision', ['revision']);
  for (const key of ['title', 'description']) {
    if (Object.hasOwn(definition, key) && typeof definition[key] !== 'string') issues.definition('invalid_type', [key]);
  }
  if (Object.hasOwn(definition, 'metadata') && !isPlainObject(definition['metadata'])) issues.definition('invalid_type', ['metadata']);

  const terminal = checkStates(definition['states'], limits, issues);
  const initial = definition['initial'];
  if (Object.hasOwn(definition, 'initial')) {
    if (typeof initial !== 'string') issues.definition('invalid_type', ['initial']);
    else if (terminal && !terminal.has(initial)) issues.definition('unknown_state', ['initial']);
    else if (terminal?.get(initial)) issues.definition('initial_terminal', ['initial']);
  }
  return Object.hasOwn(definition, 'transitions') ? checkTransitions(definition['transitions'], terminal, limits, issues) : new Map();
}

/** Returns each state's terminal flag by ID, or `undefined` when the list cannot be read. */
function checkStates(states: unknown, limits: StateLimits, issues: Collector): Map<string, boolean> | undefined {
  if (states === undefined) return undefined;
  if (!Array.isArray(states)) {
    issues.definition('invalid_type', ['states']);
    return undefined;
  }
  if (states.length === 0) {
    issues.definition('no_states', ['states']);
    return undefined;
  }
  if (states.length > limits.maxStates) {
    issues.add('limit_exceeded', 'too_many_states', ['states']);
    return undefined;
  }
  const terminal = new Map<string, boolean>();
  let complete = true;
  states.forEach((state, index) => {
    const path = ['states', index];
    if (!isPlainObject(state)) {
      issues.definition('invalid_type', path);
      complete = false;
      return;
    }
    checkKeys(state, ['id', 'terminal', 'title'], ['id'], path, issues);
    if (Object.hasOwn(state, 'terminal') && typeof state['terminal'] !== 'boolean') issues.definition('invalid_type', [...path, 'terminal']);
    if (Object.hasOwn(state, 'title') && typeof state['title'] !== 'string') issues.definition('invalid_type', [...path, 'title']);
    const id = state['id'];
    if (typeof id !== 'string') {
      if (Object.hasOwn(state, 'id')) issues.definition('invalid_type', [...path, 'id']);
      complete = false;
    } else if (!DOCUMENT_ID.test(id)) {
      issues.definition('invalid_id', [...path, 'id']);
      complete = false;
    } else if (terminal.has(id)) {
      issues.definition('duplicate_id', [...path, 'id']);
    } else {
      terminal.set(id, state['terminal'] === true);
    }
  });
  // Without every ID, references cannot be told apart from typos; they are not checked.
  return complete ? terminal : undefined;
}

function checkTransitions(
  transitions: unknown,
  terminal: Map<string, boolean> | undefined,
  limits: StateLimits,
  issues: Collector,
): Map<string, Path[]> | undefined {
  if (!Array.isArray(transitions)) {
    issues.definition('invalid_type', ['transitions']);
    return undefined;
  }
  if (transitions.length > limits.maxTransitions) {
    issues.add('limit_exceeded', 'too_many_transitions', ['transitions']);
    return undefined;
  }
  const references = new Map<string, Path[]>();
  const leaving = new Set<string>();
  transitions.forEach((transition, index) => {
    const path = ['transitions', index];
    if (!isPlainObject(transition)) {
      issues.definition('invalid_type', path);
      return;
    }
    checkKeys(transition, ['from', 'event', 'to', 'guard'], ['from', 'event', 'to'], path, issues);
    for (const key of ['from', 'to'] as const) {
      const state = transition[key];
      if (!Object.hasOwn(transition, key)) continue;
      if (typeof state !== 'string') issues.definition('invalid_type', [...path, key]);
      else if (terminal && !terminal.has(state)) issues.definition('unknown_state', [...path, key]);
    }
    const from = transition['from'];
    if (typeof from === 'string' && terminal?.get(from)) issues.definition('transition_from_terminal', [...path, 'from']);
    const event = transition['event'];
    if (Object.hasOwn(transition, 'event')) {
      if (typeof event !== 'string') issues.definition('invalid_type', [...path, 'event']);
      else if (!DOCUMENT_ID.test(event)) issues.definition('invalid_id', [...path, 'event']);
      else if (typeof from === 'string') {
        // JSON.stringify keeps the pair unambiguous whatever the IDs contain.
        const pair = JSON.stringify([from, event]);
        if (leaving.has(pair)) issues.definition('ambiguous_transition', [...path, 'event']);
        leaving.add(pair);
      }
    }
    if (Object.hasOwn(transition, 'guard')) {
      const key = checkGuardRef(transition['guard'], [...path, 'guard'], issues);
      if (key) references.set(key, [...(references.get(key) ?? []), [...path, 'guard']]);
    }
  });
  return references;
}

function checkGuardRef(guard: unknown, path: Path, issues: Collector): string | undefined {
  if (!isPlainObject(guard)) {
    issues.definition('invalid_type', path);
    return undefined;
  }
  checkKeys(guard, ['id', 'revision'], ['id', 'revision'], path, issues);
  const id = guard['id'];
  const revision = guard['revision'];
  let ok = true;
  if (Object.hasOwn(guard, 'id')) {
    if (typeof id !== 'string') issues.definition('invalid_type', [...path, 'id']);
    else if (!DOCUMENT_ID.test(id)) issues.definition('invalid_id', [...path, 'id']);
  }
  if (typeof id !== 'string' || !DOCUMENT_ID.test(id)) ok = false;
  if (Object.hasOwn(guard, 'revision') && !isRevision(revision)) issues.definition('invalid_revision', [...path, 'revision']);
  if (!isRevision(revision)) ok = false;
  return ok ? guardKey(id as string, revision as number) : undefined;
}

/** States no sequence of transitions reaches from the initial state, guards ignored. */
function unreachable(definition: StateDefinition): StateWarning[] {
  const reached = new Set([definition.initial]);
  const queue = [definition.initial];
  while (queue.length > 0) {
    const state = queue.shift()!;
    for (const transition of definition.transitions) {
      if (transition.from === state && !reached.has(transition.to)) {
        reached.add(transition.to);
        queue.push(transition.to);
      }
    }
  }
  const warnings: StateWarning[] = [];
  definition.states.forEach((state, index) => {
    if (!reached.has(state.id)) warnings.push({ reason: 'unreachable_state', path: `/states/${index}` });
  });
  return warnings;
}
