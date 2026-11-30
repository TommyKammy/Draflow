/**
 * The approval contract between Draflow and a host that owns approval records
 * (docs/adr/0003-approval-binding.md). Draflow never receives answers or approver
 * credentials: it asks the host to create a request, then follows the host's decision.
 */

/** Node type of the approval node in workflow JSON. */
export const APPROVAL_NODE_TYPE = 'draflow.approval';

/** `kind` of the host-handled wait an approval node suspends on. */
export const APPROVAL_WAIT_KIND = 'approval';

/** Longest ID the contract accepts, in UTF-16 code units. */
export const MAX_APPROVAL_ID_LENGTH = 256;

/**
 * What an approval node asks the host to wait on: the `request` of its
 * `{ mode: 'host', kind: 'approval' }` suspension. Together with the ledger's
 * organization, `operationId`, `approvalStepId` and `occurrence` identify one
 * approval request; they never depend on a retry attempt or run ID.
 */
export interface ApprovalWaitRequest {
  /** Issued by the host when the business request was made. */
  operationId: string;
  approvalStepId: string;
  /** Which time this step is asked for within the operation. 1 in H1a. */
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

/**
 * A terminal decision the host has committed. It decides which branch a run takes.
 * It is never evidence that permits a business update: the host verifies its own
 * approval record when it applies the operation.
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
}

/**
 * The host side of approvals. Transport is the host's choice: Prood's worker wires it
 * in-process. Throwing means a temporary failure, which Draflow retries with the same
 * key; `conflict` and `rejected` are final.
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

export type ParsedApprovalWaitRequest = { ok: true; request: ApprovalWaitRequest } | { ok: false; reason: string };

const FIELDS = ['operationId', 'approvalStepId', 'occurrence', 'policyId', 'policyRevision'] as const;

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_APPROVAL_ID_LENGTH;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * Checks the `request` of an approval wait. It must be a plain object with exactly the
 * five fields, read as own data properties so no getter runs. Returns a copy.
 */
export function parseApprovalWaitRequest(value: unknown): ParsedApprovalWaitRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    return { ok: false, reason: 'Approval wait request must be a plain object' };
  }
  const keys = Reflect.ownKeys(value);
  const unknown = keys.find((key) => typeof key !== 'string' || !(FIELDS as readonly string[]).includes(key));
  if (unknown !== undefined) return { ok: false, reason: `Unknown approval wait field "${String(unknown)}"` };
  const read = (key: (typeof FIELDS)[number]) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
  };
  const request = {
    operationId: read('operationId'),
    approvalStepId: read('approvalStepId'),
    occurrence: read('occurrence'),
    policyId: read('policyId'),
    policyRevision: read('policyRevision'),
  };
  for (const key of ['operationId', 'approvalStepId', 'policyId'] as const) {
    if (!validId(request[key])) {
      return { ok: false, reason: `${key} must be a non-empty string of at most ${MAX_APPROVAL_ID_LENGTH} characters` };
    }
  }
  for (const key of ['occurrence', 'policyRevision'] as const) {
    if (!positiveInteger(request[key])) return { ok: false, reason: `${key} must be a positive safe integer` };
  }
  return { ok: true, request: request as ApprovalWaitRequest };
}
