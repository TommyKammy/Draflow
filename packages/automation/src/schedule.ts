import { evaluateRule, type DefinitionRef, type ResolvedRuleDefinition, type Scalar, type TraceEntry } from '@draflow/rules';
import { createAutomationCatalog } from './catalog.js';
import { planAutomationRun, type AutomationCause, type AutomationParent, type AutomationPlan } from './causality.js';
import { matchesType, type AutomationCatalog, type AutomationDefinition } from './types.js';

/** Trusted host snapshot, including the exact Rule revisions authorized for this definition. */
export interface AutomationSource {
  definition: AutomationDefinition;
  catalog: AutomationCatalog;
  rules: readonly ResolvedRuleDefinition[];
}

export interface AutomationOccurrence extends AutomationCause {
  event: string;
  occurredAt: number;
  fields: Record<string, Scalar>;
}

export interface AutomationState {
  /** Event that began the CURRENT entry, even if the subject key was reused. */
  entryId: string;
  fields: Record<string, Scalar>;
}

export interface AutomationCancellation extends AutomationState {
  event: string;
}

export interface AutomationSchedule extends AutomationSource {
  plan: Extract<AutomationPlan, { status: 'start' }>;
  occurredAt: number;
  dueAt: number;
  subject: string | null;
}

type Evidence = { conditions: TraceEntry[] };
type Stop = { status: 'stopped'; reason: 'invalid_input' | 'invalid_rule' | 'invalid_definition' | 'invalid_deadline' };
type DeadlineDecision = Evidence & (
  | Stop
  | { status: 'skipped'; reason: 'entry_changed' | 'subject_changed' | 'recheck_failed' | 'missing_state' }
  | { status: 'waiting' | 'ready' }
);
type CancellationDecision = Evidence & (
  | Stop
  | { status: 'canceled' }
  | { status: 'ignored'; reason: 'different_event' | 'different_entry' | 'different_subject' | 'cancel_condition_failed' }
);

export type AutomationDecision = DeadlineDecision | CancellationDecision;
export type AutomationPreparation = Evidence & (
  | Stop
  | { status: 'stopped'; reason: 'cycle'; plan: Extract<AutomationPlan, { status: 'stopped' }> }
  | { status: 'skipped'; reason: 'condition_failed' }
  | { status: 'scheduled'; schedule: AutomationSchedule }
);

function validateFields(source: AutomationSource, event: string, values: Record<string, Scalar>) {
  const schema = source.catalog.events.find(e => e.id === event);
  if (!schema || !values || typeof values !== 'object' || Array.isArray(values)) return false;
  return Object.keys(values).every(key => schema.fields.some(field => field.id === key)) &&
    schema.fields.every(field => {
      if (!Object.hasOwn(values, field.id)) return !field.required;
      const value = values[field.id];
      return matchesType(value, field.type) && (!field.choices || field.choices.some(c => c.value === value));
    });
}

function evaluate(source: AutomationSource, ref: DefinitionRef | undefined, fields: Record<string, Scalar>) {
  if (!ref) return { status: 'matched' as const, conditions: [] };
  const rule = source.rules.find(r => r.definition.id === ref.id && r.definition.revision === ref.revision &&
    r.contentDigest === ref.contentDigest);
  if (!rule) return { status: 'invalid' as const, conditions: [] };
  const result = evaluateRule(rule, fields);
  return { status: result.status, conditions: result.trace?.conditions ?? [] };
}

