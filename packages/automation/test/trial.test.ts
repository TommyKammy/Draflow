import { describe, expect, it, vi } from 'vitest';
import { runAutomationTrial, type AutomationTrial, type TrialChange } from '../src/index.js';
import { entry, reminder } from './reminder.js';

const hour = 3600000;
const current = { entryId: entry.eventId, fields: entry.fields };
const state: TrialChange = { kind: 'state', at: hour, current };
const reply: TrialChange = { kind: 'cancel', at: hour, signal: { ...current, event: 'reply' } };
function trial(changes: TrialChange[] = [state]): AutomationTrial {
  const request: AutomationTrial = {
    source: reminder(), changes, until: hour,
    sample: { event: entry.event, fields: entry.fields, eventId: entry.eventId, occurredAt: 0 },
    mock: { operation: 'notify', result: 'succeeded', data: { acknowledged: true } },
  };
  return JSON.parse(JSON.stringify(request));
}

describe('isolated automation trial', () => {
  it('advances only to the requested time, without consuming a reservation or a deduplication key', async () => {
    const request = trial();
    expect(await runAutomationTrial({ ...request, until: hour - 1 })).toMatchObject({ status: 'waiting', dueAt: hour });
    const [first, second] = await Promise.all([runAutomationTrial(request), runAutomationTrial(request)]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      mode: 'trial', status: 'simulated', dueAt: hour,
      path: [
        { stage: 'event', conditions: [{ result: 'true' }] }, { stage: 'wait' }, { stage: 'state' },
        { stage: 'deadline', conditions: [{ result: 'true' }] }, { stage: 'operation', outcome: 'succeeded' },
      ],
      planned: { at: hour, operation: 'notify', input: { record: 'a', pending: false } },
      response: { acknowledged: true },
    });
  });

  it('applies same-time cancellations before delivery and ignores old or late replies', async () => {
    for (const at of [hour - 1, hour]) {
      const canceled = await runAutomationTrial(trial([{ ...reply, at }, state]));
      expect(canceled).toMatchObject({ status: 'skipped', reason: 'canceled' });
      expect(canceled.planned).toBeUndefined();
    }
    const request = trial([
      { ...reply, signal: { ...reply.signal, entryId: 'old' } }, state, { ...reply, at: hour + 1 },
    ]);
    request.until = hour * 2;
    const result = await runAutomationTrial(request);
    expect(result.status).toBe('simulated');
    expect(result.path.filter(s => s.stage === 'cancel')).toMatchObject([{ reason: 'different_entry' }]);
  });

  it('shows failed entry conditions, rechecks, missing subjects and re-entry as distinct outcomes', async () => {
    const rejected = trial();
    rejected.sample.fields['pending'] = false;
    expect(await runAutomationTrial(rejected)).toMatchObject({ reason: 'condition_failed', path: [{ conditions: [{ result: 'false' }] }] });
    expect(await runAutomationTrial(trial([{ ...state, current: null }]))).toMatchObject({ reason: 'missing_state' });
    expect(await runAutomationTrial(trial([{ ...state, current: { ...current, entryId: 'new' } }])))
      .toMatchObject({ reason: 'entry_changed' });
    const changed = { ...current, fields: { ...current.fields, pending: false } };
    const result = await runAutomationTrial(trial([{ ...state, at: 1 }, { ...state, current: changed }]));
    expect(result).toMatchObject({ reason: 'recheck_failed', status: 'skipped' });
    expect(result.path.at(-1)?.conditions).toMatchObject([{ result: 'false' }]);
    expect(result.planned).toBeUndefined();
  });

  it('only requires the workflow mock when the operation is reached and retains the plan on failure', async () => {
    const request = trial();
    const workflow = { id: 'send', revision: 3 };
    request.source.definition.workflow = workflow;
    request.source.catalog.operations[0]!.workflows = [{ ...workflow }];
    delete request.mock;
    expect(await runAutomationTrial({ ...request, until: hour - 1 })).toMatchObject({ status: 'waiting', dueAt: hour });
    expect(await runAutomationTrial({ ...request, changes: [reply] })).toMatchObject({ status: 'skipped', reason: 'canceled' });
    expect(await runAutomationTrial(request)).toMatchObject({
      status: 'stopped', reason: 'unsupported_workflow',
      planned: { at: hour, operation: 'notify', input: { record: 'a', pending: false } },
    });
  });

  it('requires a matching mock for the exact workflow and never expands its graph', async () => {
    const request = trial();
    const workflow = { id: 'send', revision: 3 };
    request.source.definition.workflow = workflow;
    request.source.catalog.operations[0]!.workflows = [{ ...workflow }];
    request.mock!.workflow = { ...workflow, revision: 2 };
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'stopped', reason: 'unsupported_workflow' });
    request.mock!.workflow = { ...workflow };
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'simulated' });
  });

  it('stops on missing data, bad timelines, invalid rules and unisolated steps', async () => {
    expect(await runAutomationTrial(trial([]))).toMatchObject({ status: 'stopped', reason: 'missing_state_mock' });
    expect(await runAutomationTrial(trial([state, { ...reply, at: 1 }]))).toMatchObject({ reason: 'invalid_timeline' });
    const unsupported = trial();
    Object.assign(unsupported.changes[0]!, { kind: 'http' });
    expect(await runAutomationTrial(unsupported)).toMatchObject({ status: 'stopped', reason: 'unsupported_step' });
    const invalid = trial();
    invalid.source.rules = [];
    expect(await runAutomationTrial(invalid)).toMatchObject({ status: 'stopped', reason: 'invalid_rule' });
  });

  it('rejects executable mocks without invoking them, including getters', async () => {
    const call = vi.fn();
    const bad = trial();
    Object.defineProperty(bad, 'mock', { get: call, enumerable: true });
    expect(await runAutomationTrial(bad)).toMatchObject({ status: 'stopped', reason: 'invalid_sample' });
    expect(await runAutomationTrial({ ...trial(), ...{ execute: call } })).toMatchObject({ status: 'stopped' });
    expect(call).not.toHaveBeenCalled();
  });

  it('simulates immediate operations without reading a state mock', async () => {
    const request = trial([]);
    delete request.source.definition.wait;
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'simulated', planned: { at: 0 } });
  });
});
