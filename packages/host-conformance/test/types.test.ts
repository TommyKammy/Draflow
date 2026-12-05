// The kit repeats the contract types of `@draflow/human-task`, `@draflow/host-command` and,
// for rule publication, `@draflow/rules/manage` so that it has no runtime dependency (I1a-05). These checks keep the copies interchangeable
// with the originals both ways: a change on either side fails `pnpm typecheck`.
import { describe, expect, it } from 'vitest';
import type * as human from '@draflow/human-task';
import type * as command from '@draflow/host-command';
import type * as manage from '@draflow/rules/manage';
import type * as kit from '../src/index.js';

/** `true` when each type is assignable to the other. */
type Interchangeable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const approvals: [
  Interchangeable<kit.ApprovalWaitRequest, human.ApprovalWaitRequest>,
  Interchangeable<kit.ApprovalCreateRequest, human.ApprovalCreateRequest>,
  Interchangeable<kit.ApprovalResult, human.ApprovalResult>,
  Interchangeable<kit.ApprovalReason, human.ApprovalReason>,
  Interchangeable<kit.ApprovalDecision, human.ApprovalDecision>,
  Interchangeable<kit.ApprovalPort, human.ApprovalPort>,
] = [true, true, true, true, true, true];

/** `true` when `A` is assignable to `B`. */
type Assignable<A, B> = [A] extends [B] ? true : false;

// The kit's command shapes are looser than `@draflow/host-command`'s: values are `unknown`
// where Draflow's are JSON, and Draflow checks an outcome when it receives one. So Draflow's
// port is a kit port, and both have the same fields and outcome statuses.
const commands: [
  Assignable<command.HostCommandPort, kit.CommandPort>,
  Interchangeable<keyof kit.PortCommand, keyof command.HostCommand>,
  Interchangeable<kit.PortOutcome['status'], command.HostCommandOutcome['status']>,
] = [true, true, true];

// A refusal is `forbidden` or a reason of `checkPublication`, and the test host takes
// `checkPublication` as it is.
const publication: [
  Interchangeable<Exclude<kit.PublishRefusal, 'forbidden'>, manage.PublicationReason>,
  Assignable<{ checkPublication: typeof manage.checkPublication }, kit.PublicationChecker>,
] = [true, true];

describe('the kit contract types', () => {
  it('stay interchangeable with @draflow/human-task, @draflow/host-command and @draflow/rules/manage', () => {
    expect([...approvals, ...commands, ...publication].every(Boolean)).toBe(true);
  });
});
