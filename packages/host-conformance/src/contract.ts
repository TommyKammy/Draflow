import type { ApprovalDecision, ApprovalPort, ApprovalReason, ApprovalResult } from './approval.js';

/**
 * What a host exposes to the conformance kit. A host implements it over its own
 * application layer (for Prood, its use cases and repositories); the kit then checks
 * the approval record contract (proposal v0.3, chapter 7) and the business update
 * contract (chapter 9) through it, with synthetic data only.
 *
 * The kit never reaches into the host's storage. Everything it observes goes through
 * these calls, so a host is free in how it stores records, locks rows or numbers IDs.
 */
export interface ConformanceHost {
  /**
   * The approval port Draflow holds for one organization. The host maps the
   * organization to its tenant: a port must not see or change another tenant's requests.
   */
  approvals(tenantId: string): ApprovalPort;
  /** The host's authoritative clock, which the kit moves forward. */
  readonly clock: { now(): number; advance(ms: number): void | Promise<void> };
  /** Creates a fresh tenant with synthetic records. Each call is independent. */
  setup(): Promise<Scene>;

  // Approval records (chapter 7).
  /** An approver's answer, as the host's own answer screen would submit it. */
  answer(input: AnswerInput): Promise<AnswerOutcome>;
  /** Cancels a pending task by an authorized user (not a run cancel). */
  cancelTask(input: { tenantId: string; actor: string; requestId: string }): Promise<CancelTaskOutcome>;
  /** Runs the host's due-date sweep once, as its shared scheduler would. */
  runExpiry(): Promise<void>;
  /** The committed approval record of a request, or undefined if there is none (yet). */
  receipt(tenantId: string, requestId: string): Promise<Receipt | undefined>;
  /** Every decision event the host's outbox holds for a tenant, in commit order. */
  decisionEvents(tenantId: string): Promise<DecisionEvent[]>;
  /** Ends a user's access in the tenant (account disabled or membership removed). */
  revoke(tenantId: string, userId: string): Promise<void>;

  // Business updates (chapter 9).
  /** Registers a business request (an open operation) to change the resource's subject. */
  openOperation(input: { tenantId: string; actor: string; value: string }): Promise<{ operationId: string }>;
  /** The final command that applies an approved operation. */
  execute(command: ExecuteCommand): Promise<CommandOutcome>;
  /** Cancels an open operation: withdrawn by its requester, or closed by a decision. */
  cancelOperation(command: CancelOperationCommand): Promise<CancelOperationOutcome>;
  /** A person edits the resource directly, outside any operation. */
  edit(input: EditInput): Promise<{ status: 'saved'; recordVersion: number } | { status: 'rejected'; reason: string }>;
  /** The resource as the host holds it now. */
  record(tenantId: string): Promise<ResourceState>;
  /** Fetches a stored command result again, as its caller would after losing the response. */
  commandResult(input: {
    tenantId: string;
    actor: string;
    commandType: 'execute' | 'cancel';
    commandId: string;
  }): Promise<CommandOutcome | CancelOperationOutcome | { status: 'rejected'; reason: 'forbidden' | 'not_found' }>;
  /**
   * The business events the final commands (`execute` and `cancelOperation`) put in a
   * tenant's outbox, in commit order. Events of the business request itself (what
   * `openOperation` records, such as `dueChange.requested`) are left out.
   */
  businessEvents(tenantId: string): Promise<BusinessEvent[]>;

