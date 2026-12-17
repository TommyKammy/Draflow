import { describe, expect, it, vi } from 'vitest';
import { checkAutomationSource, checkCancellation, checkDeadline, prepareAutomation, runAutomationTrial, type AutomationTrial, type TrialChange } from '../src/index.js';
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
  it('projects catalog-validated fields on entry, recheck and cancellation without relaxing Rule limits', async () => {
    const request = trial();
    const { source, sample } = request;
    source.definition.wait!.cancel!.condition = { ...source.definition.condition! };
    for (const event of source.catalog.events)
      event.fields = [...event.fields, { id: 'memo', type: 'string', label: 'Memo', required: false }];
    const fields = { ...sample.fields, memo: 'x'.repeat(5000) };
    sample.fields = fields;
    const snapshot = { entryId: sample.eventId, fields: { ...fields } };
    request.changes = [{ ...state, current: snapshot }];
    expect(checkAutomationSource(source)).toEqual({ ok: true, issues: [] });
    const live = await prepareAutomation(source, { ...entry, fields });
    if (live.status !== 'scheduled') throw Error('Expected schedule');
    expect(checkDeadline(live.schedule, hour, snapshot).status).toBe('ready');
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'simulated' });
    const signal = { ...snapshot, event: 'reply' };
    expect(checkCancellation(live.schedule, signal).status).toBe('canceled');
    request.changes = [{ ...reply, signal }];
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'skipped', reason: 'canceled' });
    for (const invalid of [{ ...fields, memo: 1 }, { ...fields, extra: 'unknown' }])
      expect(await prepareAutomation(source, { ...entry, fields: invalid })).toMatchObject({ reason: 'invalid_input' });
    source.rules[0]!.definition.inputSchema.fields.memo = { type: 'string', required: false, nullable: false };
    expect(await runAutomationTrial(request)).toMatchObject({ reason: 'invalid_rule' });
  });

  it.each(['recheck', 'cancel'] as const)('validates a future %s before scheduling without running it', async phase => {
    const request = trial([]);
    request.until = 0;
    const { source } = request;
    const { wait } = source.definition;
    delete source.definition.condition;
    if (phase === 'cancel') {
      wait!.cancel!.condition = wait!.recheck!;
      delete wait!.recheck;
    }
    const path = phase === 'cancel' ? '/wait/cancel/condition' : '/wait/recheck';
    const rule = source.rules[0]!;
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'waiting' });
    for (const rules of [[], [rule, structuredClone(rule)], [{ ...rule, contentDigest: 'wrong' }], [{ ...rule, dependencies: [{}] }]]) {
      const broken = { ...source, rules } as AutomationTrial['source'];
      expect(checkAutomationSource(broken).issues).toEqual([{ path, reason: 'invalid_rule' }]);
      expect(await prepareAutomation(broken, entry)).toMatchObject({ reason: 'invalid_rule', conditions: [] });
      expect(await runAutomationTrial({ ...request, source: broken })).toMatchObject({ reason: 'invalid_rule' });
    }
    source.catalog.events[phase === 'cancel' ? 1 : 0]!.fields[1]!.type = 'string';
    expect(checkAutomationSource(source).issues).toEqual([{ path, reason: 'incompatible_rule_input' }]);
  });

  it.each([
    ['ready', true, true, 'simulated'],
    ['condition_failed', false, true, 'skipped'],
    ['recheck_failed', true, false, 'skipped'],
    ['missing_state', true, null, 'skipped'],
  ] as const)('agrees with live preparation and deadline checks for %s', async (outcome, pending, latest, status) => {
    const snapshot = latest === null ? null : { entryId: entry.eventId, fields: { ...entry.fields, pending: latest } };
    const request = trial([{ ...state, current: snapshot }]);
    request.sample.fields['pending'] = pending;
    const live = await prepareAutomation(request.source, { ...entry, ...request.sample });
    const result = await runAutomationTrial(request);
    expect(result.status).toBe(status);
    expect(result.path[0]).toMatchObject({ outcome: live.status, conditions: live.conditions });
    const decision = live.status === 'scheduled' ? checkDeadline(live.schedule, hour, snapshot) : live;
    expect('reason' in decision ? decision.reason : decision.status).toBe(outcome);
    if ('reason' in decision) {
      expect(result.reason).toBe(decision.reason);
      expect(result.planned).toBeUndefined();
    } else if (live.status === 'scheduled') {
      expect(result.planned).toEqual({ at: live.schedule.dueAt, input: live.schedule.plan.input,
        operation: live.schedule.plan.operation });
    }
  });

  it.each([
    ['unused', 'scheduled', 'simulated'],
    ['mapped', 'stopped', 'invalid_input'],
    ['rule', 'stopped', 'invalid_rule'],
  ])('applies the same limits as production for a long %s field', async (kind, status, outcome) => {
    const request = trial([]);
    const { definition, catalog } = request.source;
    delete definition.wait;
    if (kind !== 'rule') delete definition.condition;
    if (kind === 'unused') {
      const event = catalog.events[0]!;
      event.fields = [...event.fields, { id: 'memo', label: 'Memo', required: false, type: 'string' }];
    }
    request.sample.fields[kind === 'unused' ? 'memo' : 'record'] = 'x'.repeat(5000);
    const live = await prepareAutomation(request.source, { ...entry, ...request.sample });
    const result = await runAutomationTrial(request);
    expect(live.status).toBe(status);
    expect(result.path[0]?.outcome).toBe(live.status);
    expect(result.reason ?? result.status).toBe(outcome);
    if ('reason' in live) expect(result.reason).toBe(live.reason);
  });

  it('reports rejected JSON locations and measures the whole request in UTF-8 bytes', async () => {
    const request = trial();
    request.mock!.data = { text: 'あ' };
    const spare = 512 * 1024 - new TextEncoder().encode(JSON.stringify(request)).length;
    request.mock!.data['text'] = 'あ' + 'x'.repeat(spare);
    expect((await runAutomationTrial(request)).status).toBe('simulated');
    request.mock!.data['text'] += 'x';
    expect(await runAutomationTrial(request)).toMatchObject({
      reason: 'invalid_sample', issue: { path: '', reason: 'too_large' }, path: [],
    });
    request.mock!.data = { text: '\ud800' };
    expect(await runAutomationTrial(request)).toMatchObject({
      reason: 'invalid_sample', issue: { path: '/mock/data/text', reason: 'lone_surrogate' },
    });
  });

  it('validates each reached state before a later update can replace it', async () => {
    const invalid = { ...state, at: 1, current: { ...current, fields: { record: 'a', pending: 'yes' } } };
    const request = trial([invalid, state]);
    expect((await runAutomationTrial({ ...request, until: 0 })).status).toBe('waiting');
    const stopped = await runAutomationTrial(request);
    expect(stopped).toMatchObject({
      status: 'stopped', reason: 'invalid_input', issue: { path: '/changes/0/current/fields' },
    });
    expect(stopped.path.at(-1)).toMatchObject({ stage: 'state', at: 1, outcome: 'stopped' });
    expect(stopped.planned).toBeUndefined();
    expect((await runAutomationTrial(trial([state, { ...invalid, at: hour + 1 }]))).status).toBe('simulated');
  });

  it.each([
    [{ operation: 'other', result: 'succeeded' }, 'missing_operation_mock'],
    [{ operation: 'notify', result: 'other' }, 'invalid_mock'],
    [{ operation: 'notify', result: 'succeeded', data: [] }, 'invalid_mock'],
    [{ operation: 'notify', result: 'failed' }, 'mock_failed'],
  ])('checks the operation response only when reached (%j)', async (mock, reason) => {
    const request = trial();
    Object.assign(request, { mock });
    expect((await runAutomationTrial({ ...request, until: 1 })).status).toBe('waiting');
    expect((await runAutomationTrial({ ...request, changes: [reply] })).reason).toBe('canceled');
    expect(await runAutomationTrial(request)).toMatchObject({ status: 'stopped', reason, planned: { operation: 'notify' } });
  });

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
