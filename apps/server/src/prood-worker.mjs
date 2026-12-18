// Optional two-checkout deployment entry point. Prood owns the outbox, roles and business operations.
//
// Phase 8 business runs come from Prood's outbox, as before. Once Prood's application exports
// `createDraflowHostAdapter` (I1a plan 6, row 8), the same worker also drives host workflows
// (I1a-01c-P): its approval records, business commands and workflow delivery queue are the
// worker's adapters, and both kinds of run share one ledger and its `all` lane (D-I2). The
// workflow an `operation.requested` event starts must be published and active in the ledger.
// DRAFLOW_WORKFLOW_ROUTES names it for each operation type as JSON,
// `{ "<operationType>": { "workflowId": "…", "triggerNodeId": "…" } }` (I1b plan D-B2).
// Without it the worker runs Phase 8 business runs only, and says so.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { QueueFull } from '../dist/sqlite.js';
import { NodeHost } from '../dist/host.js';
import { WorkflowWorker } from '../dist/workflow-worker.js';
import { SqliteDecisionArchive, checkAuditOptions } from '../dist/decision-audit.js';

// Only a trusted embedding may inject an archive. The CLI accepts a private
// file path, never executable configuration or an external verification URL.
function auditPolicy(config, ledgerPath, recordedRuleNode) {
  const { workflowIds, buildId, retentionMs, maxBytes, archivePath, archive } = config ?? {};
  if (!Array.isArray(workflowIds) || !workflowIds.length ||
      workflowIds.some(id => typeof id !== 'string' || !id.trim()) || typeof buildId !== 'string')
    throw Error('Expected decision audit workflowIds and buildId');
  const policy = { workflowIds, buildId, retentionMs, maxBytes, recordedRuleNode };
  checkAuditOptions(policy);
  if (archive !== undefined) {
    if (archivePath !== undefined || typeof archive?.get !== 'function' || typeof archive?.put !== 'function')
      throw Error('Provide one decision archive');
    return { decisionAudit: { ...policy, archive } };
  }
  if (typeof archivePath !== 'string' || !archivePath.trim() || archivePath === ':memory:' ||
      resolve(archivePath) === resolve(ledgerPath))
    throw Error('Expected a separate persistent decision archivePath');
  const owned = new SqliteDecisionArchive(archivePath);
  return { decisionAudit: { ...policy, archive: owned }, owned };
}

/**
 * Trusted in-process wiring, shared with the deployed CLI. Pass Prood's normal
 * dependencies (including its authorization evaluator) and authenticated actors.
 * The application owns the database and any archive it supplies directly.
 */
