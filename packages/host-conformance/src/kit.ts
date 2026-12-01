import type { ApprovalCreateRequest } from '@draflow/human-task';
import type { ConformanceHost, PolicyRef, Scene } from './contract.js';

/** The contracts the kit checks. */
export const CONFORMANCE_CONTRACTS = ['approval-record', 'business-update'] as const;
export type ConformanceContract = (typeof CONFORMANCE_CONTRACTS)[number];

/** One check the kit runs against a host. It throws when the host breaks the contract. */
export interface ConformanceCase {
  /** Stable, for reports and for selecting cases. */
  id: string;
  contract: ConformanceContract;
  /**
   * The acceptance conditions it covers: H-A IDs from proposal 7.9, X IDs from 14.2,
   * and `8.3` for the Phase 8.3 receipt contract it keeps from regressing.
   */
  covers: readonly string[];
  title: string;
  /** Host capabilities it needs. Without them the case is skipped, not failed. */
  needs?: readonly 'faults'[];
  run(host: ConformanceHost): Promise<void>;
}

export interface ConformanceResult {
  id: string;
  contract: ConformanceContract;
  covers: readonly string[];
  title: string;
  status: 'passed' | 'failed' | 'skipped';
  error?: unknown;
}

/** Whether a host can run a case, and why not. */
export function unsupported(host: ConformanceHost, check: ConformanceCase): string | undefined {
  if (check.needs?.includes('faults') && !host.faults) return 'the host has no fault injection';
  return undefined;
}

/**
 * Runs cases against hosts from `open`, one fresh host per case, and reports each. It
 * never throws for a failing case; a test runner can instead register each case
 * itself from `conformanceCases`.
 */
export async function runConformance(
  open: () => ConformanceHost | Promise<ConformanceHost>,
  cases: readonly ConformanceCase[],
): Promise<ConformanceResult[]> {
  const results: ConformanceResult[] = [];
  for (const check of cases) {
    const { id, contract, covers, title } = check;
    const host = await open();
    try {
      if (unsupported(host, check)) {
        results.push({ id, contract, covers, title, status: 'skipped' });
        continue;
      }
      await check.run(host);
      results.push({ id, contract, covers, title, status: 'passed' });
    } catch (error) {
      results.push({ id, contract, covers, title, status: 'failed', error });
    } finally {
      await host.close?.();
    }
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

export { signal };
