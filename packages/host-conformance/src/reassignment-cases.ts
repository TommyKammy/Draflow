import assert from 'node:assert/strict';
import type { ConformanceHost, ReassignInput, Scene } from './contract.js';
import { approvedRequest, pendingRequest, signal, type ConformanceCase } from './kit.js';
import { multiRequest } from './multi-approval-cases.js';

/** A case of the reassignment of H2 (D-H2-4), for hosts whose administrators move assignments. */
const reassignment = (c: Omit<ConformanceCase, 'contract'>): ConformanceCase => ({
  ...c,
  contract: 'approval-record',
  needs: [...new Set(['reassignment' as const, ...(c.needs ?? [])])],
});

const moved = { status: 'moved', replayed: false } as const;
const sorted = (values: readonly string[]) => [...values].sort();

/** The scene's administrator, and a way to move one of `requestId`'s assignments as anyone. */
async function mover(host: ConformanceHost, scene: Scene, requestId: string) {
  const { admin } = await host.reassignment!.prepare(scene);
  let count = 0;
  const move = (from: string, to: string, extra: Partial<ReassignInput> = {}) =>
    host.reassignment!.reassign({
      tenantId: scene.tenantId,
      actor: admin,
      requestId,
      from,
      to,
      reason: 'the approver is away',
      requestKey: `${requestId}:move-${++count}`,
      ...extra,
    });
  return { admin, move };
}

/** Checks that `requestId` is still pending, with no decision event. */
async function stillPending(host: ConformanceHost, scene: Scene, requestId: string, label: string) {
  assert.deepEqual(await host.approvals(scene.tenantId).query(requestId, signal()), { status: 'pending' }, label);
  const events = (await host.decisionEvents(scene.tenantId)).filter((event) => event.decision.requestId === requestId);
  assert.deepEqual(events, [], `${label}: a reassignment sends no decision event`);
  assert.equal(await host.receipt(scene.tenantId, requestId), undefined, `${label}: no receipt while pending`);
}

