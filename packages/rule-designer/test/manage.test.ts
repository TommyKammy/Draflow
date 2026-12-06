import { describe, expect, it } from 'vitest';
import { computeContentDigest } from '@draflow/rules/manage';
import { openDraft } from '../src/draft.js';
import { applyEdit } from '../src/edits.js';
import { changesBetween, checkDraft, loadedRevision, nextRevision, revisionFixes, revisionList } from '../src/manage.js';

const fields = { priority: { type: 'string', required: true, nullable: false } } as const;

const table = {
  schema: 'draflow.decisionTable',
  schemaVersion: 1,
  id: 'routing',
  revision: 2,
  semanticsVersion: 'strict/1',
  hitPolicy: 'first',
  inputSchema: { id: 'ticket', revision: 1, fields },
  outputSchema: { id: 'route', revision: 1, type: 'string' },
  rows: [
    { id: 'high', when: { field: 'priority', op: 'eq', value: 'high' }, then: 'urgent' },
    { id: 'low', when: { field: 'priority', op: 'eq', value: 'low' }, then: 'later' },
  ],
};

const tests = {
  schema: 'draflow.ruleTests',
  schemaVersion: 1,
  target: { id: 'routing' },
  cases: [{ id: 'case-1', input: { priority: 'high' }, expect: { status: 'matched', output: 'urgent' } }],
};

async function published(definition: unknown) {
  const digest = await computeContentDigest(definition);
  if (!digest.ok) throw new Error('no digest');
  return { definition, contentDigest: digest.contentDigest };
}

describe('revisions', () => {
  it('reads the host list in revision order, leaving out what is not a revision', () => {
    let runs = 0;
    const accessor = { contentDigest: 'sha256:c' };
    Object.defineProperty(accessor, 'revision', { enumerable: true, get: () => (runs++, 3) });
    const list = revisionList([
      { revision: 2, contentDigest: 'sha256:b', publishedBy: 'kim', publishedAt: 1_700_000_000_000 },
      { revision: 1, contentDigest: 'sha256:a', publishedAt: Number.NaN },
      { revision: 3, contentDigest: 'sha256:c', publishedAt: 1e20 },
      { revision: 2, contentDigest: 'sha256:again' },
      { revision: 0, contentDigest: 'sha256:z' },
      { revision: 4.5, contentDigest: 'sha256:z' },
      { revision: 5 },
      accessor,
      null,
    ]);
    expect(list.entries).toEqual([
      { revision: 1, contentDigest: 'sha256:a' },
      { revision: 2, contentDigest: 'sha256:b', publishedBy: 'kim', publishedAt: 1_700_000_000_000 },
      { revision: 3, contentDigest: 'sha256:c' },
    ]);
    expect(list.ignored).toBe(6);
    expect(runs).toBe(0);
    expect(revisionList(undefined)).toEqual({ entries: [], ignored: 0 });
    expect(revisionList({ length: 1 })).toEqual({ entries: [], ignored: 1 });
  });

  it('reads a loaded revision and names the next revision', () => {
    expect(loadedRevision({ definition: table, contentDigest: 'sha256:a', tests: {} })).toEqual({ definition: table, contentDigest: 'sha256:a' });
    expect(loadedRevision({ definition: table })).toBeUndefined();
    expect(loadedRevision(table)).toBeUndefined();
    const draft = openDraft(table);
    expect(nextRevision([], draft)).toBe(3);
    expect(nextRevision([{ revision: 7, contentDigest: 'x' }], draft)).toBe(8);
  });

  it('sets the revision to publish as, and refuses what is not one', () => {
    const draft = openDraft(table);
    const edited = applyEdit(draft, { type: 'setRevision', value: 3 });
    expect(edited.ok && (edited.draft.document as { revision: number }).revision).toBe(3);
    expect(edited.ok && Object.keys(edited.draft.document as object)).toEqual(Object.keys(table));
    for (const value of [0, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) expect(applyEdit(draft, { type: 'setRevision', value }).ok, String(value)).toBe(false);
  });
});

describe('comparing and checking', () => {
  it('lists the changes between a revision and the draft', () => {
    const draft = openDraft({ ...table, revision: 3, rows: [table.rows[1], { ...table.rows[0]!, then: 'now' }] });
    const diff = changesBetween(draft, table, draft.document);
    expect(diff.ok && diff.changes.map((change) => [change.part, change.change, change.row ?? change.path])).toEqual([
      ['header', 'changed', '/revision'],
      ['row', 'moved', 'low'],
      ['rowOutput', 'changed', 'high'],
    ]);
    expect(changesBetween(draft, 'not a definition', draft.document).ok).toBe(false);
  });

  it('checks the draft against the latest revision and the saved tests', async () => {
    const previous = await published(table);
    const same = await checkDraft(openDraft(table), previous, tests);
    expect(same?.reasons).toEqual(['already_published']);

    const changed = openDraft({ ...table, rows: [{ ...table.rows[0]!, then: 'now' }, table.rows[1]] });
    const conflict = await checkDraft(changed, previous, tests);
    expect(conflict?.reasons).toEqual(['revision_conflict', 'tests_failed']);
    expect(conflict && revisionFixes(conflict)).toBe(true);

    const next = applyEdit(changed, { type: 'setRevision', value: nextRevision([{ revision: 2, contentDigest: previous.contentDigest }], changed) });
    if (!next.ok) throw new Error('edit refused');
    const fixedTests = { ...tests, cases: [{ ...tests.cases[0]!, expect: { status: 'matched', output: 'now' } }] };
    const ready = await checkDraft(next.draft, previous, fixedTests);
    expect(ready).toMatchObject({ publishable: true, reasons: [], tests: { passed: true } });
    expect(ready?.changes?.map((change) => change.part)).toEqual(['header', 'rowOutput']);
    expect(ready?.contentDigest).toMatch(/^sha256:/);

    const first = await checkDraft(openDraft(table), undefined, undefined);
    expect(first).toMatchObject({ publishable: true, reasons: [] });
    expect(first?.changes).toBeUndefined();
  });
});
