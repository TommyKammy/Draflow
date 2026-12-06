/**
 * R1c-05: the management views of <draflow-rule-designer>, in Chromium: the host's published
 * revisions, the changes between two of them or one and the draft, and the checks before
 * publishing. As in rule-designer.spec.mjs, the shipped build (packages/rule-designer/dist,
 * run `pnpm build` first) is bundled for the browser and mounted on a blank page. The digest
 * and the changes are checked against the shipped @draflow/rules in Node.
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { computeContentDigest, diffDefinitions } from '../../../packages/rules/dist/manage/index.js';

const root = new URL('../../../', import.meta.url);
let bundle = '';

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('packages/rule-designer/dist/define.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
  });
  bundle = result.outputFiles[0].text;
});

function table(revision = 2, level = 1) {
  return {
    schema: 'draflow.decisionTable',
    schemaVersion: 1,
    id: 'routing',
    revision,
    semanticsVersion: 'strict/1',
    hitPolicy: 'first',
    inputSchema: { id: 'ticket', revision: 1, fields: { priority: { type: 'string', required: true, nullable: false } } },
    outputSchema: { id: 'route', revision: 1, type: 'object', fields: { queue: { type: 'string', required: true, nullable: false }, level: { type: 'number', integer: true, required: true, nullable: false } } },
    rows: [
      { id: 'high', when: { field: 'priority', op: 'eq', value: 'high' }, then: { queue: 'urgent', level: 2 } },
      { id: 'low', when: { field: 'priority', op: 'eq', value: 'low' }, then: { queue: 'later', level } },
    ],
  };
}

const tests = (level = 1) => ({
  schema: 'draflow.ruleTests',
  schemaVersion: 1,
  target: { id: 'routing' },
  cases: [{ id: 'case-1', input: { priority: 'low' }, expect: { status: 'matched', output: { queue: 'later', level } } }],
});

const revisions = [
  { revision: 1, contentDigest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111', publishedBy: 'kim', publishedAt: Date.UTC(2026, 10, 1, 9) },
  { revision: 2, contentDigest: 'sha256:2222222222222222222222222222222222222222222222222222222222222222', publishedBy: 'lee', publishedAt: Date.UTC(2026, 11, 1, 9) },
];

/**
 * Mounts the designer with the host's revisions. The published documents are revision 1 (one
 * row) and revision 2 (`table(2, 3)`); `loader` is `instant`, `manual` (each read waits for
 * `globalThis.release(n)`), `failing` or `none`.
 */
