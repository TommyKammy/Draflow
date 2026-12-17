import { describe, expect, it, vi } from 'vitest';
import { createAutomationHostAdapter, type AutomationHostPorts, type AutomationRecord } from '../src/index.js';
import { entry, reminder } from './reminder.js';

function fixture() {
  let row: AutomationRecord | undefined;
  const ports: AutomationHostPorts = {
    organization: entry.organization, project: entry.project,
    supports: () => true,
    read: vi.fn(async () => row),
    commit: (_, candidate) => {
      if (!row && !('rejection' in candidate)) row = structuredClone(candidate);
      return row;
    },
    accept: vi.fn(() => 'run'),
    attach: (_, __, runId) => {
      if (!row || !('schedule' in row)) throw Error('Missing reservation');
      row.runId = runId;
      return { runId, canceled: false };
    },
    cancel: vi.fn(),
  };
  return { ports, ...createAutomationHostAdapter(ports) };
}

describe('automation intake adapter', () => {
  it('takes a snapshot before the store yields and recognizes reordered JSON on replay', async () => {
    const { deliver, ports } = fixture();
    const source = reminder();
    const event = structuredClone(entry);
    const pending = deliver(source, event);
    source.definition.revision++;
    event.fields.record = 'mutated';
    const first = await pending;
    expect(first).toMatchObject({ schedule: { subject: 'a', definition: { revision: 7 } } });
    ports.supports = () => false;
    expect(await deliver(source, { ...entry, fields: { pending: true, record: 'a' } })).toEqual(first);
    await expect(deliver(source, event)).rejects.toThrow('idempotency_conflict');
    expect(ports.accept).toHaveBeenCalledTimes(1);
  });

  it('does not access the store for foreign scopes or invoke getters in events', async () => {
    const { deliver, ports } = fixture();
    const read = vi.fn(() => 'a');
    const fields = Object.defineProperty({ ...entry.fields }, 'record', { enumerable: true, get: read });
    await expect(deliver(reminder(), { ...entry, fields })).rejects.toThrow('Invalid automation event');
    await expect(deliver(reminder(), { ...entry, project: 'other' })).rejects.toThrow('Wrong scope');
    expect(read).not.toHaveBeenCalled();
    expect(ports.read).not.toHaveBeenCalled();
  });

  it('retries an unacknowledged reservation with the committed key and honors a racing cancel', async () => {
    const { deliver, ports } = fixture();
    const keys: string[] = [];
    ports.accept = schedule => {
      keys.push(schedule.plan.operationId);
      if (keys.length === 1) throw Error('response lost');
      return 'original';
    };
    ports.attach = (_, __, runId) => ({ runId, canceled: true });
    await expect(deliver(reminder(), entry)).rejects.toThrow('response lost');
    const replacement = reminder();
    replacement.definition.revision++;
    expect(await deliver(replacement, entry)).toMatchObject({ runId: 'original', schedule: { definition: { revision: 7 } } });
    expect(keys).toEqual([expect.any(String), keys[0]]);
    expect(ports.cancel).toHaveBeenCalledWith('original');
  });

  it('retries a failed cancellation on the attached run without accepting it again', async () => {
    const { deliver, ports } = fixture();
    const attach = ports.attach;
    ports.attach = async (...args) => ({ ...await attach(...args), canceled: true });
    const cancel = vi.fn(async (_runId: string) => {});
    cancel.mockRejectedValueOnce(Error('host offline'));
    ports.cancel = cancel;
    await expect(deliver(reminder(), entry)).rejects.toThrow('host offline');
    const restarted = createAutomationHostAdapter(ports);
    await expect(restarted.deliver(reminder(), entry)).resolves.toMatchObject({ runId: 'run' });
    expect(ports.accept).toHaveBeenCalledTimes(1);
    expect(cancel.mock.calls).toEqual([['run'], ['run']]);
  });

  it('never dispatches a missing commit or a mismatched winner', async () => {
    const { deliver, ports } = fixture();
    ports.commit = () => undefined;
    await expect(deliver(reminder(), entry)).rejects.toThrow('Missing committed');
    ports.commit = (_, candidate) => {
      if (!('schedule' in candidate)) throw Error('Expected schedule');
      candidate.schedule.plan.trace.project = 'other';
      return candidate;
    };
    await expect(deliver(reminder(), entry)).rejects.toThrow('Mismatched');
    expect(ports.accept).not.toHaveBeenCalled();
  });
});
