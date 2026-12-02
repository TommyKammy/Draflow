import { describe, expect, it } from 'vitest';
import {
  CONFORMANCE_CONTRACTS,
  conformanceCases,
  createTestHost,
  runConformance,
  type ConformanceHost,
} from '../src/index.js';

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

  it('covers every host acceptance condition of H1a and the Phase 8.3 receipt contract', () => {
    const covered = new Set(conformanceCases.flatMap((check) => check.covers));
    const host = ['H-A01', 'H-A02', 'H-A03', 'H-A05', 'H-A06', 'H-A07', 'H-A08', 'H-A09', 'H-A10', 'H-A13'];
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
});
