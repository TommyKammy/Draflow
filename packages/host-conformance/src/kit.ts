import { createHash } from 'node:crypto';
import type { ApprovalCreateRequest } from './approval.js';
import type { Change, ConformanceHost, PolicyRef, Scene } from './contract.js';

/**
 * The operation types of the businesses the kit checks a host with (I1b plan D-B2): the
 * due-date change of I1a, and the agent's change set of I1b. The contract types name no
 * business; these cases and the test host do.
 */
export const REFERENCE_OPERATIONS = { dueChange: 'task.dueChange', changeSet: 'agent.taskChangeSet' } as const;

/** Most changes one change set may hold. */
export const MAX_CHANGE_SET_SIZE = 20;

/** The contracts the kit checks. */
export const CONFORMANCE_CONTRACTS = ['approval-record', 'business-update', 'workflow-delivery', 'host-command', 'rule-publication'] as const;
export type ConformanceContract = (typeof CONFORMANCE_CONTRACTS)[number];

/** One check the kit runs against a host. It throws when the host breaks the contract. */
export interface ConformanceCase {
  /** Stable, for reports and for selecting cases. */
  id: string;
  contract: ConformanceContract;
  /**
   * The acceptance conditions it covers: H-A IDs from proposal 7.9, S, X and I IDs from 14.2,
   * `8.3` for the Phase 8.3 receipt contract it keeps from regressing, D-I IDs for the
   * I1a plan decisions it checks, B and D-B IDs from the I1b plan, and R IDs from 14.2 and
   * D-R2 IDs from the R2 plan.
   */
  covers: readonly string[];
  title: string;
  /** Host capabilities it needs. Without them the case is skipped, not failed. */
  needs?: readonly (
    | 'faults'
    | 'multiApproval'
    | 'workflowDelivery'
    | 'commands'
    | 'changeSets'
    | 'rulePublication'
    | 'sendBack'
    | 'reassignment'
    | 'delegation'
    | 'races'
    | 'ruleEditing'
  )[];
  run(host: ConformanceHost): Promise<void>;
}

export interface ConformanceResult {
  id: string;
  contract: ConformanceContract;
  covers: readonly string[];
  title: string;
  status: 'passed' | 'failed' | 'skipped';
  /** Why the case failed: its own error first, else the host's failure to open or close. */
  error?: unknown;
  /** The host's `close` failed. A case whose host cannot be closed fails. */
  cleanupError?: unknown;
}

/** Whether a host can run a case, and why not. */
export function unsupported(host: ConformanceHost, check: ConformanceCase): string | undefined {
  if (check.needs?.includes('faults') && !host.faults) return 'the host has no fault injection';
  if (check.needs?.includes('multiApproval') && !host.multiApproval) return 'the host approves with one approver only';
  if (check.needs?.includes('workflowDelivery') && !host.workflowDelivery) return 'the host has no workflow delivery queue';
  if (check.needs?.includes('commands') && !host.commands) return 'the host runs no business commands for Draflow';
  if (check.needs?.includes('changeSets') && !host.changeSets) return 'the host holds no change sets for approval';
  if (check.needs?.includes('rulePublication') && !host.rulePublication) return 'the host publishes no rule definitions';
  if (check.needs?.includes('sendBack') && !host.sendBack) return 'the host takes no send-back';
  if (check.needs?.includes('reassignment') && !host.reassignment) return 'the host reassigns no approval assignment';
  if (check.needs?.includes('delegation') && !host.delegation) return 'the host takes no delegated answer';
  if (check.needs?.includes('races') && !host.races) return 'the host cannot stop an apply for the kit';
  if (check.needs?.includes('ruleEditing') && !host.rulePublication?.prepareEditor)
    return 'the host has no role that edits rule definitions without publishing them';
  return undefined;
}

/**
 * Runs cases against hosts from `open`, one fresh host per case, and reports each. It
 * never throws: a case that fails, a host that cannot be opened and a host that cannot
 * be closed are each reported on their case, and the run goes on. A test runner can
 * instead register each case itself from `conformanceCases`.
 */
export async function runConformance(
  open: () => ConformanceHost | Promise<ConformanceHost>,
  cases: readonly ConformanceCase[],
): Promise<ConformanceResult[]> {
  const results: ConformanceResult[] = [];
  for (const check of cases) {
    const { id, contract, covers, title } = check;
    const result: ConformanceResult = { id, contract, covers, title, status: 'passed' };
    let host: ConformanceHost | undefined;
    try {
      host = await open();
      if (unsupported(host, check)) result.status = 'skipped';
      else await check.run(host);
    } catch (error) {
      result.status = 'failed';
      result.error = error;
    }
    try {
      await host?.close?.();
    } catch (error) {
      result.cleanupError = error;
      if (result.status !== 'failed') result.error = error;
      result.status = 'failed';
    }
    results.push(result);
  }
  return results;
}

const signal = () => new AbortController().signal;

/** What Draflow would send to create the approval request of an operation. */
export function createRequest(
  scene: Scene,
  operationId: string,
  overrides: Partial<ApprovalCreateRequest> & { policy?: PolicyRef } = {},
): ApprovalCreateRequest {
  const { policy = scene.policy, ...rest } = overrides;
  return {
    tenantId: scene.tenantId,
    operationId,
    approvalStepId: scene.approvalStepId,
    occurrence: 1,
    policyId: policy.id,
    policyRevision: policy.revision,
    runId: 'run-conformance',
    nodeId: 'approval',
    ...rest,
  };
}