  /**
   * Optional fault injection. Cases that need it are skipped without it. `arm` makes
   * the next state-changing call stop at the boundary: `beforeCommit` throws with
   * nothing saved, `afterCommit` saves everything and then throws, as if the response
   * were lost, and `receiptLookup` fails the next approval record lookup temporarily.
   */
  readonly faults?: { arm(boundary: FaultBoundary): void };
  /**
   * Present on a host that aggregates several approvers in one request under ALL or ANY
   * (H1b, proposal 7.4). Cases that need it are skipped without it. A host without it is
   * checked at the H1a level, where a policy that resolves to two or more approvers is
   * refused.
   */
  readonly multiApproval?: {
    /**
     * Changes whom a policy's approver source (a role or group) holds now, as an
     * administrator would, without a new policy revision. Requests already created keep
     * the assignees they were created with.
     */
    setApprovers(tenantId: string, policyId: string, users: readonly string[]): Promise<void>;
  };
  /**
   * Present on a host that delivers business requests and approval decisions to Draflow
   * through a queue of its own (I1a plan D-I1). Cases that need it are skipped without it.
   */
  readonly workflowDelivery?: WorkflowDelivery;
  /**
   * Present on a host that runs Draflow's business commands (ADR 0004 §2, I1a plan D-I3 to
   * D-I5). Cases that need it are skipped without it.
   */
  readonly commands?: HostCommands;
  /**
   * Present on a host that holds an agent's change set for approval before it applies it
   * (I1b plan D-B1, option A). Cases that need it are skipped without it.
   */
  readonly changeSets?: ChangeSets;
  /**
   * Present on a host that stores and publishes rule definitions (ADR 0005 section 5,
   * R2-07). Cases that need it are skipped without it.
   */
  readonly rulePublication?: RulePublication;
  /**
   * Present on a host that takes `return` as an answer (H2, D-H2-2 and D-H2-3): one
   * assignee's send-back ends the request at once as `rejected` with the reason `returned`,
   * under every mode. The requester asks again with a new operation. Cases that need it are
   * skipped without it.
   */
  readonly sendBack?: true;
  /**
   * Present on a host whose administrators move an unanswered assignment of a pending
   * request to another member (H2, D-H2-4). Cases that need it are skipped without it.
   */
  readonly reassignment?: Reassignment;
  /**
   * Present on a host where an approver lets a delegate answer their assignments for a period
   * (H2, D-H2-5), with `onBehalfOf` on the answer. Cases that need it are skipped without it.
   */
  readonly delegation?: Delegation;
  /**
   * Present on a host that can stop its next apply at a point the kit picks, so that the kit
   * writes to the same or a related row right then (S-03, kit 0.6.0). Cases that need it are
   * skipped without it.
   */
  readonly races?: Races;
  /** Releases what the host holds. Called once per case. */
  close?(): Promise<void>;
}

/**
 * The host's queue of events for Draflow, as in Phase 8: an event is queued in the same
 * commit as what it reports, claimed under a lease, and confirmed with Draflow's durable
 * receipt. A claim whose lease runs out is delivered again under the same `eventId`.
 */
export interface WorkflowDelivery {
  /**
   * Leases the tenant's oldest delivery that is not confirmed and not under an unexpired
   * lease, in commit order, to `leaseToken` for `leaseMs`. Undefined when none is due.
   */
  claim(input: { tenantId: string; leaseToken: string; leaseMs: number }): Promise<Delivery | undefined>;
  /**
   * Records Draflow's receipt (the run it started, or the decision it took). True when
   * `leaseToken` holds the delivery's latest lease, also once that lease has run out if
   * nobody claimed it since, and for a resend of the same confirmation. False otherwise:
   * a stale lease cannot confirm what another claimant now holds.
   */
  confirm(input: { tenantId: string; deliveryId: string; leaseToken: string; receipt: string }): Promise<boolean>;
}

/** One claim of a queued event. */
export type Delivery = {
  deliveryId: string;
  /** The event's own ID. The same on every delivery of the event. */
  eventId: string;
  /** 1 on the first claim, one more on each claim after a lease ran out. */
  attempt: number;
} & (
  | { eventType: 'operation.requested'; payload: OperationRequested }
  | { eventType: 'approval.decision.committed'; payload: DecisionEvent }
);

