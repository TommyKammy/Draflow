import assert from 'node:assert/strict';
import type { AnswerInput, ConformanceHost, DelegateInput, Scene } from './contract.js';
import { pendingRequest, signal, type ConformanceCase } from './kit.js';
import { multiRequest } from './multi-approval-cases.js';

/** A case of the delegation of H2 (D-H2-5), for hosts that take delegated answers. */
const delegation = (c: Omit<ConformanceCase, 'contract'>): ConformanceCase => ({
  ...c,
  contract: 'approval-record',
  needs: [...new Set(['delegation' as const, ...(c.needs ?? [])])],
});

const HOUR = 3_600_000;
/** Keeps request keys apart, so that no case depends on how a host keeps denied requests. */
let sequence = 0;
const recorded = { status: 'recorded', replayed: false } as const;
const approved = { status: 'accepted', result: 'approved', replayed: false } as const;

/** Sets a delegation from `from` to `to`, from now for a day unless told otherwise, and returns its ID. */
async function delegate(host: ConformanceHost, scene: Scene, from: string, to: string, extra: Partial<DelegateInput> = {}) {
  const now = host.clock.now();
  const outcome = await host.delegation!.delegate({
    tenantId: scene.tenantId,
    from,
    to,
    startsAt: now,
    endsAt: now + 24 * HOUR,
    requestKey: `delegate:${from}:${to}:${++sequence}`,
    ...extra,
  });
  if (outcome.status !== 'delegated') throw new Error(`Expected the delegation to be set, got ${JSON.stringify(outcome)}`);
  return outcome.delegationId;
}

/** Answers `requestId` as `actor`, for `onBehalfOf` when given. */
const answerAs = (host: ConformanceHost, scene: Scene, requestId: string, actor: string, onBehalfOf?: string, extra: Partial<AnswerInput> = {}) =>
  host.answer({
    tenantId: scene.tenantId,
    actor,
    requestId,
    answer: 'approve',
    requestKey: `${requestId}:${actor}:${onBehalfOf ?? 'self'}:${++sequence}`,
    ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
    ...extra,
  });

/** Checks that `requestId` is still pending, with no decision event. */
async function stillPending(host: ConformanceHost, scene: Scene, requestId: string, label: string) {
  assert.deepEqual(await host.approvals(scene.tenantId).query(requestId, signal()), { status: 'pending' }, label);
  const events = (await host.decisionEvents(scene.tenantId)).filter((event) => event.decision.requestId === requestId);
  assert.deepEqual(events, [], `${label}: no decision event`);
}

