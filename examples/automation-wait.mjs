// A single "notify" route. The host owns permissions, entries and the outbox. Draflow owns the timer.
import { isDeepStrictEqual } from 'node:util';
import { checkCancellation, checkDeadline, createAutomationHostAdapter } from '../packages/automation/dist/index.js';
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
    CREATE TABLE IF NOT EXISTS reminder_stops(
      automation TEXT NOT NULL, entryId TEXT NOT NULL, occurrence TEXT NOT NULL,
      decision TEXT NOT NULL, PRIMARY KEY(automation,entryId)
    );
    CREATE TABLE IF NOT EXISTS reminder_rejections(
      automation TEXT NOT NULL, entryId TEXT NOT NULL, revision INTEGER NOT NULL,
      reason TEXT NOT NULL, observedAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders(
      operationId TEXT PRIMARY KEY, automation TEXT NOT NULL, entryId TEXT NOT NULL,
      occurrence TEXT NOT NULL, schedule TEXT NOT NULL, runId TEXT UNIQUE,
      reason TEXT, commandId TEXT UNIQUE, UNIQUE(automation,entryId)
    );
    CREATE TABLE IF NOT EXISTS notifications(operationId TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notify_grants(automation TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS reminder_audit(
      operationId TEXT PRIMARY KEY, automation TEXT NOT NULL, revision INTEGER NOT NULL,
      outcome TEXT NOT NULL, decidedAt INTEGER NOT NULL
    );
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
  function lookup(automation, entryId) {
    return db.prepare('SELECT * FROM reminders WHERE automation=? AND entryId=?').get(automation, entryId)
      ?? db.prepare('SELECT * FROM reminder_stops WHERE automation=? AND entryId=?').get(automation, entryId);
  }
  function audit(row, revision, outcome) {
    db.prepare('INSERT INTO reminder_audit VALUES (?,?,?,?,?)')
      .run(row.operationId, row.automation, revision, outcome, now());
  }

  function read({ automationId, eventId }) {
    const row = lookup(automationId, eventId);
    if (!row) return undefined;
    const occurrence = JSON.parse(row.occurrence);
    if (row.decision) return { occurrence, decision: JSON.parse(row.decision) };
    return { occurrence, schedule: JSON.parse(row.schedule), runId: row.runId, settled: row.reason !== null };
  }

  function commit(key, candidate) {
    return atomic(() => {
      const winner = read(key);
      if (winner) return winner;
      const { automationId: automation, eventId } = key;
      if ('rejection' in candidate) {
        db.prepare('INSERT INTO reminder_rejections VALUES (?,?,?,?,?)')
          .run(automation, eventId, candidate.revision, candidate.rejection.reason, now());
        return undefined;
      }
      const occurrence = JSON.stringify(candidate.occurrence);
      if ('schedule' in candidate) {
        const { schedule } = candidate;
        db.prepare('INSERT INTO reminders(operationId,automation,entryId,occurrence,schedule) VALUES (?,?,?,?,?)')
          .run(schedule.plan.operationId, automation, eventId, occurrence, JSON.stringify(schedule));
      } else {
        const { decision } = candidate;
        db.prepare('INSERT INTO reminder_stops(automation,entryId,occurrence,decision) VALUES (?,?,?,?)')
          .run(automation, eventId, occurrence, JSON.stringify(decision));
        audit({ operationId: decision.operationId, automation }, decision.revision, decision.reason);
      }
      return read(key);
    });
  }

  // Redeliver the original outbox event until delivery (including cancellation) succeeds. Never reset the
  // current entry on delivery: a delayed old event must not undo a newer transition.
  async function deliver(host, source, event, parent) {
    if (host.organization !== organization) throw Error('Wrong scope');
    return createAutomationHostAdapter({
      organization, project, read, commit,
      supports({ definition: d }) { return d.operation === 'notify' && !!d.wait && !d.workflow; },
      accept({ plan: { operationId, input }, dueAt }) {
        return host.accept('reminder', 'event', {
          key: operationId, items: [{ json: { operationId, input, dueAt } }],
        }, { keepKey: true });
      },
      attach(_key, operationId, runId) {
        db.prepare('UPDATE reminders SET runId=? WHERE operationId=? AND runId IS NULL').run(runId, operationId);
        const row = find(operationId);
        return { runId: row.runId, canceled: row.reason === 'canceled' };
      },
      async cancel(runId) { await host.cancel(runId); },
    }).deliver(source, event, parent);
  }

  // Both this decision and apply take the same write lock. Canceling the timer is
  // cleanup: a command already in flight still encounters the durable cancellation.
  function cancel(host, operationId, signal) {
    if (host.organization !== organization) throw Error('Wrong scope');
    const outcome = atomic(() => {
      const row = find(operationId);
      if (!row) return { status: 'ignored', reason: 'unknown_wait' };
      if (row.commandId) return { status: 'ignored', reason: 'settled' };
      const schedule = JSON.parse(row.schedule);
      const result = checkCancellation(schedule, signal);
      if (result.status === 'canceled' && !row.reason) {
        db.prepare("UPDATE reminders SET reason='canceled' WHERE operationId=?").run(operationId);
        audit(row, schedule.definition.revision, 'canceled');
      }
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
        // The service account's grant is live even though the publication is pinned.
        if (db.prepare('SELECT 1 FROM notify_grants WHERE automation=?').get(row.automation)) {
          db.prepare('INSERT INTO notifications VALUES (?,?)').run(operationId, JSON.stringify(input));
        } else reason = 'permission_denied';
      } else reason = decision.reason;
      audit(row, schedule.definition.revision, reason ?? 'queued');
    }
    db.prepare('UPDATE reminders SET commandId=?,reason=? WHERE operationId=?').run(commandId, reason, operationId);
    return receipt(reason, false);
  }

  return {
    db, deliver, cancel, find,
    // Administrative setup only. Never infer a grant from the event or the draft.
    setNotifyPermission(automation, allowed) {
      db.prepare(allowed === true ? 'INSERT OR IGNORE INTO notify_grants VALUES (?)'
        : 'DELETE FROM notify_grants WHERE automation=?').run(automation);
    },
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
