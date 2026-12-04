// Optional two-checkout deployment entry point. Prood owns the outbox, roles and business operations.
//
// Phase 8 business runs come from Prood's outbox, as before. Once Prood's application exports
// `createDraflowHostAdapter` (I1a plan 6, row 8), the same worker also drives host workflows
// (I1a-01c-P): its approval records, business commands and workflow delivery queue are the
// worker's adapters, and both kinds of run share one ledger and its `all` lane (D-I2). The
// workflow an `operation.requested` event starts must be published and active in the ledger.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { QueueFull } from '../dist/sqlite.js';
import { NodeHost } from '../dist/host.js';
import { WorkflowWorker } from '../dist/workflow-worker.js';

const [proodRoot, organization, ledgerPath] = process.argv.slice(2);
if (!proodRoot || !organization || !ledgerPath)
  throw Error('Usage: node apps/server/src/prood-worker.mjs PROOD_CHECKOUT WORKSPACE_ID DRAFLOW_SQLITE_PATH');
const load = (file) => import(pathToFileURL(resolve(proodRoot, file)).href);
const { selectDatabaseClient } = await load('apps/server/dist/index.js');
const { createWorkUseCases, createSystemIdGenerator, deliverNext, createDraflowHostAdapter } = await load(
  'packages/application/dist/index.js',
);
const db = selectDatabaseClient();
let host;
let worker;
let workflows;
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.abort());
try {
  await db.migrate();
  const deps = { uow: db.uow, idGenerator: createSystemIdGenerator(), clock: { now: () => new Date() } };
  const work = createWorkUseCases(deps);
  const shared = process.env.DRAFLOW_POSTGRES_URL && { connectionString: process.env.DRAFLOW_POSTGRES_URL };
  const onWorkerError = () => {
    process.exitCode = 1;
    stop.abort();
  };
  const business = {
    prepare: (...args) => work.prepareAutomation(...args),
    execute: (...args) => work.executeAutomation(...args),
  };
  if (typeof createDraflowHostAdapter === 'function') {
    const { resolveRule, ...adapter } = createDraflowHostAdapter(deps, organization);
    // Rule Evaluate, for workflows that route by a host's published rule. The server declares
    // no dependency on it (rule-node boundary); this entry point alone may load it.
    const nodes = resolveRule ? [(await import('@draflow/rule-node')).createRuleEvaluateNode({ resolve: resolveRule })] : [];
    worker = new WorkflowWorker({
      ledgerPath,
      organization,
      adapter,
      nodes,
      start: {
        workflowId: process.env.DRAFLOW_WORKFLOW_ID ?? 'due-change',
        triggerNodeId: process.env.DRAFLOW_TRIGGER_NODE_ID ?? 'request',
      },
      ...(shared && { shared }),
      business,
      onDeliveryError: (error) => console.error('Workflow delivery failed; it comes again', error),
      host: { onWorkerError },
    });
    host = worker.host;
    workflows = worker.run(stop.signal);
  } else {
    host = new NodeHost(ledgerPath, {
      organization,
      businessOnly: true,
      registry: new NodeRegistry().registerAll(standardNodes),
      ...(shared && { shared: { ...shared, organization } }),
      executeBusiness: business.execute,
      prepareBusiness: business.prepare,
      onWorkerError,
    });
  }
  while (!stop.signal.aborted) {
    let sent;
    try {
      sent = await deliverNext(deps, organization, (d) => host.acceptBusiness(d));
    } catch (error) {
      if (!(error instanceof QueueFull)) throw error;
      // The unconfirmed lease can be reclaimed after capacity becomes available.
    }
    if (!sent) await delay(250);
  }
} finally {
  try {
    stop.abort();
    await workflows;
    await (worker ?? host)?.close();
  } finally {
    await db.close();
  }
}
