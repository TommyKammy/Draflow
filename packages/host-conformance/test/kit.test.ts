import { describe, expect, it } from 'vitest';
import {
  CONFORMANCE_CONTRACTS,
  conformanceCases,
  createRequest,
  createTestHost,
  keyFor,
  runConformance,
  type ConformanceHost,
  type DecisionEvent,
  type PolicyRef,
  type Scene,
} from '../src/index.js';
import { signal } from '../src/kit.js';

const failed = async (host: () => ConformanceHost) =>
  (await runConformance(host, conformanceCases)).filter((result) => result.status === 'failed').map((result) => result.id);

/** A test host with one behavior replaced, to show the kit notices. */
const flawed = (change: (inner: ConformanceHost) => Partial<ConformanceHost>) => () => {
  const inner = createTestHost();
  return { ...inner, ...change(inner) } as ConformanceHost;
};

describe('the conformance kit against the test host', () => {
  for (const check of conformanceCases) {
    it(`${check.id}: ${check.title}`, async () => {
      const host = createTestHost();
      try {
        await check.run(host);
      } finally {
        await host.close?.();
      }
    });
  }

  it('has unique case IDs, in both contracts', () => {
    expect(new Set(conformanceCases.map((check) => check.id)).size).toBe(conformanceCases.length);
    expect(new Set(conformanceCases.map((check) => check.contract))).toEqual(new Set(CONFORMANCE_CONTRACTS));
  });

  it('covers every host acceptance condition of H1a and H1b and the Phase 8.3 receipt contract', () => {
    const covered = new Set(conformanceCases.flatMap((check) => check.covers));
    const host = ['H-A01', 'H-A02', 'H-A03', 'H-A05', 'H-A06', 'H-A07', 'H-A08', 'H-A09', 'H-A10', 'H-A13', 'H-B01'];
    for (const id of [...host, '8.3', 'X-01', 'X-02', 'X-03']) expect(covered, id).toContain(id);
  });

  it('skips cases that need fault injection when the host has none', async () => {
    const withoutFaults = (): ConformanceHost => {
      const { faults: _faults, ...rest } = createTestHost();
      return rest;
    };
    const results = await runConformance(withoutFaults, conformanceCases);
    const skipped = results.filter((result) => result.status === 'skipped').map((result) => result.id);
    expect(skipped.sort()).toEqual(
      conformanceCases.filter((check) => check.needs?.includes('faults')).map((check) => check.id).sort(),
    );
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
  });
});

describe('the test host at the H1a level', () => {
  it('passes every case it can run and skips those that need several approvers', async () => {
    const results = await runConformance(() => createTestHost({ multiApproval: false }), conformanceCases);
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
    expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(
      conformanceCases.filter((check) => check.needs?.includes('multiApproval')).map((check) => check.id).sort(),
    );
  });

  it('refuses a policy with two approvers', async () => {
    const host = createTestHost({ multiApproval: false });
    expect(host.multiApproval).toBeUndefined();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: 'x' });
    const request = createRequest(scene, operationId, { policy: scene.allPolicy });
    expect(await host.approvals(scene.tenantId).create(request, keyFor(request), signal())).toEqual({
      status: 'rejected',
      reason: 'multiple_approvers',
    });
  });
});

