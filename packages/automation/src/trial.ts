import type { JsonObject, TraceEntry } from '@draflow/rules';
import type { WorkflowRef } from './types.js';
import { canonicalJson } from '@draflow/rules/manage';
import {
  checkCancellation, checkDeadline, prepareAutomation,
  type AutomationCancellation, type AutomationOccurrence, type AutomationSource, type AutomationState,
} from './schedule.js';

export type TrialChange =
  | { at: number; kind: 'state'; current: AutomationState | null }
  | { at: number; kind: 'cancel'; signal: AutomationCancellation };

export interface AutomationTrial {
  source: AutomationSource;
  sample: Pick<AutomationOccurrence, 'event' | 'eventId' | 'fields' | 'occurredAt'>;
  /** Inclusive virtual clock. Repeating a request never resumes another trial. */
  until: number;
  changes: readonly TrialChange[];
  mock?: { operation: string; workflow?: WorkflowRef; result: 'succeeded' | 'failed'; data?: JsonObject };
}

export interface TrialStep {
  at: number;
  stage: 'event' | 'wait' | 'state' | 'cancel' | 'deadline' | 'operation';
  outcome: string;
  reason?: string;
  conditions?: TraceEntry[];
}

export interface TrialResult {
  mode: 'trial';
  status: 'waiting' | 'skipped' | 'stopped' | 'simulated';
  path: TrialStep[];
  reason?: string;
  dueAt?: number;
  planned?: { at: number; operation: string; input: JsonObject };
  response?: JsonObject;
}

/**
 * ADR 0007. Only a JSON tree enters the interpreter. No worker, port, timer,
 * command receipt, production scope or mutable session is available here.
 */
export async function runAutomationTrial(request: AutomationTrial): Promise<TrialResult> {
  const result: TrialResult = { mode: 'trial', status: 'stopped', path: [] };
  function stop(reason: string): TrialResult {
    return { ...result, status: 'stopped', reason };
  }
  const checked = canonicalJson(request, { limits: { maxDefinitionBytes: 512 * 1024 } });
  if (!checked.ok) return stop('invalid_sample');
  try {
    // Own the sample across asynchronous hashing. Do not execute functions or getters.
    const { source, sample, until, changes, mock }: AutomationTrial = JSON.parse(checked.json);
    if (typeof sample.eventId !== 'string' || !sample.eventId.trim() || !Number.isSafeInteger(sample.occurredAt) ||
        !Number.isSafeInteger(until) || until < sample.occurredAt || !Array.isArray(changes))
      return stop('invalid_sample');
    let previous = sample.occurredAt;
    for (const change of changes) {
      if (!Number.isSafeInteger(change.at) || change.at < previous) return stop('invalid_timeline');
      if (change.kind !== 'state' && change.kind !== 'cancel') return stop('unsupported_step');
      const state = change.kind === 'state' ? change.current : change.signal;
      if (change.kind === 'state' && state === null) { previous = change.at; continue; }
      if (!state || typeof state.entryId !== 'string' || !state.entryId.trim() ||
          !state.fields || typeof state.fields !== 'object' || Array.isArray(state.fields))
        return stop('invalid_timeline');
      if (change.kind === 'cancel' && typeof change.signal.event !== 'string') return stop('invalid_timeline');
      previous = change.at;
    }

    const start = await prepareAutomation(source, {
      ...sample, organization: 'trial', project: 'trial', parentRunId: null,
    });
    result.path.push({
      stage: 'event', at: sample.occurredAt, outcome: start.status, conditions: start.conditions,
      ...('reason' in start && { reason: start.reason }),
    });
    if (start.status !== 'scheduled') return { ...result, status: start.status, reason: start.reason };
    const { schedule } = start;
    const { dueAt, plan } = schedule;
    result.dueAt = dueAt;
    if (schedule.definition.wait) {
      result.path.push({ stage: 'wait', at: sample.occurredAt, outcome: 'scheduled' });
      let current: AutomationState | null | undefined;
      for (const change of changes) {
        if (change.at > until || change.at > dueAt) break;
        if (change.kind === 'state') {
          current = change.current;
          result.path.push({ stage: 'state', at: change.at, outcome: current === null ? 'absent' : 'updated' });
          continue;
        }
        const cancel = checkCancellation(schedule, change.signal);
        result.path.push({
          stage: 'cancel', at: change.at, outcome: cancel.status, conditions: cancel.conditions,
          ...('reason' in cancel && { reason: cancel.reason }),
        });
        if (cancel.status === 'canceled') return { ...result, status: 'skipped', reason: 'canceled' };
        if (cancel.status === 'stopped') return stop(cancel.reason);
      }
      if (until < dueAt) return { ...result, status: 'waiting' };
      if (current === undefined) return stop('missing_state_mock');
      const decision = checkDeadline(schedule, dueAt, current);
      result.path.push({
        stage: 'deadline', at: dueAt, outcome: decision.status, conditions: decision.conditions,
        ...('reason' in decision && { reason: decision.reason }),
      });
      if (decision.status === 'skipped') return { ...result, status: 'skipped', reason: decision.reason };
      if (decision.status !== 'ready') return stop('reason' in decision ? decision.reason : 'invalid_timeline');
    }
    result.planned = { at: dueAt, operation: plan.operation, input: plan.input };
    const workflow = schedule.definition.workflow;
    if (workflow && (workflow.id !== mock?.workflow?.id || workflow.revision !== mock.workflow.revision))
      return stop('unsupported_workflow');
    if (mock?.workflow && !workflow) return stop('invalid_mock');
    if (!mock || mock.operation !== plan.operation) return stop('missing_operation_mock');
    if ((mock.result !== 'succeeded' && mock.result !== 'failed') ||
        (mock.data !== undefined && (!mock.data || typeof mock.data !== 'object' || Array.isArray(mock.data))))
      return stop('invalid_mock');
    result.path.push({ stage: 'operation', at: dueAt, outcome: mock.result });
    if (mock.data) result.response = mock.data;
    if (mock.result === 'failed') return stop('mock_failed');
    return { ...result, status: 'simulated' };
  } catch {
    return stop('invalid_sample');
  }
}
