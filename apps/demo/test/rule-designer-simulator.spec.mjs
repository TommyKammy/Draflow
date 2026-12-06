/**
 * R1c-04: the Simulator of <draflow-rule-designer>, in Chromium. As in rule-designer.spec.mjs,
 * the shipped build (packages/rule-designer/dist, run `pnpm build` first) is bundled for the
 * browser and mounted on a blank page. What the Simulator shows is checked against the same
 * definition evaluated in Node with the shipped @draflow/rules (R-04), and a saved case is
 * checked to carry no trace (R-12).
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { evaluateRule } from '../../../packages/rules/dist/index.js';
import { evaluateDecisionTable } from '../../../packages/rules/dist/table/index.js';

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

const outputSchema = {
  id: 'route',
  revision: 1,
  type: 'object',
  fields: {
    queue: { type: 'string', required: true, nullable: false },
    level: { type: 'number', integer: true, required: true, nullable: false },
    note: { type: 'string', required: false, nullable: true },
  },
};

const inputSchema = {
  id: 'ticket',
  revision: 2,
  fields: {
    priority: { type: 'string', required: true, nullable: false },
    amount: { type: 'number', required: true, nullable: false, integer: true },
    vip: { type: 'boolean', required: false, nullable: true },
  },
};

function table() {
  return {
    schema: 'draflow.decisionTable',
    schemaVersion: 1,
    id: 'routing',
    revision: 4,
    semanticsVersion: 'strict/1',
    hitPolicy: 'first',
    inputSchema,
    outputSchema,
    rows: [
      { id: 'high', when: { field: 'priority', op: 'eq', value: 'high' }, then: { queue: 'urgent', level: 2 } },
      { id: 'big', when: { all: [{ field: 'amount', op: 'gte', value: 1000 }, { any: [{ field: 'priority', op: 'neq', value: 'low' }, { field: 'vip', op: 'eq', value: true }] }] }, then: { queue: 'finance', level: 1, note: null } },
    ],
    default: { then: { queue: 'general', level: 0 } },
  };
}

function rule() {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'escalation',
    revision: 1,
    semanticsVersion: 'strict/1',
    inputSchema,
    outputSchema,
    when: { any: [{ field: 'priority', op: 'eq', value: 'high' }, { field: 'vip', op: 'eq', value: true }] },
    then: { queue: 'urgent', level: 2 },
  };
}

const tests = () => ({
  schema: 'draflow.ruleTests',
  schemaVersion: 1,
  target: { id: 'routing' },
  metadata: { owner: 'qa' },
  cases: [
    { id: 'case-2', title: 'High goes urgent', input: { priority: 'high', amount: 5 }, expect: { status: 'matched', hit: { kind: 'row', id: 'high' } } },
    { id: 'low', input: { priority: 'low', amount: 5 }, expect: { status: 'notMatched' } },
    { id: 'odd', input: { priority: 'low', amount: 5, extra: 1 }, expect: { status: 'invalid' } },
  ],
});

async function mount(page, definition, { attributes = '', tests: saved } = {}) {
  await page.setContent(`<!doctype html><title>rule designer</title><draflow-rule-designer ${attributes}></draflow-rule-designer>`);
  await page.addScriptTag({ content: bundle });
  await page.evaluate(({ definition, saved }) => {
    const designer = document.querySelector('draflow-rule-designer');
    designer.fieldLabels = { priority: { label: 'Priority' }, amount: { label: 'Amount' }, vip: { label: 'VIP' } };
    if (saved !== undefined) designer.tests = saved;
    designer.definition = definition;
    globalThis.changes = [];
    globalThis.saved = [];
    designer.addEventListener('draflow-rule-change', (event) => globalThis.changes.push(JSON.parse(JSON.stringify(event.detail))));
    designer.addEventListener('draflow-rule-tests-change', (event) => globalThis.saved.push(JSON.parse(JSON.stringify(event.detail))));
  }, { definition, saved });
  return page.locator('draflow-rule-designer');
}

const control = (designer, key) => designer.locator(`[data-focus="${key}"]`);
const focused = (page) => page.evaluate(() => document.querySelector('draflow-rule-designer').shadowRoot.activeElement?.dataset.focus);

/** What the Simulator shows, in the shape of a result of @draflow/rules. */
function shown(designer) {
  return designer.locator('[part~=result]').evaluate((result) => {
    const outcomes = (list) => [...list].map((item) => ({ path: item.dataset.path, result: item.dataset.outcome }));
    const output = result.querySelector('.result-output pre');
    return {
      status: result.querySelector('.result-status').dataset.status,
      output: output ? JSON.parse(output.textContent) : undefined,
      hit: result.querySelector('.hit')?.textContent,
      rows: [...result.querySelectorAll('.trace > li:not([data-path])')].map((row) => ({ result: row.dataset.outcome, conditions: outcomes(row.querySelectorAll('[data-path]')) })),
      conditions: outcomes(result.querySelectorAll('.trace > li[data-path]')),
      read: [...result.querySelectorAll('[data-path]')].map((item) => item.textContent),
    };
  });
}