/**
 * A business request as Draflow starts a workflow from it (I1b plan D-B3). The shape is the
 * same for every kind of request: what is business-specific stays in `subject` and `facts`,
 * which the host fills and the workflow reads. Draflow checks only `operationId`, and picks
 * the workflow by `operationType` (D-B2). The reference businesses the kit checks are in
 * `REFERENCE_OPERATIONS`.
 */
export interface OperationRequested {
  tenantId: string;
  operationId: string;
  /** The host's name for the kind of request, such as `task.dueChange`. */
  operationType: string;
  /** What the request is about, as the host names it: a task, or a set of changes. */
  resourceType: string;
  resourceId: string;
  /** What the request asks for, as the host describes it. Never changes for the operation. */
  subject: { [key: string]: unknown };
  /** The version of the request's content the approval is for. */
  subjectContentVersion: number;
  /**
   * Values the host derived for the workflow to route by, such as a delay counted in the
   * resource's time zone (proposal 6.3). Draflow does no business arithmetic itself.
   */
  facts: { [key: string]: unknown };
}

/**
 * Business commands Draflow runs, for one tenant: the shape of `HostCommandPort` in
 * `@draflow/host-command`, repeated here so the kit depends on no other package for it.
 * Draflow never names an actor: the host runs each command as the principal it fixed for
 * the operation (the requester, I1a plan D-I4).
 *
 * - `apply` (input `{}`) applies an approved operation. It checks the approval record, the
 *   subject version and the operation, but no record version: an edit of another field
 *   does not stop it (I1a plan 6.4). `succeeded` carries `{ recordVersion }`.
 * - `close` (input `{ reason }`, the request's terminal result: `rejected`, `expired` or
 *   `canceled`) closes an open operation. An operation already closed also succeeds; one
 *   already applied is refused with `already_committed`.
 * - `record` (input `{ target, status, reference? }`) records what happened to an applied
 *   operation outside the host, such as a calendar entry (I1a plan D-I5). It never changes
 *   the resource. `status` is `reflected` or `failed`.
 *
 * Each outcome is stored under the command's type and ID. The same command again returns
 * it with `replayed: true`; the same ID with another operation or input is refused with
 * `conflict`.
 */
export interface HostCommands {
  port(tenantId: string): CommandPort;
  /** What `record` saved for an operation, in commit order. */
  reflections(tenantId: string, operationId: string): Promise<Reflection[]>;
}

/**
 * An agent's change set (I1b plan D-B1): an agent, acting for a person who delegated to it,
 * asks to change the subject of several resources at once. The host holds the set as one
 * operation of type `agent.taskChangeSet` and queues its request in the same commit. The
 * set never changes once requested. `apply` changes every resource in one commit, or
 * none: if any of them changed its subject since the request, it is refused with
 * `stale_subject`. It runs as the delegating person, who must still have access; the agent
 * and that person never approve the set.
 */
export interface ChangeSets {
  /**
   * Prepares a scene's tenant for change sets: an agent the requester delegates to, and at
   * least four resources a set may change. The agent is not a member who can answer.
   */
  prepare(scene: Scene): Promise<{ agent: string; resourceIds: string[] }>;
  /**
   * Requests a change set. Throws when the actor has no access, the agent is not theirs,
   * or the changes are empty, more than `MAX_CHANGE_SET_SIZE`, repeat a resource or name
   * one the tenant does not have.
   */
  open(input: { tenantId: string; actor: string; agent: string; changes: readonly Change[] }): Promise<{ operationId: string }>;
  /** A person edits one of the resources directly, outside any operation. */
  edit(input: Omit<EditInput, 'tenantId'> & { tenantId: string; resourceId: string }): ReturnType<ConformanceHost['edit']>;
  /** The resources change sets act on, as the host holds them now, in `prepare`'s order. */
  records(tenantId: string): Promise<ResourceState[]>;
}

