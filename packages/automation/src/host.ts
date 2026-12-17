import { canonicalJson } from '@draflow/rules/manage';
import type { AutomationParent } from './causality.js';
import {
  prepareAutomation, type AutomationOccurrence, type AutomationPreparation, type AutomationSchedule, type AutomationSource,
} from './schedule.js';

type Awaitable<T> = T | Promise<T>;
export interface AutomationKey {
  organization: string;
  project: string;
  automationId: string;
  eventId: string;
}
type Terminal = Extract<AutomationPreparation, { status: 'skipped' } | { reason: 'cycle' }>;
type Rejection = Exclude<AutomationPreparation, Terminal | { status: 'scheduled' }>;
type Decision = Terminal & { operationId: string; revision: number };
export type AutomationRecord = { occurrence: AutomationOccurrence } & (
  | { decision: Decision }
  | { schedule: AutomationSchedule; runId: string | null; settled: boolean }
);
export type AutomationDelivery = Rejection | Decision | {
  schedule: AutomationSchedule; operationId: string; runId: string | null;
};

export interface AutomationHostPorts {
  organization: string;
  project: string;
  /** Restrict the routes this host implements. Checked only for a new event. */
  supports(source: AutomationSource): boolean;
  read(key: AutomationKey): Awaitable<AutomationRecord | undefined>;
  /** Under one lock, return the existing winner or persist the candidate and its audit.
   * Rejections may be logged but must not consume the key. Only these may return undefined. */
  commit(key: AutomationKey, candidate: AutomationRecord | { rejection: Rejection; revision: number }):
    Awaitable<AutomationRecord | undefined>;
  /** Accept idempotently under schedule.plan.operationId, including after a lost response. */
  accept(schedule: AutomationSchedule): Awaitable<string>;
  /** Bind the run ID once. On replay return the existing binding and current durable cancellation state. */
  attach(key: AutomationKey, operationId: string, runId: string): Awaitable<{ runId: string; canceled: boolean }>;
  /** Idempotent even when a previous cancellation succeeded but its response was lost. */
  cancel(runId: string): Awaitable<void>;
}

// Compare the complete outbox envelope across JSON stores, regardless of key order.
function envelope(event: AutomationOccurrence) {
  const data = canonicalJson(event, {
    limits: { maxDefinitionBytes: Number.MAX_SAFE_INTEGER, maxStringLength: Number.MAX_SAFE_INTEGER },
  });
  if (!data.ok) throw Error('Invalid automation event');
  return data.json;
}

/** Bind one trusted host scope. Store the publication and the event together before dispatch. */
export function createAutomationHostAdapter(ports: AutomationHostPorts) {
  const { organization, project } = ports;
  if (!organization.trim() || !project.trim()) throw Error('Wrong scope');
  async function deliver(
    source: AutomationSource, event: AutomationOccurrence, parent?: AutomationParent,
  ): Promise<AutomationDelivery> {
    const json = envelope(event);
    const occurrence: AutomationOccurrence = JSON.parse(json);
    if (occurrence.organization !== organization || occurrence.project !== project) throw Error('Wrong scope');
    const { definition, catalog, rules } = source;
    const { id: automationId, revision } = definition;
    if (!automationId?.trim() || !occurrence.eventId?.trim()) throw Error('Invalid automation key');
    const key = { organization, project, automationId, eventId: occurrence.eventId };
    // Catalog helpers may contain functions. Only the published data belongs in this snapshot.
    const snapshot = structuredClone({
      source: { definition, catalog: { events: catalog.events, operations: catalog.operations }, rules },
      parent,
    });
    let record = await ports.read(key);
    if (!record) {
      if (!ports.supports(snapshot.source)) throw Error('Unsupported route');
      const result = await prepareAutomation(snapshot.source, occurrence, snapshot.parent);
      if (result.status === 'scheduled') {
        record = await ports.commit(key, { occurrence, schedule: result.schedule, runId: null, settled: false });
      } else if (result.status === 'skipped' || result.reason === 'cycle') {
        const operationId = result.status === 'skipped' ? result.operationId : result.plan.operationId;
        record = await ports.commit(key, { occurrence, decision: { ...result, operationId, revision } });
      } else {
        record = await ports.commit(key, { rejection: result, revision });
        if (!record) return result;
      }
      if (!record) throw Error('Missing committed automation record');
    }
    if (envelope(record.occurrence) !== json) throw Error('idempotency_conflict');
    const winner = structuredClone(record);
    const trace = 'schedule' in winner ? winner.schedule.plan.trace :
      winner.decision.status === 'skipped' ? winner.decision.trace : winner.decision.plan.trace;
    if (trace.organization !== organization || trace.project !== project || trace.eventId !== key.eventId ||
        trace.path.at(-1) !== automationId) throw Error('Mismatched automation record');
    if ('decision' in winner) return winner.decision;
    const { schedule, settled } = winner;
    const { operationId } = schedule.plan;
    let { runId } = winner;
    if (runId === null && !settled) {
      runId = await ports.accept(schedule);
      if (!runId) throw Error('Missing automation run ID');
    }
    // A stored ID confirms attachment, not that cancellation reached the runtime.
    if (runId !== null) {
      const attached = await ports.attach(key, operationId, runId);
      if (attached.runId !== runId) throw Error('idempotency_conflict');
      if (attached.canceled) await ports.cancel(runId);
    }
    return { schedule, operationId, runId };
  }
  return { deliver };
}
