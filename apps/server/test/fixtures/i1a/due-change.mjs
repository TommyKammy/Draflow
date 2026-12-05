// The I1a reference workflow (I1a plan 4): a due-date change request routed by the
// long-delay rule, approved once, applied by the host, then notified and reflected to a
// calendar whose result the host records. It reads the request as kit 0.3.0 delivers it
// (I1b plan D-B3): the delay from `facts`, the dates from `subject`. Synthetic data only.
import { RULE_EVALUATE_NODE_TYPE } from '@draflow/rule-node';

export const WORKFLOW_ID = 'due-change';
export const TRIGGER_ID = 'request';

/** `due-change.long-delay-route` revision 1 (proposal 6.3): 14 days or more go to the project admin. */
export const longDelayRoute = {
  definition: {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'due-change.long-delay-route',
    revision: 1,
    semanticsVersion: 'strict/1',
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
    when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] },
    then: { approvalRoute: 'projectAdmin' },
  },
  contentDigest: 'sha256:due-change-long-delay-route-1',
  dependencies: [],
};

/** The host's published rules: this one revision, looked up exactly. */
export const resolveRule = ({ id, revision }) =>
  id === longDelayRoute.definition.id && revision === longDelayRoute.definition.revision ? longDelayRoute : undefined;

const APPROVAL_BRANCHES = ['approved', 'rejected', 'expired', 'canceled'];
const operation = "={{ $('request').first().json.operationId }}";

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
 * The reference workflow for one host. `adminPolicy` and `requesterPolicy` are the host's
 * approval policies for the two routes (Prood: `due-change.project-admin` and
 * `due-change.task-requester`); `approvalStepId` is the host's step (Prood: `manager`).
 * `rule` is the route rule as the host publishes it, whose digest the route pins (the
 * test host's by default). `i1aPayload` reads a request as I1a delivered it (`delayDays`
 * and `requestedSubject` at the top), for a host that still sends that; I1b-03-P removes it.
 *
 * request → route ─┬ matched     → approve-admin     ─┐
 *                  └ not matched → approve-requester ─┤ (a rule error stops the run)
 *   approved → apply ─┬ succeeded → notify-applied → calendar → record-calendar
 *                     └ refused   → notify-refused
 *   rejected / expired / canceled → close ─┬ succeeded → notify-closed
 *                                          └ refused   → close-refused
 */
export function dueChangeWorkflow({
  adminPolicy,
  requesterPolicy,
  approvalStepId,
  notifyUrl,
  calendarUrl,
  rule = longDelayRoute,
  i1aPayload = false,
}) {
  const delayDays = i1aPayload ? '={{ $json.delayDays }}' : '={{ $json.facts.delayDays }}';
  const dueOn = i1aPayload ? "={{ $('request').first().json.requestedSubject }}" : "={{ $('request').first().json.subject.requestedDueOn }}";
  const approval = (id, policy) =>
    node(id, 'draflow.approval', {
      operationId: '={{ $json.operationId }}',
      approvalStepId,
      policyId: policy.id,
      policyRevision: policy.revision,
    });
  const command = (id, commandType, input) =>
    node(id, 'draflow.hostCommand', { commandType, step: id, operationId: operation, input });
  const approvals = ['approve-admin', 'approve-requester'];
  return {
    schema: 'draflow/v1',
    id: WORKFLOW_ID,
    name: 'Due-date change request',
    settings: {},
    nodes: [
      node(TRIGGER_ID, 'draflow.hostEvent'),
      node('route', RULE_EVALUATE_NODE_TYPE, {
        ruleId: rule.definition.id,
        revision: rule.definition.revision,
        contentDigest: rule.contentDigest,
        inputs: { delayDays },
      }),
      approval('approve-admin', adminPolicy),
      approval('approve-requester', requesterPolicy),
      command('apply', 'apply', {}),
      command('close', 'close', { reason: '={{ $json.approval.result }}' }),
      send('notify-applied', notifyUrl, { operationId: operation, result: 'applied', dueOn }),
      send('notify-refused', notifyUrl, { operationId: operation, result: 'notApplied', reason: '={{ $json.hostCommand.reason }}' }),
      send('notify-closed', notifyUrl, { operationId: operation, result: '={{ $json.approval.result }}' }),
      send('calendar', calendarUrl, {
        resourceId: "={{ $('request').first().json.resourceId }}",
        dueOn,
      }),
      command('record-calendar', 'record', { target: 'calendar', status: 'reflected', reference: '={{ $json.eventId }}' }),
      node('close-refused', 'draflow.noOp'),
    ],
    connections: [
      edge(TRIGGER_ID, 'route'),
      edge('route', 'approve-admin', 0),
      edge('route', 'approve-requester', 1),
      ...approvals.flatMap((id) => [
        edge(id, 'apply', 0),
        ...APPROVAL_BRANCHES.slice(1).map((_, index) => edge(id, 'close', index + 1)),
      ]),
      edge('apply', 'notify-applied', 0),
      edge('apply', 'notify-refused', 1),
      edge('notify-applied', 'calendar'),
      edge('calendar', 'record-calendar'),
      edge('close', 'notify-closed', 0),
      edge('close', 'close-refused', 1),
    ],
  };
}

/**
 * The adapters of the conformance kit's test host for one tenant: the shape Prood's
 * adapters take in I1a-01c-P.
 */
export function testHostAdapter(kit, tenantId) {
  const queue = kit.workflowDelivery;
  return {
    approvals: kit.approvals(tenantId),
    commands: kit.commands.port(tenantId),
    delivery: {
      claim: (input) => queue.claim({ tenantId, ...input }),
      confirm: (input) => queue.confirm({ tenantId, ...input }),
    },
  };
}