/** Freeze event-time arguments and the publication before any asynchronous work. */
export async function prepareAutomation(
  source: AutomationSource, occurrence: AutomationOccurrence, parent?: AutomationParent,
): Promise<AutomationPreparation> {
  const { catalog, definition, rules } = source;
  const permissions = createAutomationCatalog(catalog);
  if (!permissions.check(definition).ok)
    return { status: 'stopped', reason: 'invalid_definition', conditions: [] };
  const { occurredAt, fields, event } = occurrence;
  const dueAt = occurredAt + (definition.wait?.afterMs ?? 0);
  if (!Number.isSafeInteger(occurredAt) || !Number.isSafeInteger(dueAt))
    return { status: 'stopped', reason: 'invalid_deadline', conditions: [] };
  if (event !== definition.event || !validateFields(source, event, fields))
    return { status: 'stopped', reason: 'invalid_input', conditions: [] };
  const subject = definition.wait ? fields[definition.wait.key] as string : null;
  if (subject !== null && !subject.trim()) return { status: 'stopped', reason: 'invalid_input', conditions: [] };
  const { status, conditions } = evaluate(source, definition.condition, fields);
  if (status === 'invalid') return { status: 'stopped', reason: 'invalid_rule', conditions };
  if (status === 'notMatched') return { status: 'skipped', reason: 'condition_failed', conditions };
  const input: Record<string, Scalar> = {};
  for (const [key, binding] of Object.entries(definition.arguments)) {
    if ('value' in binding) input[key] = binding.value;
    else if (Object.hasOwn(fields, binding.field)) input[key] = fields[binding.field]!;
  }
  const snapshot = structuredClone({ definition, rules, catalog: { events: catalog.events, operations: catalog.operations } });
  let plan: AutomationPlan;
  try {
    plan = await planAutomationRun(occurrence, definition, input, parent);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { status: 'stopped', reason: 'invalid_input', conditions };
  }
  if (plan.status === 'stopped') return { status: 'stopped', reason: 'cycle', conditions, plan };
  return { status: 'scheduled', conditions, schedule: { ...snapshot, plan, occurredAt, dueAt, subject } };
}

/** Route by the original operation in the host's tenant. Never cancel by subject alone. */
export function checkCancellation(schedule: AutomationSchedule, signal: AutomationCancellation): CancellationDecision {
  const cancel = schedule.definition.wait?.cancel;
  if (!cancel || signal.event !== cancel.event)
    return { status: 'ignored', reason: 'different_event', conditions: [] };
  if (signal.entryId !== schedule.plan.trace.eventId)
    return { status: 'ignored', reason: 'different_entry', conditions: [] };
  if (!validateFields(schedule, cancel.event, signal.fields))
    return { status: 'stopped', reason: 'invalid_input', conditions: [] };
  if (signal.fields[cancel.key] !== schedule.subject)
    return { status: 'ignored', reason: 'different_subject', conditions: [] };
  const { status, conditions } = evaluate(schedule, cancel.condition, signal.fields);
  if (status === 'invalid') return { status: 'stopped', reason: 'invalid_rule', conditions };
  return status === 'matched' ? { status: 'canceled', conditions }
    : { status: 'ignored', reason: 'cancel_condition_failed', conditions };
}

/** Call inside the same host transaction as cancellation, authorization and business commit. */
export function checkDeadline(schedule: AutomationSchedule, now: number, current: AutomationState | null): DeadlineDecision {
  if (!Number.isSafeInteger(now)) return { status: 'stopped', reason: 'invalid_deadline', conditions: [] };
  if (now < schedule.dueAt) return { status: 'waiting', conditions: [] };
  const { definition, plan, subject } = schedule;
  if (!definition.wait) return { status: 'ready', conditions: [] };
  if (!current) return { status: 'skipped', reason: 'missing_state', conditions: [] };
  if (current.entryId !== plan.trace.eventId) return { status: 'skipped', reason: 'entry_changed', conditions: [] };
  if (!validateFields(schedule, definition.event, current.fields))
    return { status: 'stopped', reason: 'invalid_input', conditions: [] };
  if (current.fields[definition.wait.key] !== subject)
    return { status: 'skipped', reason: 'subject_changed', conditions: [] };
  const { status, conditions } = evaluate(schedule, definition.wait.recheck, current.fields);
  if (status === 'invalid') return { status: 'stopped', reason: 'invalid_rule', conditions };
  return status === 'matched' ? { status: 'ready', conditions }
    : { status: 'skipped', reason: 'recheck_failed', conditions };
}
