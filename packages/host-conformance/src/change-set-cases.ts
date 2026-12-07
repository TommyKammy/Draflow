import assert from 'node:assert/strict';
import type { ConformanceHost, Delivery, Scene } from './contract.js';
import {
  approvedChangeSet,
  createRequest,
  keyFor,
  pendingChangeSet,
  raced,
  REFERENCE_OPERATIONS,
  signal,
  type ConformanceCase,
} from './kit.js';

const LEASE_MS = 30_000;

const changeSet = (c: ConformanceCase): ConformanceCase => ({ ...c, needs: ['changeSets', ...(c.needs ?? [])] });

const apply = (host: ConformanceHost, scene: Scene, operationId: string, commandId = 'apply-' + operationId) =>
  host.commands!.port(scene.tenantId).execute({ type: 'apply', commandId, operationId, input: {} }, signal());

/** Claims and confirms every due delivery of a tenant, in claim order. */
async function drain(host: ConformanceHost, scene: Scene): Promise<Delivery[]> {
  const queue = host.workflowDelivery!;
  const claimed: Delivery[] = [];
  for (let index = 0; index < 100; index++) {
    const token = `change-set-${index}`;
    const next = await queue.claim({ tenantId: scene.tenantId, leaseToken: token, leaseMs: LEASE_MS });
    if (!next) return claimed;
    claimed.push(next);
    assert.equal(await queue.confirm({ tenantId: scene.tenantId, deliveryId: next.deliveryId, leaseToken: token, receipt: 'r-' + index }), true);
  }
  throw new Error('The queue did not run dry');
}

/** Checks that a refused call changed none of the set's resources and committed no event. */
async function unchanged(host: ConformanceHost, scene: Scene, run: () => Promise<unknown>) {
  const records = await host.changeSets!.records(scene.tenantId);
  const events = await host.businessEvents(scene.tenantId);
  const decisions = await host.decisionEvents(scene.tenantId);
  await run();
  assert.deepEqual(await host.changeSets!.records(scene.tenantId), records, 'no resource changed');
  assert.deepEqual(await host.businessEvents(scene.tenantId), events, 'no business event');
  assert.deepEqual(await host.decisionEvents(scene.tenantId), decisions, 'no decision event');
}

/**
 * An agent's change set (I1b plan D-B1, option A): requested by an agent for the person who
 * delegated to it, approved by someone else, and applied as a whole or not at all.
 */