/** The same definition and input evaluated in Node, as the Simulator shows it. */
function expected(definition, input) {
  const resolved = { definition, contentDigest: 'draft', dependencies: [] };
  const options = { trace: 'conditionsWithValues' };
  const result = definition.schema === 'draflow.rule' ? evaluateRule(resolved, input, options) : evaluateDecisionTable(resolved, input, options);
  const entries = (list) => list.map((item) => ({ path: item.path, result: item.result }));
  return {
    status: result.status,
    output: result.status === 'matched' ? result.output : undefined,
    rows: result.trace?.rows?.map((row) => ({ result: row.result, conditions: entries(row.conditions) })) ?? [],
    conditions: result.trace?.rows ? [] : entries(result.trace?.conditions ?? []),
    result,
  };
}

async function sameAsNode(designer, definition, input) {
  const view = await shown(designer);
  const node = expected(definition, input);
  expect({ status: view.status, output: view.output, rows: view.rows, conditions: view.conditions }).toEqual({ status: node.status, output: node.output, rows: node.rows, conditions: node.conditions });
  return { view, node: node.result };
}

test('tries a table with a sample made from the input schema, as Node evaluates it', async ({ page }) => {
  const definition = table();
  const designer = await mount(page, definition);
  const simulator = designer.getByRole('region', { name: 'Simulator' });
  // Required fields start with a value of their type; optional ones are left out.
  await expect(control(designer, 'sample/priority#simValue')).toHaveValue('');
  await expect(control(designer, 'sample/amount#simValue')).toHaveValue('0');
  await expect(simulator.getByLabel('How VIP is given')).toHaveValue('missing');
  let { view } = await sameAsNode(designer, definition, { priority: '', amount: 0 });
  expect(view.status).toBe('matched');
  expect(view.hit).toBe('Hit: Default output');

  // The value is taken on Enter, and the row it hits is marked.
  await control(designer, 'sample/amount#simValue').fill('5000');
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('sample/amount#simValue');
  ({ view } = await sameAsNode(designer, definition, { priority: '', amount: 5000 }));
  expect(view.hit).toBe('Hit: Row 2 (big)');
  expect(view.read).toContain('True Amount is at least (read 5000)');
  await expect(designer.locator('[data-hit]')).toHaveCount(1);
  await expect(designer.getByRole('region', { name: 'Row 2' })).toContainText('Matched by the sample');

  await control(designer, 'sample/priority#simValue').fill('high');
  await page.keyboard.press('Enter');
  ({ view } = await sameAsNode(designer, definition, { priority: 'high', amount: 5000 }));
  expect(view.hit).toBe('Hit: Row 1 (high)');
  await expect(designer.getByRole('region', { name: 'Row 1' })).toContainText('Matched by the sample');

  // null and a boolean value; a field left out.
  await simulator.getByLabel('How VIP is given').selectOption('value');
  await expect(control(designer, 'sample/vip#simValue')).toHaveValue('false');
  await control(designer, 'sample/vip#simValue').selectOption('true');
  await control(designer, 'sample/priority#simValue').fill('low');
  await page.keyboard.press('Enter');
  ({ view } = await sameAsNode(designer, definition, { priority: 'low', amount: 5000, vip: true }));
  expect(view.hit).toBe('Hit: Row 2 (big)');
  // A value a condition cannot compare, and an input the schema refuses: issues name the field.
  await simulator.getByLabel('How VIP is given').selectOption('null');
  ({ view } = await sameAsNode(designer, definition, { priority: 'low', amount: 5000, vip: null }));
  expect(view.status).toBe('invalid');
  await expect(designer.locator('[part~=result] [part~=issue]')).toHaveText(['VIP: A condition compares this value, but it is null. “is null” and “is not null” check for it.']);
  await simulator.getByLabel('How Amount is given').selectOption('missing');
  await expect(control(designer, 'sample/amount#simValue')).toHaveCount(0);
  ({ view } = await sameAsNode(designer, definition, { priority: 'low', vip: null }));
  await expect(designer.locator('[part~=result] [part~=issue]')).toHaveText(['Amount: A required value is missing.']);
  await simulator.getByLabel('How Amount is given').selectOption('value');
  await expect(control(designer, 'sample/amount#simValue')).toHaveValue('0');

  // Text that is not a value of the field's type stays, with a message, and is not tried.
  await control(designer, 'sample/amount#simValue').fill('lots');
  await page.keyboard.press('Enter');
  await expect(designer.locator('[data-pointer="sample/amount"] [data-slot=error]')).not.toBeEmpty();
  await expect(control(designer, 'sample/amount#simValue')).toHaveValue('lots');
  // Saving would cover the previous value, not the text on screen, so it waits for a fix.
  await expect(control(designer, 'tests#saveCase')).toBeDisabled();
  await expect(designer.locator('[data-slot=sampleError]')).toHaveText('Correct the sample input to save it as a case.');
  await control(designer, 'sample/amount#simValue').fill('7');
  await page.keyboard.press('Enter');
  await expect(control(designer, 'tests#saveCase')).toBeEnabled();
  await expect(designer.locator('[data-slot=sampleError]')).toHaveCount(0);
  // Trying samples never changes the definition.
  expect(await page.evaluate(() => globalThis.changes)).toEqual([]);
});

