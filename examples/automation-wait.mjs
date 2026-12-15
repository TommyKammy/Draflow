// A single authorized "notify" route. The host owns the entry and outbox. Draflow owns the timer.
import { isDeepStrictEqual } from 'node:util';
import { checkCancellation, checkDeadline, prepareAutomation } from '../packages/automation/dist/index.js';
import { openAutomationHost } from './automation-host.mjs';

export function reminderWorkflow() {
  const node = (id, type, x, parameters) => ({
    id, name: id, type, typeVersion: 1, position: { x, y: 0 }, parameters,
  });
  const edge = (from, to) => ({
    id: from + '-' + to, from: { node: from, port: 'main', index: 0 }, to: { node: to, port: 'main', index: 0 },
  });
  return {
    schema: 'draflow/v1', id: 'reminder', name: 'Reminder', settings: {},
    nodes: [
      node('event', 'draflow.hostEvent', 0, {}),
      node('wait', 'draflow.wait', 200, { mode: 'time', dueAt: '={{ $json.dueAt }}' }),
      node('apply', 'draflow.hostCommand', 400, {
        commandType: 'notify', step: 'apply', operationId: '={{ $json.operationId }}', input: '={{ $json.input }}',
      }),
    ],
    connections: [edge('event', 'wait'), edge('wait', 'apply')],
  };
}

export function openReminderHost(file, organization, project, now) {
  const { db } = openAutomationHost(file, organization, project);
  db.exec(`
    CREATE TABLE IF NOT EXISTS current_entries(subject TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reminders(
      operationId TEXT PRIMARY KEY, automation TEXT NOT NULL, entryId TEXT NOT NULL,
      occurrence TEXT NOT NULL, schedule TEXT NOT NULL, runId TEXT UNIQUE,
      reason TEXT, commandId TEXT UNIQUE, UNIQUE(automation,entryId)
    );
    CREATE TABLE IF NOT EXISTS notifications(operationId TEXT PRIMARY KEY, payload TEXT NOT NULL);
  `);
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const find = operationId => db.prepare('SELECT * FROM reminders WHERE operationId=?').get(operationId);
  const lookup = (automation, entryId) =>
    db.prepare('SELECT * FROM reminders WHERE automation=? AND entryId=?').get(automation, entryId);

  // Redeliver the original outbox event until accept is acknowledged. Never reset the
  // current entry on delivery: a delayed old event must not undo a newer transition.
  async function deliver(host, source, event, parent) {
    if (host.organization !== organization || event.organization !== organization || event.project !== project)
      throw Error('Wrong scope');
    const { id, operation, wait, workflow } = source.definition;
    const occurrence = structuredClone(event);
    let row = lookup(id, occurrence.eventId);
    if (!row) {
      if (operation !== 'notify' || !wait || workflow) throw Error('Unsupported route');
      const result = await prepareAutomation(source, occurrence, parent);
      if (result.status !== 'scheduled') return result;
      const { schedule } = result;
      db.prepare(`INSERT INTO reminders(operationId,automation,entryId,occurrence,schedule)
        VALUES (?,?,?,?,?) ON CONFLICT(automation,entryId) DO NOTHING`)
        .run(schedule.plan.operationId, id, occurrence.eventId, JSON.stringify(occurrence), JSON.stringify(schedule));
      row = lookup(id, occurrence.eventId);
    }
    if (!isDeepStrictEqual(JSON.parse(row.occurrence), occurrence)) throw Error('idempotency_conflict');
    const schedule = JSON.parse(row.schedule);
    const { operationId, input } = schedule.plan;
    if (!row.runId && !row.reason) {
      const runId = host.accept('reminder', 'event', {
        key: operationId, items: [{ json: { operationId, input, dueAt: schedule.dueAt } }],
      }, { keepKey: true });
      db.prepare('UPDATE reminders SET runId=? WHERE operationId=? AND runId IS NULL').run(runId, operationId);
      row = find(operationId);
      if (row.reason === 'canceled') host.cancel(row.runId);
    }
    return { schedule, operationId, runId: row.runId };
  }

  // Both this decision and apply take the same write lock. Canceling the timer is
  // cleanup: a command already in flight still encounters the durable cancellation.
  function cancel(host, operationId, signal) {
    if (host.organization !== organization) throw Error('Wrong scope');
    const outcome = atomic(() => {
      const row = find(operationId);
      if (!row) return { status: 'ignored', reason: 'unknown_wait' };
      if (row.commandId) return { status: 'ignored', reason: 'settled' };
      const result = checkCancellation(JSON.parse(row.schedule), signal);
      if (result.status === 'canceled')
        db.prepare("UPDATE reminders SET reason='canceled' WHERE operationId=?").run(operationId);
      return result;
    });
    const row = find(operationId);
    if (outcome.status === 'canceled' && row.runId) host.cancel(row.runId);
    return outcome;
  }

  const receipt = (reason, replayed) => reason ? { status: 'refused', reason }
    : { status: 'succeeded', data: { queued: true }, replayed };
  function apply({ operationId, commandId, type, input }) {
    const row = find(operationId);
    const schedule = row && JSON.parse(row.schedule);
    if (!schedule || type !== schedule.plan.operation || !isDeepStrictEqual(input, schedule.plan.input) ||
        (row.commandId && row.commandId !== commandId)) return receipt('idempotency_conflict');
    if (row.commandId) return receipt(row.reason, true);
    let reason = row.reason;
    if (!reason) {
      const current = db.prepare('SELECT state FROM current_entries WHERE subject=?').get(schedule.subject);
      const decision = checkDeadline(schedule, now(), current ? JSON.parse(current.state) : null);
      if (decision.status === 'waiting') return { status: 'retryable' };
      if (decision.status === 'ready') {
        db.prepare('INSERT INTO notifications VALUES (?,?)').run(operationId, JSON.stringify(input));
      } else reason = decision.reason;
    }
    db.prepare('UPDATE reminders SET commandId=?,reason=? WHERE operationId=?').run(commandId, reason, operationId);
    return receipt(reason, false);
  }

  return {
    db, deliver, cancel, find,
    setCurrent(subject, state) {
      db.prepare('INSERT OR REPLACE INTO current_entries VALUES (?,?)').run(subject, JSON.stringify(state));
    },
    commands: {
      async execute(command) { return atomic(() => apply(command)); },
      async result({ type, commandId }) {
        const row = db.prepare('SELECT reason FROM reminders WHERE commandId=?').get(commandId);
        return type === 'notify' && row ? receipt(row.reason, true) : { status: 'unknown' };
      },
    },
  };
}