export const changeSetCases: readonly ConformanceCase[] = [
  changeSet({
    id: 'change-set.request',
    contract: 'workflow-delivery',
    covers: ['D-B1', 'D-B2', 'D-B3', 'B-03'],
    needs: ['workflowDelivery'],
    title: 'a change set queues one request with its type, every change and its size; a set the host cannot hold queues nothing',
    async run(host) {
      const scene = await host.setup();
      const sets = host.changeSets!;
      const { agent, resourceIds } = await sets.prepare(scene);
      assert.ok(resourceIds.length >= 4, 'at least four resources');
      const before = await sets.records(scene.tenantId);
      assert.deepEqual(before.map((resource) => resource.resourceId), resourceIds);
      const changes = before.slice(0, 3).map((resource) => ({ resourceId: resource.resourceId, value: resource.subject + '-changed' }));
      const { operationId } = await sets.open({ tenantId: scene.tenantId, actor: scene.requester, agent, changes });
      const due = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-20' });

      const [first, second, ...rest] = await drain(host, scene);
      assert.deepEqual(rest, []);
      assert.equal(first?.eventType, 'operation.requested');
      assert.equal(second?.eventType, 'operation.requested');
      if (first.eventType !== 'operation.requested' || second.eventType !== 'operation.requested') return;
      const { payload } = first;
      assert.equal(payload.tenantId, scene.tenantId);
      assert.equal(payload.operationId, operationId);
      assert.equal(payload.operationType, REFERENCE_OPERATIONS.changeSet);
      assert.ok(typeof payload.resourceType === 'string' && payload.resourceType !== '');
      assert.ok(typeof payload.resourceId === 'string' && payload.resourceId !== '');
      assert.ok(Number.isSafeInteger(payload.subjectContentVersion) && payload.subjectContentVersion >= 1);
      assert.deepEqual(payload.subject, {
        agent,
        changes: changes.map((change, index) => ({ resourceId: change.resourceId, previous: before[index]!.subject, requested: change.value })),
      });
      assert.equal(payload.facts['targetCount'], 3);
      assert.equal(second.payload.operationId, due.operationId);
      assert.equal(second.payload.operationType, REFERENCE_OPERATIONS.dueChange, 'each request names its own type');

      const [one] = resourceIds as [string];
      const refused = [
        { actor: scene.requester, agent, changes: [] },
        { actor: scene.requester, agent, changes: [{ resourceId: one, value: 'a' }, { resourceId: one, value: 'b' }] },
        { actor: scene.requester, agent, changes: [{ resourceId: 'no-such-resource', value: 'a' }] },
        { actor: scene.requester, agent, changes: Array.from({ length: 21 }, (_, index) => ({ resourceId: one, value: 'v' + index })) },
        { actor: scene.member, agent, changes: [{ resourceId: one, value: 'a' }] },
      ];
      for (const input of refused) await assert.rejects(sets.open({ tenantId: scene.tenantId, ...input }), JSON.stringify(input.changes.length));
      await host.revoke(scene.tenantId, scene.requester);
      await assert.rejects(sets.open({ tenantId: scene.tenantId, actor: scene.requester, agent, changes: [{ resourceId: one, value: 'a' }] }));
      assert.deepEqual(await drain(host, scene), [], 'nothing queued');
      assert.deepEqual(await sets.records(scene.tenantId), before);
    },
  }),
  changeSet({
    id: 'change-set.apply',
    contract: 'host-command',
    covers: ['D-B1', 'B-01'],
    needs: ['commands'],
    title: 'apply changes every resource of an approved set in one commit; a resend returns the stored outcome',
    async run(host) {
      const { scene, before, changes, operationId } = await approvedChangeSet(host, 3);
      const events = (await host.businessEvents(scene.tenantId)).length;
      const first = await apply(host, scene, operationId, 'apply-set-1');
      assert.equal(first.status, 'succeeded');
      const after = await host.changeSets!.records(scene.tenantId);
      for (const [index, resource] of before.entries()) {
        const change = changes[index];
        const now = after[index]!;
        assert.equal(now.subject, change ? change.value : resource.subject, resource.resourceId);
        assert.equal(now.subjectContentVersion, resource.subjectContentVersion + (change ? 1 : 0), resource.resourceId);
      }
      const committed = await host.businessEvents(scene.tenantId);
      assert.ok(committed.length > events, 'the apply committed its events');
      assert.deepEqual(await apply(host, scene, operationId, 'apply-set-1'), { ...first, replayed: true });
      assert.deepEqual(await apply(host, scene, operationId, 'apply-set-2'), { status: 'refused', reason: 'already_committed' });
      assert.deepEqual(await host.changeSets!.records(scene.tenantId), after, 'applied once');
      assert.deepEqual(await host.businessEvents(scene.tenantId), committed);
    },
  }),
  changeSet({
    id: 'change-set.stale',
    contract: 'host-command',
    covers: ['D-B1', 'B-02', 'I-02'],
    needs: ['commands'],
    title: 'apply refuses a set when any one resource changed its subject, applying none; an edit of another field does not stop it',
    async run(host) {
      const stale = await approvedChangeSet(host, 3);
      const target = stale.before[1]!;
      const edited = await host.changeSets!.edit({
        tenantId: stale.scene.tenantId,
        actor: stale.scene.member,
        resourceId: target.resourceId,
        field: 'subject',
        value: 'edited',
        expectedRecordVersion: target.recordVersion,
      });
      assert.equal(edited.status, 'saved');
      await unchanged(host, stale.scene, async () => {
        assert.deepEqual(await apply(host, stale.scene, stale.operationId), { status: 'refused', reason: 'stale_subject' });
      });
      assert.deepEqual(await apply(host, stale.scene, stale.operationId), { status: 'refused', reason: 'stale_subject' }, 'stored');

      const noted = await approvedChangeSet(host, 3);
      const first = noted.before[0]!;
      await host.changeSets!.edit({
        tenantId: noted.scene.tenantId,
        actor: noted.scene.member,
        resourceId: first.resourceId,
        field: 'note',
        value: 'n',
        expectedRecordVersion: first.recordVersion,
      });
      assert.equal((await apply(host, noted.scene, noted.operationId)).status, 'succeeded');
    },
  }),
  changeSet({
    id: 'change-set.race',
    contract: 'host-command',
    covers: ['S-03', 'B-02'],
    needs: ['commands', 'races'],
    title: "an edit of one resource made while the set's apply is stopped after its checks either refuses the whole apply, or waits and is refused",
    async run(host) {
      const { scene, before, changes, operationId } = await approvedChangeSet(host, 3);
      const target = before[1]!;
      const { applied, written } = await raced(
        host,
        () => apply(host, scene, operationId, 'apply-raced'),
        () =>
          host.changeSets!.edit({
            tenantId: scene.tenantId,
            actor: scene.member,
            resourceId: target.resourceId,
            field: 'subject',
            value: 'edited while applying',
            expectedRecordVersion: target.recordVersion,
          }),
      );
      const after = await host.changeSets!.records(scene.tenantId);
      const applies = (await host.businessEvents(scene.tenantId)).filter((event) => event.operationId === operationId);
      if (written.status === 'saved') {
        assert.deepEqual(applied, { status: 'refused', reason: 'stale_subject' }, 'the edit committed first, so the apply sees it');
        for (const [index, resource] of before.entries()) {
          const edited = resource.resourceId === target.resourceId;
          assert.equal(after[index]!.subject, edited ? 'edited while applying' : resource.subject, resource.resourceId);
          assert.equal(after[index]!.subjectContentVersion, resource.subjectContentVersion + (edited ? 1 : 0), resource.resourceId);
        }
        assert.deepEqual(applies, [], 'no resource of the set was applied');
      } else {
        assert.deepEqual(written, { status: 'rejected', reason: 'stale_version' }, 'the apply committed first, so the edit sees it');
        assert.equal(applied.status, 'succeeded');
        for (const [index, resource] of before.entries()) {
          const change = changes[index];
          assert.equal(after[index]!.subject, change ? change.value : resource.subject, resource.resourceId);
        }
        assert.ok(applies.length > 0, 'the apply committed its events');
      }
    },
  }),
  changeSet({
    id: 'change-set.principals',
    contract: 'approval-record',
    covers: ['D-B1', 'B-05'],
    needs: ['commands'],
    title: 'neither the agent nor the person it acts for can approve the set, and apply runs only while that person has access',
    async run(host) {
      const { scene, agent, requestId, operationId } = await pendingChangeSet(host);
      for (const actor of [agent, scene.requester]) {
        const answered = await host.answer({ tenantId: scene.tenantId, actor, requestId, answer: 'approve', requestKey: 'self-' + actor });
        assert.equal(answered.status, 'denied', actor);
      }
      assert.equal((await host.receipt(scene.tenantId, requestId)), undefined, 'still pending');

      const other = await host.changeSets!.open({
        tenantId: scene.tenantId,
        actor: scene.requester,
        agent,
        changes: [{ resourceId: (await host.changeSets!.records(scene.tenantId))[3]!.resourceId, value: 'x' }],
      });
      const self = createRequest(scene, other.operationId, { policy: scene.selfPolicy });
      assert.equal((await host.approvals(scene.tenantId).create(self, keyFor(self), signal())).status, 'rejected');

      const approved = await host.answer({ tenantId: scene.tenantId, actor: scene.approver, requestId, answer: 'approve', requestKey: 'ok-' + requestId });
      assert.equal(approved.status, 'accepted');
      await host.revoke(scene.tenantId, scene.requester);
      await unchanged(host, scene, async () => {
        assert.deepEqual(await apply(host, scene, operationId), { status: 'refused', reason: 'forbidden' });
      });
    },
  }),
  changeSet({
    id: 'change-set.close',
    contract: 'host-command',
    covers: ['D-B1', 'B-01'],
    needs: ['commands'],
    title: 'a rejected set is closed with its decision, and is never applied',
    async run(host) {
      const { scene, before, requestId, operationId } = await pendingChangeSet(host);
      await host.answer({ tenantId: scene.tenantId, actor: scene.approver, requestId, answer: 'reject', requestKey: 'reject-' + requestId });
      const port = host.commands!.port(scene.tenantId);
      const closed = await port.execute({ type: 'close', commandId: 'close-set', operationId, input: { reason: 'rejected' } }, signal());
      assert.deepEqual(closed, { status: 'succeeded', data: {}, replayed: false });
      assert.deepEqual(await apply(host, scene, operationId), { status: 'refused', reason: 'operation_canceled' });
      assert.deepEqual(await host.changeSets!.records(scene.tenantId), before);
    },
  }),
  changeSet({
    id: 'change-set.faults',
    contract: 'host-command',
    covers: ['D-B1', 'B-02', 'X-04'],
    needs: ['commands', 'faults'],
    title: 'a set whose apply response is lost is found by lookup and applied once; one stopped before commit applies nothing',
    async run(host) {
      const { scene, before, changes, operationId } = await approvedChangeSet(host, 3);
      const port = host.commands!.port(scene.tenantId);
      host.faults!.arm('beforeCommit');
      await assert.rejects(apply(host, scene, operationId, 'apply-set-faults'));
      assert.deepEqual(await host.changeSets!.records(scene.tenantId), before, 'nothing applied');
      host.faults!.arm('afterCommit');
      await assert.rejects(apply(host, scene, operationId, 'apply-set-faults'));
      const found = await port.result({ type: 'apply', commandId: 'apply-set-faults' }, signal());
      assert.equal(found.status, 'succeeded');
      assert.deepEqual(await apply(host, scene, operationId, 'apply-set-faults'), found);
      const after = await host.changeSets!.records(scene.tenantId);
      for (const [index, change] of changes.entries()) {
        assert.equal(after[index]!.subject, change.value);
        assert.equal(after[index]!.subjectContentVersion, before[index]!.subjectContentVersion + 1, 'applied once');
      }
    },
  }),
];