test("tries a rule, with the value each condition read, and follows the draft's edits", async ({ page }) => {
  const definition = rule();
  const designer = await mount(page, definition);
  // Strict semantics: a condition on a value that is not given cannot be decided.
  let { view } = await sameAsNode(designer, definition, { priority: '', amount: 0 });
  expect(view.status).toBe('invalid');
  await expect(designer.locator('[part~=result] [part~=issue]')).toHaveText(['VIP: A condition compares this value, but it is not given. “is present” and “is missing” check for it.']);
  await control(designer, 'sample/priority#simValue').fill('high');
  await page.keyboard.press('Enter');
  ({ view } = await sameAsNode(designer, definition, { priority: 'high', amount: 0 }));
  expect(view.output).toEqual({ queue: 'urgent', level: 2 });
  expect(view.read).toEqual(['True Any of these is true', 'True Priority equals (read "high")', 'Not evaluated VIP equals']);
  await designer.getByRole('region', { name: 'Simulator' }).getByLabel('How VIP is given').selectOption('value');
  await control(designer, 'sample/priority#simValue').fill('low');
  await page.keyboard.press('Enter');
  ({ view } = await sameAsNode(designer, definition, { priority: 'low', amount: 0, vip: false }));
  expect(view.status).toBe('notMatched');
  expect(view.read).toEqual(['False Any of these is true', 'False Priority equals (read "low")', 'False VIP equals (read false)']);

  // An edit to the definition is tried at once with the same sample.
  await control(designer, '/when/any/0#value').fill('top');
  await page.keyboard.press('Enter');
  const edited = { ...definition, when: { any: [{ field: 'priority', op: 'eq', value: 'top' }, definition.when.any[1]] } };
  await control(designer, 'sample/priority#simValue').fill('top');
  await page.keyboard.press('Enter');
  ({ view } = await sameAsNode(designer, edited, { priority: 'top', amount: 0, vip: false }));
  expect(view.status).toBe('matched');

  // A definition with issues is not tried, and its tests cannot be run or saved.
  await control(designer, '/then/level#out').fill('1.5');
  await page.keyboard.press('Enter');
  await expect(designer.locator('[part~=result]')).toHaveText('Fix the issues in the definition to try it.');
  await expect(control(designer, 'tests#saveCase')).toBeDisabled();
});

