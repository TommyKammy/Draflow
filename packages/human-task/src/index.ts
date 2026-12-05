/**
 * @draflow/human-task — human task contracts for Draflow (H1a).
 *
 * The host owns approval records (the task store, assignment, answers and the
 * receipt). This package holds what Draflow needs to wait on them: the host approval
 * port, decision checks and the approval node. It takes only types from
 * @draflow/core. See docs/adr/0003-approval-binding.md.
 */

export {
  APPROVAL_DECISION_FIELDS,
  APPROVAL_NODE_TYPE,
  APPROVAL_REASONS,
  APPROVAL_RESULTS,
  APPROVAL_WAIT_KIND,
  MAX_APPROVAL_ID_LENGTH,
  isApprovalId,
  parseApprovalDecision,
  parseApprovalWaitRequest,
} from './approval.js';
export { approvalNode } from './node.js';
export type { ApprovalOutcome } from './node.js';
export type {
  ApprovalCreateRequest,
  ApprovalDecision,
  ApprovalPort,
  ApprovalReason,
  ApprovalResult,
  ApprovalWaitRequest,
  ParsedApprovalDecision,
  ParsedApprovalWaitRequest,
} from './approval.js';
