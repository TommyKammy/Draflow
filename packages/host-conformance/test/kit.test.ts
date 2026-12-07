import { describe, expect, it } from 'vitest';
import {
  CONFORMANCE_CONTRACTS,
  changeSetCases,
  conformanceCases,
  createRequest,
  createTestHost,
  delegationCases,
  keyFor,
  reassignmentCases,
  rulePublicationCases,
  runConformance,
  sendBackCases,
  canonicalDigest,
  kitRule,
  kitTable,
  RACE_STOP_MS,
  type ConformanceHost,
  type DecisionEvent,
  type PolicyRef,
  type Scene,
} from '../src/index.js';
import { signal } from '../src/kit.js';
import { checkPublication, computeContentDigest } from '@draflow/rules/manage';
import { readFileSync } from 'node:fs';

/** The test host with every capability: rule publication takes `checkPublication` from @draflow/rules. */
const testHost = (options: Parameters<typeof createTestHost>[0] = {}) => createTestHost({ checkPublication, ...options });

const failed = async (host: () => ConformanceHost) =>
  (await runConformance(host, conformanceCases)).filter((result) => result.status === 'failed').map((result) => result.id);

/** A test host with one behavior replaced, to show the kit notices. */
const flawed = (change: (inner: ConformanceHost) => Partial<ConformanceHost>) => () => {
  const inner = testHost();
  return { ...inner, ...change(inner) } as ConformanceHost;
};