/**
 * A tenant's published rule definitions (ADR 0005 section 5): `draflow.rule` and
 * `draflow.decisionTable` documents, each revision stored once and never changed. The host
 * decides who may publish, and records who did and when. Before it stores a revision, it
 * runs `checkPublication` from `@draflow/rules/manage` with the latest revision it holds of
 * the same ID as `previous`, refuses the candidate unless the check finds it publishable,
 * and stores it with the digest that check computed. Publishing one ID is serialized: of two
 * candidates for the same revision, one is stored. The host keeps every revision a run, task,
 * business record or audit period may still refer to; the kit checks that publishing and the
 * host's sweep never remove one. Revisions published before the digest rule keep their
 * stored digests (D-R2-4); the kit publishes only new ones.
 */
export interface RulePublication {
  /** Gives the scene's tenant a user who may publish definitions. The scene's other users may not. */
  prepare(scene: Scene): Promise<{ publisher: string }>;
  /**
   * Optional (X-06, kit 0.6.0): gives the scene's tenant a user whom the host lets edit rule
   * definitions but not publish them, such as a role that may change drafts. Cases that need
   * it are skipped on a host without it.
   */
  prepareEditor?(scene: Scene): Promise<{ editor: string }>;
  /**
   * Publishes a definition document, with the definition's saved tests if given, as the
   * host's publish action would. The definition has no wrapper: the host computes the
   * digest and adds no dependencies.
   */
  publish(input: {
    tenantId: string;
    actor: string;
    definition: { [key: string]: unknown };
    tests?: { [key: string]: unknown };
  }): Promise<PublishOutcome>;
  /**
   * Exactly that revision, as the host's rule resolver hands it to the Rule Evaluate node,
   * or undefined when the tenant has no such revision. Never another revision, never the
   * latest. Each call returns a copy.
   */
  resolve(input: { tenantId: string; id: string; revision: number }): Promise<PublishedDefinition | undefined>;
  /** The publication record of every revision of a definition, by revision. */
  revisions(input: { tenantId: string; id: string }): Promise<PublishedRevision[]>;
}

/** A published revision as Draflow resolves it: the shape of a resolved rule or decision table. */
export interface PublishedDefinition {
  definition: { [key: string]: unknown };
  contentDigest: string;
  dependencies: readonly { id: string; revision: number; contentDigest: string }[];
}

export interface PublishedRevision {
  revision: number;
  contentDigest: string;
  publishedBy: string;
  publishedAt: number;
}

/**
 * `forbidden`: the actor may not publish in the tenant. The others are the reasons of
 * `checkPublication`, as it returned them.
 */
export type PublishRefusal =
  | 'forbidden'
  | 'invalid_definition'
  | 'id_mismatch'
  | 'already_published'
  | 'revision_conflict'
  | 'revision_not_newer'
  | 'invalid_tests'
  | 'tests_failed';

export type PublishOutcome =
  | { status: 'published'; id: string; revision: number; contentDigest: string }
  | { status: 'refused'; reasons: PublishRefusal[] };

/** One change of a change set: the subject a resource should have. */
export interface Change {
  resourceId: string;
  value: string;
}

export interface CommandPort {
  execute(command: PortCommand, signal: AbortSignal): Promise<PortOutcome>;
  result(ref: { type: string; commandId: string }, signal: AbortSignal): Promise<PortOutcome | { status: 'unknown' }>;
}

export interface PortCommand {
  type: string;
  commandId: string;
  operationId: string;
  input: { [key: string]: unknown };
}

export type PortOutcome =
  | { status: 'succeeded'; data: { [key: string]: unknown }; replayed: boolean }
  | { status: 'refused'; reason: string }
  | { status: 'retryable' };

export interface Reflection {
  commandId: string;
  target: string;
  status: 'reflected' | 'failed';
  reference?: string;
  recordedAt: number;
}

export type FaultBoundary = 'beforeCommit' | 'afterCommit' | 'receiptLookup';

