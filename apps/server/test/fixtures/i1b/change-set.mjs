// The I1b reference workflow (I1b plan 4): an agent's change set routed by the number of
// tasks it changes, approved once by someone other than the agent and the person it acts
// for, then applied by the host as a whole or not at all, and notified. Unlike the due-date
// change, nothing is reflected outside the host, so the workflow sends no `record`.
// Synthetic data only.
import { RULE_EVALUATE_NODE_TYPE } from '@draflow/rule-node';

export const CHANGE_SET_WORKFLOW_ID = 'agent-change';
export const CHANGE_SET_TRIGGER_ID = 'request';

/**
 * `agent-change.route` revision 1, as Prood publishes it: a set of five tasks or more goes
 * to the workspace admin. The digest is the test host's; Prood computes its own.
 */
export const agentChangeRoute = {
  definition: {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'agent-change.route',
    revision: 1,
    semanticsVersion: 'strict/1',
    inputSchema: {
      id: 'agent-change.approval-facts',
      revision: 1,
      fields: { targetCount: { type: 'number', integer: true, required: true, nullable: false } },
    },
    outputSchema: {
      id: 'agent-change.approval-route',
      revision: 1,
      type: 'object',
      fields: { approvalRoute: { type: 'string', required: true, nullable: false } },
    },
    when: { all: [{ field: 'targetCount', op: 'gte', value: 5 }] },
    then: { approvalRoute: 'workspaceAdmin' },
  },
  contentDigest: 'sha256:agent-change-route-1',
  dependencies: [],
};

const APPROVAL_BRANCHES = ['approved', 'rejected', 'expired', 'canceled'];
const request = "$('request').first().json";
const operation = `={{ ${request}.operationId }}`;

function node(id, type, parameters = {}, extra = {}) {
  return { id, name: id, type, typeVersion: 1, parameters, position: { x: 0, y: 0 }, ...extra };
}
function edge(from, to, index = 0) {
  return { id: `${from}-${index}-${to}`, from: { node: from, port: 'main', index }, to: { node: to, port: 'main', index: 0 } };
}
/** A recorded send keyed by the operation, so every run of it shares the send (ADR 0004 §3). */
function send(id, url, body) {
  return node(
    id,
    'draflow.httpRequest',
    { method: 'POST', url, body, delivery: 'keyed', operationKey: operation, effectStep: id },
    { typeVersion: 2 },
  );
}

/**
 * The reference workflow for one host. `adminPolicy` and `leadPolicy` are the host's
 * approval policies for the two routes (Prood: `agent-change.workspace-admin` and
 * `agent-change.project-lead`); `approvalStepId` is the host's step (Prood: `reviewer`).
 * `rule` is the route rule as the host publishes it, whose digest the route pins.
 *
 * request → route ─┬ matched     → approve-admin ─┐
 *                  └ not matched → approve-lead  ─┤ (a rule error stops the run)
 *   approved → apply ─┬ succeeded → notify-applied
 *                     └ refused   → notify-refused
 *   rejected / expired / canceled → close ─┬ succeeded → notify-closed
 *                                          └ refused   → close-refused
 */
export function changeSetWorkflow({ adminPolicy, leadPolicy, approvalStepId, notifyUrl, rule = agentChangeRoute }) {
  const approval = (id, policy) =>
    node(id, 'draflow.approval', {
      operationId: '={{ $json.operationId }}',
      approvalStepId,
      policyId: policy.id,
      policyRevision: policy.revision,
    });
  const command = (id, commandType, input) =>
    node(id, 'draflow.hostCommand', { commandType, step: id, operationId: operation, input });
  const approvals = ['approve-admin', 'approve-lead'];
  return {
    schema: 'draflow/v1',
    id: CHANGE_SET_WORKFLOW_ID,
    name: 'Agent change set',
    settings: {},
    nodes: [
      node(CHANGE_SET_TRIGGER_ID, 'draflow.hostEvent'),
      node('route', RULE_EVALUATE_NODE_TYPE, {
        ruleId: rule.definition.id,
        revision: rule.definition.revision,
        contentDigest: rule.contentDigest,
        inputs: { targetCount: '={{ $json.facts.targetCount }}' },
      }),
      approval('approve-admin', adminPolicy),
      approval('approve-lead', leadPolicy),
      command('apply', 'apply', {}),
      command('close', 'close', { reason: '={{ $json.approval.result }}' }),
      send('notify-applied', notifyUrl, { operationId: operation, result: 'applied', targetCount: `={{ ${request}.facts.targetCount }}` }),
      send('notify-refused', notifyUrl, { operationId: operation, result: 'notApplied', reason: '={{ $json.hostCommand.reason }}' }),
      send('notify-closed', notifyUrl, { operationId: operation, result: '={{ $json.approval.result }}' }),
      node('close-refused', 'draflow.noOp'),
    ],
    connections: [
      edge(CHANGE_SET_TRIGGER_ID, 'route'),
      edge('route', 'approve-admin', 0),
      edge('route', 'approve-lead', 1),
      ...approvals.flatMap((id) => [
        edge(id, 'apply', 0),
        ...APPROVAL_BRANCHES.slice(1).map((_, index) => edge(id, 'close', index + 1)),
      ]),
      edge('apply', 'notify-applied', 0),
      edge('apply', 'notify-refused', 1),
      edge('close', 'notify-closed', 0),
      edge('close', 'close-refused', 1),
    ],
  };
}
