/**
 * @draflow/human-task — human task contracts for Draflow (H1a).
 *
 * The host owns approval records (the task store, assignment, answers and the
 * receipt). This package holds what Draflow needs to wait on them: the host approval
 * port, decision checks and the approval node. It takes only types from
 * @draflow/core. See docs/adr/0003-approval-binding.md.
 */

export {
  APPROVAL_NODE_TYPE,
  APPROVAL_WAIT_KIND,
  MAX_APPROVAL_ID_LENGTH,
  parseApprovalWaitRequest,
} from './approval.js';
export type {
  ApprovalCreateRequest,
  ApprovalDecision,
  ApprovalPort,
  ApprovalResult,
  ApprovalWaitRequest,
  ParsedApprovalWaitRequest,
} from './approval.js';