test('runs saved tests, tries a case again and saves the sample as a case without its trace', async ({ page }) => {
  const definition = table();
  const designer = await mount(page, definition, { tests: tests() });
  const saved = designer.getByRole('region', { name: 'Saved tests' });
  await expect(saved.locator('[data-case]')).toHaveCount(3);
  await expect(saved.getByRole('button', { name: 'Use the input of odd' })).toBeDisabled();
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('[data-case="case-2"]')).toHaveAttribute('data-passed', 'true');
  await expect(saved.locator('[data-case="low"]')).toContainText('Failed: status');
  await expect(saved.locator('[data-case="odd"]')).toHaveAttribute('data-passed', 'true');
  await expect(saved.locator('.tests-summary')).toHaveText('1 of 3 saved tests failed.');

  // A case's input goes back into the sample.
  await saved.getByRole('button', { name: 'Use the input of High goes urgent' }).click();
  await expect.poll(() => focused(page)).toBe('sample/priority#simState');
  await expect(control(designer, 'sample/priority#simValue')).toHaveValue('high');
  await expect(control(designer, 'sample/amount#simValue')).toHaveValue('5');
  await expect(designer.getByRole('region', { name: 'Simulator' }).getByLabel('How VIP is given')).toHaveValue('missing');
  const { node } = await sameAsNode(designer, definition, { priority: 'high', amount: 5 });

  // Saving sends the whole test document; the new case holds the input and what to expect.
  await control(designer, 'caseTitle').fill('  Urgent again ');
  await saved.getByRole('button', { name: 'Save the sample as a test case' }).click();
  const events = await page.evaluate(() => globalThis.saved);
  expect(events).toHaveLength(1);
  const document = events[0].tests;
  expect(Object.keys(document)).toEqual(Object.keys(tests()));
  expect(document.metadata).toEqual({ owner: 'qa' });
  expect(document.cases.slice(0, 3)).toEqual(tests().cases);
  expect(document.cases[3]).toEqual({ id: 'case-4', title: 'Urgent again', input: { priority: 'high', amount: 5 }, expect: { status: 'matched', output: node.output, hit: { kind: 'row', id: 'high' } } });
  // The trace is screen-only (R-12).
  expect(JSON.stringify(document)).not.toMatch(/trace|conditions|read/);
  await expect(control(designer, 'caseTitle')).toHaveValue('');
  await expect(saved.locator('[data-case]')).toHaveCount(4);
  await expect(saved.locator('[data-passed]')).toHaveCount(0);
  expect(await page.evaluate(() => globalThis.changes)).toEqual([]);

  // An invalid sample is saved with the code of its first issue.
  await designer.getByRole('region', { name: 'Simulator' }).getByLabel('How Amount is given').selectOption('null');
  await saved.getByRole('button', { name: 'Save the sample as a test case' }).click();
  const second = (await page.evaluate(() => globalThis.saved))[1].tests.cases[4];
  expect(second).toMatchObject({ id: 'case-5', input: { priority: 'high', amount: null }, expect: { status: 'invalid' } });
  expect(second.expect.issueCode).toEqual(expect.any(String));
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('[data-case="case-4"]')).toHaveAttribute('data-passed', 'true');
  await expect(saved.locator('[data-case="case-5"]')).toHaveAttribute('data-passed', 'true');
});

test('starts a test document when the host has none, and leaves one it cannot read alone', async ({ page }) => {
  const designer = await mount(page, rule());
  const saved = designer.getByRole('region', { name: 'Saved tests' });
  await expect(saved).toContainText('No saved tests yet.');
  await expect(saved.getByRole('button', { name: 'Run saved tests' })).toBeDisabled();
  await saved.getByRole('button', { name: 'Save the sample as a test case' }).click();
  const [{ tests: document }] = await page.evaluate(() => globalThis.saved);
  expect(document).toEqual({
    schema: 'draflow.ruleTests',
    schemaVersion: 1,
    target: { id: 'escalation' },
    cases: [{ id: 'case-1', input: { priority: '', amount: 0 }, expect: { status: 'invalid', issueCode: 'invalid_input' } }],
  });
  // The host's document comes back through the property.
  expect(await designer.evaluate((element) => element.tests.cases.length)).toBe(1);

  await designer.evaluate((element) => (element.tests = { cases: 'none' }));
  await expect(saved).toContainText('The saved tests cannot be read here.');
  await expect(saved.getByRole('button', { name: 'Save the sample as a test case' })).toBeDisabled();
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('[part~=issue]').first()).toBeVisible();
  expect(await page.evaluate(() => globalThis.saved)).toHaveLength(1);
});

