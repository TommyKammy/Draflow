import { describe, it, expect } from 'vitest';
import { prepareAutomation, checkCancellation, checkDeadline } from '../src/index.js';
import { entry, reminder } from './reminder.js';

describe('automation scheduling', () => {
  it('assigns one operation key to a skipped and a scheduled candidate for the same entry', async () => {
    const source = reminder();
    const occurrence = { ...entry, fields: { ...entry.fields, pending: false } };
    const skip = await prepareAutomation(source, occurrence);
    delete source.definition.condition;
    source.definition.revision++;
    const start = await prepareAutomation(source, occurrence);
    if (start.status !== 'scheduled') throw Error('Expected a schedule');
    expect(skip).toMatchObject({ status: 'skipped', operationId: start.schedule.plan.operationId,
      trace: { revision: 7, eventId: entry.eventId, path: ['remind'] } });
  });

  it('pins the publication, resolves bindings once and evaluates latest state at the deadline', async () => {
    const source = reminder();
    const result = await prepareAutomation(source, entry);
    if (result.status !== 'scheduled') throw Error(JSON.stringify(result));
    source.definition.revision++;
    source.rules[0]!.contentDigest = 'changed';
    const schedule = JSON.parse(JSON.stringify(result.schedule));
    expect(schedule).toMatchObject({
      dueAt: 3600000, definition: { revision: 7 }, subject: 'a',
      plan: { input: { record: 'a', pending: false }, trace: { eventId: 'first', revision: 7 } },
    });
    const state = { entryId: 'first', fields: entry.fields };
    expect(checkDeadline(schedule, 3599999, null).status).toBe('waiting');
    expect(checkDeadline(schedule, 3600000, state).status).toBe('ready');
    expect(checkDeadline(schedule, 3600001, null)).toMatchObject({ reason: 'missing_state' });
    expect(checkDeadline(schedule, 3600001, { ...state, entryId: 'second' })).toMatchObject({ reason: 'entry_changed' });
    expect(checkDeadline(schedule, 3600001, { ...state, fields: { record: 'b', pending: true } }))
      .toMatchObject({ reason: 'subject_changed' });
    expect(checkDeadline(schedule, 3600001, { ...state, fields: { record: 'a', pending: false } }))
      .toMatchObject({ reason: 'recheck_failed', conditions: [{ result: 'false' }] });
  });

  it('requires matching entry, subject, event and pinned cancellation condition', async () => {
    const source = reminder();
    source.definition.wait!.cancel!.condition = source.definition.condition!;
    const result = await prepareAutomation(source, entry);
    if (result.status !== 'scheduled') throw Error(JSON.stringify(result));
    const signal = { event: 'reply', entryId: 'first', fields: entry.fields };
    const cancel = (changes: Partial<typeof signal>) => checkCancellation(result.schedule, { ...signal, ...changes });
    expect(cancel({ event: 'other' })).toMatchObject({ reason: 'different_event' });
    expect(cancel({ entryId: 'second' })).toMatchObject({ reason: 'different_entry' });
    expect(cancel({ fields: { record: 'b', pending: true } })).toMatchObject({ reason: 'different_subject' });
    expect(cancel({ fields: { record: 'a', pending: false } })).toMatchObject({ reason: 'cancel_condition_failed' });
    expect(cancel({})).toMatchObject({ status: 'canceled', conditions: [{ result: 'true' }] });
  });

  it('rejects accessor fields without evaluating them, including state and cancellation inputs', async () => {
    const fields = { get record(): string { throw Error('getter executed'); }, pending: true };
    const source = reminder();
    expect(await prepareAutomation(source, { ...entry, fields })).toMatchObject({ reason: 'invalid_input' });
    const result = await prepareAutomation(source, entry);
    if (result.status !== 'scheduled') throw Error('Expected a schedule');
    const state = { entryId: entry.eventId, fields };
    expect(checkDeadline(result.schedule, 3600000, state)).toMatchObject({ reason: 'invalid_input' });
    expect(checkCancellation(result.schedule, { ...state, event: 'reply' })).toMatchObject({ reason: 'invalid_input' });
  });

  it('rejects bad clocks, missing pins, invalid fields, oversized commands and failed entry conditions', async () => {
    const source = reminder();
    expect(await prepareAutomation(source, { ...entry, occurredAt: Number.MAX_SAFE_INTEGER }))
      .toMatchObject({ reason: 'invalid_deadline' });
    expect(await prepareAutomation({ ...source, rules: [] }, entry)).toMatchObject({ reason: 'invalid_rule' });
    expect(await prepareAutomation(source, { ...entry, fields: {} })).toMatchObject({ reason: 'invalid_input' });
    expect(await prepareAutomation(source, { ...entry, fields: { pending: false, record: 'x' } }))
      .toMatchObject({ reason: 'condition_failed' });
    delete source.definition.condition;
    expect(await prepareAutomation(source, { ...entry, fields: { pending: true, record: 'x'.repeat(5000) } }))
      .toMatchObject({ reason: 'invalid_input' });
  });
});
