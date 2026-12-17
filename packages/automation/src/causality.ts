import { isHostCommandId, parseHostCommandWaitRequest, type HostCommand } from '@draflow/host-command';
import { computeContentDigest } from '@draflow/rules/manage';
import type { AutomationDefinition } from './types.js';

/** A trusted event from the host's outbox. A new entry into a state gets a new eventId. */
export interface AutomationCause {
  organization: string;
  project: string;
  eventId: string;
  /** Explicitly null for an independent event. Never infer a root from a missing parent. */
  parentRunId: string | null;
}

/** Persist alongside the accepted run. path holds automation IDs, not condition Rule IDs. */
export interface AutomationTrace extends AutomationCause {
  rootEventId: string;
  /** The pinned revision of the automation at the end of path. */
  revision: number;
  path: readonly string[];
}

export interface AutomationParent {
  runId: string;
  trace: AutomationTrace;
}

export type AutomationPlan = {
  operationId: string;
  /** Compare this under the operation's unique key before enqueueing, including on replay. */
  fingerprint: string;
  trace: AutomationTrace;
} & (
  | { status: 'stopped'; reason: 'cycle' }
  | { status: 'start'; operation: string; input: HostCommand['input'] }
);

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function extendTrace(cause: AutomationCause, id: string, revision: number, parent?: AutomationParent): AutomationTrace {
  const { organization, project, eventId, parentRunId } = cause;
  if (![organization, project, eventId, id].every(nonempty)) throw new TypeError('Invalid automation identity');
  if (parentRunId === null && !parent) {
    return { organization, project, eventId, parentRunId, rootEventId: eventId, revision, path: [id] };
  }
  const prev = parent?.trace;
  if (!nonempty(parentRunId) || parentRunId !== parent?.runId || !prev ||
      prev.organization !== organization || prev.project !== project ||
      !nonempty(prev.rootEventId) || !nonempty(prev.eventId) || !Array.isArray(prev.path) ||
      !prev.path.length || !prev.path.every(nonempty) || new Set(prev.path).size !== prev.path.length ||
      !Number.isSafeInteger(prev.revision) || prev.revision < 1 ||
      (prev.path.length === 1 ? prev.parentRunId !== null || prev.eventId !== prev.rootEventId : !nonempty(prev.parentRunId)))
    throw new TypeError('Missing or inconsistent automation parent');
  return { organization, project, eventId, parentRunId, rootEventId: prev.rootEventId, revision, path: [...prev.path, id] };
}

async function digest(value: unknown): Promise<string> {
  const result = await computeContentDigest(value);
  if (!result.ok) throw new TypeError('Invalid automation identity or input');
  return result.contentDigest;
}

/** Skips and scheduled operations compete for the same event identity, across revisions. */
export function operationKey(trace: AutomationTrace): Promise<string> {
  return digest(['draflow.automation/1', trace.organization, trace.project, trace.eventId, trace.path.at(-1)]);
}

/**
 * Plan one operation per event and pinned automation. The host supplies an authorized
 * publication, resolved input and the *committed* parent, never a client-provided trace.
 * Persist both outcomes, including the attempted edge on a cycle. An independent event
 * starts its own path; sibling deliveries never mutate their parent's path.
 */
export async function planAutomationRun(
  cause: AutomationCause,
  definition: Pick<AutomationDefinition, 'id' | 'revision' | 'operation'>,
  input: HostCommand['input'],
  parent?: AutomationParent,
): Promise<AutomationPlan> {
  const { id, revision, operation } = definition;
  const trace = extendTrace(cause, id, revision, parent);
  if (!Number.isSafeInteger(revision) || revision < 1 || !isHostCommandId(operation))
    throw new TypeError('Invalid automation revision or operation');
  const parsed = parseHostCommandWaitRequest({ type: operation, step: 'apply', operationId: 'pending', input });
  if (!parsed.ok) throw new TypeError(parsed.reason);
  // The input and revision belong in the fingerprint, not the key. A conflicting
  // replay must not silently become a second command under a different key.
  const [operationId, fingerprint] = await Promise.all([
    operationKey(trace),
    digest({ trace, operation, input: parsed.request.input }),
  ]);
  if (trace.path.indexOf(id) !== trace.path.length - 1) {
    return { status: 'stopped', reason: 'cycle', operationId, fingerprint, trace };
  }
  return { status: 'start', operationId, fingerprint, trace, operation, input: parsed.request.input };
}
