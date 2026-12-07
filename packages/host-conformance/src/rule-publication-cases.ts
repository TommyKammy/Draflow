import assert from 'node:assert/strict';
import type { ConformanceHost, PublishOutcome } from './contract.js';
import { canonicalDigest, type ConformanceCase } from './kit.js';

const publication = (c: ConformanceCase): ConformanceCase => ({ ...c, needs: ['rulePublication', ...(c.needs ?? [])] });

const TABLE_ID = 'kit.approval-route';
const RULE_ID = 'kit.long-delay';

const facts = () => ({
  id: 'kit.approval-facts',
  revision: 1,
  fields: { delayDays: { type: 'number', integer: true, required: true, nullable: false } },
});
const route = () => ({
  id: 'kit.approval-route',
  revision: 1,
  type: 'object',
  fields: { approvalRoute: { type: 'string', required: true, nullable: false } },
});

/**
 * A decision table with three routes, keys in document order rather than sorted, so that a
 * host hashing `JSON.stringify` of it would not get the rule's digest. `days` is the long
 * delay's threshold, which revisions change.
 */
export function kitTable(revision: number, days = 14): { [key: string]: unknown } {
  return {
    schema: 'draflow.decisionTable',
    schemaVersion: 1,
    id: TABLE_ID,
    revision,
    semanticsVersion: 'strict/1',
    title: 'Approval route (conformance kit)',
    hitPolicy: 'first',
    inputSchema: facts(),
    outputSchema: route(),
    rows: [
      { id: 'long-delay', when: { field: 'delayDays', op: 'gte', value: days }, then: { approvalRoute: 'workspaceAdmin' } },
      { id: 'short-delay', when: { field: 'delayDays', op: 'gte', value: 1 }, then: { approvalRoute: 'projectLead' } },
    ],
    default: { then: { approvalRoute: 'none' } },
  };
}

/** A `draflow.rule` routing long delays. */
export function kitRule(revision: number): { [key: string]: unknown } {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: RULE_ID,
    revision,
    semanticsVersion: 'strict/1',
    inputSchema: facts(),
    outputSchema: route(),
    when: { field: 'delayDays', op: 'gte', value: 14 },
    then: { approvalRoute: 'workspaceAdmin' },
  };
}

/** Saved tests of the kit's table. `long` is what a 21-day delay should route to. */
function kitTests(long = 'workspaceAdmin'): { [key: string]: unknown } {
  return {
    schema: 'draflow.ruleTests',
    schemaVersion: 1,
    target: { id: TABLE_ID },
    cases: [
      { id: 'three-weeks', input: { delayDays: 21 }, expect: { status: 'matched', hit: { kind: 'row', id: 'long-delay' }, output: { approvalRoute: long } } },
      { id: 'no-delay', input: { delayDays: 0 }, expect: { status: 'matched', hit: { kind: 'default' } } },
    ],
  };
}

async function prepared(host: ConformanceHost) {
  const scene = await host.setup();
  const rules = host.rulePublication!;
  const { publisher } = await rules.prepare(scene);
  const publish = (definition: { [key: string]: unknown }, tests?: { [key: string]: unknown }, actor = publisher) =>
    rules.publish({ tenantId: scene.tenantId, actor, definition, ...(tests === undefined ? {} : { tests }) });
  const resolve = (id: string, revision: number, tenantId = scene.tenantId) => rules.resolve({ tenantId, id, revision });
  const revisions = (id: string) => rules.revisions({ tenantId: scene.tenantId, id });
  return { scene, rules, publisher, publish, resolve, revisions };
}

function published(outcome: PublishOutcome, definition: { [key: string]: unknown }) {
  assert.deepEqual(outcome, {
    status: 'published',
    id: definition.id,
    revision: definition.revision,
    contentDigest: canonicalDigest(definition),
  });
}

function refused(outcome: PublishOutcome, reason: string) {
  assert.equal(outcome.status, 'refused', `expected a refusal with ${reason}, got ${JSON.stringify(outcome)}`);
  if (outcome.status === 'refused') assert.ok((outcome.reasons as string[]).includes(reason), `expected ${reason} in ${JSON.stringify(outcome.reasons)}`);
}

