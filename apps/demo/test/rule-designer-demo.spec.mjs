/**
 * R1c-07: the demo's Rule Designer page (apps/demo/rules.html) end to end, in Chromium. The
 * page's host (apps/demo/rule-host.ts) keeps drafts, saved tests and published revisions and
 * copies them to localStorage, so a reload reads back what was saved. The checks:
 * - R-09: an edit is saved and read back after a reload, with nothing else changed;
 * - a definition this version cannot read opens read-only, and the host keeps it as it was;
 * - U-01: a table edited, tried, given a case and published with the keyboard alone, and
 *   the page's locale, theme and permission;
 * - R-04: the Simulator decides as Node does with the shipped @draflow/rules.
 * Each test has its own browser context, so it starts from the examples as first published.
 */
import { test, expect } from '@playwright/test';
import { evaluateRule } from '../../../packages/rules/dist/index.js';
import { evaluateDecisionTable } from '../../../packages/rules/dist/table/index.js';
import { canonicalJson, computeContentDigest, diffDefinitions } from '../../../packages/rules/dist/manage/index.js';

const designerOf = (page) => page.locator('draflow-rule-designer');
const control = (designer, key) => designer.locator(`[data-focus="${key}"]`);
const focused = (page) => page.evaluate(() => document.querySelector('draflow-rule-designer').shadowRoot.activeElement?.dataset.focus);
const hostStatus = (page) => page.locator('#host-status');
/** What the host stored for one definition; `undefined` until it first saved anything. */
const stored = (page, id) => page.evaluate((id) => JSON.parse(localStorage.getItem('draflow-demo-rules') ?? '{}')[id], id);
const shownDefinition = (page) => designerOf(page).evaluate((element) => element.definition);

async function open(page, query) {
  await page.goto('/rules.html?' + query);
  await expect(designerOf(page)).toBeVisible();
}

