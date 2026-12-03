/**
 * @draflow/host-command — host business commands for Draflow (I1a).
 *
 * The host owns business records and decides who runs each command. This package holds
 * what Draflow needs to call it: the host command port, outcome checks and the host
 * command node. It takes only types from @draflow/core. See
 * docs/adr/0004-modes-commands-lifecycle.md.
 */

export {
  HOST_COMMAND_NODE_TYPE,
  HOST_COMMAND_WAIT_KIND,
  MAX_HOST_COMMAND_ID_LENGTH,
  MAX_HOST_COMMAND_INPUT_BYTES,
  MAX_HOST_COMMAND_REASON_LENGTH,
  isHostCommandId,
  parseHostCommandOutcome,
  parseHostCommandWaitRequest,
} from './command.js';
export { hostCommandNode } from './node.js';
export type { HostCommandResult } from './node.js';
export type {
  HostCommand,
  HostCommandOutcome,
  HostCommandPort,
  HostCommandWaitRequest,
  ParsedHostCommandWaitRequest,
  SettledHostCommandOutcome,
} from './command.js';
