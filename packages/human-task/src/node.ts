import type { Item, JsonObject, NodeContext, NodeType, ParamSchema } from '@draflow/core';
import {
  APPROVAL_NODE_TYPE,
  APPROVAL_RESULTS,
  APPROVAL_WAIT_KIND,
  parseApprovalDecision,
  parseApprovalWaitRequest,
  type ApprovalDecision,
  type ApprovalWaitRequest,
} from './approval.js';

/** What the approval node writes to `json.approval` of the item it routes. */
export interface ApprovalOutcome {
  result: ApprovalDecision['result'];
  requestId: string;
  operationId: string;
  approvalStepId: string;
  decidedAt: number;
  /** The host's approval record. Never evidence that permits a business update. */
  recordRef: string;
  /** Set when the decision carried one: `returned` is a send-back (ADR 0003 §10). */
  reason?: ApprovalDecision['reason'];
}

const parameters: ParamSchema[] = [
  {
    name: 'operationId',
    label: 'Operation ID',
    type: 'string',
    required: true,
    placeholder: '={{ $json.operationId }}',
    description: 'The host operation this approval belongs to, usually read from the item',
  },
  {
    name: 'approvalStepId',
    label: 'Approval step ID',
    type: 'string',
    required: true,
    literal: true,
    noExpression: true,
  },
  {
    name: 'policyId',
    label: 'Approval policy ID',
    type: 'string',
    required: true,
    literal: true,
    noExpression: true,
    description: 'The host approval policy that resolves approvers',
  },
  {
    name: 'policyRevision',
    label: 'Approval policy revision',
    type: 'number',
    min: 1,
    precision: 0,
    required: true,
    literal: true,
    noExpression: true,
  },
  {
    name: 'occurrence',
    label: 'Occurrence',
    type: 'number',
    min: 1,
    precision: 0,
    default: 1,
    literal: true,
    noExpression: true,
    description: 'Which time this step is asked for within the operation',
  },
];

/** The request this node waits on, from its parameters and its one item. */
function waitRequest(ctx: NodeContext): ApprovalWaitRequest {
  // H-A02: one approval node execution is one request for one item.
  if (ctx.itemCount !== 1) throw new Error(`The approval node takes exactly one item, not ${ctx.itemCount}`);
  const parsed = parseApprovalWaitRequest({
    operationId: ctx.param('operationId', 0),
    approvalStepId: ctx.param('approvalStepId', 0),
    occurrence: ctx.param('occurrence', 0, 1),
    policyId: ctx.param('policyId', 0),
    policyRevision: ctx.param('policyRevision', 0),
  });
  if (!parsed.ok) throw new Error(`Invalid approval request: ${parsed.reason}`);
  return parsed.request;
}

/**
 * The approval node (ADR 0003). It asks the host to wait on an approval request and
 * routes its one item by the host's committed decision: Approved, Rejected, Expired or
 * Canceled. The host owns the request, its approvers and its deadline; this node never
 * receives answers. Only a durable host with an approvals port can run it. Hosts
 * register it themselves; it is not in `standardNodes`.
 *
 * It cannot be pinned or reused by a partial run, and `onError: continue` is refused,
 * so no path reaches a branch without a decision.
 */
export const approvalNode: NodeType = {
  type: APPROVAL_NODE_TYPE,
  version: 1,
  determinism: { kind: 'external', implementationId: 'draflow/v1' },
  meta: {
    label: 'Approval',
    category: 'human',
    description: 'Wait for a decision on an approval request held by the host',
    icon: 'user-check',
    externalEffect: 'write',
  },
  ports: {
    inputs: [{ type: 'main', required: true }],
    outputs: [
      { type: 'main', label: 'Approved' },
      { type: 'main', label: 'Rejected' },
      { type: 'main', label: 'Expired' },
      { type: 'main', label: 'Canceled' },
    ],
  },
  parameters,
  pinnable: false,
  errorModes: ['errorOutput'],
  wait(ctx) {
    const request = waitRequest(ctx);
    // The host sets when it queries the request (ADR 0003): workflows cannot change it.
    return { mode: 'host', kind: APPROVAL_WAIT_KIND, dueAt: 0, request: { ...request } };
  },
  execute(ctx) {
    const resume = ctx.resume;
    if (resume?.reason !== 'result') throw new Error('Missing approval decision');
    if (resume.failure !== undefined) throw new Error(resume.failure);
    const parsed = parseApprovalDecision(resume.data);
    if (!parsed.ok) throw new Error(`Invalid approval decision: ${parsed.reason}`);
    const decision = parsed.decision;
    const request = waitRequest(ctx);
    if (
      decision.operationId !== request.operationId ||
      decision.approvalStepId !== request.approvalStepId ||
      decision.occurrence !== request.occurrence
    ) {
      throw new Error('The approval decision is for another request');
    }
    const item = ctx.items[0]!;
    const approval: ApprovalOutcome = {
      result: decision.result,
      requestId: decision.requestId,
      operationId: decision.operationId,
      approvalStepId: decision.approvalStepId,
      decidedAt: decision.decidedAt,
      recordRef: decision.recordRef,
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
    };
    // `reason` is left out, not set to undefined, so the output stays plain JSON.
    const routed: Item = { ...item, json: { ...item.json, approval: { ...approval } as JsonObject }, pairedItem: { item: 0 } };
    return { main: APPROVAL_RESULTS.map((result) => (result === decision.result ? [routed] : [])) };
  },
};