/**
 * A stop in the host's next apply, so that the kit writes to the same or a related row
 * between the apply's checks and its commit (S-03, kit 0.6.0).
 */
export interface Races {
  /**
   * Makes the host's next apply of an approved operation stop once it has read and checked
   * what it applies, before it writes. That apply is `execute`, or the `apply` command of
   * `commands`. `reached` resolves when the apply has stopped there, and `release` lets it go
   * on. Meanwhile the kit writes through the host's own calls (`edit`, `changeSets.edit`). The
   * host may make that write wait until the apply commits, or let it commit first and check
   * again when the apply commits; either way, the apply and the write never both commit on
   * what each read before the other.
   */
  pauseApply(): { reached: Promise<void>; release(): void };
}

/**
 * One tenant with synthetic records: a requester, the approvers the policies resolve to,
 * a member with no assignment, and a resource whose subject an operation asks to change
 * (in the reference flow, a task's due date).
 */
export interface Scene {
  tenantId: string;
  requester: string;
  approver: string;
  /** The other approver of the multi-approver policies. */
  secondApprover: string;
  /** A member of the tenant who is not assigned to approve. */
  member: string;
  /** A tenant and user that exist alongside, to check tenant boundaries. */
  foreign: { tenantId: string; user: string };
  /** The approval step the operation needs. */
  approvalStepId: string;
  /** How long after its creation a request is due, under the host's policy. */
  approvalMs: number;
  /** Resolves to `approver` alone. */
  policy: PolicyRef;
  /** Resolves to nobody. */
  emptyPolicy: PolicyRef;
  /** Resolves to the requester. */
  selfPolicy: PolicyRef;
  /** `approver` and `secondApprover` under ALL. Refused at the H1a level. */
  allPolicy: PolicyRef;
  /** `approver` and `secondApprover` under ANY. Refused at the H1a level. */
  anyPolicy: PolicyRef;
  /** Lists `approver` twice and `secondApprover` once, under ALL: two assignees once normalized. */
  duplicatePolicy: PolicyRef;
  /** `approver` and the requester under ANY. Refused: the set includes the requester. */
  groupSelfPolicy: PolicyRef;
}

export interface PolicyRef {
  id: string;
  revision: number;
}

export interface AnswerInput {
  tenantId: string;
  actor: string;
  requestId: string;
  /** `return` is a send-back, for a host with `sendBack` (H2). */
  answer: AnswerKind;
  /**
   * For a host with `delegation`: the assignee the actor answers for, as their delegate. The
   * answer counts as that assignee's one answer. Absent when the actor answers for themselves.
   */
  onBehalfOf?: string;
  /** Identifies this answer request. The same key with the same answer is a resend. */
  requestKey: string;
}

/** An assignee's answer. `return` sends the request back to the requester (H2, D-H2-2). */
export type AnswerKind = 'approve' | 'reject' | 'return';

export type AnswerOutcome =
  /** The answer decided the task. `replayed` is true for a resend of the same request. */
  | { status: 'accepted'; result: ApprovalResult; replayed: boolean }
  /** The answer was saved, and the task waits for other assignees. */
  | { status: 'recorded'; replayed: boolean }
  /** The assignee had already answered, or a different answer under the same request key. */
  | { status: 'conflict' }
  /** The task had already ended without this assignee's answer, or its due time had come. */
  | { status: 'closed'; result: ApprovalResult }
  | { status: 'denied'; reason: string };

export type CancelTaskOutcome =
  | { status: 'canceled' }
  | { status: 'alreadyTerminal'; result: ApprovalResult }
  | { status: 'denied'; reason: string };

/** One accepted answer, as the receipt keeps it. */
export interface ReceiptDecision {
  /** Who answered: the assignee, or their delegate. */
  actor: string;
  answer: AnswerKind;
  /** The assignee a delegate answered for (D-H2-5). Absent when the assignee answered. */
  onBehalfOf?: string;
}