test('tries samples read-only and in Japanese, without saving cases', async ({ page }) => {
  const definition = table();
  const designer = await mount(page, definition, { attributes: 'readonly locale="ja"', tests: tests() });
  const simulator = designer.getByRole('region', { name: 'シミュレーター' });
  await expect(simulator).toBeVisible();
  await control(designer, 'sample/amount#simValue').fill('5000');
  await page.keyboard.press('Enter');
  await expect(designer.locator('[part~=result] .result-status')).toHaveText('一致');
  await expect(designer.locator('[data-hit]')).toHaveCount(1);
  await simulator.getByRole('button', { name: '保存テストを実行' }).click();
  await expect(designer.locator('[data-case="case-2"]')).toHaveAttribute('data-passed', 'true');
  await expect(control(designer, 'tests#saveCase')).toHaveCount(0);
  await expect(control(designer, 'caseTitle')).toHaveCount(0);
  for (const part of ['simulator', 'sample', 'result', 'tests']) await expect(designer.locator(`[part~="${part}"]`), part).toBeAttached();
  expect(await page.evaluate(() => [globalThis.changes, globalThis.saved])).toEqual([[], []]);
});

test("refuses a case the saved tests would refuse, drops results under new limits, and runs no host getter", async ({ page }) => {
  const designer = await mount(page, table(), { tests: tests() });
  const saved = designer.getByRole('region', { name: 'Saved tests' });
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('[data-passed]')).not.toHaveCount(0);
  // Results found under the old limits are dropped; running again uses the new ones.
  await designer.evaluate((element) => (element.options = { limits: { maxInputBytes: 1 } }));
  await expect(saved.locator('[data-passed]')).toHaveCount(0);
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('[data-case="case-2"]')).toHaveAttribute('data-passed', 'false');
  await designer.evaluate((element) => (element.options = {}));

  // A text over the saved tests' limit would stop every case from running: nothing is sent.
  await control(designer, 'sample/priority#simValue').fill('x'.repeat(4097));
  await page.keyboard.press('Enter');
  await saved.getByRole('button', { name: 'Save the sample as a test case' }).click();
  await expect(saved.locator('[data-slot=saveIssues]')).toContainText('The case cannot be saved:');
  await expect(saved.locator('[data-slot=saveIssues] [part~=issue]')).toHaveText(['The text is too long.']);
  await expect(saved.locator('[data-case]')).toHaveCount(3);
  expect(await page.evaluate(() => globalThis.saved)).toEqual([]);
  // A new sample clears the refusal.
  await control(designer, 'sample/priority#simValue').fill('high');
  await page.keyboard.press('Enter');
  await expect(saved.locator('[data-slot=saveIssues]')).toHaveCount(0);

  // A host case with accessors is shown without running them, and cannot be tried again.
  await designer.evaluate((element) => {
    const input = { amount: 5 };
    Object.defineProperty(input, 'priority', { enumerable: true, get: () => { throw new Error('getter ran'); } });
    const test = { input, expect: { status: 'matched' } };
    Object.defineProperty(test, 'id', { enumerable: true, get: () => { throw new Error('getter ran'); } });
    element.tests = { schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: 'routing' }, cases: [test] };
  });
  await expect(saved.locator('[data-case]')).toHaveCount(1);
  await expect(saved.getByRole('button', { name: /Use the input/ })).toBeDisabled();
  await saved.getByRole('button', { name: 'Run saved tests' }).click();
  await expect(saved.locator('[data-slot=issues] [part~=issue]').first()).toBeVisible();
  await expect(designer.getByRole('region', { name: 'Simulator' })).toBeVisible();
});