/** Enters a value with the keyboard: select what is there, type, commit with Enter. */
async function type(page, designer, key, text) {
  await control(designer, key).focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

async function press(page, designer, key) {
  await control(designer, key).focus();
  await page.keyboard.press('Enter');
}

/** The Simulator's result and the same definition and input evaluated in Node (R-04). */
async function sameAsNode(page, input) {
  const designer = designerOf(page);
  const view = await designer.locator('[part~=result]').evaluate((result) => {
    const output = result.querySelector('.result-output pre');
    return {
      status: result.querySelector('.result-status').dataset.status,
      output: output ? JSON.parse(output.textContent) : undefined,
      conditions: [...result.querySelectorAll('[data-path]')].map((item) => ({ path: item.dataset.path, result: item.dataset.outcome })),
    };
  });
  const definition = await shownDefinition(page);
  const resolved = { definition, contentDigest: 'draft', dependencies: [] };
  const options = { trace: 'conditionsWithValues' };
  const node = definition.schema === 'draflow.rule' ? evaluateRule(resolved, input, options) : evaluateDecisionTable(resolved, input, options);
  const traced = node.trace.rows ? node.trace.rows.flatMap((row) => row.conditions) : node.trace.conditions;
  expect(view).toEqual({
    status: node.status,
    output: node.status === 'matched' ? node.output : undefined,
    conditions: traced.map((item) => ({ path: item.path, result: item.result })),
  });
  return node;
}

test('saves each edit as the draft and reads it back after a reload, changing nothing else (R-09)', async ({ page }) => {
  await open(page, 'rule=escalation&locale=en');
  const designer = designerOf(page);
  await expect(hostStatus(page)).toHaveText('revision 2 を開きました。');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  const published = await shownDefinition(page);

  await type(page, designer, '/when/all/1/any/0#value', '150');
  await expect(hostStatus(page)).toHaveText('下書きを保存しました。');
  await press(page, designer, '/when#add');
  await expect.poll(() => focused(page)).toBe('/when/all/2#field');
  await page.keyboard.press('r');
  await type(page, designer, '/when/all/2#value', 'west');
  await expect.poll(async () => (await stored(page, 'escalation'))?.draft?.when.all[2]?.value).toBe('west');

  await page.reload();
  await expect(hostStatus(page)).toHaveText('保存した下書きを開きました。');
  const reloaded = await shownDefinition(page);
  const expected = structuredClone(published);
  expected.when.all[1].any[0].value = 150;
  expected.when.all.push({ field: 'region', op: 'eq', value: 'west' });
  // The same document, key order and metadata included; only the conditions differ.
  expect(JSON.stringify(reloaded)).toBe(JSON.stringify(expected));
  const diff = diffDefinitions(published, reloaded);
  expect(diff.ok && diff.changes.map(({ change, path, after }) => ({ change, path, after }))).toEqual([{ change: 'changed', path: '/when', after: expected.when }]);
  await expect(designer.locator('[part~=diff] .changes > li')).toHaveCount(1);

  // A definition opened and left alone is not saved, and reads back as published.
  await page.getByLabel('定義').selectOption('routing');
  await expect(hostStatus(page)).toHaveText('revision 4 を開きました。');
  const table = await shownDefinition(page);
  await page.reload();
  expect((await stored(page, 'routing')).draft).toBeUndefined();
  expect(canonicalJson(await shownDefinition(page))).toEqual(canonicalJson(table));

  // Back to the examples as first published.
  await page.getByLabel('定義').selectOption('escalation');
  await page.getByRole('button', { name: '初期状態に戻す' }).click();
  await expect(hostStatus(page)).toHaveText('初期状態に戻しました。');
  expect(JSON.stringify(await shownDefinition(page))).toBe(JSON.stringify(published));
  expect(await page.evaluate(() => localStorage.getItem('draflow-demo-rules'))).toBeNull();
});

test('opens a definition written for a later version read-only, and the host keeps it as it was', async ({ page }) => {
  await open(page, 'rule=legacy-score&locale=en');
  const designer = designerOf(page);
  await expect(hostStatus(page)).toHaveText('この版では読めない定義なので、読取専用で開きました。元の文書は変えません。');
  await expect(designer.getByRole('status')).toHaveText('Read only');
  expect(await designer.evaluate((element) => element.status)).toBe('readOnly');
  await expect(designer.locator('[part~=source]')).toContainText('"op": "near"');
  await expect(designer.locator('[part~=source]')).toContainText('"weights"');
  await expect(designer.locator('[part~=conditions] :is(input, select, textarea, button)')).toHaveCount(0);
  const before = await shownDefinition(page);
  expect(before).toMatchObject({ schemaVersion: 2, when: { op: 'near', tolerance: 50 }, weights: { amount: 0.7 } });

  // Pressing every control the designer still offers (the revision views) changes nothing,
  // and the host writes nothing.
  for (const button of await designer.getByRole('button').all()) {
    await button.focus();
    await page.keyboard.press('Enter');
  }
  expect(await stored(page, 'legacy-score')).toBeUndefined();
  await page.reload();
  await expect(designer.getByRole('status')).toHaveText('Read only');
  expect(JSON.stringify(await shownDefinition(page))).toBe(JSON.stringify(before));
});

test('edits, tries, saves a case for and publishes a table with the keyboard alone (U-01, R-04)', async ({ page }) => {
  await open(page, 'rule=routing&locale=en');
  const designer = designerOf(page);
  await expect(designer.getByRole('status')).toHaveText('No issues');

  // A new row for low priority, sent to the backlog.
  await designer.getByRole('button', { name: 'Add row' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/rows/2/when#field');
  await type(page, designer, '/rows/2/when#value', 'low');
  await type(page, designer, '/rows/2/then/queue#out', 'backlog');
  await expect.poll(() => focused(page)).toBe('/rows/2/then/queue#out');
  await expect(hostStatus(page)).toHaveText('下書きを保存しました。');

  // The Simulator tries the draft as Node evaluates it.
  await type(page, designer, 'sample/priority#simValue', 'low');
  let result = await sameAsNode(page, { priority: 'low', amount: 0 });
  expect(result).toMatchObject({ status: 'matched', output: { queue: 'backlog', level: 0 } });
  await expect(designer.getByRole('region', { name: 'Row 3' })).toContainText('Matched by the sample');
  await type(page, designer, 'sample/amount#simValue', '5000');
  result = await sameAsNode(page, { priority: 'low', amount: 5000 });
  expect(result.output).toEqual({ queue: 'finance', level: 1 });
  await type(page, designer, 'sample/priority#simValue', 'none');
  await type(page, designer, 'sample/amount#simValue', '10');
  result = await sameAsNode(page, { priority: 'none', amount: 10 });
  expect(result.output).toEqual({ queue: 'general', level: 0 });

  // The sample becomes the definition's first saved test, kept by the host.
  await type(page, designer, 'caseTitle', 'Nothing special');
  await press(page, designer, 'tests#saveCase');
  await expect(hostStatus(page)).toHaveText('保存テストを保存しました（1 件）。');
  const tests = (await stored(page, 'routing')).tests;
  expect(tests.cases).toEqual([{ id: 'case-1', title: 'Nothing special', input: { priority: 'none', amount: 10 }, expect: { status: 'matched', output: { queue: 'general', level: 0 }, hit: { kind: 'default' } } }]);

  // Checked, given the next revision, checked again and published: the host checks once more.
  const publication = designer.getByRole('region', { name: 'Publication', exact: true });
  await press(page, designer, 'manage#check');
  await expect(publication.locator('[data-reason]')).toHaveText(['Its revision is already published with other content.']);
  await press(page, designer, 'manage#useRevision');
  await expect.poll(() => focused(page)).toBe('manage#check');
  await page.keyboard.press('Enter');
  await expect(publication.locator('.publication-status')).toHaveText('Ready to publish.');
  await expect(publication).toContainText('All saved tests passed.');
  await press(page, designer, 'manage#publish');
  await expect(hostStatus(page)).toHaveText('revision 5 を公開しました。');
  const manage = designer.getByRole('region', { name: 'Revisions and publication' });
  await expect(manage.locator('[part~=revisions] tbody tr').first()).toContainText('5Latest');
  await expect(manage.locator('[data-revision="5"]')).toContainText('demo');

  // After a reload the new revision is the one opened; its digest is the published rule's.
  await page.reload();
  await expect(hostStatus(page)).toHaveText('revision 5 を開きました。');
  const definition = await shownDefinition(page);
  expect(definition.revision).toBe(5);
  expect(definition.rows.map((row) => row.id)).toEqual(['high', 'big', 'row-3']);
  const host = await stored(page, 'routing');
  expect(host.draft).toBeUndefined();
  expect(host.published.map((entry) => entry.revision)).toEqual([4, 5]);
  expect(host.published[1].contentDigest).toBe((await computeContentDigest(definition)).contentDigest);
  await expect(designer.locator('[data-revision="5"] code')).toHaveAttribute('title', host.published[1].contentDigest);
});

test('publishes overlapping requests one at a time, and keeps a draft edited meanwhile', async ({ page }) => {
  await open(page, 'rule=routing&locale=en');
  const designer = designerOf(page);
  await expect(hostStatus(page)).toHaveText('revision 4 を開きました。');
  // Two requests for revision 5, sent before the first check ends, and an edit in between:
  // the host publishes revision 5 once and keeps the newer draft.
  await designer.evaluate((element) => {
    const next = { ...element.definition, revision: 5 };
    const send = (type, detail) => element.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
    send('draflow-rule-change', { definition: next, kind: 'decisionTable', status: 'valid', issues: [] });
    send('draflow-rule-publish', { definition: next, tests: undefined, check: {} });
    send('draflow-rule-publish', { definition: next, tests: undefined, check: {} });
    send('draflow-rule-change', { definition: { ...next, title: 'Routing (edited)' }, kind: 'decisionTable', status: 'valid', issues: [] });
  });
  await expect(hostStatus(page)).toHaveText('公開できませんでした（already_published）。');
  const host = await stored(page, 'routing');
  expect(host.published.map((entry) => entry.revision)).toEqual([4, 5]);
  expect(host.draft.title).toBe('Routing (edited)');
  await page.reload();
  await expect(hostStatus(page)).toHaveText('保存した下書きを開きました。');
  expect((await shownDefinition(page)).title).toBe('Routing (edited)');

  // Another definition opened while the host checks keeps its own revisions on screen.
  await designer.evaluate((element) => {
    const next = { ...element.definition, revision: 6 };
    element.dispatchEvent(new CustomEvent('draflow-rule-publish', { detail: { definition: next, tests: undefined, check: {} }, bubbles: true, composed: true }));
    const picker = document.querySelector('#definition');
    picker.value = 'escalation';
    picker.dispatchEvent(new Event('change'));
  });
  await expect(hostStatus(page)).toHaveText('routing の revision 6 を公開しました。');
  expect((await shownDefinition(page)).id).toBe('escalation');
  await expect(designer.locator('[part~=revisions] tbody tr')).toHaveCount(2);
  await expect(designer.locator('[part~=revisions] tbody tr').first()).toContainText('2Latest');
  expect((await stored(page, 'routing')).published.map((entry) => entry.revision)).toEqual([4, 5, 6]);
});

test('tries a rule as Node evaluates it, values of every kind and missing ones included (R-04)', async ({ page }) => {
  await open(page, 'rule=escalation&locale=en');
  const designer = designerOf(page);
  const simulator = designer.getByRole('region', { name: 'Simulator' });
  await expect.poll(() => designer.locator('[part~=result] .result-status').getAttribute('data-status')).toBeTruthy();
  await sameAsNode(page, { priority: '', amount: 0 });
  await type(page, designer, 'sample/priority#simValue', 'high');
  await type(page, designer, 'sample/amount#simValue', '50');
  expect((await sameAsNode(page, { priority: 'high', amount: 50 })).status).toBe('invalid');
  await simulator.getByLabel('How Urgent is given').selectOption('value');
  await control(designer, 'sample/urgent#simValue').selectOption('true');
  expect((await sameAsNode(page, { priority: 'high', amount: 50, urgent: true })).status).toBe('matched');
  await simulator.getByLabel('How Urgent is given').selectOption('null');
  expect((await sameAsNode(page, { priority: 'high', amount: 50, urgent: null })).status).toBe('invalid');
  await type(page, designer, 'sample/amount#simValue', '100');
  expect((await sameAsNode(page, { priority: 'high', amount: 100, urgent: null })).status).toBe('matched');
  await type(page, designer, 'sample/priority#simValue', 'low');
  expect((await sameAsNode(page, { priority: 'low', amount: 100, urgent: null })).status).toBe('notMatched');
  // The saved tests the host passed run against the draft.
  const saved = designer.getByRole('region', { name: 'Saved tests' });
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('.tests-summary')).toHaveText('All saved tests passed.');
});

test("follows the page's locale, theme and permission, and keeps them in the URL", async ({ page }) => {
  await open(page, 'rule=escalation');
  const designer = designerOf(page);
  const part = designer.locator('[part~=designer]');
  await expect(designer.getByRole('status')).toHaveText('誤りはありません');
  await expect(designer.getByRole('group', { name: '条件 1', exact: true }).getByLabel('項目').locator('option:checked')).toHaveText('優先度');

  await page.getByLabel('言語').selectOption('en');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  await expect(designer.getByRole('group', { name: 'Condition 1', exact: true }).getByLabel('Field').locator('option:checked')).toHaveText('Priority');

  await page.getByLabel('テーマ').selectOption('light');
  await expect(part).toHaveAttribute('data-theme', 'light');
  const light = await part.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.getByLabel('テーマ').selectOption('dark');
  await expect(part).toHaveAttribute('data-theme', 'dark');
  expect(await part.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(light);

  // Without the permission nothing is edited, saved or published, but samples can be tried.
  await page.getByLabel('編集の権限がない（閲覧のみ）').check();
  await expect(designer.getByRole('button', { name: 'Add condition' })).toHaveCount(0);
  await expect(control(designer, 'manage#publish')).toHaveCount(0);
  await expect(control(designer, 'tests#saveCase')).toHaveCount(0);
  await type(page, designer, 'sample/priority#simValue', 'high');
  await sameAsNode(page, { priority: 'high', amount: 0 });
  expect(await stored(page, 'escalation')).toBeUndefined();
  expect(new URL(page.url()).searchParams.toString()).toBe('rule=escalation&locale=en&theme=dark&readonly=');

  await page.reload();
  await expect(part).toHaveAttribute('data-theme', 'dark');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  await expect(page.getByLabel('編集の権限がない（閲覧のみ）')).toBeChecked();
  await expect(designer.getByRole('button', { name: 'Add condition' })).toHaveCount(0);
});
