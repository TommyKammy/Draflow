/**
 * R1c-06: the editor's link to the Rule Evaluate node, in Chromium (ADR 0006 §6). On Error
 * offers only the modes the node type declares, and the host's list of published rules
 * fills the rule ID, revision and content digest at once. The shipped Rule Evaluate node
 * (packages/rule-node/dist, run `pnpm build` first) is bundled for the browser and
 * registered on the demo's editor; the editor itself knows nothing of rules.
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);
let bundle = '';

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('packages/rule-node/dist/index.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'DraflowRuleNode',
    platform: 'browser',
    target: 'es2022',
  });
  bundle = result.outputFiles[0].text;
});

const digest = (n) => 'sha256:' + String(n).repeat(64);
// The settings open only while the parameters are valid, so those tests pin a rule first.
const pinned = { ruleId: 'routing', revision: 2, contentDigest: digest(2) };

/** The demo's editor with the Rule Evaluate node registered and a node of it in the workflow. */
async function mount(page, settings, parameters = {}) {
  await page.goto('/');
  await expect(page.locator('[data-node-id=manual]')).toBeVisible();
  await page.addScriptTag({ content: bundle });
  await page.locator('draflow-editor').evaluate((e, [settings, parameters]) => {
    e.setAttribute('locale', 'en');
    e.nodeTypes = [...e.nodeTypes, globalThis.DraflowRuleNode.createRuleEvaluateNode({ resolve: () => undefined })];
    const w = e.workflow;
    w.nodes.push({ id: 'rule', name: 'Rule', type: 'draflow.ruleEvaluate', typeVersion: 1, position: { x: 480, y: 0 }, parameters,
      ...(settings && { settings }) });
    e.workflow = w;
  }, [settings, parameters]);
  await expect(page.locator('[data-node-id=rule]')).toBeVisible();
}

/** A host list answered when the test releases it, recording what the editor asked for. */
async function listRules(page, entries) {
  await page.locator('draflow-editor').evaluate((e, entries) => {
    globalThis.requests = [];
    globalThis.waiting = [];
    globalThis.release = (value = entries) => globalThis.waiting.shift()(value);
    e.loadParameterSets = (request) => {
      globalThis.requests.push(request);
      return new Promise((resolve) => globalThis.waiting.push(resolve));
    };
  }, entries);
}

const parameters = (page) => page.locator('draflow-editor').evaluate((e) => e.workflow.nodes.find((n) => n.id === 'rule').parameters);

test('a published rule chosen from the host list fills the three pinning parameters at once', async ({ page }) => {
  await mount(page);
  await listRules(page, [
    { label: 'Routing — revision 2', description: 'Published by kim', values: { ruleId: 'routing', revision: 2, contentDigest: digest(2) } },
    { label: 'Routing — revision 3', values: { ruleId: 'routing', revision: 3, contentDigest: digest(3) } },
    { label: 'Not a revision', values: { ruleId: 'routing', revision: 0, contentDigest: digest(0) } },
    { label: 'An expression', values: { ruleId: '={{ $json.rule }}', revision: 1, contentDigest: digest(1) } },
  ]);
  await page.locator('[data-node-id=rule]').dblclick();
  const dialog = page.getByRole('dialog');
  const chooser = dialog.getByLabel('Published rule');
  await expect(chooser).toBeDisabled();
  await expect(chooser).toHaveText('Loading…');
  expect(await page.evaluate(() => globalThis.requests)).toEqual([{ nodeType: 'draflow.ruleEvaluate', typeVersion: 1, set: 'rule' }]);
  // Typing while the list loads: the answer redraws only the chooser, so focus and text stay.
  await dialog.getByLabel('Rule ID').fill('draft');
  await page.evaluate(() => globalThis.release());
  await expect(chooser).toBeEnabled();
  await expect(dialog.getByLabel('Rule ID')).toBeFocused();
  await expect(dialog.getByLabel('Rule ID')).toHaveValue('draft');
  await expect(chooser.locator('option')).toHaveText(['Other values', 'Routing — revision 2', 'Routing — revision 3']);
  await expect(dialog.getByText('2 entries could not be used.')).toBeVisible();

  await chooser.selectOption({ label: 'Routing — revision 2' });
  await expect(dialog.getByLabel('Rule ID')).toHaveValue('routing');
  await expect(dialog.getByLabel('Published revision')).toHaveValue('2');
  await expect(dialog.getByLabel('Content digest')).toHaveValue(digest(2));
  await expect(dialog.getByLabel('Published rule').locator('option:checked')).toHaveText('Routing — revision 2');
  expect(await parameters(page)).toEqual({ ruleId: 'routing', revision: 2, contentDigest: digest(2) });
  await dialog.getByLabel('Published rule').selectOption({ label: 'Routing — revision 3' });
  expect(await parameters(page)).toEqual({ ruleId: 'routing', revision: 3, contentDigest: digest(3) });
  // A value typed by hand is no longer the chosen entry; the field keeps its focus.
  await dialog.getByLabel('Published revision').fill('4');
  await expect(dialog.getByLabel('Published rule').locator('option:checked')).toHaveText('Other values');
  await expect(dialog.getByLabel('Published revision')).toBeFocused();
  await dialog.getByLabel('Published revision').fill('3');
  await expect(dialog.getByLabel('Published rule').locator('option:checked')).toHaveText('Routing — revision 3');
  await dialog.getByRole('button', { name: 'Close' }).click();
  // One choice is one step to undo: stepping back through the typed revisions (which the
  // history may merge), the step past the choice of revision 3 restores all three of revision 2.
  const steps = await page.locator('draflow-editor').evaluate((e) => {
    const pin = () => e.workflow.nodes.find((n) => n.id === 'rule').parameters;
    const seen = [pin()];
    while (seen.length < 6 && seen.at(-1).revision !== 2) { e.undo(); seen.push(pin()); }
    return seen;
  });
  expect(steps.slice(-2)).toEqual([
    { ruleId: 'routing', revision: 3, contentDigest: digest(3) },
    { ruleId: 'routing', revision: 2, contentDigest: digest(2) },
  ]);

  // The list is read again for each opening, and an answer for an older list is dropped.
  await page.locator('[data-node-id=rule]').dblclick();
  await page.locator('draflow-editor').evaluate((e, contentDigest) => {
    e.loadParameterSets = () => [{ label: 'Approval — revision 7', values: { ruleId: 'approval', revision: 7, contentDigest } }];
  }, digest(7));
  await page.evaluate((contentDigest) => globalThis.release([{ label: 'Stale', values: { ruleId: 'stale', revision: 1, contentDigest } }]), digest(1));
  await expect(dialog.getByLabel('Published rule').locator('option')).toHaveText(['Other values', 'Approval — revision 7']);
  await page.locator('draflow-editor').evaluate((e) => { e.loadParameterSets = () => Promise.reject(new Error('offline')); });
  await expect(dialog.getByLabel('Published rule')).toHaveText('Could not load the list.');
  await expect(dialog.getByText('Enter the values below instead.')).toBeVisible();
  // Without a list, the fields are typed in as before.
  await page.locator('draflow-editor').evaluate((e) => { e.loadParameterSets = undefined; });
  await expect(dialog.getByLabel('Published rule')).toHaveCount(0);
  await dialog.getByLabel('Rule ID').fill('typed');
  expect((await parameters(page)).ruleId).toBe('typed');
});

