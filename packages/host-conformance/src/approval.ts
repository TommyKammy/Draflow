/**
 * The approval contract a host implements: the shapes of `ApprovalPort` and its requests
 * and decisions in `@draflow/human-task` (docs/adr/0003-approval-binding.md), repeated here
 * so the kit depends on no other package (I1a-05). `test/types.test.ts` checks that the two
 * stay interchangeable. Draflow never receives answers or approver credentials: it asks the
 * host to create a request, then follows the host's decision.
 */

/**
 * What an approval node asks the host to wait on. Together with the organization,
 * `operationId`, `approvalStepId` and `occurrence` identify one approval request; they
 * never depend on a retry attempt or run ID.
 */
export interface ApprovalWaitRequest {
  /** Issued by the host when the business request was made. */
  operationId: string;
  approvalStepId: string;
  /** Which time this step is asked for within the operation. */
  occurrence: number;
  /** The host's approval policy (approver resolution and so on), pinned by revision. */
  policyId: string;
  policyRevision: number;
}

/** What Draflow sends to `ApprovalPort.create`. */
export interface ApprovalCreateRequest extends ApprovalWaitRequest {
  /** Draflow's organization, which the host maps to its tenant. */
  tenantId: string;
  /** For tracing only. Never part of the request's identity. */
  runId: string;
  nodeId: string;
}

export type ApprovalResult = 'approved' | 'rejected' | 'expired' | 'canceled';

/** Why a decision ended as it did, when the result alone does not say. `returned` is a send-back (H2, ADR 0003 section 10). */
export type ApprovalReason = 'returned';

/**
 * A terminal decision the host has committed. It decides which branch a run takes. It is
 * never evidence that permits a business update: the host verifies its own approval record
 * when it applies the operation.
 */
export interface ApprovalDecision {
  requestId: string;
  operationId: string;
  approvalStepId: string;
  occurrence: number;
  result: ApprovalResult;
  /** The host's authoritative decision time, epoch milliseconds. */
  decidedAt: number;
  /** Reference to the host's approval record. */
  recordRef: string;
  /** Only on a `rejected` decision: `returned` when an assignee sent the request back. Absent otherwise. */
  reason?: ApprovalReason;
}

/**
 * The host side of approvals. Throwing means a temporary failure, which Draflow retries
 * with the same key; `conflict` and `rejected` are final.
 */
export interface ApprovalPort {
  /** Idempotent by `key`: the same key returns the existing request. */
  create(
    request: ApprovalCreateRequest,
    key: string,
    signal: AbortSignal,
  ): Promise<
    | { status: 'created' | 'existing'; requestId: string }
    | { status: 'conflict' | 'rejected'; reason: string }
  >;
  query(
    requestId: string,
    signal: AbortSignal,
  ): Promise<{ status: 'pending' } | { status: 'terminal'; decision: ApprovalDecision } | { status: 'unknown' }>;
  /** Idempotent by `key`. A request that is already terminal reports its decision. */
  cancel(
    requestId: string,
    key: string,
    signal: AbortSignal,
  ): Promise<{ status: 'canceled' } | { status: 'alreadyTerminal'; decision: ApprovalDecision }>;
}