describe('the test host aggregates several approvers', () => {
  /** A pending request under `policy`, and a way to answer it as each assignee. */
  const multi = async (pick: (scene: Scene) => PolicyRef) => {
    const host = createTestHost();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: 'x' });
    const request = createRequest(scene, operationId, { policy: pick(scene) });
    const created = await host.approvals(scene.tenantId).create(request, keyFor(request), signal());
    if (created.status !== 'created') throw new Error(JSON.stringify(created));
    const { requestId } = created;
    const answer = (actor: string, value: 'approve' | 'reject', requestKey = `${actor}-${value}`) =>
      host.answer({ tenantId: scene.tenantId, actor, requestId, answer: value, requestKey });
    const results = async () => (await host.decisionEvents(scene.tenantId)).map((event) => event.decision.result);
    return { host, scene, requestId, answer, results };
  };

  it('ALL approves once everyone has approved, and records the answers before', async () => {
    const { host, scene, requestId, answer, results } = await multi((scene) => scene.allPolicy);
    expect(await answer(scene.approver, 'approve')).toEqual({ status: 'recorded', replayed: false });
    expect(await answer(scene.approver, 'approve')).toEqual({ status: 'recorded', replayed: true });
    expect(await answer(scene.approver, 'reject', 'again')).toEqual({ status: 'conflict' });
    expect(await results()).toEqual([]);
    expect(await host.approvals(scene.tenantId).query(requestId, signal())).toEqual({ status: 'pending' });
    expect(await answer(scene.secondApprover, 'approve')).toEqual({ status: 'accepted', result: 'approved', replayed: false });
    expect(await results()).toEqual(['approved']);
    const receipt = await host.receipt(scene.tenantId, requestId);
    expect(receipt).toMatchObject({
      mode: 'all',
      assignees: [scene.approver, scene.secondApprover],
      decisions: [
        { actor: scene.approver, answer: 'approve' },
        { actor: scene.secondApprover, answer: 'approve' },
      ],
    });
  });

  it('ALL rejects on the first rejection', async () => {
    const { scene, answer, results } = await multi((scene) => scene.allPolicy);
    expect(await answer(scene.secondApprover, 'reject')).toEqual({ status: 'accepted', result: 'rejected', replayed: false });
    expect(await answer(scene.approver, 'approve')).toEqual({ status: 'closed', result: 'rejected' });
    expect(await results()).toEqual(['rejected']);
  });

  it('ANY approves on the first approval and rejects only once everyone has rejected', async () => {
    const approving = await multi((scene) => scene.anyPolicy);
    expect(await approving.answer(approving.scene.approver, 'reject')).toEqual({ status: 'recorded', replayed: false });
    expect(await approving.answer(approving.scene.secondApprover, 'approve')).toMatchObject({ result: 'approved' });
    expect(await approving.results()).toEqual(['approved']);

    const rejecting = await multi((scene) => scene.anyPolicy);
    await rejecting.answer(rejecting.scene.approver, 'reject');
    expect(await rejecting.answer(rejecting.scene.secondApprover, 'reject')).toMatchObject({ result: 'rejected' });
    expect(await rejecting.results()).toEqual(['rejected']);
  });

  it('normalizes a listed approver to one assignee', async () => {
    const { host, scene, requestId, answer } = await multi((scene) => scene.duplicatePolicy);
    await answer(scene.approver, 'approve');
    expect(await answer(scene.approver, 'approve', 'twice')).toEqual({ status: 'conflict' });
    await answer(scene.secondApprover, 'approve');
    expect((await host.receipt(scene.tenantId, requestId))?.assignees).toEqual([scene.approver, scene.secondApprover]);
  });

  it('keeps the assignees it was created with, and the answers given before an expiry', async () => {
    const { host, scene, requestId, answer, results } = await multi((scene) => scene.allPolicy);
    await host.multiApproval!.setApprovers(scene.tenantId, scene.allPolicy.id, [scene.approver, scene.member]);
    expect(await answer(scene.member, 'approve')).toEqual({ status: 'denied', reason: 'not_assigned' });
    expect(await answer(scene.secondApprover, 'approve')).toEqual({ status: 'recorded', replayed: false });
    await host.revoke(scene.tenantId, scene.approver);
    await host.clock.advance(scene.approvalMs);
    await host.runExpiry();
    expect(await results()).toEqual(['expired']);
    expect(await host.receipt(scene.tenantId, requestId)).toMatchObject({
      assignees: [scene.approver, scene.secondApprover],
      decisions: [{ actor: scene.secondApprover, answer: 'approve' }],
    });
  });

  it('refuses a set that includes the requester', async () => {
    const host = createTestHost();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: 'x' });
    const request = createRequest(scene, operationId, { policy: scene.groupSelfPolicy });
    expect(await host.approvals(scene.tenantId).create(request, keyFor(request), signal())).toEqual({
      status: 'rejected',
      reason: 'self_approval',
    });
  });
});

describe('runConformance', () => {
  it('reports hosts that cannot be opened or closed on their case, keeps the case error, and goes on', async () => {
    const [first, second, third] = conformanceCases;
    const failing = { ...first!, run: async () => Promise.reject(new Error('case failed')) };
    let opened = 0;
    const results = await runConformance(() => {
      opened += 1;
      if (opened === 3) throw new Error('cannot open');
      return { ...createTestHost(), close: async () => Promise.reject(new Error('cannot close')) };
    }, [failing, second!, third!]);
    expect(opened).toBe(3);
    expect(results.map((result) => result.status)).toEqual(['failed', 'failed', 'failed']);
    expect((results[0]!.error as Error).message).toBe('case failed');
    expect((results[0]!.cleanupError as Error).message).toBe('cannot close');
    expect((results[1]!.error as Error).message).toBe('cannot close');
    expect((results[2]!.error as Error).message).toBe('cannot open');
    expect(results[2]!.cleanupError).toBeUndefined();
  });
});