/** What the Rule Evaluate node gets for a revision the kit published. */
const resolved = (definition: { [key: string]: unknown }) => ({ definition, contentDigest: canonicalDigest(definition), dependencies: [] });

/** Checks that a refused call stored nothing for the kit's table. */
async function nothingStored(context: Awaited<ReturnType<typeof prepared>>, before: unknown) {
  assert.deepEqual(await context.revisions(TABLE_ID), before, 'no revision was stored');
}

/**
 * Rule publication (ADR 0005 section 5, R2-07): the host stores each revision once, by the
 * digest rule, resolves exactly the revision asked for, and keeps every revision it published.
 */
export const rulePublicationCases: readonly ConformanceCase[] = [
  publication({
    id: 'rule-publication.publish-resolve',
    contract: 'rule-publication',
    covers: ['R-07', 'D-R2-3', 'D-R2-5'],
    title: 'a published table and rule resolve with the same content and the digest of the rule, in their tenant only, with who published them',
    async run(host) {
      const context = await prepared(host);
      const { scene, publisher, publish, resolve, revisions } = context;
      const table = kitTable(1);
      published(await publish(table), table);
      const rule = kitRule(1);
      published(await publish(rule), rule);

      assert.deepEqual(await resolve(TABLE_ID, 1), resolved(table));
      assert.deepEqual(await resolve(RULE_ID, 1), resolved(rule));
      assert.deepEqual(await revisions(TABLE_ID), [{ revision: 1, contentDigest: canonicalDigest(table), publishedBy: publisher, publishedAt: host.clock.now() }]);

      // Each resolve is a copy: changing one changes nothing the host holds.
      const copy = await resolve(TABLE_ID, 1);
      (copy!.definition.rows as { then: unknown }[])[0]!.then = { approvalRoute: 'changed' };
      assert.deepEqual(await resolve(TABLE_ID, 1), resolved(table));
      // Another tenant has no such definition.
      assert.equal(await resolve(TABLE_ID, 1, scene.foreign.tenantId), undefined);
    },
  }),
  publication({
    id: 'rule-publication.immutable',
    contract: 'rule-publication',
    covers: ['R-07', 'D-R2-5'],
    title: 'a published revision never changes: other content under it, a lower revision and a race for one revision are refused',
    async run(host) {
      const { publish, resolve, revisions } = await prepared(host);
      const first = kitTable(1);
      published(await publish(first), first);

      refused(await publish(kitTable(1, 7)), 'revision_conflict');
      refused(await publish(kitTable(1)), 'already_published');
      assert.deepEqual(await resolve(TABLE_ID, 1), resolved(first));

      const second = kitTable(2, 10);
      published(await publish(second), second);
      refused(await publish(kitTable(1, 30)), 'revision_not_newer');

      // Two publishers race for revision 3 with different content: one of them is stored.
      const outcomes = await Promise.all([publish(kitTable(3, 5)), publish(kitTable(3, 6))]);
      const winner = outcomes.findIndex((outcome) => outcome.status === 'published');
      assert.notEqual(winner, -1, 'one candidate was published');
      refused(outcomes[1 - winner]!, 'revision_conflict');
      const stored = kitTable(3, winner === 0 ? 5 : 6);
      assert.deepEqual(await resolve(TABLE_ID, 3), resolved(stored));
      assert.deepEqual((await revisions(TABLE_ID)).map((entry) => [entry.revision, entry.contentDigest]), [
        [1, canonicalDigest(first)],
        [2, canonicalDigest(second)],
        [3, canonicalDigest(stored)],
      ]);
    },
  }),
  publication({
    id: 'rule-publication.exact',
    contract: 'rule-publication',
    covers: ['R-07', 'D-R2-5'],
    title: 'resolving gives exactly the revision asked for, and nothing for a revision or ID the tenant does not have',
    async run(host) {
      const { publish, resolve } = await prepared(host);
      const first = kitTable(1);
      const second = kitTable(2, 10);
      published(await publish(first), first);
      published(await publish(second), second);

      assert.deepEqual(await resolve(TABLE_ID, 1), resolved(first));
      assert.deepEqual(await resolve(TABLE_ID, 2), resolved(second));
      for (const revision of [3, 0, -1, 1.5, Number.MAX_SAFE_INTEGER]) {
        assert.equal(await resolve(TABLE_ID, revision), undefined, `revision ${revision}`);
      }
      assert.equal(await resolve('kit.unknown', 1), undefined);
      assert.equal(await resolve(RULE_ID, 1), undefined);
    },
  }),
  publication({
    id: 'rule-publication.retained',
    contract: 'rule-publication',
    covers: ['R-07', 'D-R2-5'],
    title: 'newer revisions, time and the host sweep remove no revision a run may still refer to',
    async run(host) {
      const { publish, resolve, revisions } = await prepared(host);
      const first = kitTable(1);
      published(await publish(first), first);
      const record = await revisions(TABLE_ID);
      published(await publish(kitTable(2, 10)), kitTable(2, 10));
      await host.clock.advance(400 * 86_400_000);
      await host.runExpiry();
      published(await publish(kitTable(3, 7)), kitTable(3, 7));

      assert.deepEqual(await resolve(TABLE_ID, 1), resolved(first));
      assert.deepEqual((await revisions(TABLE_ID))[0], record[0]);
    },
  }),
  publication({
    id: 'rule-publication.checked',
    contract: 'rule-publication',
    covers: ['R-07', 'D-R2-5'],
    title: 'only a publisher may publish, and an invalid definition, invalid tests or a failing test publish nothing',
    async run(host) {
      const context = await prepared(host);
      const { scene, publish, resolve } = context;
      const table = kitTable(1);
      for (const actor of [scene.requester, scene.approver, scene.member, scene.foreign.user, 'kit-nobody']) {
        assert.deepEqual(await publish(table, undefined, actor), { status: 'refused', reasons: ['forbidden'] }, actor);
      }
      refused(await publish({ ...table, hitPolicy: 'collect' }), 'invalid_definition');
      refused(await publish(table, { ...kitTests(), target: { id: 'kit.other' } }), 'invalid_tests');
      refused(await publish(table, kitTests('projectLead')), 'tests_failed');
      await nothingStored(context, []);
      assert.equal(await resolve(TABLE_ID, 1), undefined);

      published(await publish(table, kitTests()), table);
      // The tests are checked against the candidate: reordered rows fail them.
      const reordered = kitTable(2);
      reordered.rows = [...(reordered.rows as unknown[])].reverse();
      refused(await publish(reordered, kitTests()), 'tests_failed');
      assert.equal(await resolve(TABLE_ID, 2), undefined);
    },
  }),
  publication({
    id: 'rule-publication.editor',
    contract: 'rule-publication',
    covers: ['X-06', 'R-07'],
    needs: ['ruleEditing'],
    title: 'a user who may edit definitions but not publish them, and a publisher whose access ended, publish nothing and change no revision',
    async run(host) {
      const { scene, publisher, publish, resolve, revisions } = await prepared(host);
      const first = kitTable(1);
      published(await publish(first), first);
      const record = await revisions(TABLE_ID);

      const { editor } = await host.rulePublication!.prepareEditor!(scene);
      // Any user of the tenant may hold the editor role, the scene's own included, but not the publisher.
      assert.notEqual(editor, publisher, 'the editor is not the publisher');
      const forbidden = { status: 'refused', reasons: ['forbidden'] };
      // A new revision, other content under the published one, and a new definition.
      for (const [label, candidate] of [
        ['a new revision', kitTable(2, 10)],
        ['other content under revision 1', kitTable(1, 7)],
        ['a new definition', kitRule(1)],
      ] as const) {
        assert.deepEqual(await publish(candidate, undefined, editor), forbidden, `the editor publishing ${label}`);
      }
      await host.revoke(scene.tenantId, publisher);
      assert.deepEqual(await publish(kitTable(2, 10)), forbidden, 'a publisher whose access ended');

      assert.deepEqual(await revisions(TABLE_ID), record, 'no revision was stored or changed');
      assert.deepEqual(await resolve(TABLE_ID, 1), resolved(first));
      assert.equal(await resolve(TABLE_ID, 2), undefined);
      assert.equal(await resolve(RULE_ID, 1), undefined);
    },
  }),
];