/** A host's approval record (proposal 7.5). */
export interface Receipt {
  receiptId: string;
  requestId: string;
  tenantId: string;
  resourceType: string;
  resourceId: string;
  purpose: string;
  operationId: string;
  approvalStepId: string;
  occurrence: number;
  subjectContentVersion: number;
  definitionId: string;
  definitionRevision: number;
  result: ApprovalResult;
  decidedAt: number;
  /** How the answers were aggregated, fixed by the policy. */
  mode: ApprovalMode;
  /**
   * The assignees fixed when the request was created, normalized (no duplicates), with each
   * reassignment applied in place.
   */
  assignees: string[];
  /**
   * Every answer accepted before the task ended, in order. An expiry or cancel keeps the
   * answers given until then.
   */
  decisions: ReceiptDecision[];
  /** As on the decision: `returned` on a send-back, absent otherwise. */
  reason?: ApprovalReason;
  /** Every reassignment of the request, in order (D-H2-4). Absent or empty when there was none. */
  reassignments?: ReassignmentRecord[];
}

/**
 * A host's reassignment of approval assignments (H2, D-H2-4). Only an active administrator
 * of the tenant moves an assignment, and only one not yet answered, of a pending request.
 * The due time, policy and mode do not change, and no decision event is sent.
 */
export interface Reassignment {
  /** Makes an active administrator in the scene's tenant, who holds no assignment. */
  prepare(scene: Scene): Promise<{ admin: string }>;
  reassign(input: ReassignInput): Promise<ReassignOutcome>;
}

export interface ReassignInput {
  tenantId: string;
  /** The administrator who moves the assignment. */
  actor: string;
  requestId: string;
  /** The assignee whose assignment moves. */
  from: string;
  /** Who takes it: an active member of the tenant, not the requester, holding no other assignment of the request. */
  to: string;
  /** Why it moves, kept in the history. Not empty. */
  reason: string;
  /** Identifies this move. The same key with the same move is a resend. */
  requestKey: string;
}

/** Why a reassignment was refused. Each is final: a plain retry gets the same answer. */
export type ReassignRefusal =
  /** The actor is not an active administrator of the tenant. */
  | 'forbidden'
  | 'not_found'
  /** The request has ended, or its due time has come. */
  | 'closed'
  /** `from` holds no assignment of the request. */
  | 'not_assigned'
  /** `from` has already answered. */
  | 'answered'
  /** `to` is the requester. */
  | 'self_approval'
  /** `to` already holds an assignment of the request. */
  | 'already_assigned'
  /** `to` is not an active member of the tenant. */
  | 'invalid_target'
  /** The reason is empty. */
  | 'invalid_input';

export type ReassignOutcome =
  | { status: 'moved'; replayed: boolean }
  /** The request key names a different move. */
  | { status: 'conflict' }
  | { status: 'refused'; reason: ReassignRefusal };

/**
 * A host's delegation of answers (H2, D-H2-5). The approver sets it for themselves. While it
 * is in force (`startsAt` inclusive, `endsAt` exclusive, not revoked) the delegate may answer
 * the approver's assignments with `onBehalfOf`, checked when they answer: a delegate who is
 * no longer active, is the requester, or holds an assignment of the same request is denied.
 * The assignment stays the approver's, with one answer from either of them. A delegate never
 * delegates further: a delegation to a delegate does not reach the first approver.
 */
export interface Delegation {
  delegate(input: DelegateInput): Promise<DelegateOutcome>;
  /** Only the approver who set it revokes it. Revoking again returns `replayed: true`. */
  revokeDelegation(input: { tenantId: string; actor: string; delegationId: string }): Promise<RevokeDelegationOutcome>;
}

export interface DelegateInput {
  tenantId: string;
  /** The approver who delegates, and sets the delegation. */
  from: string;
  /** The delegate: another active member of the tenant. */
  to: string;
  /** Epoch milliseconds on the host's clock. `startsAt` is before `endsAt`. */
  startsAt: number;
  endsAt: number;
  /** Identifies this delegation. The same key with the same delegation is a resend. */
  requestKey: string;
}

