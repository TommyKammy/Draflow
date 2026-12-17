import type { createAutomationHostAdapter } from './host.js';
import type { AutomationOccurrence, AutomationSource } from './schedule.js';

/** Use an empty test scope with a matching root event and a deadline beyond the test.
 * Count durable rows independently of the values returned by deliver. */
export interface AutomationConformanceHost {
  deliver: ReturnType<typeof createAutomationHostAdapter>['deliver'];
  restart(): Promise<void>;
  counts(): Promise<{ reservations: number; runs: number; stops: number; stopAudits: number }>;
}

function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error('Automation conformance failed: ' + label);
}

async function rejects(attempt: Promise<unknown>, reason: string) {
  try {
    await attempt;
  } catch (error) {
    if (error instanceof Error && error.message === reason) return;
    throw error;
  }
  throw Error('Automation conformance expected rejection: ' + reason);
}

/** Exercises the actual intake path, including the host's persistence across restart. */
export async function runAutomationConformance(
  host: AutomationConformanceHost, source: AutomationSource, event: AutomationOccurrence,
) {
  async function counts(scheduled: number, stopped: number) {
    const actual = await host.counts();
    check(actual.reservations === scheduled && actual.runs === scheduled &&
      actual.stops === stopped && actual.stopAudits === stopped, 'durable counts ' + JSON.stringify(actual));
  }
  await counts(0, 0);
  await rejects(host.deliver(source, { ...event, project: event.project + '-other' }), 'Wrong scope');
  await rejects(host.deliver(source, { ...event, organization: event.organization + '-other' }), 'Wrong scope');
  const invalid = await host.deliver(source, { ...event, occurredAt: Number.MAX_SAFE_INTEGER });
  check('reason' in invalid && invalid.reason === 'invalid_deadline', 'retryable rejection');
  await counts(0, 0);
  const [first, duplicate] = await Promise.all([host.deliver(source, event), host.deliver(source, event)]);
  check('schedule' in first && first.runId && 'schedule' in duplicate && duplicate.runId === first.runId &&
    duplicate.operationId === first.operationId, 'concurrent delivery');
  await counts(1, 0);
  const child = { ...event, parentRunId: first.runId, eventId: event.eventId + '-child' };
  const cycle = await host.deliver(source, child, { runId: first.runId, trace: first.schedule.plan.trace });
  check('reason' in cycle && cycle.reason === 'cycle', 'cycle stop');
  await host.restart();
  const newer = structuredClone(source);
  newer.definition.revision++;
  const replay = await host.deliver(newer, event);
  check('schedule' in replay && replay.runId === first.runId && replay.operationId === first.operationId &&
    replay.schedule.definition.revision === source.definition.revision &&
    replay.schedule.dueAt === first.schedule.dueAt && replay.schedule.plan.fingerprint === first.schedule.plan.fingerprint,
  'pinned replay');
  const stop = await host.deliver(newer, child);
  check('reason' in stop && stop.reason === 'cycle' && stop.operationId === cycle.operationId &&
    stop.revision === source.definition.revision, 'durable cycle stop');
  await rejects(host.deliver(newer, { ...event, occurredAt: event.occurredAt + 1 }), 'idempotency_conflict');
  await counts(1, 1);
}