async function mount(page, definition, { attributes = '', saved, listed = revisions, loader = 'instant', secure = true } = {}) {
  // Digests need WebCrypto, which a page has only in a secure context: the page is served from
  // localhost (by the test, not over the network) unless the test wants a page without it.
  const html = `<!doctype html><title>rule designer</title><draflow-rule-designer ${attributes}></draflow-rule-designer>`;
  if (secure) {
    await page.route('http://localhost/designer', (route) => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://localhost/designer');
  } else {
    await page.goto('about:blank');
    await page.setContent(html);
  }
  await page.addScriptTag({ content: bundle });
  const one = table(1);
  one.rows.pop();
  await page.evaluate(({ definition, saved, listed, loader, documents }) => {
    const designer = document.querySelector('draflow-rule-designer');
    designer.fieldLabels = { priority: { label: 'Priority' } };
    globalThis.reads = [];
    globalThis.waiting = new Map();
    // Reads wait in order; `release(n)` lets the oldest waiting read of revision n finish.
    globalThis.release = (revision) => globalThis.waiting.get(revision)?.shift()?.();
    const read = (revision) => ({ definition: documents[revision], contentDigest: `sha256:${revision}` });
    if (loader !== 'none') {
      designer.loadRevision = (revision) => {
        globalThis.reads.push(revision);
        if (loader === 'failing') return Promise.reject(new Error('offline'));
        if (loader === 'manual') {
          return new Promise((resolve) => globalThis.waiting.set(revision, [...(globalThis.waiting.get(revision) ?? []), () => resolve(read(revision))]));
        }
        return read(revision);
      };
    }
    designer.revisions = listed;
    if (saved !== undefined) designer.tests = saved;
    designer.definition = definition;
    globalThis.changes = [];
    globalThis.published = [];
    designer.addEventListener('draflow-rule-change', (event) => globalThis.changes.push(JSON.parse(JSON.stringify(event.detail))));
    designer.addEventListener('draflow-rule-publish', (event) => globalThis.published.push(JSON.parse(JSON.stringify(event.detail))));
  }, { definition, saved, listed, loader, documents: { 1: one, 2: table(2, 3) } });
  return page.locator('draflow-rule-designer');
}

const control = (designer, key) => designer.locator(`[data-focus="${key}"]`);
const focused = (page) => page.evaluate(() => document.querySelector('draflow-rule-designer').shadowRoot.activeElement?.dataset.focus);
const shownChanges = (designer) => designer.locator('[part~=diff] .changes > li').evaluateAll((items) => items.map((item) => [item.dataset.part, item.dataset.change, item.dataset.path]));
const nodeChanges = (before, after) => {
  const diff = diffDefinitions(before, after);
  return diff.changes.map((change) => [change.part, change.change, change.path]);
};

test('lists the published revisions and the changes between two of them or one and the draft', async ({ page }) => {
  const designer = await mount(page, table(2, 1), { listed: [...revisions].reverse().concat([{ revision: 0, contentDigest: 'x' }]) });
  const manage = designer.getByRole('region', { name: 'Revisions and publication' });
  // Newest first, the latest marked; a digest is shortened, whole in its title.
  await expect(manage.locator('[part~=revisions] tbody tr')).toHaveCount(2);
  await expect(manage.locator('[part~=revisions] tbody tr').first()).toContainText('2Latest');
  await expect(manage.locator('[data-revision="2"] code')).toHaveText('sha256:222222222222…');
  await expect(manage.locator('[data-revision="2"] code')).toHaveAttribute('title', revisions[1].contentDigest);
  await expect(manage.locator('[data-revision="1"]')).toContainText('kim');
  await expect(manage.locator('[data-revision="1"]')).toContainText('2026');
  await expect(manage).toContainText('Some entries of the revision list could not be read.');

  // The latest revision against the draft, as Node compares them.
  await expect(control(designer, 'manage#from')).toHaveValue('2');
  await expect(control(designer, 'manage#to')).toHaveValue('draft');
  await expect(designer.locator('[part~=diff] .changes > li')).toHaveCount(1);
  expect(await shownChanges(designer)).toEqual(nodeChanges(table(2, 3), table(2, 1)));
  await expect(designer.locator('[part~=diff] .changes > li')).toContainText('Row output: Changed Row low');
  await expect(designer.locator('[part~=diff] .changes > li')).toContainText('"level": 3');

  await control(designer, 'manage#from').selectOption('1');
  await control(designer, 'manage#to').selectOption('2');
  const one = table(1);
  one.rows.pop();
  await expect.poll(() => shownChanges(designer)).toEqual(nodeChanges(one, table(2, 3)));
  await expect(designer.locator('[part~=diff] [data-change=added]')).toContainText('Row low');
  await control(designer, 'manage#to').selectOption('1');
  await expect(designer.locator('[part~=diff]')).toContainText('No changes.');
  // Each revision is read from the host once.
  expect((await page.evaluate(() => globalThis.reads)).sort()).toEqual([1, 2]);
  // Comparing never changes the definition.
  expect(await page.evaluate(() => globalThis.changes)).toEqual([]);
});

test('says when a revision is being read, could not be read or cannot be read at all', async ({ page }) => {
  let designer = await mount(page, table(), { loader: 'manual' });
  await expect(designer.locator('[part~=diff]')).toContainText('Reading revision 2…');
  await page.evaluate(() => globalThis.release(2));
  await expect(designer.locator('[part~=diff] .changes > li')).toHaveCount(1);
  // A read the host's new list makes stale is dropped, and the revision is read again.
  await control(designer, 'manage#from').selectOption('1');
  await expect(designer.locator('[part~=diff]')).toContainText('Reading revision 1…');
  await designer.evaluate((element, listed) => (element.revisions = listed), revisions);
  await expect.poll(() => page.evaluate(() => globalThis.reads)).toEqual([2, 1, 1]);
  await page.evaluate(() => globalThis.release(1));
  await expect(designer.locator('[part~=diff]')).toContainText('Reading revision 1…');
  await page.evaluate(() => globalThis.release(1));
  await expect(designer.locator('[part~=diff] [data-change=added]')).toContainText('Row low');

  designer = await mount(page, table(), { loader: 'failing' });
  await expect(designer.locator('[part~=diff]')).toContainText('Revision 2 could not be read.');
  designer = await mount(page, table(), { loader: 'none' });
  await expect(designer.locator('[part~=diff]')).toContainText('The host gives no way to read revisions.');
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication]')).toContainText('Revision 2 could not be read.');
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
});

