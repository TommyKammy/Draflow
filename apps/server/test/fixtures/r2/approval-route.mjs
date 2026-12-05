// The R2 reference workflow (docs/rules-r2-plan.md, R2-08): a due-date change routed to one
// of four approvals by the approval route decision table the host published. Rows are tried
// in order (FIRST); a delay that matches no row takes the table's default. Synthetic data only.
import { RULE_EVALUATE_NODE_TYPE } from '@draflow/rule-node';
import { APPROVAL_BRANCHES, edge, node, operation, send, TRIGGER_ID } from '../i1a/due-change.mjs';

export const ROUTE_WORKFLOW_ID = 'due-change-route';
export { TRIGGER_ID };
export const TABLE_ID = 'due-change.approval-route';

/** Each route the table names, and the approval node it leads to. */
export const ROUTES = {
  workspaceAdmin: 'approve-workspace-admin',
  projectAdmin: 'approve-project-admin',
  projectLead: 'approve-project-lead',
  taskRequester: 'approve-requester',
};

/**
 * The approval route table at a revision. `medium` is the delay from which the project
 * admin approves: revision 2 raises it from 5 to 10 days.
 */
export function approvalRouteTable(revision, { medium = revision >= 2 ? 10 : 5 } = {}) {
  return {
    schema: 'draflow.decisionTable',
    schemaVersion: 1,
    id: TABLE_ID,
    revision,
    semanticsVersion: 'strict/1',
    title: 'Approval route for a due-date change',
    hitPolicy: 'first',
    inputSchema: {
      id: 'due-change.approval-facts',
      revision: 1,
      fields: { delayDays: { type: 'number', integer: true, required: true, nullable: false } },
    },
    outputSchema: {
      id: 'due-change.approval-route',
      revision: 1,
      type: 'object',
      fields: { approvalRoute: { type: 'string', required: true, nullable: false } },
    },
    rows: [
      { id: 'long-delay', when: { field: 'delayDays', op: 'gte', value: 14 }, then: { approvalRoute: 'workspaceAdmin' } },
      { id: 'medium-delay', when: { field: 'delayDays', op: 'gte', value: medium }, then: { approvalRoute: 'projectAdmin' } },
      { id: 'short-delay', when: { field: 'delayDays', op: 'gte', value: 1 }, then: { approvalRoute: 'projectLead' } },
    ],
    default: { then: { approvalRoute: 'taskRequester' } },
  };
}

/** The table's saved tests. `medium` is the route a 7-day delay should take. */
export function approvalRouteTests({ medium = 'projectAdmin' } = {}) {
  const expect = (approvalRoute, hit) => ({ status: 'matched', hit, output: { approvalRoute } });
  return {
    schema: 'draflow.ruleTests',
    schemaVersion: 1,
    target: { id: TABLE_ID },
    cases: [
      { id: 'three-weeks', input: { delayDays: 21 }, expect: expect('workspaceAdmin', { kind: 'row', id: 'long-delay' }) },
      { id: 'one-week', input: { delayDays: 7 }, expect: { status: 'matched', output: { approvalRoute: medium } } },
      { id: 'two-days', input: { delayDays: 2 }, expect: expect('projectLead', { kind: 'row', id: 'short-delay' }) },
      { id: 'earlier', title: 'Moved earlier', input: { delayDays: -3 }, expect: expect('taskRequester', { kind: 'default' }) },
      { id: 'not-whole', input: { delayDays: 1.5 }, expect: { status: 'invalid', issueCode: 'invalid_input' } },
    ],
  };
}

const isRoute = (id, route) =>
  node(id, 'draflow.if', {
    conditions: { combinator: 'and', conditions: [{ left: '={{ $json.rule.output.approvalRoute }}', operator: 'equals', right: route }] },
  });

/**
 * The workflow, pinning `table` (`{ id, revision, contentDigest }` as the host published
 * it). `policy` is the approval policy of every route: the test host has one, so the routes
 * are told apart by the approval node that ran.
 *
 * request → route ─┬ matched → workspaceAdmin? ─┬ yes → approve-workspace-admin
 *                  │                            └ no  → projectAdmin? ─┬ yes → approve-project-admin
 *                  │                                                    └ no  → projectLead? ─┬ yes → approve-project-lead
 *                  │                                                                          └ no  → approve-requester
 *                  └ not matched → unrouted (the table has a default)
 *   approved → apply → notify-applied;  rejected / expired / canceled → close → notify-closed
 */
export function routeWorkflow({ table, policy, approvalStepId, notifyUrl }) {
  const approvals = Object.values(ROUTES);
  const approval = (id) =>
    node(id, 'draflow.approval', { operationId: '={{ $json.operationId }}', approvalStepId, policyId: policy.id, policyRevision: policy.revision });
  const command = (id, commandType, input) => node(id, 'draflow.hostCommand', { commandType, step: id, operationId: operation, input });
  return {
    schema: 'draflow/v1',
    id: ROUTE_WORKFLOW_ID,
    name: 'Due-date change routed by a decision table',
    settings: {},
    nodes: [
      node(TRIGGER_ID, 'draflow.hostEvent'),
      node('route', RULE_EVALUATE_NODE_TYPE, {
        ruleId: table.id,
        revision: table.revision,
        contentDigest: table.contentDigest,
        inputs: { delayDays: '={{ $json.facts.delayDays }}' },
      }),
      isRoute('is-workspace-admin', 'workspaceAdmin'),
      isRoute('is-project-admin', 'projectAdmin'),
      isRoute('is-project-lead', 'projectLead'),
      node('unrouted', 'draflow.noOp'),
      ...approvals.map(approval),
      command('apply', 'apply', {}),
      command('close', 'close', { reason: '={{ $json.approval.result }}' }),
      send('notify-applied', notifyUrl, { operationId: operation, result: 'applied' }),
      send('notify-closed', notifyUrl, { operationId: operation, result: '={{ $json.approval.result }}' }),
    ],
    connections: [
      edge(TRIGGER_ID, 'route'),
      edge('route', 'is-workspace-admin', 0),
      edge('route', 'unrouted', 1),
      edge('is-workspace-admin', ROUTES.workspaceAdmin, 0),
      edge('is-workspace-admin', 'is-project-admin', 1),
      edge('is-project-admin', ROUTES.projectAdmin, 0),
      edge('is-project-admin', 'is-project-lead', 1),
      edge('is-project-lead', ROUTES.projectLead, 0),
      edge('is-project-lead', ROUTES.taskRequester, 1),
      ...approvals.flatMap((id) => [edge(id, 'apply', 0), ...APPROVAL_BRANCHES.slice(1).map((_, index) => edge(id, 'close', index + 1))]),
      edge('apply', 'notify-applied', 0),
      edge('close', 'notify-closed', 0),
    ],
  };
}
