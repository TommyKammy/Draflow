import assert from 'node:assert/strict';
import type { ApprovalDecision } from './approval.js';
import type { ConformanceHost, Scene } from './contract.js';
import { approvedRequest, createRequest, keyFor, pendingRequest, signal, type ConformanceCase } from './kit.js';
import { multiRequest } from './multi-approval-cases.js';

/** A case of the send-back of H2 (D-H2-2, D-H2-3), for hosts that take `return` as an answer. */
const sendBack = (c: Omit<ConformanceCase, 'contract'>): ConformanceCase => ({
  ...c,
  contract: 'approval-record',
  needs: [...new Set(['sendBack' as const, ...(c.needs ?? [])])],
});

const recorded = { status: 'recorded', replayed: false } as const;
const rejected = { status: 'accepted', result: 'rejected', replayed: false } as const;

/** The one decision event of `requestId`. */
async function eventOf(host: ConformanceHost, scene: Scene, requestId: string): Promise<ApprovalDecision> {
  const events = (await host.decisionEvents(scene.tenantId)).filter((event) => event.decision.requestId === requestId);
  assert.equal(events.length, 1, 'the request has one decision event');
  return events[0]!.decision;
}

/** Checks that the ended request is a send-back in its decision event, its receipt and its query. */
async function assertReturned(host: ConformanceHost, scene: Scene, requestId: string) {
  const decision = await eventOf(host, scene, requestId);
  assert.equal(decision.result, 'rejected');
  assert.equal(decision.reason, 'returned', 'the decision event says the request was sent back');
  const receipt = await host.receipt(scene.tenantId, requestId);
  assert.equal(receipt?.result, 'rejected');
  assert.equal(receipt?.reason, 'returned', 'the receipt says the request was sent back');
  assert.deepEqual(await host.approvals(scene.tenantId).query(requestId, signal()), { status: 'terminal', decision });
  return receipt!;
}

/** Checks that the ended request carries no reason anywhere: it was not sent back. */
async function assertNoReason(host: ConformanceHost, scene: Scene, requestId: string) {
  const decision = await eventOf(host, scene, requestId);
  assert.ok(!('reason' in decision), `a ${decision.result} decision that was not sent back has no reason`);
  const receipt = await host.receipt(scene.tenantId, requestId);
  assert.ok(receipt && !('reason' in receipt), 'its receipt has no reason');
  const query = await host.approvals(scene.tenantId).query(requestId, signal());
  assert.ok(query.status === 'terminal' && !('reason' in query.decision), 'its query has no reason');
}