/** H-C02: administrators move unanswered assignments of pending requests (D-H2-4). */
export const reassignmentCases: readonly ConformanceCase[] = [
  reassignment({
    id: 'reassignment.move',
    covers: ['H-C02', 'D-H2-4'],
    title: 'an administrator moves an assignment: the new assignee answers, the previous one cannot, and the receipt keeps the move',
    async run(host) {
      const { scene, requestId } = await pendingRequest(host);
      const { admin, move } = await mover(host, scene, requestId);
      const input = { requestKey: 'move-' + requestId };
      const at = host.clock.now();
      assert.deepEqual(await move(scene.approver, scene.member, input), moved);
      assert.deepEqual(await move(scene.approver, scene.member, input), { ...moved, replayed: true });
      assert.deepEqual(await move(scene.approver, scene.secondApprover, input), { status: 'conflict' });
      await stillPending(host, scene, requestId, 'after the move');

      const base = { tenantId: scene.tenantId, requestId, answer: 'approve' as const };
      const previous = await host.answer({ ...base, actor: scene.approver, requestKey: 'previous-' + requestId });
      assert.equal(previous.status, 'denied', 'the previous assignee no longer answers');
      await stillPending(host, scene, requestId, 'after the previous assignee tried');
      const answered = await host.answer({ ...base, actor: scene.member, requestKey: 'answer-' + requestId });
      assert.deepEqual(answered, { status: 'accepted', result: 'approved', replayed: false });

      const receipt = await host.receipt(scene.tenantId, requestId);
      assert.ok(receipt);
      assert.deepEqual(receipt.assignees, [scene.member]);
      assert.deepEqual(receipt.decisions, [{ actor: scene.member, answer: 'approve' }]);
      assert.deepEqual(receipt.reassignments, [
        { from: scene.approver, to: scene.member, actor: admin, reason: 'the approver is away', at },
      ]);
      assert.equal((await host.decisionEvents(scene.tenantId)).length, 1, 'only the end sends a decision event');
    },
  }),
  reassignment({
    id: 'reassignment.all',
    covers: ['H-C02', 'D-H2-4', 'H-B01'],
    title: 'under ALL a move keeps the answers given; an answered assignment, or a move to a co-assignee, is refused',
    needs: ['multiApproval'],
    async run(host) {
      const { scene, requestId, answer, pending, receipt } = await multiRequest(host, (s) => s.allPolicy);
      const { move } = await mover(host, scene, requestId);
      assert.deepEqual(await answer(scene.approver, 'approve'), { status: 'recorded', replayed: false });
      assert.deepEqual(await move(scene.approver, scene.member), { status: 'refused', reason: 'answered' });
      assert.deepEqual(await move(scene.secondApprover, scene.approver), { status: 'refused', reason: 'already_assigned' });
      assert.deepEqual(await move(scene.secondApprover, scene.member), moved);
      await pending('after the move');
      assert.deepEqual(await answer(scene.member, 'approve'), { status: 'accepted', result: 'approved', replayed: false });
      const record = await receipt();
      assert.equal(record.mode, 'all', 'the mode does not change');
      assert.deepEqual(sorted(record.assignees), sorted([scene.approver, scene.member]));
      assert.deepEqual(record.decisions, [
        { actor: scene.approver, answer: 'approve' },
        { actor: scene.member, answer: 'approve' },
      ]);
      assert.deepEqual(
        record.reassignments?.map(({ from, to }) => [from, to]),
        [[scene.secondApprover, scene.member]],
      );
    },
  }),
  reassignment({
    id: 'reassignment.refused',
    covers: ['H-C02', 'D-H2-4'],
    title: 'a move by anyone but an active administrator, of an unassigned user, or to the requester or an invalid user is refused',
    async run(host) {
      const { scene, requestId } = await pendingRequest(host);
      const { admin, move } = await mover(host, scene, requestId);
      const refused = (reason: string) => ({ status: 'refused', reason });
      for (const actor of [scene.requester, scene.approver, scene.member]) {
        assert.deepEqual(await move(scene.approver, scene.member, { actor }), refused('forbidden'), `${actor} is no administrator`);
      }
      assert.deepEqual(await move(scene.approver, scene.member, { actor: scene.foreign.user }), refused('forbidden'));
      assert.deepEqual(await move(scene.approver, scene.member, { requestId: 'unknown-request' }), refused('not_found'));
      assert.deepEqual(await move(scene.member, scene.secondApprover), refused('not_assigned'));
      assert.deepEqual(await move(scene.approver, scene.requester), refused('self_approval'));
      assert.deepEqual(await move(scene.approver, scene.approver), refused('already_assigned'));
      assert.deepEqual(await move(scene.approver, scene.foreign.user), refused('invalid_target'));
      assert.deepEqual(await move(scene.approver, scene.member, { reason: '' }), refused('invalid_input'));
      await host.revoke(scene.tenantId, scene.secondApprover);
      assert.deepEqual(await move(scene.approver, scene.secondApprover), refused('invalid_target'));
      await host.revoke(scene.tenantId, admin);
      assert.deepEqual(await move(scene.approver, scene.member), refused('forbidden'), 'a revoked administrator');
      await stillPending(host, scene, requestId, 'after the refused moves');

      const answered = await host.answer({
        tenantId: scene.tenantId,
        actor: scene.approver,
        requestId,
        answer: 'approve',
        requestKey: 'answer-' + requestId,
      });
      assert.deepEqual(answered, { status: 'accepted', result: 'approved', replayed: false });
      const receipt = await host.receipt(scene.tenantId, requestId);
      assert.deepEqual(receipt?.assignees, [scene.approver]);
      assert.deepEqual(receipt?.reassignments ?? [], [], 'a refused move leaves no history');
    },
  }),
  reassignment({
    id: 'reassignment.ended',
    covers: ['H-C02', 'D-H2-4'],
    title: 'an ended request, or one whose due time has come, is never reassigned',
    async run(host) {
      const approved = await approvedRequest(host);
      const first = await mover(host, approved.scene, approved.requestId);
      assert.deepEqual(await first.move(approved.scene.approver, approved.scene.member), { status: 'refused', reason: 'closed' });
      assert.deepEqual(await host.receipt(approved.scene.tenantId, approved.requestId), approved.receipt);

      const due = await pendingRequest(host);
      const second = await mover(host, due.scene, due.requestId);
      await host.clock.advance(due.createdAt + due.scene.approvalMs - host.clock.now());
      assert.deepEqual(await second.move(due.scene.approver, due.scene.member), { status: 'refused', reason: 'closed' });

      const canceled = await pendingRequest(host);
      const third = await mover(host, canceled.scene, canceled.requestId);
      const cancel = await host.cancelTask({ tenantId: canceled.scene.tenantId, actor: canceled.scene.requester, requestId: canceled.requestId });
      assert.deepEqual(cancel, { status: 'canceled' });
      assert.deepEqual(await third.move(canceled.scene.approver, canceled.scene.member), { status: 'refused', reason: 'closed' });
      assert.deepEqual((await host.receipt(canceled.scene.tenantId, canceled.requestId))?.reassignments ?? [], []);
    },
  }),
  reassignment({
    id: 'reassignment.due-unchanged',
    covers: ['H-C02', 'D-H2-4'],
    title: 'a move keeps the due time: the request expires when it would have, with the move in its receipt',
    async run(host) {
      const { scene, requestId, createdAt } = await pendingRequest(host);
      const { move } = await mover(host, scene, requestId);
      await host.clock.advance(scene.approvalMs / 2);
      assert.deepEqual(await move(scene.approver, scene.member), moved);
      await host.clock.advance(createdAt + scene.approvalMs - 1 - host.clock.now());
      await stillPending(host, scene, requestId, 'just before the original due time');
      await host.clock.advance(1);
      const late = await host.answer({ tenantId: scene.tenantId, actor: scene.member, requestId, answer: 'approve', requestKey: 'late-' + requestId });
      assert.deepEqual(late, { status: 'closed', result: 'expired' });
      const receipt = await host.receipt(scene.tenantId, requestId);
      assert.equal(receipt?.result, 'expired');
      assert.deepEqual(receipt?.assignees, [scene.member]);
      assert.equal(receipt?.reassignments?.length, 1, 'the expired request keeps its move');
    },
  }),
];