test('checks the draft before publishing, fixes its revision and sends the publish request', async ({ page }) => {
  const designer = await mount(page, table(2, 1), { saved: tests(3) });
  const publication = designer.getByRole('region', { name: 'Publication', exact: true });
  await expect(publication).toContainText('Check the draft before publishing it.');
  await control(designer, 'manage#check').focus();
  await page.keyboard.press('Enter');
  await expect(publication.locator('.publication-status')).toHaveText('Not ready to publish.');
  await expect(publication.locator('[data-reason]')).toHaveText(['Its revision is already published with other content.', 'A saved test failed.']);
  await expect(publication).toContainText('1 change from revision 2.');
  await expect(publication).toContainText('1 of 1 saved tests failed.');
  await expect(control(designer, 'manage#publish')).toHaveCount(0);

  // The next revision is set with an edit the host is told about.
  await control(designer, 'manage#useRevision').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('manage#check');
  const sent = (await page.evaluate(() => globalThis.changes)).at(-1);
  expect(sent.definition.revision).toBe(3);
  expect(Object.keys(sent.definition)).toEqual(Object.keys(table()));
  // A check of another draft is not shown.
  await expect(publication).toContainText('Check the draft before publishing it.');

  // The host updates the saved tests; the check runs with them.
  await designer.evaluate((element, saved) => (element.tests = saved), tests(1));
  await page.keyboard.press('Enter');
  await expect(publication.locator('.publication-status')).toHaveText('Ready to publish.');
  await expect(publication).toContainText('2 changes from revision 2.');
  await expect(publication).toContainText('All saved tests passed.');
  const digest = await computeContentDigest(table(3, 1));
  await expect(publication.locator('.facts code')).toHaveText(digest.contentDigest);

  // A value that could not be read leaves the draft as it was: nothing is checked or published
  // until it is corrected.
  await control(designer, '/rows/1/then/level#out').fill('abc');
  await page.keyboard.press('Enter');
  await expect(publication).toContainText('Correct the values that could not be read to check the draft.');
  await expect(control(designer, 'manage#check')).toBeDisabled();
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
  await control(designer, '/rows/1/then/level#out').fill('1');
  await page.keyboard.press('Enter');
  await expect(publication.locator('.publication-status')).toHaveText('Ready to publish.');

  // The host changes its tests in place and assigns them again: the check is dropped.
  await designer.evaluate((element) => {
    const saved = element.tests;
    saved.cases[0].expect.output.level = 9;
    element.tests = saved;
  });
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
  await expect(publication).toContainText('Check the draft before publishing it.');
  await designer.evaluate((element, saved) => (element.tests = saved), tests(1));
  await control(designer, 'manage#check').click();
  await expect(publication.locator('.publication-status')).toHaveText('Ready to publish.');

  await control(designer, 'manage#publish').click();
  const [request] = await page.evaluate(() => globalThis.published);
  expect(request.definition).toEqual(table(3, 1));
  expect(request.tests).toEqual(tests(1));
  expect(request.check).toMatchObject({ publishable: true, reasons: [], contentDigest: digest.contentDigest, tests: { passed: true } });
  expect(request.check.changes.map((change) => change.path)).toEqual(['/revision', '/rows/1/then']);
  // Publishing is the host's: the designer changes nothing.
  expect(await page.evaluate(() => globalThis.changes.length)).toBe(1);

  // An edit after the check needs a new check.
  await control(designer, '/rows/1/then/level#out').fill('4');
  await page.keyboard.press('Enter');
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
  await expect(publication).toContainText('Check the draft before publishing it.');
});