export async function createProodWorker({
  application, deps, organization, ledgerPath, routes, shared, decisionAudit, onWorkerError,
}) {
  const work = application.createWorkUseCases(deps);
  const business = {
    prepare: (...args) => work.prepareAutomation(...args),
    execute: (...args) => work.executeAutomation(...args),
    // A missing receipt can mean review. Only Prood can attest absence.
    ...(typeof work.lookupBusinessReceipt === 'function' && {
      lookupReceipt: request => work.lookupBusinessReceipt(request),
    }),
  };
  if (!routes || typeof application.createDraflowHostAdapter !== 'function') {
    if (decisionAudit !== undefined) throw Error('Decision audit requires Prood host workflows and routes');
    const host = new NodeHost(ledgerPath, {
      organization,
      businessOnly: true,
      registry: new NodeRegistry().registerAll(standardNodes),
      ...(shared && { shared: { ...shared, organization } }),
      executeBusiness: business.execute,
      prepareBusiness: business.prepare,
      lookupBusinessReceipt: business.lookupReceipt,
      onWorkerError,
    });
    return { host, close: () => host.close() };
  }

  const { resolveRule, ...adapter } = application.createDraflowHostAdapter(deps, organization);
  // Only this optional entry point loads the rule node. Replay receives no live resolver.
  const rules = resolveRule ? await import('@draflow/rule-node') : undefined;
  const nodes = rules ? [rules.createRuleEvaluateNode({ resolve: resolveRule })] : [];
  const approvals = decisionAudit !== undefined ? application.createWorkflowApprovalUseCases?.(deps) : undefined;
  const { decisionAudit: policy, owned } = decisionAudit === undefined
    ? {} : auditPolicy(decisionAudit, ledgerPath, rules?.createRecordedRuleNode);
  let worker;
  try {
    worker = new WorkflowWorker({
      ledgerPath, organization, adapter, nodes, routes, shared, business,
      onDeliveryError: () => console.error('Workflow delivery failed; it comes again'),
      host: { onWorkerError, decisionAudit: policy },
    });
  } catch (error) {
    owned?.close();
    throw error;
  }

  // Expired documents are already unreadable. Also reclaim abandoned snapshots.
  const prune = () => {
    try { owned.prune(); } catch { console.error('Decision archive cleanup failed'); }
  };
  const cleanup = owned && setInterval(prune, 3_600_000).unref();
  if (owned) prune();
  return {
    worker, host: worker.host,
    async verifyDraflowDecision(actor, runId, revision) {
      if (typeof approvals?.verifyDraflowDecision !== 'function')
        return { status: 'unavailable', reason: 'missing' };
      return approvals.verifyDraflowDecision(actor, organization, worker.host, runId, revision);
    },
    async close() {
      clearInterval(cleanup);
      try { await worker.close(); } finally { owned?.close(); }
    },
  };
}

async function main() {
  const [proodRoot, organization, ledgerPath] = process.argv.slice(2);
  if (!proodRoot || !organization || !ledgerPath)
    throw Error('Usage: node apps/server/src/prood-worker.mjs PROOD_CHECKOUT WORKSPACE_ID DRAFLOW_SQLITE_PATH');
  const load = (file) => import(pathToFileURL(resolve(proodRoot, file)).href);
  const { selectDatabaseClient } = await load('apps/server/dist/index.js');
  const application = await load('packages/application/dist/index.js');
  const routes = process.env.DRAFLOW_WORKFLOW_ROUTES ? JSON.parse(process.env.DRAFLOW_WORKFLOW_ROUTES) : undefined;
  const decisionAudit = process.env.DRAFLOW_DECISION_AUDIT ? JSON.parse(process.env.DRAFLOW_DECISION_AUDIT) : undefined;
  const shared = process.env.DRAFLOW_POSTGRES_URL ? { connectionString: process.env.DRAFLOW_POSTGRES_URL } : undefined;
  const db = selectDatabaseClient();
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort());
  let runtime;
  let workflows;
  try {
    await db.migrate();
    const deps = { uow: db.uow, idGenerator: application.createSystemIdGenerator(), clock: { now: () => new Date() } };
    if (typeof application.createDraflowHostAdapter === 'function' && !routes)
      console.error('DRAFLOW_WORKFLOW_ROUTES is not set: running Phase 8 business runs only, no host workflows');
    runtime = await createProodWorker({
      application, deps, organization, ledgerPath, routes, shared, decisionAudit,
      onWorkerError() {
        process.exitCode = 1;
        stop.abort();
      },
    });
    workflows = runtime.worker?.run(stop.signal);
    while (!stop.signal.aborted) {
      let sent;
      try {
        sent = await application.deliverNext(deps, organization, d => runtime.host.acceptBusiness(d));
      } catch (error) {
        if (!(error instanceof QueueFull)) throw error;
        // The unconfirmed lease can be reclaimed after capacity becomes available.
      }
      if (!sent) await delay(250);
    }
  } finally {
    stop.abort();
    try {
      try { await workflows; } finally { await runtime?.close(); }
    } finally {
      await db.close();
    }
  }
}

// Older Node 22 releases lack import.meta.main.
if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) await main();