describe('the kit fails a host that breaks the contract', () => {
  it('when create makes a second request for the same key', async () => {
    const ids = await failed(
      flawed((inner) => ({
        approvals: (tenantId) => {
          const port = inner.approvals(tenantId);
          return {
            ...port,
            create: async (...args) => {
              const outcome = await port.create(...args);
              return outcome.status === 'existing'
                ? { status: 'created', requestId: outcome.requestId + '-again' }
                : outcome;
            },
          };
        },
      })),
    );
    expect(ids).toContain('approval.create-idempotent');
    expect(ids).toContain('approval.create-faults');
  });

  it('when anyone can answer for the approver', async () => {
    const ids = await failed(
      flawed((inner) => ({
        answer: async (input) => {
          const scene = input.actor.replace(/-(requester|member|second)$/, '-approver');
          return inner.answer({ ...input, actor: input.actor.endsWith('-user') ? input.actor : scene });
        },
      })),
    );
    expect(ids).toContain('approval.answer-authorization');
  });

  it('when an answer after the due time still approves', async () => {
    const ids = await failed(
      flawed((inner) => ({
        answer: async (input) => {
          const outcome = await inner.answer(input);
          return outcome.status === 'closed' && outcome.result === 'expired'
            ? { status: 'accepted', result: 'approved', replayed: false }
            : outcome;
        },
      })),
    );
    expect(ids).toContain('approval.expiry');
  });

  it('when an expiry sweep hides that it stopped', async () => {
    const ids = await failed(
      flawed((inner) => ({
        runExpiry: async () => {
          try {
            await inner.runExpiry();
          } catch {
            // Swallowed: the caller believes the sweep finished.
          }
        },
      })),
    );
    expect(ids).toContain('approval.expiry-faults');
  });

  it("when a port reaches another tenant's requests", async () => {
    const ids = await failed(
      flawed((inner) => ({ approvals: (tenantId) => inner.approvals(tenantId.replace(/-foreign$/, '')) })),
    );
    expect(ids).toContain('approval.tenant-isolation');
  });

  it('when a redelivered decision event gets a new ID', async () => {
    let reads = 0;
    const ids = await failed(
      flawed((inner) => ({
        decisionEvents: async (tenantId) =>
          (await inner.decisionEvents(tenantId)).map((event) => ({ ...event, eventId: `${event.eventId}-${++reads}` })),
      })),
    );
    expect(ids).toContain('approval.decision-redelivery');
  });

  it('when a resent command is not recognized', async () => {
    let sends = 0;
    const ids = await failed(
      flawed((inner) => ({
        execute: (command) => inner.execute({ ...command, commandId: `${command.commandId}-${++sends}` }),
      })),
    );
    expect(ids).toContain('business.idempotent-command');
    expect(ids).toContain('business.commit-faults');
  });

  it('when a stored result is returned without authorizing the caller again', async () => {
    const ids = await failed(
      flawed((inner) => ({
        commandResult: (input) => inner.commandResult({ ...input, actor: input.actor.replace(/-requester$/, '-approver') }),
      })),
    );
    expect(ids).toContain('business.authorization');
  });

  it('when ALL ends on the first approval, as ANY would', async () => {
    const ids = await failed(
      flawed((inner) => ({
        answer: async (input) => {
          const outcome = await inner.answer(input);
          return outcome.status === 'recorded' && input.answer === 'approve'
            ? { status: 'accepted', result: 'approved', replayed: outcome.replayed }
            : outcome;
        },
      })),
    );
    expect(ids).toContain('approval.all-approve');
  });

  it('when a partial answer already sends a decision event', async () => {
    const ids = await failed(
      flawed((inner) => {
        const early: DecisionEvent[] = [];
        return {
          answer: async (input) => {
            const outcome = await inner.answer(input);
            if (outcome.status === 'recorded' && !outcome.replayed) {
              early.push({
                organization: input.tenantId,
                eventId: 'early-' + input.requestKey,
                decision: {
                  requestId: input.requestId,
                  operationId: 'unknown',
                  approvalStepId: 'unknown',
                  occurrence: 1,
                  result: input.answer === 'approve' ? 'approved' : 'rejected',
                  decidedAt: 0,
                  recordRef: 'none',
                },
              });
            }
            return outcome;
          },
          decisionEvents: async (tenantId) => [
            ...early.filter((event) => event.organization === tenantId),
            ...(await inner.decisionEvents(tenantId)),
          ],
        };
      }),
    );
    expect(ids).toContain('approval.all-approve');
    expect(ids).toContain('approval.any-reject');
  });

  it('when a lapsed assignee is dropped from the count', async () => {
    const ids = await failed(
      flawed((inner) => {
        const lapsed = new Set<string>();
        return {
          revoke: async (tenantId, userId) => {
            lapsed.add(userId);
            await inner.revoke(tenantId, userId);
          },
          answer: async (input) => {
            const outcome = await inner.answer(input);
            return outcome.status === 'recorded' && lapsed.size > 0
              ? { status: 'accepted', result: input.answer === 'approve' ? 'approved' : 'rejected', replayed: outcome.replayed }
              : outcome;
          },
        };
      }),
    );
    expect(ids).toContain('approval.lapsed-approver');
  });

  it('when a created request follows later changes to its approver source', async () => {
    const ids = await failed(
      flawed((inner) => {
        let current: readonly string[] = [];
        return {
          multiApproval: {
            setApprovers: async (tenantId, policyId, users) => {
              current = users;
              await inner.multiApproval!.setApprovers(tenantId, policyId, users);
            },
          },
          answer: async (input) => {
            const outcome = await inner.answer(input);
            return outcome.status === 'denied' && outcome.reason === 'not_assigned' && current.includes(input.actor)
              ? { status: 'recorded', replayed: false }
              : outcome;
          },
        };
      }),
    );
    expect(ids).toContain('approval.assignment-fixed');
  });
});
