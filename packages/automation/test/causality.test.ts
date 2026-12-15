import { describe, expect, it } from 'vitest';
import { planAutomationRun, type AutomationCause } from '../src/index.js';

const cause: AutomationCause = { organization: 'org', project: 'p', eventId: 'entry', parentRunId: null };
const a = { id: 'A', revision: 1, operation: 'increment' };
const b = { ...a, id: 'B' };
const input = { recordId: 'x', amount: 1 };

describe('automation causality', () => {
  it('stops repeated automation IDs across revisions without poisoning siblings or independent events', async () => {
    const first = await planAutomationRun(cause, a, input);
    const parent = { runId: 'runA', trace: first.trace };
    const next = { ...cause, eventId: 'changed', parentRunId: 'runA' };
    const direct = await planAutomationRun(next, { ...a, revision: 2 }, input, parent);
    expect(direct).toMatchObject({ status: 'stopped', reason: 'cycle', trace: { path: ['A', 'A'] } });
    const second = await planAutomationRun(next, b, input, parent);
    expect(second.status).toBe('start');
    expect(first.trace.path).toEqual(['A']);
    const indirect = await planAutomationRun({ ...next, eventId: 'again', parentRunId: 'runB' }, a, input,
      { runId: 'runB', trace: second.trace });
    expect(indirect).toMatchObject({
      status: 'stopped', reason: 'cycle',
      trace: { rootEventId: 'entry', parentRunId: 'runB', eventId: 'again', path: ['A', 'B', 'A'] },
    });
    const fresh = await planAutomationRun({ ...cause, eventId: 'entry2' }, a, input);
    expect(fresh.status).toBe('start');
    expect(fresh.operationId).not.toBe(first.operationId);
  });

  it('keeps the same key for reordered input, but compares changed arguments and revision separately', async () => {
    const original = await planAutomationRun(cause, a, input);
    expect(await planAutomationRun(cause, a, { amount: 1, recordId: 'x' })).toEqual(original);
    for (const changed of [
      await planAutomationRun(cause, a, { ...input, amount: 2 }),
      await planAutomationRun(cause, { ...a, revision: 2 }, input),
      await planAutomationRun(cause, { ...a, operation: 'decrement' }, input),
    ]) {
      expect(changed.operationId).toBe(original.operationId);
      expect(changed.fingerprint).not.toBe(original.fingerprint);
    }
    for (const other of [
      await planAutomationRun(cause, b, input),
      await planAutomationRun({ ...cause, project: 'q' }, a, input),
      await planAutomationRun({ ...cause, organization: 'other' }, a, input),
    ]) expect(other.operationId).not.toBe(original.operationId);
  });

  it('snapshots the resolved input before asynchronous hashing', async () => {
    const mutable = { ...input };
    const pending = planAutomationRun(cause, a, mutable);
    mutable.amount = 10;
    expect(await pending).toEqual(await planAutomationRun(cause, a, input));
  });

  it('fails closed when a derived event has no matching committed parent', async () => {
    const child = { ...cause, eventId: 'changed', parentRunId: 'runA' };
    const parent = { runId: 'runA', trace: (await planAutomationRun(cause, a, input)).trace };
    await expect(planAutomationRun(child, b, input)).rejects.toThrow(/parent/);
    await expect(planAutomationRun(cause, b, input, parent)).rejects.toThrow(/parent/);
    await expect(planAutomationRun(child, b, input, { ...parent, runId: 'x' })).rejects.toThrow(/parent/);
    await expect(planAutomationRun({ ...child, project: 'other' }, b, input, parent)).rejects.toThrow(/parent/);
    await expect(planAutomationRun({ ...child, organization: 'other' }, b, input, parent)).rejects.toThrow(/parent/);
  });
});