test('On Error offers only the modes the node type declares', async ({ page }) => {
  await mount(page, undefined, pinned);
  await page.locator('[data-node-id=rule]').dblclick();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Settings', exact: true }).click();
  const onError = dialog.getByLabel('On Error');
  await expect(onError.locator('option')).toHaveText(['Stop', 'Error Output']);
  await onError.selectOption('errorOutput');
  expect(await page.locator('draflow-editor').evaluate((e) => e.workflow.nodes.find((n) => n.id === 'rule').settings)).toEqual({ onError: 'errorOutput' });
  await dialog.getByRole('button', { name: 'Close' }).click();
  // Other node types keep all three.
  await page.locator('[data-node-id=set]').dblclick();
  await dialog.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(dialog.getByLabel('On Error').locator('option')).toHaveText(['Stop', 'Continue', 'Error Output']);
});

test('a held mode the node type does not support is shown, unselectable, and kept until changed', async ({ page }) => {
  await mount(page, { onError: 'continue' }, pinned);
  await page.locator('draflow-editor').evaluate((e) => e.setAttribute('locale', 'ja'));
  await page.locator('[data-node-id=rule]').dblclick();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '設定', exact: true }).click();
  const onError = dialog.getByLabel('エラー時の動作');
  await expect(onError.locator('option')).toHaveText(['停止', '続行 — このノードでは使えません', 'エラー出力']);
  await expect(onError.locator('option:checked')).toHaveText('続行 — このノードでは使えません');
  await expect(onError.locator('option', { hasText: '続行' })).toBeDisabled();
  await dialog.getByLabel('無効').check();
  expect(await page.locator('draflow-editor').evaluate((e) => e.workflow.nodes.find((n) => n.id === 'rule').settings)).toEqual({ onError: 'continue' });
  await onError.selectOption('stop');
  expect(await page.locator('draflow-editor').evaluate((e) => e.workflow.nodes.find((n) => n.id === 'rule').settings)).toEqual({ onError: 'stop' });
  // Once replaced, the unsupported mode is no longer offered.
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await page.locator('[data-node-id=rule]').dblclick();
  await dialog.getByRole('button', { name: '設定', exact: true }).click();
  await expect(onError.locator('option')).toHaveText(['停止', 'エラー出力']);
});

test('read-only: the chooser shows the held entry and cannot change it', async ({ page }) => {
  await mount(page);
  await page.locator('draflow-editor').evaluate((e) => {
    const w = e.workflow;
    w.nodes.find((n) => n.id === 'rule').parameters = { ruleId: 'routing', revision: 2, contentDigest: 'sha256:' + '2'.repeat(64) };
    e.workflow = w;
    e.loadParameterSets = () => [{ label: 'Routing — revision 2', values: { ruleId: 'routing', revision: 2, contentDigest: 'sha256:' + '2'.repeat(64) } }];
    e.setAttribute('readonly', '');
    e.setAttribute('locale', 'ja');
  });
  await page.locator('[data-node-id=rule]').dblclick();
  const chooser = page.getByRole('dialog').getByLabel('公開済みのルール');
  await expect(chooser.locator('option:checked')).toHaveText('Routing — revision 2');
  await expect(chooser).toBeDisabled();
});