describe('the conformance kit against the test host', () => {
  for (const check of conformanceCases) {
    it(`${check.id}: ${check.title}`, async () => {
      const host = testHost();
      try {
        await check.run(host);
      } finally {
        await host.close?.();
      }
    });
  }

  it('has unique case IDs, in every contract', () => {
    expect(new Set(conformanceCases.map((check) => check.id)).size).toBe(conformanceCases.length);
    expect(new Set(conformanceCases.map((check) => check.contract))).toEqual(new Set(CONFORMANCE_CONTRACTS));
  });

  // S-02 has no case of its own (D-C1-3): access is checked again at commit (business and
  // command cases), so a candidate the host showed is never authorization. Kit 0.6.0 (C1-06)
  // adds the cases of S-03 (a write at a point the kit picks, `races`), X-06 (an editor cannot
  // publish, `ruleEditing`) and the purpose of H-A03.
  it('covers every host acceptance condition of H1a and H1b and the Phase 8.3 receipt contract', () => {
    const covered = new Set(conformanceCases.flatMap((check) => check.covers));
    const host = ['H-A01', 'H-A02', 'H-A03', 'H-A05', 'H-A06', 'H-A07', 'H-A08', 'H-A09', 'H-A10', 'H-A13', 'H-B01'];
    for (const id of [...host, '8.3', 'X-01', 'X-02', 'X-03']) expect(covered, id).toContain(id);
    // What I1a-04 adds for Prood (docs/i1a-plan.md, section 6).
    for (const id of ['D-I1', 'D-I3', 'D-I4', 'D-I5', 'X-04', 'X-05', 'I-02', 'I-03']) expect(covered, id).toContain(id);
    // What I1b-02 adds (docs/i1b-plan.md, sections 3 and 7).
    for (const id of ['D-B1', 'D-B2', 'D-B3', 'B-01', 'B-02', 'B-03', 'B-05']) expect(covered, id).toContain(id);
    // What R2-07 adds (docs/rules-r2-plan.md, sections 2 and 5).
    for (const id of ['R-07', 'D-R2-3', 'D-R2-5']) expect(covered, id).toContain(id);
    // What H2-02 to H2-04 add (docs/h2-plan.md, sections 3 and 8).
    for (const id of ['H-C01', 'D-H2-2', 'D-H2-3', 'H-C02', 'D-H2-4', 'H-C03', 'D-H2-5']) expect(covered, id).toContain(id);
    // What C1-06 adds (docs/c1-plan.md, D-C1-3).
    for (const id of ['S-03', 'X-06']) expect(covered, id).toContain(id);
  });

  it('passes every case on a host whose clock advances asynchronously', async () => {
    const asyncClock = (): ConformanceHost => {
      const inner = testHost();
      return {
        ...inner,
        clock: {
          now: () => inner.clock.now(),
          advance: async (ms: number) => {
            await new Promise((resolve) => setTimeout(resolve, 0));
            await inner.clock.advance(ms);
          },
        },
      };
    };
    const results = await runConformance(asyncClock, conformanceCases);
    expect(results.filter((result) => result.status !== 'passed')).toEqual([]);
  });

  it('passes every case on a host whose requests stay open for a minute only', async () => {
    const results = await runConformance(() => testHost({ approvalMs: 60_000 }), conformanceCases);
    expect(results.filter((result) => result.status !== 'passed')).toEqual([]);
  });

  it('skips cases that need fault injection when the host has none', async () => {
    const withoutFaults = (): ConformanceHost => {
      const { faults: _faults, ...rest } = testHost();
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
    const results = await runConformance(() => testHost({ multiApproval: false }), conformanceCases);
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
    expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(
      conformanceCases.filter((check) => check.needs?.includes('multiApproval')).map((check) => check.id).sort(),
    );
  });

  it('refuses a policy with two approvers', async () => {
    const host = testHost({ multiApproval: false });
    expect(host.multiApproval).toBeUndefined();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-10' });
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
    const host = testHost();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-10' });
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
    const host = testHost();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-10' });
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
      return { ...testHost(), close: async () => Promise.reject(new Error('cannot close')) };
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
  it('when a stale lease still confirms a delivery', async () => {
    const ids = await failed(
      flawed((inner) => ({
        workflowDelivery: {
          claim: (input) => inner.workflowDelivery!.claim(input),
          confirm: async (input) => (await inner.workflowDelivery!.confirm(input)) || input.leaseToken === 'a',
        },
      })),
    );
    expect(ids).toContain('delivery.lease');
  });

  it('when a request reaches the queue without its type, or with a wrong delay', async () => {
    for (const spoil of [
      (payload: { operationType?: string }) => delete payload.operationType,
      (payload: { facts: { [key: string]: unknown } }) => (payload.facts['delayDays'] = 0),
    ]) {
      const ids = await failed(
        flawed((inner) => ({
          workflowDelivery: {
            claim: async (input) => {
              const claimed = await inner.workflowDelivery!.claim(input);
              if (claimed?.eventType === 'operation.requested') spoil(claimed.payload);
              return claimed;
            },
            confirm: (input) => inner.workflowDelivery!.confirm(input),
          },
        })),
      );
      expect(ids).toContain('delivery.request');
    }
  });

  it('when a stale change set is applied in part', async () => {
    const ids = await failed(
      flawed((inner) => ({
        commands: {
          reflections: (tenantId, operationId) => inner.commands!.reflections(tenantId, operationId),
          port: (tenantId) => {
            const port = inner.commands!.port(tenantId);
            return {
              result: (ref, signal) => port.result(ref, signal),
              execute: async (command, signal) => {
                const outcome = await port.execute(command, signal);
                if (command.type === 'apply' && outcome.status === 'refused' && outcome.reason === 'stale_subject') {
                  const [first] = await inner.changeSets!.records(tenantId);
                  if (first && !first.subject.startsWith('edited'))
                    await inner.changeSets!.edit({ tenantId, actor: tenantId + '-member', resourceId: first.resourceId, field: 'subject', value: first.subject + '-changed', expectedRecordVersion: first.recordVersion });
                }
                return outcome;
              },
            };
          },
        },
      })),
    );
    expect(ids).toContain('change-set.stale');
  });

  it('when the agent can approve its own change set', async () => {
    const ids = await failed(
      flawed((inner) => ({
        answer: (input) =>
          inner.answer(input.actor.endsWith('-agent') ? { ...input, actor: input.tenantId + '-approver' } : input),
      })),
    );
    expect(ids).toContain('change-set.principals');
  });

  it('skips the change set cases on a host without change sets', async () => {
    const without = (): ConformanceHost => {
      const { changeSets: _sets, ...rest } = testHost();
      return rest;
    };
    const results = await runConformance(without, conformanceCases);
    const skipped = results.filter((result) => result.status === 'skipped').map((result) => result.id);
    // With them, the change set cases and the purpose case of H-A03, which applies a set's approval as a due-date change.
    expect(skipped.sort()).toEqual(conformanceCases.filter((check) => check.needs?.includes('changeSets')).map((check) => check.id).sort());
    expect(skipped).toEqual(expect.arrayContaining(changeSetCases.map((check) => check.id)));
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
  });

  it('when apply asks for the record version an unrelated edit moved', async () => {
    const ids = await failed(
      flawed((inner) => ({
        commands: {
          reflections: (tenantId, operationId) => inner.commands!.reflections(tenantId, operationId),
          port: (tenantId) => {
            const port = inner.commands!.port(tenantId);
            return {
              result: (ref, signal) => port.result(ref, signal),
              execute: async (command, signal) => {
                const { recordVersion } = await inner.record(tenantId);
                return command.type === 'apply' && recordVersion > 1
                  ? { status: 'refused', reason: 'stale_version' }
                  : port.execute(command, signal);
              },
            };
          },
        },
      })),
    );
    expect(ids).toContain('command.apply-without-version');
  });

  it('when record commits the resource again', async () => {
    const ids = await failed(
      flawed((inner) => ({
        commands: {
          reflections: (tenantId, operationId) => inner.commands!.reflections(tenantId, operationId),
          port: (tenantId) => {
            const port = inner.commands!.port(tenantId);
            return {
              result: (ref, signal) => port.result(ref, signal),
              execute: async (command, signal) => {
                const outcome = await port.execute(command, signal);
                if (command.type === 'record' && outcome.status === 'succeeded') {
                  const { recordVersion } = await inner.record(tenantId);
                  await inner.edit({ tenantId, actor: tenantId + '-member', field: 'note', value: 'again', expectedRecordVersion: recordVersion });
                }
                return outcome;
              },
            };
          },
        },
      })),
    );
    expect(ids).toContain('command.record');
  });

  it('skips the I1a cases on a host without workflow delivery or commands', async () => {
    const without = (): ConformanceHost => {
      const { workflowDelivery: _delivery, commands: _commands, ...rest } = testHost();
      return rest;
    };
    const results = await runConformance(without, conformanceCases);
    const skipped = results.filter((result) => result.status === 'skipped').map((result) => result.id);
    expect(skipped.sort()).toEqual(
      conformanceCases
        .filter((check) => check.needs?.some((need) => need === 'workflowDelivery' || need === 'commands'))
        .map((check) => check.id)
        .sort(),
    );
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
  });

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

describe('rule publication', () => {
  it('the kit computes digests as @draflow/rules does, for the digest vectors and its own definitions', async () => {
    const vectors = JSON.parse(readFileSync(new URL('../../rules/test/fixtures/digest-vectors.json', import.meta.url), 'utf8')) as { value: string; contentDigest: string }[];
    expect(vectors.length).toBeGreaterThan(0);
    for (const vector of vectors) expect(canonicalDigest(JSON.parse(vector.value))).toBe(vector.contentDigest);
    for (const definition of [kitTable(1), kitTable(3, 6), kitRule(1)]) {
      const digest = await computeContentDigest(definition);
      expect(digest.ok && digest.contentDigest).toBe(canonicalDigest(definition));
    }
  });

  it('the kit definitions are not written in canonical key order', () => {
    expect(JSON.stringify(kitTable(1))).not.toBe(JSON.stringify(Object.fromEntries(Object.entries(kitTable(1)).sort())));
  });

  it('skips the rule publication cases on a test host without checkPublication', async () => {
    const results = await runConformance(() => createTestHost(), conformanceCases);
    expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(
      rulePublicationCases.map((check) => check.id).sort(),
    );
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
  });

  /** A test host whose rule publication has one behavior replaced. */
  const flawedRules = (change: (inner: NonNullable<ConformanceHost['rulePublication']>) => Partial<NonNullable<ConformanceHost['rulePublication']>>) =>
    flawed((inner) => ({ rulePublication: { ...inner.rulePublication!, ...change(inner.rulePublication!) } }));

  it('fails a host that hashes the definition as written', async () => {
    const ids = await failed(
      flawedRules((inner) => ({
        publish: async (input) => {
          const outcome = await inner.publish(input);
          if (outcome.status !== 'published') return outcome;
          const { createHash } = await import('node:crypto');
          return { ...outcome, contentDigest: 'sha256:' + createHash('sha256').update(JSON.stringify(input.definition)).digest('hex') };
        },
      })),
    );
    expect(ids).toContain('rule-publication.publish-resolve');
  });

  it('fails a host that resolves a missing revision to the latest', async () => {
    const ids = await failed(
      flawedRules((inner) => ({
        resolve: async (input) => {
          const found = await inner.resolve(input);
          if (found) return found;
          const revisions = await inner.revisions(input);
          const last = revisions.at(-1);
          return last && inner.resolve({ ...input, revision: last.revision });
        },
      })),
    );
    expect(ids).toContain('rule-publication.exact');
  });

  it('fails a host that reports a publication the previous revision should have stopped', async () => {
    const ids = await failed(
      flawedRules((inner) => ({
        publish: async (input) => {
          const outcome = await inner.publish(input);
          const unchecked = ['already_published', 'revision_conflict', 'revision_not_newer'];
          if (outcome.status === 'published' || !outcome.reasons.some((reason) => unchecked.includes(reason))) return outcome;
          const { id, revision } = input.definition as { id: string; revision: number };
          return { status: 'published', id, revision, contentDigest: canonicalDigest(input.definition) };
        },
      })),
    );
    expect(ids).toContain('rule-publication.immutable');
  });

  it('fails a host that lets anyone publish', async () => {
    const ids = await failed(
      flawedRules((inner) => ({
        publish: async (input) => inner.publish({ ...input, actor: input.tenantId + '-publisher' }),
      })),
    );
    expect(ids).toEqual(['rule-publication.checked', 'rule-publication.editor']);
  });
});

describe('send-back', () => {
  it('skips the send-back cases on a test host without sendBack, which denies return', async () => {
    const results = await runConformance(() => testHost({ sendBack: false }), conformanceCases);
    expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(
      sendBackCases.map((check) => check.id).sort(),
    );
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);

    const host = testHost({ sendBack: false });
    expect(host.sendBack).toBeUndefined();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-10' });
    const request = createRequest(scene, operationId);
    const created = await host.approvals(scene.tenantId).create(request, keyFor(request), signal());
    const requestId = created.status === 'created' ? created.requestId : '';
    const base = { tenantId: scene.tenantId, actor: scene.approver, requestId };
    expect(await host.answer({ ...base, answer: 'return', requestKey: 'return' })).toEqual({ status: 'denied', reason: 'invalid_answer' });
    expect(await host.answer({ ...base, answer: 'approve', requestKey: 'return' })).toEqual({ status: 'accepted', result: 'approved', replayed: false });
  });

  // Under ANY such a host also waits for the others, where a send-back ends the request.
  it('fails a host that takes a send-back as a plain rejection', async () => {
    const ids = await failed(
      flawed((inner) => ({
        answer: (input) => inner.answer({ ...input, answer: input.answer === 'return' ? 'reject' : input.answer }),
      })),
    );
    expect(ids).toEqual(expect.arrayContaining(['send-back.single', 'send-back.all', 'send-back.any', 'send-back.resubmit']));
  });

  it('fails a host whose decision event drops the reason', async () => {
    const ids = await failed(
      flawed((inner) => ({
        decisionEvents: async (tenantId) =>
          (await inner.decisionEvents(tenantId)).map(({ decision: { reason: _reason, ...decision }, ...event }) => ({ ...event, decision })),
      })),
    );
    expect(ids).toEqual(expect.arrayContaining(['send-back.single', 'send-back.all', 'send-back.any']));
  });

  it('fails a host that marks every rejection as sent back', async () => {
    const mark = (decision: DecisionEvent['decision']) => (decision.result === 'rejected' ? { ...decision, reason: 'returned' as const } : decision);
    const ids = await failed(
      flawed((inner) => ({
        decisionEvents: async (tenantId) => (await inner.decisionEvents(tenantId)).map((event) => ({ ...event, decision: mark(event.decision) })),
        approvals: (tenantId) => {
          const port = inner.approvals(tenantId);
          return {
            ...port,
            query: async (requestId, abort) => {
              const found = await port.query(requestId, abort);
              return found.status === 'terminal' ? { ...found, decision: mark(found.decision) } : found;
            },
          };
        },
      })),
    );
    expect(ids).toContain('send-back.single');
  });

  it('fails a host that applies a sent-back operation', async () => {
    const ids = await failed(
      flawed((inner) => ({
        execute: async (command) => {
          const outcome = await inner.execute(command);
          if (outcome.status !== 'rejected' || outcome.reason !== 'not_approved') return outcome;
          return { status: 'committed', recordVersion: (await inner.record(command.tenantId)).recordVersion, replayed: false };
        },
      })),
    );
    expect(ids).toContain('send-back.resubmit');
  });
});

describe('reassignment', () => {
  it('skips the reassignment cases on a test host without reassignment', async () => {
    const results = await runConformance(() => testHost({ reassignment: false }), conformanceCases);
    expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(
      reassignmentCases.map((check) => check.id).sort(),
    );
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);
    expect(testHost({ reassignment: false }).reassignment).toBeUndefined();
  });

  /** A test host whose reassignment has one behavior replaced. */
  const flawedMoves = (change: (inner: NonNullable<ConformanceHost['reassignment']>) => Partial<NonNullable<ConformanceHost['reassignment']>>) =>
    flawed((inner) => ({ reassignment: { ...inner.reassignment!, ...change(inner.reassignment!) } }));

  it('fails a host that lets anyone reassign', async () => {
    const ids = await failed(
      flawedMoves((inner) => ({
        reassign: async (input) => inner.reassign({ ...input, actor: input.tenantId + '-admin' }),
      })),
    );
    expect(ids).toContain('reassignment.refused');
  });

  it('fails a host that moves an assignment to the requester', async () => {
    const ids = await failed(
      flawedMoves((inner) => ({
        reassign: async (input) => {
          const outcome = await inner.reassign(input);
          return outcome.status === 'refused' && outcome.reason === 'self_approval' ? { status: 'moved', replayed: false } : outcome;
        },
      })),
    );
    expect(ids).toContain('reassignment.refused');
  });

  it('fails a host that moves an answered assignment', async () => {
    const ids = await failed(
      flawedMoves((inner) => ({
        reassign: async (input) => {
          const outcome = await inner.reassign(input);
          return outcome.status === 'refused' && outcome.reason === 'answered' ? { status: 'moved', replayed: false } : outcome;
        },
      })),
    );
    expect(ids).toContain('reassignment.all');
  });

  it('fails a host whose receipt drops the moves', async () => {
    const ids = await failed(
      flawed((inner) => ({
        receipt: async (tenantId, requestId) => {
          const found = await inner.receipt(tenantId, requestId);
          if (!found) return found;
          const { reassignments: _reassignments, ...rest } = found;
          return rest;
        },
      })),
    );
    expect(ids).toEqual(expect.arrayContaining(['reassignment.move', 'reassignment.all', 'reassignment.due-unchanged']));
  });

  it('fails a host that still takes the previous assignee\'s answer', async () => {
    const ids = await failed(
      flawed((inner) => {
        const moved = new Map<string, { from: string; to: string }>();
        return {
          reassignment: {
            ...inner.reassignment!,
            reassign: async (input) => {
              const outcome = await inner.reassignment!.reassign(input);
              if (outcome.status === 'moved') moved.set(input.requestId, { from: input.from, to: input.to });
              return outcome;
            },
          },
          answer: async (input) => {
            const move = moved.get(input.requestId);
            return inner.answer(move?.from === input.actor ? { ...input, actor: move.to } : input);
          },
        };
      }),
    );
    expect(ids).toContain('reassignment.move');
  });
});

describe('delegation', () => {
  it('skips the delegation cases on a test host without delegation, which denies onBehalfOf', async () => {
    const results = await runConformance(() => testHost({ delegation: false }), conformanceCases);
    expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(
      delegationCases.map((check) => check.id).sort(),
    );
    expect(results.filter((result) => result.status === 'failed')).toEqual([]);

    const host = testHost({ delegation: false });
    expect(host.delegation).toBeUndefined();
    const scene = await host.setup();
    const { operationId } = await host.openOperation({ tenantId: scene.tenantId, actor: scene.requester, value: '2027-02-10' });
    const request = createRequest(scene, operationId);
    const created = await host.approvals(scene.tenantId).create(request, keyFor(request), signal());
    const requestId = created.status === 'created' ? created.requestId : '';
    const base = { tenantId: scene.tenantId, actor: scene.member, requestId, answer: 'approve' as const, requestKey: 'delegated' };
    expect(await host.answer({ ...base, onBehalfOf: scene.approver })).toEqual({ status: 'denied', reason: 'invalid_answer' });
  });

  /** A test host whose answers take `onBehalfOf` from anyone, for anyone. */
  const unchecked = (keep: (input: Parameters<ConformanceHost['answer']>[0], scene: { requester: string }) => boolean) =>
    flawed((inner) => ({
      answer: async (input) => {
        if (input.onBehalfOf === undefined) return inner.answer(input);
        const requester = input.tenantId + '-requester';
        if (keep(input, { requester })) return inner.answer(input);
        // Answers as the assignee instead, keeping no trace of the delegate.
        const { onBehalfOf, ...rest } = input;
        return inner.answer({ ...rest, actor: onBehalfOf });
      },
    }));

  it('fails a host that takes any answer for an assignee', async () => {
    expect(await failed(unchecked(() => false))).toEqual(
      expect.arrayContaining(['delegation.answer', 'delegation.period', 'delegation.refused']),
    );
  });

  it('fails a host that lets the requester answer as a delegate', async () => {
    const ids = await failed(unchecked((input, scene) => input.actor !== scene.requester));
    expect(ids).toEqual(['delegation.refused']);
  });

  it('fails a host that ignores the end of a delegation', async () => {
    const ids = await failed(
      flawed((inner) => {
        const delegations = inner.delegation!;
        return {
          delegation: { ...delegations, delegate: (input) => delegations.delegate({ ...input, endsAt: input.endsAt + 365 * 86_400_000 }) },
        };
      }),
    );
    expect(ids).toContain('delegation.period');
  });

  it('fails a host that ignores revocation', async () => {
    const ids = await failed(
      flawed((inner) => ({
        delegation: { ...inner.delegation!, revokeDelegation: async () => ({ status: 'revoked', replayed: false }) },
      })),
    );
    expect(ids).toContain('delegation.period');
  });

  it('fails a host whose receipt drops whom a delegate answered for', async () => {
    const ids = await failed(
      flawed((inner) => ({
        receipt: async (tenantId, requestId) => {
          const found = await inner.receipt(tenantId, requestId);
          return found && { ...found, decisions: found.decisions.map(({ onBehalfOf: _onBehalfOf, ...decision }) => decision) };
        },
      })),
    );
    expect(ids).toEqual(expect.arrayContaining(['delegation.answer', 'delegation.one-answer']));
  });

  it('fails a host that counts a delegated answer apart from the assignee\'s', async () => {
    const ids = await failed(
      flawed((inner) => {
        // Holds back the assignee's own answer after their delegate's, as a host counting answers per actor would accept it.
        const delegated = new Map<string, string>();
        return {
          answer: async (input) => {
            const outcome = await inner.answer(input);
            if (input.onBehalfOf !== undefined && outcome.status !== 'denied') delegated.set(input.requestId, input.onBehalfOf);
            if (outcome.status === 'conflict' && delegated.get(input.requestId) === input.actor) return { status: 'recorded', replayed: false };
            return outcome;
          },
        };
      }),
    );
    expect(ids).toEqual(expect.arrayContaining(['delegation.answer', 'delegation.one-answer']));
  });
});

describe('kit 0.6.0 (C1-06)', () => {
  const ids = (needs: string) => conformanceCases.filter((check) => check.needs?.includes(needs as never)).map((check) => check.id).sort();

  it('adds the purpose of H-A03, the races of S-03 and the editor of X-06', () => {
    for (const id of ['business.purpose', 'business.race-same-row', 'change-set.race', 'rule-publication.editor'])
      expect(conformanceCases.map((check) => check.id)).toContain(id);
    expect(ids('races')).toEqual(['business.race-same-row', 'change-set.race']);
    expect(ids('ruleEditing')).toEqual(['rule-publication.editor']);
  });

  it('skips the race cases on a host that cannot stop an apply, and the editor case on one without editors', async () => {
    const withoutRaces = (): ConformanceHost => {
      const { races: _races, ...rest } = testHost();
      return rest;
    };
    const withoutEditors = (): ConformanceHost => {
      const inner = testHost();
      const { prepareEditor: _prepareEditor, ...rules } = inner.rulePublication!;
      return { ...inner, rulePublication: rules };
    };
    for (const [open, skipped] of [
      [withoutRaces, ids('races')],
      [withoutEditors, ids('ruleEditing')],
    ] as const) {
      const results = await runConformance(open, conformanceCases);
      expect(results.filter((result) => result.status === 'skipped').map((result) => result.id).sort()).toEqual(skipped);
      expect(results.filter((result) => result.status === 'failed')).toEqual([]);
    }
  });

  it('fails a host whose due-date command applies a change set', async () => {
    const failures = await failed(
      flawed((inner) => ({
        execute: async (command) => {
          const outcome = await inner.execute(command);
          if (outcome.status !== 'rejected' || outcome.reason !== 'not_found') return outcome;
          const applied = await inner.commands!.port(command.tenantId).execute(
            { type: 'apply', commandId: command.commandId, operationId: command.operationId, input: {} },
            signal(),
          );
          return applied.status === 'succeeded' ? { status: 'committed', recordVersion: command.expectedRecordVersion + 1, replayed: false } : outcome;
        },
      })),
    );
    expect(failures).toContain('business.purpose');
  });

  it('fails a host that takes a receipt for another purpose', async () => {
    const failures = await failed(
      flawed((inner) => ({
        execute: async (command) => {
          if (command.receiptRef === undefined) return inner.execute(command);
          // Takes any receipt of the tenant as good as the operation's own.
          const { receiptRef: _receiptRef, ...rest } = command;
          return inner.execute(rest);
        },
      })),
    );
    expect(failures).toContain('business.purpose');
  });

  /** A stop of the host's own, as `races.pauseApply` gives it. */
  const stop = () => {
    let release!: () => void;
    let reached!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const stopped = new Promise<void>((resolve) => (reached = resolve));
    return { handle: { reached: stopped, release }, reached, released };
  };

  it('fails a host that checks the version before the stop and writes after it without checking again', async () => {
    const failures = await failed(
      flawed((inner) => {
        let armed: ReturnType<typeof stop> | undefined;
        return {
          races: {
            pauseApply() {
              armed = stop();
              return armed.handle;
            },
          },
          execute: async (command) => {
            const current = armed;
            armed = undefined;
            if (!current) return inner.execute(command);
            const before = await inner.record(command.tenantId);
            if (before.recordVersion !== command.expectedRecordVersion) return { status: 'rejected', reason: 'stale_version' };
            current.reached();
            await current.released;
            const { recordVersion } = await inner.record(command.tenantId);
            return inner.execute({ ...command, expectedRecordVersion: recordVersion });
          },
        };
      }),
    );
    expect(failures).toContain('business.race-same-row');
  });

  it('fails a host that reports an edit made during the stop as saved and then loses it to the apply', async () => {
    const failures = await failed(
      flawed((inner) => {
        let stopped = false;
        const lost = async <T extends { expectedRecordVersion: number }>(input: T, save: (input: T) => ReturnType<ConformanceHost['edit']>) => {
          if (!stopped) return save(input);
          stopped = false;
          return { status: 'saved' as const, recordVersion: input.expectedRecordVersion + 1 };
        };
        return {
          races: {
            pauseApply() {
              const inside = inner.races!.pauseApply();
              return { reached: inside.reached.then(() => void (stopped = true)), release: () => inside.release() };
            },
          },
          edit: (input) => lost(input, (edit) => inner.edit(edit)),
          changeSets: { ...inner.changeSets!, edit: (input) => lost(input, (edit) => inner.changeSets!.edit(edit)) },
        };
      }),
    );
    expect(failures).toEqual(expect.arrayContaining(['business.race-same-row', 'change-set.race']));
  });

  it('fails a host whose apply never stops where the kit put it', async () => {
    const failures = await failed(flawed(() => ({ races: { pauseApply: () => ({ reached: new Promise<void>(() => undefined), release: () => undefined }) } })));
    expect(failures).toEqual(expect.arrayContaining(['business.race-same-row', 'change-set.race']));
  });

  it('fails a case whose apply hangs before the stop, without waiting for that apply', async () => {
    const hanging = flawed(() => ({
      races: { pauseApply: () => ({ reached: new Promise<void>(() => undefined), release: () => undefined }) },
      execute: () => new Promise<never>(() => undefined),
    }));
    const started = Date.now();
    const [result] = await runConformance(hanging, conformanceCases.filter((check) => check.id === 'business.race-same-row'));
    expect(result!.status).toBe('failed');
    expect((result!.error as Error).message).toBe(`The apply did not stop within ${RACE_STOP_MS} ms`);
    expect(Date.now() - started).toBeLessThan(RACE_STOP_MS + 2_000);
  }, RACE_STOP_MS + 5_000);

  it('passes a host whose editor is a user of the scene', async () => {
    const memberEdits = flawed((inner) => ({
      rulePublication: { ...inner.rulePublication!, prepareEditor: async (scene) => ({ editor: scene.member }) },
    }));
    const [result] = await runConformance(memberEdits, conformanceCases.filter((check) => check.id === 'rule-publication.editor'));
    expect(result!.status).toBe('passed');
  });

  it('fails a host that lets an editor publish', async () => {
    const failures = await failed(
      flawed((inner) => ({
        rulePublication: {
          ...inner.rulePublication!,
          // Takes the right to edit as the right to publish.
          publish: (input) =>
            inner.rulePublication!.publish(input.actor.endsWith('-editor') ? { ...input, actor: input.actor.replace(/-editor$/, '-publisher') } : input),
        },
      })),
    );
    expect(failures).toContain('rule-publication.editor');
  });
});