/** A stable key for a request, standing in for Draflow's derived key. */
export const keyFor = (request: ApprovalCreateRequest) =>
  ['conformance', request.tenantId, request.operationId, request.approvalStepId, request.occurrence].join(':');

/** A scene with one open operation and its pending request. */
export async function pendingRequest(host: ConformanceHost, value = '2027-02-15') {
  const scene = await host.setup();
  const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value });
  const request = createRequest(scene, operationId);
  const created = await host.approvals(scene.tenantId).create(request, keyFor(request), signal());
  if (created.status !== 'created') throw new Error(`Expected the request to be created, got ${JSON.stringify(created)}`);
  return { scene, operationId, request, requestId: created.requestId, createdAt: host.clock.now() };
}

/** A scene with one operation whose request the approver has approved. */
export async function approvedRequest(host: ConformanceHost, value = '2027-02-15') {
  const pending = await pendingRequest(host, value);
  const { scene, requestId } = pending;
  const answered = await host.answer({
    tenantId: scene.tenantId,
    actor: scene.approver,
    requestId,
    answer: 'approve',
    requestKey: 'answer-' + requestId,
  });
  if (answered.status !== 'accepted') throw new Error(`Expected the approval to be accepted, got ${JSON.stringify(answered)}`);
  const receipt = await host.receipt(scene.tenantId, requestId);
  if (!receipt) throw new Error('The approved request has no receipt');
  return { ...pending, receipt };
}

/**
 * A scene with a change set its agent requested, one change per resource (each resource's
 * subject with `-changed` appended), and its pending request.
 */
export async function pendingChangeSet(host: ConformanceHost, count = 3) {
  const scene = await host.setup();
  const sets = host.changeSets!;
  const { agent, resourceIds } = await sets.prepare(scene);
  const before = await sets.records(scene.tenantId);
  const changes: Change[] = before.slice(0, count).map((resource) => ({ resourceId: resource.resourceId, value: resource.subject + '-changed' }));
  const { operationId } = await sets.open({ tenantId: scene.tenantId, actor: scene.requester, agent, changes });
  const request = createRequest(scene, operationId);
  const created = await host.approvals(scene.tenantId).create(request, keyFor(request), signal());
  if (created.status !== 'created') throw new Error(`Expected the request to be created, got ${JSON.stringify(created)}`);
  return { scene, agent, resourceIds, before, changes, operationId, request, requestId: created.requestId };
}

/** A scene with a change set whose request the approver has approved. */
export async function approvedChangeSet(host: ConformanceHost, count = 3) {
  const pending = await pendingChangeSet(host, count);
  const { scene, requestId } = pending;
  const answered = await host.answer({ tenantId: scene.tenantId, actor: scene.approver, requestId, answer: 'approve', requestKey: 'answer-' + requestId });
  if (answered.status !== 'accepted') throw new Error(`Expected the approval to be accepted, got ${JSON.stringify(answered)}`);
  return pending;
}

export { signal };

/** How long the kit waits for an apply to stop where `races.pauseApply` put it. */
export const RACE_STOP_MS = 5_000;
/** How long the kit gives a write made during the stop before it lets the apply go on. */
export const RACE_WRITE_MS = 50;

/**
 * Starts `apply` with the host's next apply stopped after its checks (`races.pauseApply`),
 * makes `write` there, and lets the apply go on once the write has settled, or after
 * `RACE_WRITE_MS` when the host makes the write wait for the apply (S-03). Returns both
 * outcomes. Fails when the apply settles without stopping, or has not stopped within
 * `RACE_STOP_MS`; then it does not wait for that apply to end.
 */
export async function raced<A, W>(
  host: ConformanceHost,
  apply: () => Promise<A>,
  write: () => Promise<W>,
): Promise<{ applied: A; written: W }> {
  const stop = host.races!.pauseApply();
  const applying = apply();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const where = await Promise.race([
    stop.reached.then(() => 'stopped' as const),
    applying.then(
      () => 'settled' as const,
      () => 'settled' as const,
    ),
    new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), RACE_STOP_MS))),
  ]);
  clearTimeout(timer);
  if (where !== 'stopped') {
    stop.release();
    // An apply that hangs is left behind, so that the case fails now and the next case runs.
    applying.catch(() => undefined);
    throw new Error(
      where === 'settled' ? 'The apply finished without stopping where races.pauseApply put it' : `The apply did not stop within ${RACE_STOP_MS} ms`,
    );
  }
  const writing = write();
  await Promise.race([
    writing.then(
      () => undefined,
      () => undefined,
    ),
    new Promise((resolve) => setTimeout(resolve, RACE_WRITE_MS)),
  ]);
  stop.release();
  const [applied, written] = await Promise.all([applying, writing]);
  return { applied, written };
}

/**
 * The content digest of a definition by the rule of ADR 0005 section 3:
 * `"sha256:" + hex(SHA-256(UTF-8(canonical JSON)))`, keys sorted by UTF-16 code units and
 * values written as `JSON.stringify` writes them. The kit's own copy, so that it depends on
 * no package, for the plain definitions the kit publishes; the kit's tests check that it
 * agrees with `computeContentDigest` of `@draflow/rules/manage`.
 */
export function canonicalDigest(definition: unknown): string {
  return 'sha256:' + createHash('sha256').update(canonical(definition), 'utf8').digest('hex');
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = value as Record<string, unknown>;
  return '{' + Object.keys(object).sort().map((key) => JSON.stringify(key) + ':' + canonical(object[key])).join(',') + '}';
}