/** Why a delegation was refused. Each is final. */
export type DelegateRefusal =
  /** `from` is not an active member of the tenant. */
  | 'forbidden'
  /** `to` is `from`, or not an active member of the tenant. */
  | 'invalid_target'
  /** The times are not whole milliseconds, or `startsAt` is not before `endsAt`. */
  | 'invalid_period';

export type DelegateOutcome =
  | { status: 'delegated'; delegationId: string; replayed: boolean }
  /** The request key names a different delegation. */
  | { status: 'conflict' }
  | { status: 'refused'; reason: DelegateRefusal };

export type RevokeDelegationOutcome =
  | { status: 'revoked'; replayed: boolean }
  /** `forbidden`: the actor did not set it. */
  | { status: 'refused'; reason: 'forbidden' | 'not_found' };

/** One move of an assignment, as the receipt keeps it. */
export interface ReassignmentRecord {
  from: string;
  to: string;
  actor: string;
  reason: string;
  /** The host's time of the move, epoch milliseconds. */
  at: number;
}

/** `single` is one assignee (H1a). `all` and `any` follow the table in proposal 7.4. */
export type ApprovalMode = 'single' | 'all' | 'any';

/** A decision event as the host's outbox delivers it to Draflow. */
export interface DecisionEvent {
  organization: string;
  eventId: string;
  decision: ApprovalDecision;
}

/**
 * The final command of the reference operation, a due-date change. An approval given for
 * another purpose, such as a change set's, never applies through it: naming such an
 * operation is refused with `not_found` or `receipt_mismatch`, and naming its receipt with
 * `receipt_mismatch` (H-A03, kit 0.6.0).
 */
export interface ExecuteCommand {
  tenantId: string;
  actor: string;
  commandId: string;
  operationId: string;
  expectedRecordVersion: number;
  /** A receipt the caller names. The host checks it; it is never proof by itself. */
  receiptRef?: string;
}

/** Why a command was refused. Each is final: a plain retry gets the same answer. */
export type RejectReason =
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'already_committed'
  | 'operation_canceled'
  | 'missing_receipt'
  | 'not_approved'
  | 'receipt_mismatch'
  | 'stale_subject'
  | 'stale_version';

export type CommandOutcome =
  | { status: 'committed'; recordVersion: number; replayed: boolean }
  | { status: 'rejected'; reason: RejectReason }
  /** A temporary failure (for example, the approval record lookup was unavailable). */
  | { status: 'retryable' };

export interface CancelOperationCommand {
  tenantId: string;
  actor: string;
  commandId: string;
  operationId: string;
  /** `withdrawn` by the requester, or the terminal result of the operation's request. */
  reason: 'withdrawn' | 'rejected' | 'expired' | 'canceled';
}

export type CancelOperationOutcome =
  | { status: 'canceled'; replayed: boolean }
  | { status: 'alreadyCommitted' }
  | { status: 'rejected'; reason: RejectReason };

export interface EditInput {
  tenantId: string;
  actor: string;
  /** `subject` is what operations ask to change; `note` is an unrelated field. */
  field: 'subject' | 'note';
  value: string;
  expectedRecordVersion: number;
}

export interface ResourceState {
  resourceType: string;
  resourceId: string;
  subject: string;
  note: string;
  /** Advances on every change; guards concurrent updates. */
  recordVersion: number;
  /** Advances only when the approved subject changes. */
  subjectContentVersion: number;
}

/** A business event (proposal 9.2). */
export interface BusinessEvent {
  tenantId: string;
  eventId: string;
  eventType: string;
  eventSchemaVersion: number;
  resourceType: string;
  resourceId: string;
  recordVersion: number;
  operationId: string;
  causationId: string;
  correlationId: string;
  occurredAt: number;
}
