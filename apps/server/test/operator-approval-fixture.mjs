export { approvalNode } from '@draflow/human-task';
export const trigger = {
  type: 'event',
  version: 1,
  meta: { category: 'trigger', label: 'Event' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [],
};
const at = (x, y = 0) => ({ x, y });
export const node = (id, type, parameters = {}, x = 400) => ({ id, name: id, type, typeVersion: 1, parameters, position: at(x) });
export const edge = (from, to, index = 0) => ({ id: from + '-' + to + index, from: { node: from, port: 'main', index }, to: { node: to, port: 'main', index: 0 } });
const branches = ['approved', 'rejected', 'expired', 'canceled'];
export const approvalFlow = {
  schema: 'draflow/v1',
  id: 'approval',
  name: 'Approval',
  settings: {},
  nodes: [
    node('a', 'event', {}, 0),
    node('approve', 'draflow.approval', { operationId: '={{ $json.operationId }}', approvalStepId: 'manager', policyId: 'due-change', policyRevision: 3 }, 200),
    ...branches.map((id) => node(id, 'draflow.noOp')),
  ],
  connections: [edge('a', 'approve'), ...branches.map((id, index) => edge('approve', id, index))],
};
