import type { Item, JsonObject, NodeContext, NodeType, ParamSchema } from '@draflow/core';
import {
  HOST_COMMAND_NODE_TYPE,
  HOST_COMMAND_WAIT_KIND,
  isHostCommandId,
  parseHostCommandOutcome,
  parseHostCommandWaitRequest,
  type HostCommandWaitRequest,
} from './command.js';

/** What the host command node writes to `json.hostCommand` of the item it routes. */
export interface HostCommandResult {
  type: string;
  step: string;
  commandId: string;
  status: 'succeeded' | 'refused';
  /** The host's data for a command that succeeded. */
  data?: JsonObject;
  /** Why the host refused it, such as `stale_subject` or `forbidden`. */
  reason?: string;
  /** Whether the host answered from a result it had already stored. */
  replayed?: boolean;
}

const parameters: ParamSchema[] = [
  {
    name: 'commandType',
    label: 'Command type',
    type: 'string',
    required: true,
    literal: true,
    noExpression: true,
    description: 'A command the host registered, such as apply or close',
  },
  {
    name: 'step',
    label: 'Step',
    type: 'string',
    required: true,
    literal: true,
    noExpression: true,
    description: 'Names this command within the workflow. Renaming the node keeps it; changing it makes a new command',
  },
  {
    name: 'operationId',
    label: 'Operation ID',
    type: 'string',
    required: true,
    placeholder: '={{ $json.operationId }}',
    description: 'The host operation the command acts on, usually read from the item',
  },
  {
    name: 'input',
    label: 'Input',
    type: 'json',
    default: {},
    description: 'JSON object the command takes, such as {"reason": "rejected"}. At most 4 KiB',
  },
];

/** The command this node waits on, from its parameters and its one item. */
function waitRequest(ctx: NodeContext): HostCommandWaitRequest {
  if (ctx.itemCount !== 1) throw new Error(`The host command node takes exactly one item, not ${ctx.itemCount}`);
  const parsed = parseHostCommandWaitRequest({
    type: ctx.param('commandType', 0),
    step: ctx.param('step', 0),
    operationId: ctx.param('operationId', 0),
    input: ctx.param('input', 0, {}),
  });
  if (!parsed.ok) throw new Error(`Invalid host command: ${parsed.reason}`);
  return parsed.request;
}

/**
 * The host command node (ADR 0004 §2). It asks the host to run one business command on
 * an operation the host issued, and routes its one item by the host's final answer:
 * Succeeded or Refused. A temporary failure never reaches an output; the host retries the
 * same command. Only a durable host with a commands port can run it. Hosts register it
 * themselves; it is not in `standardNodes`.
 *
 * It cannot be pinned or reused by a partial run, and `onError: continue` is refused,
 * so no path reaches Succeeded without the host's answer.
 */
export const hostCommandNode: NodeType = {
  type: HOST_COMMAND_NODE_TYPE,
  version: 1,
  determinism: { kind: 'external', implementationId: 'draflow/v1' },
  meta: {
    label: 'Host command',
    category: 'network',
    description: 'Run a business command on the host and branch on its answer',
    icon: 'send',
    externalEffect: 'write',
  },
  ports: {
    inputs: [{ type: 'main', required: true }],
    outputs: [
      { type: 'main', label: 'Succeeded' },
      { type: 'main', label: 'Refused' },
    ],
  },
  parameters,
  pinnable: false,
  errorModes: ['errorOutput'],
  wait(ctx) {
    const request = waitRequest(ctx);
    return { mode: 'host', kind: HOST_COMMAND_WAIT_KIND, dueAt: 0, request: { ...request } };
  },
  execute(ctx) {
    const resume = ctx.resume;
    if (resume?.reason !== 'result') throw new Error('Missing host command outcome');
    if (resume.failure !== undefined) throw new Error(resume.failure);
    const data = resume.data;
    const commandId = data?.commandId;
    const outcome = parseHostCommandOutcome(data?.outcome);
    if (!isHostCommandId(commandId) || !outcome || (outcome.status !== 'succeeded' && outcome.status !== 'refused'))
      throw new Error('Invalid host command outcome');
    // The ledger saved the evaluated command and resumes only the wait it was for, so the
    // input and operation are not evaluated again: a host whose environment changed since
    // must still route the command the host already ran. The literal type and step are checked.
    const type = ctx.param<string>('commandType', 0);
    const step = ctx.param<string>('step', 0);
    if (data?.type !== type || data?.step !== step || !isHostCommandId(data?.operationId))
      throw new Error('The host command outcome is for another command');
    const result: HostCommandResult = {
      type,
      step,
      commandId,
      status: outcome.status,
      ...(outcome.status === 'succeeded'
        ? { data: outcome.data, replayed: outcome.replayed }
        : { reason: outcome.reason }),
    };
    const item = ctx.items[0]!;
    const routed: Item = {
      ...item,
      json: { ...item.json, hostCommand: { ...result } as unknown as JsonObject },
      pairedItem: { item: 0 },
    };
    return { main: outcome.status === 'succeeded' ? [[routed], []] : [[], [routed]] };
  },
};
