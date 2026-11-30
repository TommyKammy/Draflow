/**
 * @draflow/human-task — human task contracts for Draflow (H1a).
 *
 * The host owns approval records (the task store, assignment, answers and the
 * receipt). This package holds what Draflow needs to wait on them: the host approval
 * port, decision checks and the approval node. It takes only types from
 * @draflow/core. See docs/adr/0003-approval-binding.md.
 */

/** Node type of the approval node in workflow JSON. */
export const APPROVAL_NODE_TYPE = 'draflow.approval';

/** `kind` of the host-handled wait an approval node suspends on. */
export const APPROVAL_WAIT_KIND = 'approval';