test('ends a check the host makes stale, and says when the changes could not be computed', async ({ page }) => {
  let designer = await mount(page, table(3, 1), { loader: 'manual', saved: tests(1) });
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication]')).toContainText('Checking…');
  // New saved tests while the check waits for revision 2: it is dropped, and a new one runs.
  await designer.evaluate((element, saved) => (element.tests = saved), tests(3));
  await expect(designer.locator('[part~=publication]')).toContainText('Check the draft before publishing it.');
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication]')).toContainText('Checking…');
  await page.evaluate(() => globalThis.release(2));
  await expect(designer.locator('[part~=publication] [data-reason]')).toHaveText(['A saved test failed.']);

  // The latest revision is over the host's new limit, the draft is not: no diff, not "0 changes".
  designer = await mount(page, table(3, 1));
  await designer.evaluate((element, definition) => {
    element.loadRevision = () => ({ definition: { ...definition, description: 'x'.repeat(3000) }, contentDigest: 'sha256:2' });
    element.options = { limits: { maxDefinitionBytes: 2000 } };
  }, table(2, 3));
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication] .publication-status')).toHaveText('Ready to publish.');
  await expect(designer.locator('[part~=publication]')).toContainText('The changes from revision 2 could not be computed.');
  // A time no date can hold is left out instead of stopping the view.
  await designer.evaluate((element) => (element.revisions = [{ revision: 2, contentDigest: 'sha256:2', publishedAt: 1e20 }]));
  await expect(designer.locator('[data-revision="2"] td').last()).toHaveText('');
});

test('checks a first revision, an unchanged draft and a draft with issues', async ({ page }) => {
  let designer = await mount(page, table(1), { listed: [] });
  await expect(designer.getByRole('region', { name: 'Revisions and publication' })).toContainText('No published revisions yet.');
  await expect(designer.locator('[part~=diff]')).toHaveCount(0);
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication]')).toContainText('The first revision.');
  await expect(designer.locator('[part~=publication]')).toContainText('Not run.');
  await expect(control(designer, 'manage#publish')).toHaveText('Publish revision 1');

  designer = await mount(page, table(2, 3));
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication] [data-reason]')).toHaveText(['It is the latest published revision, unchanged: there is nothing to publish.']);
  await expect(control(designer, 'manage#useRevision')).toHaveCount(0);

  const broken = table(3);
  broken.rows[0].then.level = 1.5;
  designer = await mount(page, broken);
  await expect(designer.locator('[part~=publication]')).toContainText('Fix the issues in the definition to check it.');
  await expect(control(designer, 'manage#check')).toBeDisabled();

  // A page without WebCrypto cannot compute the digest: the check says so.
  designer = await mount(page, table(3), { secure: false });
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication]')).toContainText('This page cannot compute digests, so the draft cannot be checked here.');
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
});

test('compares and checks read-only and in Japanese, without asking to publish', async ({ page }) => {
  const designer = await mount(page, table(2, 1), { attributes: 'readonly locale="ja"', saved: tests(1) });
  await expect(designer.getByRole('region', { name: 'revision と公開' })).toBeVisible();
  await expect(designer.locator('[part~=revisions] tbody tr').first()).toContainText('最新');
  await expect(control(designer, 'manage#to')).toHaveValue('draft');
  await expect(designer.locator('[part~=diff] .changes > li')).toContainText('行の出力: 変更');
  await control(designer, 'manage#check').click();
  await expect(designer.locator('[part~=publication] .publication-status')).toHaveText('公開できません。');
  await expect(control(designer, 'manage#useRevision')).toHaveCount(0);
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
  for (const part of ['manage', 'revisions', 'diff', 'publication']) await expect(designer.locator(`[part~="${part}"]`), part).toBeAttached();
  expect(await page.evaluate(() => [globalThis.changes, globalThis.published])).toEqual([[], []]);
});