/** H-C03: a delegate answers an approver's assignment once, within the delegation's rules (D-H2-5). */
export const delegationCases: readonly ConformanceCase[] = [
  delegation({
    id: 'delegation.answer',
    covers: ['H-C03', 'D-H2-5'],
    title: "a delegate's answer counts as the approver's one answer, and the receipt keeps who answered for whom",
    async run(host) {
      const { scene, requestId } = await pendingRequest(host);
      const now = host.clock.now();
      const input = { tenantId: scene.tenantId, from: scene.approver, to: scene.member, startsAt: now, endsAt: now + HOUR, requestKey: 'delegate-' + requestId };
      const set = await host.delegation!.delegate(input);
      assert.equal(set.status, 'delegated');
      const delegationId = (set as { delegationId: string }).delegationId;
      assert.deepEqual(await host.delegation!.delegate(input), { status: 'delegated', delegationId, replayed: true });
      assert.deepEqual(await host.delegation!.delegate({ ...input, endsAt: now + 2 * HOUR }), { status: 'conflict' });

      const alone = await answerAs(host, scene, requestId, scene.member);
      assert.equal(alone.status, 'denied', 'a delegate answers only for the approver, with onBehalfOf');
      await stillPending(host, scene, requestId, 'after the delegate answered for themselves');
      const key = { requestKey: 'delegated-' + requestId };
      assert.deepEqual(await answerAs(host, scene, requestId, scene.member, scene.approver, key), approved);
      assert.deepEqual(await answerAs(host, scene, requestId, scene.member, scene.approver, key), { ...approved, replayed: true });
      assert.deepEqual(await answerAs(host, scene, requestId, scene.member, undefined, key), { status: 'conflict' });
      assert.deepEqual(await answerAs(host, scene, requestId, scene.approver), { status: 'conflict' }, 'the approver no longer answers');

      const receipt = await host.receipt(scene.tenantId, requestId);
      assert.ok(receipt);
      assert.equal(receipt.result, 'approved');
      assert.deepEqual(receipt.assignees, [scene.approver], 'the assignment stays the approver\'s');
      assert.deepEqual(receipt.decisions, [{ actor: scene.member, answer: 'approve', onBehalfOf: scene.approver }]);
      assert.equal((await host.decisionEvents(scene.tenantId)).length, 1);
    },
  }),
  delegation({
    id: 'delegation.one-answer',
    covers: ['H-C03', 'D-H2-5', 'H-B01'],
    title: 'under ALL the approver and their delegate give one answer between them; a co-assignee is never a delegate',
    needs: ['multiApproval'],
    async run(host) {
      const self = await multiRequest(host, (s) => s.allPolicy);
      await delegate(host, self.scene, self.scene.approver, self.scene.member);
      assert.deepEqual(await answerAs(host, self.scene, self.requestId, self.scene.approver), recorded);
      assert.deepEqual(await answerAs(host, self.scene, self.requestId, self.scene.member, self.scene.approver), { status: 'conflict' });
      assert.deepEqual(await answerAs(host, self.scene, self.requestId, self.scene.secondApprover), approved);
      assert.deepEqual((await self.receipt()).decisions, [
        { actor: self.scene.approver, answer: 'approve' },
        { actor: self.scene.secondApprover, answer: 'approve' },
      ]);

      const first = await multiRequest(host, (s) => s.allPolicy);
      await delegate(host, first.scene, first.scene.approver, first.scene.member);
      assert.deepEqual(await answerAs(host, first.scene, first.requestId, first.scene.member, first.scene.approver), recorded);
      await first.pending('after the delegated answer');
      assert.deepEqual(await answerAs(host, first.scene, first.requestId, first.scene.approver), { status: 'conflict' });
      assert.deepEqual(await answerAs(host, first.scene, first.requestId, first.scene.secondApprover), approved);
      assert.deepEqual((await first.receipt()).decisions, [
        { actor: first.scene.member, answer: 'approve', onBehalfOf: first.scene.approver },
        { actor: first.scene.secondApprover, answer: 'approve' },
      ]);

      const co = await multiRequest(host, (s) => s.allPolicy);
      await delegate(host, co.scene, co.scene.approver, co.scene.secondApprover);
      const twice = await answerAs(host, co.scene, co.requestId, co.scene.secondApprover, co.scene.approver);
      assert.equal(twice.status, 'denied', 'a co-assignee would answer two assignments');
      await co.pending('after the co-assignee tried');
    },
  }),
  delegation({
    id: 'delegation.period',
    covers: ['H-C03', 'D-H2-5'],
    title: 'a delegate is denied before and after the period, after revocation, and once their access is revoked',
    async run(host) {
      const { scene, requestId } = await pendingRequest(host);
      // Steps within the host's approval lifetime, so the request stays pending throughout.
      const step = Math.max(1, Math.floor(scene.approvalMs / 4));
      const t0 = host.clock.now();
      await delegate(host, scene, scene.approver, scene.member, { startsAt: t0 + step, endsAt: t0 + 2 * step });
      assert.equal((await answerAs(host, scene, requestId, scene.member, scene.approver)).status, 'denied', 'before the period');
      await host.clock.advance(2 * step);
      assert.equal((await answerAs(host, scene, requestId, scene.member, scene.approver)).status, 'denied', 'at its end');

      const revoked = await delegate(host, scene, scene.approver, scene.member);
      const revoke = { tenantId: scene.tenantId, actor: scene.approver, delegationId: revoked };
      assert.deepEqual(await host.delegation!.revokeDelegation(revoke), { status: 'revoked', replayed: false });
      assert.deepEqual(await host.delegation!.revokeDelegation(revoke), { status: 'revoked', replayed: true });
      assert.equal((await answerAs(host, scene, requestId, scene.member, scene.approver)).status, 'denied', 'after revocation');

      await delegate(host, scene, scene.approver, scene.member, { startsAt: host.clock.now() - 1 });
      await host.revoke(scene.tenantId, scene.member);
      assert.equal((await answerAs(host, scene, requestId, scene.member, scene.approver)).status, 'denied', 'once revoked');
      await stillPending(host, scene, requestId, 'after the denied answers');

      assert.deepEqual(await answerAs(host, scene, requestId, scene.approver), approved);
      assert.deepEqual((await host.receipt(scene.tenantId, requestId))?.decisions, [{ actor: scene.approver, answer: 'approve' }]);
    },
  }),
  delegation({
    id: 'delegation.refused',
    covers: ['H-C03', 'D-H2-5'],
    title: 'invalid delegations are refused, and a requester or a delegate of a delegate never answers for the approver',
    async run(host) {
      const { scene, requestId } = await pendingRequest(host);
      const sets = host.delegation!;
      const now = host.clock.now();
      const base = { tenantId: scene.tenantId, from: scene.approver, to: scene.member, startsAt: now, endsAt: now + HOUR };
      const refused = (reason: string) => ({ status: 'refused', reason });
      assert.deepEqual(await sets.delegate({ ...base, from: scene.foreign.user, requestKey: 'r1' }), refused('forbidden'));
      assert.deepEqual(await sets.delegate({ ...base, to: scene.approver, requestKey: 'r2' }), refused('invalid_target'));
      assert.deepEqual(await sets.delegate({ ...base, to: scene.foreign.user, requestKey: 'r3' }), refused('invalid_target'));
      assert.deepEqual(await sets.delegate({ ...base, endsAt: now, requestKey: 'r4' }), refused('invalid_period'));
      assert.deepEqual(await sets.delegate({ ...base, startsAt: now + 0.5, requestKey: 'r5' }), refused('invalid_period'));

      const id = await delegate(host, scene, scene.approver, scene.member);
      assert.deepEqual(await sets.revokeDelegation({ tenantId: scene.tenantId, actor: scene.member, delegationId: id }), refused('forbidden'));
      assert.deepEqual(await sets.revokeDelegation({ tenantId: scene.tenantId, actor: scene.approver, delegationId: 'unknown' }), refused('not_found'));

      await delegate(host, scene, scene.member, scene.secondApprover);
      assert.equal((await answerAs(host, scene, requestId, scene.secondApprover, scene.approver)).status, 'denied', 'no re-delegation');
      assert.equal((await answerAs(host, scene, requestId, scene.secondApprover, scene.member)).status, 'denied', 'the delegator holds no assignment');
      await delegate(host, scene, scene.approver, scene.requester);
      assert.equal((await answerAs(host, scene, requestId, scene.requester, scene.approver)).status, 'denied', 'the requester never approves');
      await stillPending(host, scene, requestId, 'after the denied answers');

      assert.deepEqual(await answerAs(host, scene, requestId, scene.member, scene.approver), approved, 'the valid delegation still answers');
    },
  }),
];