/** H-C01: a send-back is a rejection with the reason `returned`, once (D-H2-2, D-H2-3). */
export const sendBackCases: readonly ConformanceCase[] = [
  sendBack({
    id: 'send-back.single',
    covers: ['H-C01', 'D-H2-2', 'H-A01', 'H-A06'],
    title: 'a send-back ends the task once as rejected with the reason returned; a plain rejection has no reason',
    async run(host) {
      const { scene, requestId } = await pendingRequest(host);
      const base = { tenantId: scene.tenantId, requestId };
      const outsider = await host.answer({ ...base, actor: scene.member, answer: 'return', requestKey: 'member-' + requestId });
      assert.equal(outsider.status, 'denied', 'only an assignee sends a request back');
      const key = 'return-' + requestId;
      assert.deepEqual(await host.answer({ ...base, actor: scene.approver, answer: 'return', requestKey: key }), rejected);
      const receipt = await assertReturned(host, scene, requestId);
      assert.deepEqual(receipt.decisions, [{ actor: scene.approver, answer: 'return' }]);

      assert.deepEqual(await host.answer({ ...base, actor: scene.approver, answer: 'return', requestKey: key }), {
        ...rejected,
        replayed: true,
      });
      for (const [answer, requestKey] of [['reject', key], ['reject', 'second-' + requestId], ['return', 'third-' + requestId]] as const) {
        assert.deepEqual(await host.answer({ ...base, actor: scene.approver, answer, requestKey }), { status: 'conflict' }, `${answer} under ${requestKey}`);
      }
      assert.deepEqual(await host.receipt(scene.tenantId, requestId), receipt, 'the receipt never changes');
      await eventOf(host, scene, requestId);

      const plain = await pendingRequest(host);
      const answered = await host.answer({
        tenantId: plain.scene.tenantId,
        actor: plain.scene.approver,
        requestId: plain.requestId,
        answer: 'reject',
        requestKey: 'reject-' + plain.requestId,
      });
      assert.deepEqual(answered, rejected);
      await assertNoReason(host, plain.scene, plain.requestId);
    },
  }),
  sendBack({
    id: 'send-back.all',
    covers: ['H-C01', 'D-H2-3', 'H-B01'],
    title: 'under ALL one send-back ends the request, before or after other approvals, and keeps the answers given',
    needs: ['multiApproval'],
    async run(host) {
      const late = await multiRequest(host, (s) => s.allPolicy);
      assert.deepEqual(await late.answer(late.scene.approver, 'approve'), recorded);
      assert.deepEqual(await late.answer(late.scene.secondApprover, 'return'), rejected);
      const receipt = await assertReturned(host, late.scene, late.requestId);
      assert.deepEqual(receipt.decisions, [
        { actor: late.scene.approver, answer: 'approve' },
        { actor: late.scene.secondApprover, answer: 'return' },
      ]);

      const first = await multiRequest(host, (s) => s.allPolicy);
      assert.deepEqual(await first.answer(first.scene.approver, 'return'), rejected);
      assert.deepEqual(await first.answer(first.scene.secondApprover, 'approve'), { status: 'closed', result: 'rejected' });
      assert.deepEqual((await assertReturned(host, first.scene, first.requestId)).decisions, [
        { actor: first.scene.approver, answer: 'return' },
      ]);
    },
  }),
  sendBack({
    id: 'send-back.any',
    covers: ['H-C01', 'D-H2-3', 'H-B01'],
    title: 'under ANY one send-back ends the request at once, where a rejection would wait; after an approval it is closed',
    needs: ['multiApproval'],
    async run(host) {
      const first = await multiRequest(host, (s) => s.anyPolicy);
      assert.deepEqual(await first.answer(first.scene.approver, 'return'), rejected);
      assert.deepEqual(await first.answer(first.scene.secondApprover, 'approve'), { status: 'closed', result: 'rejected' });
      assert.deepEqual((await assertReturned(host, first.scene, first.requestId)).decisions, [
        { actor: first.scene.approver, answer: 'return' },
      ]);

      const after = await multiRequest(host, (s) => s.anyPolicy);
      assert.deepEqual(await after.answer(after.scene.approver, 'reject'), recorded);
      await after.pending('after one rejection');
      assert.deepEqual(await after.answer(after.scene.secondApprover, 'return'), rejected);
      assert.deepEqual((await assertReturned(host, after.scene, after.requestId)).decisions, [
        { actor: after.scene.approver, answer: 'reject' },
        { actor: after.scene.secondApprover, answer: 'return' },
      ]);

      const approved = await multiRequest(host, (s) => s.anyPolicy);
      assert.deepEqual(await approved.answer(approved.scene.secondApprover, 'approve'), { status: 'accepted', result: 'approved', replayed: false });
      assert.deepEqual(await approved.answer(approved.scene.approver, 'return'), { status: 'closed', result: 'approved' });
      assert.deepEqual((await approved.receipt()).decisions, [{ actor: approved.scene.secondApprover, answer: 'approve' }]);
      await assertNoReason(host, approved.scene, approved.requestId);
    },
  }),
  sendBack({
    id: 'send-back.after-end',
    covers: ['H-C01', 'H-A01'],
    title: 'a send-back after the task ended changes nothing: a conflict for the assignee who answered, closed otherwise',
    async run(host) {
      const approved = await approvedRequest(host);
      const answer = (scene: Scene, requestId: string) =>
        host.answer({ tenantId: scene.tenantId, actor: scene.approver, requestId, answer: 'return', requestKey: 'late-' + requestId });
      assert.deepEqual(await answer(approved.scene, approved.requestId), { status: 'conflict' });
      assert.deepEqual(await host.receipt(approved.scene.tenantId, approved.requestId), approved.receipt);
      await assertNoReason(host, approved.scene, approved.requestId);

      const expired = await pendingRequest(host);
      await host.clock.advance(expired.scene.approvalMs);
      assert.deepEqual(await answer(expired.scene, expired.requestId), { status: 'closed', result: 'expired' });
      assert.equal((await host.receipt(expired.scene.tenantId, expired.requestId))?.result, 'expired');
      await assertNoReason(host, expired.scene, expired.requestId);

      const canceled = await pendingRequest(host);
      const cancel = await host.cancelTask({ tenantId: canceled.scene.tenantId, actor: canceled.scene.requester, requestId: canceled.requestId });
      assert.deepEqual(cancel, { status: 'canceled' });
      assert.deepEqual(await answer(canceled.scene, canceled.requestId), { status: 'closed', result: 'canceled' });
      await assertNoReason(host, canceled.scene, canceled.requestId);
    },
  }),
  sendBack({
    id: 'send-back.resubmit',
    covers: ['H-C01', 'D-H2-2', 'H-A03'],
    title: 'a sent-back operation is never applied; the requester asks again with a new operation and request',
    async run(host) {
      const { scene, operationId, requestId } = await pendingRequest(host);
      const tenantId = scene.tenantId;
      const returned = await host.answer({ tenantId, actor: scene.approver, requestId, answer: 'return', requestKey: 'return-' + requestId });
      assert.deepEqual(returned, rejected);
      const before = await host.record(tenantId);
      const execute = await host.execute({
        tenantId,
        actor: scene.requester,
        commandId: 'apply-returned',
        operationId,
        expectedRecordVersion: before.recordVersion,
      });
      assert.deepEqual(execute, { status: 'rejected', reason: 'not_approved' });
      if (host.commands) {
        const apply = await host.commands.port(tenantId).execute({ type: 'apply', commandId: 'apply-returned', operationId, input: {} }, signal());
        assert.deepEqual(apply, { status: 'refused', reason: 'not_approved' });
      }
      assert.deepEqual(await host.record(tenantId), before, 'the sent-back request changes nothing');
      assert.deepEqual(await host.businessEvents(tenantId), []);
      const closed = await host.cancelOperation({ tenantId, actor: scene.requester, commandId: 'close-returned', operationId, reason: 'rejected' });
      assert.deepEqual(closed, { status: 'canceled', replayed: false });

      const again = await host.openOperation({ tenantId, actor: scene.requester, value: '2027-02-20' });
      assert.notEqual(again.operationId, operationId, 'asking again is a new operation');
      const request = createRequest(scene, again.operationId);
      const created = await host.approvals(tenantId).create(request, keyFor(request), signal());
      assert.equal(created.status, 'created');
      const next = (created as { requestId: string }).requestId;
      assert.notEqual(next, requestId, 'with a new request');
      const approved = await host.answer({ tenantId, actor: scene.approver, requestId: next, answer: 'approve', requestKey: 'answer-' + next });
      assert.deepEqual(approved, { status: 'accepted', result: 'approved', replayed: false });
      const latest = await host.record(tenantId);
      const applied = await host.execute({
        tenantId,
        actor: scene.requester,
        commandId: 'apply-again',
        operationId: again.operationId,
        expectedRecordVersion: latest.recordVersion,
      });
      assert.equal(applied.status, 'committed');
      assert.equal((await host.record(tenantId)).subject, '2027-02-20');
      await assertReturned(host, scene, requestId);
    },
  }),
];
