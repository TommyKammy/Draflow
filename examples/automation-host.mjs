// Reference host for one organization/project and one published increment workflow.
// The application owns its own SQLite database, separate from Draflow's ledger.
// See docs/automation-causality.md and apps/server/test/automation.test.mjs.
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { planAutomationRun } from '../packages/automation/dist/index.js';

export function openAutomationHost(file, organization, project) {
  if (![organization, project].every(id => typeof id === 'string' && id.trim()))
    throw new TypeError('Expected organization and project');
  const db = new DatabaseSync(file);
  // Bind the file once, including when two processes open a new file at the same time.
  db.exec(`PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS scope(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), organization TEXT NOT NULL, project TEXT NOT NULL
    )`);
  db.prepare('INSERT INTO scope VALUES (1,?,?) ON CONFLICT(singleton) DO NOTHING').run(organization, project);
  const scope = db.prepare('SELECT organization,project FROM scope WHERE singleton=1').get();
  if (scope.organization !== organization || scope.project !== project) {
    db.close();
    throw Error('Automation host scope mismatch');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS counters(recordId TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS plans(
      operationId TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
      trace TEXT NOT NULL, recordId TEXT NOT NULL, reason TEXT, runId TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS receipts(
      commandId TEXT PRIMARY KEY, operationId TEXT UNIQUE NOT NULL REFERENCES plans(operationId),
      result TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbox(
      eventId TEXT PRIMARY KEY, recordId TEXT NOT NULL, parentRunId TEXT REFERENCES plans(runId)
    );
  `);

  // A derived event always names the run whose business update emitted it.
  function emit(recordId, parentRunId) {
    const eventId = randomUUID();
    db.prepare('INSERT INTO outbox VALUES (?,?,?)').run(eventId, recordId, parentRunId);
    return eventId;
  }

  async function deliver(host, eventId, definition) {
    if (host.organization !== organization || definition.operation !== 'increment') throw Error('Wrong route');
    const { recordId, parentRunId } = db.prepare('SELECT * FROM outbox WHERE eventId=?').get(eventId);
    const parent = parentRunId && db.prepare('SELECT trace FROM plans WHERE runId=?').get(parentRunId);
    const plan = await planAutomationRun(
      { organization, project, eventId, parentRunId }, definition, { recordId },
      parent ? { runId: parentRunId, trace: JSON.parse(parent.trace) } : undefined,
    );

    // Reserving before accept prevents a changed input from silently finding a previous
    // run by event key. A crash on either side of accept leaves the event redeliverable.
    const { operationId, fingerprint, trace } = plan;
    db.prepare(`INSERT INTO plans(operationId,fingerprint,trace,recordId,reason) VALUES (?,?,?,?,?)
      ON CONFLICT(operationId) DO NOTHING`).run(operationId, fingerprint, JSON.stringify(trace), recordId, plan.reason ?? null);
    const saved = db.prepare('SELECT fingerprint,runId FROM plans WHERE operationId=?').get(operationId);
    if (saved.fingerprint !== fingerprint) throw Error('idempotency_conflict');
    if (plan.status === 'stopped') return plan;
    if (saved.runId) return { ...plan, runId: saved.runId };
    const runId = host.accept('increment', 'event', {
      key: operationId,
      items: [{ json: { operationId, recordId } }],
    }, { keepKey: true });
    db.prepare('UPDATE plans SET runId=? WHERE operationId=? AND runId IS NULL').run(runId, operationId);
    return { ...plan, runId };
  }

  const success = (data, replayed) => ({ status: 'succeeded', data, replayed });
  function apply({ type, operationId, commandId, input }) {
    const plan = db.prepare('SELECT * FROM plans WHERE operationId=?').get(operationId);
    if (type !== 'increment' || !plan || plan.reason || plan.recordId !== input.recordId || Object.keys(input).length !== 1)
      return { status: 'refused', reason: 'idempotency_conflict' };
    // A worker can pick up a run before deliver persists its ID. Wait for redelivery.
    if (!plan.runId) return { status: 'retryable' };
    const previous = db.prepare('SELECT * FROM receipts WHERE commandId=? OR operationId=?').get(commandId, operationId);
    if (previous) {
      if (previous.commandId !== commandId || previous.operationId !== operationId)
        return { status: 'refused', reason: 'idempotency_conflict' };
      return success(JSON.parse(previous.result), true);
    }
    // A real host checks the actor's grants and current business state here.
    const { value } = db.prepare(`INSERT INTO counters VALUES (?,1)
      ON CONFLICT(recordId) DO UPDATE SET value=value+1 RETURNING value`).get(plan.recordId);
    const data = { value, eventId: emit(plan.recordId, plan.runId) };
    db.prepare('INSERT INTO receipts VALUES (?,?,?)').run(commandId, operationId, JSON.stringify(data));
    return success(data, false);
  }

  return {
    db,
    emitIndependent: recordId => emit(recordId, null),
    deliver,
    commands: {
      async execute(command) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const outcome = apply(command);
          db.exec('COMMIT');
          return outcome;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      async result({ type, commandId }) {
        const row = db.prepare('SELECT result FROM receipts WHERE commandId=?').get(commandId);
        return type === 'increment' && row ? success(JSON.parse(row.result), true) : { status: 'unknown' };
      },
    },
  };
}
