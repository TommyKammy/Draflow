// The H2 workflow (docs/h2-plan.md, section 6): a due-date change approved under one policy,
// where a send-back is told apart from a rejection by an If after the Rejected output
// (D-H2-2). A sent-back operation is closed at the host and the requester is told to ask
// again; a rejection is closed as before. Synthetic data only.
import { APPROVAL_BRANCHES, edge, node, operation, send } from '../i1a/due-change.mjs';

export const H2_WORKFLOW_ID = 'due-change-h2';
export const H2_TRIGGER_ID = 'request';

/**
 * request → approve ─┬ approved → apply ─┬ succeeded → notify-applied
 *                    │                   └ refused   → notify-refused
 *                    ├ rejected → returned? ─┬ yes → close-returned → notify-returned
 *                    │                       └ no  → close → notify-closed
 *                    └ expired / canceled → close → notify-closed
 */
export function approvalFlow({ policy, approvalStepId, notifyUrl }) {
  const command = (id, commandType, input) =>
    node(id, 'draflow.hostCommand', { commandType, step: id, operationId: operation, input });
  const close = (id) => command(id, 'close', { reason: '={{ $json.approval.result }}' });
  return {
    schema: 'draflow/v1',
    id: H2_WORKFLOW_ID,
    name: 'Due-date change request with send-back',
    settings: {},
    nodes: [
      node(H2_TRIGGER_ID, 'draflow.hostEvent'),
      node('approve', 'draflow.approval', {
        operationId: '={{ $json.operationId }}',
        approvalStepId,
        policyId: policy.id,
        policyRevision: policy.revision,
      }),
      node('returned', 'draflow.if', {
        conditions: { combinator: 'and', conditions: [{ left: '={{ $json.approval.reason }}', operator: 'equals', right: 'returned' }] },
      }),
      command('apply', 'apply', {}),
      close('close'),
      close('close-returned'),
      send('notify-applied', notifyUrl, { operationId: operation, result: 'applied' }),
      send('notify-refused', notifyUrl, { operationId: operation, result: 'notApplied', reason: '={{ $json.hostCommand.reason }}' }),
      send('notify-closed', notifyUrl, { operationId: operation, result: '={{ $json.approval.result }}' }),
      send('notify-returned', notifyUrl, { operationId: operation, result: 'returned', askAgain: true }),
    ],
    connections: [
      edge(H2_TRIGGER_ID, 'approve'),
      edge('approve', 'apply', 0),
      edge('approve', 'returned', 1),
      ...APPROVAL_BRANCHES.slice(2).map((_, index) => edge('approve', 'close', index + 2)),
      edge('returned', 'close-returned', 0),
      edge('returned', 'close', 1),
      edge('apply', 'notify-applied', 0),
      edge('apply', 'notify-refused', 1),
      edge('close', 'notify-closed', 0),
      edge('close-returned', 'notify-returned', 0),
    ],
  };
}
