/**
 * R1c-02: the condition builder of <draflow-rule-designer> in Chromium. The shipped build
 * (packages/rule-designer/dist, run `pnpm build` first) is bundled for the browser the way
 * a host would, and mounted on a blank page: no demo, no editor (P-02).
 */
import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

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

/** A rule with nested groups, metadata, an output and keys in a non-alphabetical order. */
function rule() {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'escalation',
    revision: 3,
    semanticsVersion: 'strict/1',
    title: 'Escalation',
    metadata: { owner: 'ops', tags: ['a', 'b'] },
    inputSchema: {
      id: 'ticket',
      revision: 2,
      fields: {
        priority: { type: 'string', required: true, nullable: false },
        amount: { type: 'number', required: true, nullable: false, integer: true },
        urgent: { type: 'boolean', required: false, nullable: true },
        region: { type: 'string', required: false, nullable: false },
      },
    },
    outputSchema: { id: 'route', revision: 1, type: 'object', fields: { route: { type: 'string', required: true, nullable: false } } },
    when: {
      all: [
        { field: 'priority', op: 'eq', value: 'high' },
        { any: [{ field: 'amount', op: 'gte', value: 100 }, { field: 'urgent', op: 'eq', value: true }] },
      ],
    },
    then: { route: 'manager' },
  };
}

const labels = { priority: { label: 'Priority' }, amount: { label: 'Amount' }, urgent: { label: 'Urgent' }, region: { label: 'Region' } };

async function mount(page, definition, { attributes = '', style = '' } = {}) {
  await page.setContent(`<!doctype html><title>rule designer</title><style>${style}</style><draflow-rule-designer ${attributes}></draflow-rule-designer>`);
  await page.addScriptTag({ content: bundle });
  await page.evaluate(
    ({ definition, labels }) => {
      const designer = document.querySelector('draflow-rule-designer');
      designer.fieldLabels = labels;
      designer.definition = definition;
      globalThis.changes = [];
      designer.addEventListener('draflow-rule-change', (event) => globalThis.changes.push(JSON.parse(JSON.stringify(event.detail))));
    },
    { definition, labels },
  );
  return page.locator('draflow-rule-designer');
}

const changes = (page) => page.evaluate(() => globalThis.changes);
const focused = (page) => page.evaluate(() => document.querySelector('draflow-rule-designer').shadowRoot.activeElement?.dataset.focus);

test('edits conditions with the keyboard alone, sending the whole document after each edit', async ({ page }) => {
  const designer = await mount(page, rule());
  await expect(designer.getByRole('status')).toHaveText('No issues');
  await expect(designer.getByRole('heading', { name: 'Escalation' })).toBeVisible();

  // Title, description, the root group's kind, then the first condition: field, operator, value.
  await page.keyboard.press('Tab');
  await expect.poll(() => focused(page)).toBe('title');
  for (let index = 0; index < 5; index++) await page.keyboard.press('Tab');
  await expect.poll(() => focused(page)).toBe('/when/all/0#value');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('critical');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await changes(page)).length).toBe(1);
  await expect.poll(() => focused(page)).toBe('/when/all/0#value');

  // Back to the operator; typing selects "is one of", and the value becomes a list.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('i');
  await expect.poll(async () => (await changes(page)).length).toBe(2);
  await expect.poll(() => focused(page)).toBe('/when/all/0#op');
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  await expect(first.getByLabel('Value 1', { exact: true })).toHaveValue('critical');

  // Add a condition at the end of the root group: focus moves to its field.
  await designer.locator('[data-focus="/when#add"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/when/all/2#field');
  await page.keyboard.press('r');
  await expect(designer.getByRole('group', { name: 'Condition 3' }).getByLabel('Field')).toHaveValue('region');

  // Move it up past the group, then remove the group.
  await designer.getByRole('group', { name: 'Condition 3' }).getByRole('button', { name: 'Move up' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/when/all/1#up');
  await expect(designer.getByRole('group', { name: 'Condition 2', exact: true }).getByLabel('Field')).toHaveValue('region');
  await designer.getByRole('group', { name: 'Group 3' }).locator('[data-focus="/when/all/2#remove"]').focus();
  await page.keyboard.press('Enter');
  await expect(designer.getByRole('group', { name: 'Group 3' })).toHaveCount(0);
  await expect.poll(() => focused(page)).toBe('/when/all/1#remove');

  const sent = await changes(page);
  expect(sent).toHaveLength(6);
  const last = sent.at(-1);
  expect(last.status).toBe('valid');
  expect(last.issues).toEqual([]);
  const expected = rule();
  expected.when = { all: [{ field: 'priority', op: 'in', value: ['critical'] }, { field: 'region', op: 'eq', value: '' }] };
  // Untouched parts stay as they were, in the same key order; metadata included.
  expect(JSON.stringify(last.definition)).toBe(JSON.stringify(expected));
  expect(await designer.evaluate((element) => JSON.stringify(element.definition))).toBe(JSON.stringify(expected));
});

test("shows the check's issues at the condition, and never rounds or guesses a number", async ({ page }) => {
  const designer = await mount(page, rule());
  const amount = designer.getByRole('group', { name: 'Condition 2.1' }).getByLabel('Value');
  await amount.fill('1.5');
  await amount.press('Enter');
  const condition = designer.getByRole('group', { name: 'Condition 2.1' });
  await expect(condition.locator('[part~=issue]')).toHaveText(['This field takes whole numbers in the safe range only.']);
  await expect(condition.locator('[part~=issue]')).toHaveAttribute('data-reason', 'not_integer');
  await expect(condition.getByLabel('Value')).toHaveAttribute('aria-invalid', 'true');
  await expect(designer.getByRole('status')).toHaveText('1 issue');
  const [change] = await changes(page);
  expect(change.status).toBe('invalid');
  expect(change.definition.when.all[1].any[0].value).toBe(1.5);

  // Text that is no number, or an integer a number cannot hold exactly, is not applied.
  for (const [text, message] of [['abc', 'Enter a number.'], ['9007199254740993', 'This number is too large to keep exactly.']]) {
    await condition.getByLabel('Value').fill(text);
    await condition.getByLabel('Value').press('Enter');
    await expect(condition.getByRole('alert')).toHaveText(message);
  }
  expect(await changes(page)).toHaveLength(1);

  await condition.getByLabel('Value').fill('150');
  await condition.getByLabel('Value').press('Enter');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  await expect(condition.locator('.local-error')).toHaveText('');
  await expect(condition.getByLabel('Value')).not.toHaveAttribute('aria-invalid', 'true');
});

test('keeps focus moving and clicks landing when a typed value is committed on the way', async ({ page }) => {
  const designer = await mount(page, rule());
  // Tab out of the title: the change is sent and focus goes on to the description.
  await designer.getByLabel('Title').fill('Escalation to a manager');
  await page.keyboard.press('Tab');
  await expect.poll(() => focused(page)).toBe('description');
  await expect(designer.getByRole('heading', { name: 'Escalation to a manager' })).toBeVisible();
  // Type a value, then click a button at once: the value is committed and the click still lands.
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  await first.getByLabel('Value').fill('urgent');
  await designer.locator('[data-focus="/when#add"]').click();
  await expect(designer.getByRole('group', { name: 'Condition 3' })).toHaveCount(1);
  const sent = await changes(page);
  expect(sent.map((change) => change.definition.when.all.length)).toEqual([2, 2, 3]);
  expect(sent[0].definition.title).toBe('Escalation to a manager');
  expect(sent[2].definition.when.all[0]).toEqual({ field: 'priority', op: 'eq', value: 'urgent' });
});

test('offers the operators that suit each field, and fixes a condition on an unknown field', async ({ page }) => {
  const definition = rule();
  definition.when.all[0] = { field: 'removed', op: 'eq', value: 'x' };
  const designer = await mount(page, definition);
  await expect(designer.getByRole('status')).toHaveText('1 issue');
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  await expect(first.locator('[part~=issue]')).toHaveText(['This field is not in the input schema.']);
  await expect(first.getByLabel('Field').locator('option:checked')).toHaveText('removed (unknown field)');
  await first.getByLabel('Field').selectOption('amount');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  await expect(first.getByLabel('Field').locator('option')).toHaveText(['Priority', 'Amount', 'Urgent', 'Region']);
  await expect(first.getByLabel('Operator').locator('option')).toHaveText(['equals', 'does not equal', 'is greater than', 'is at least', 'is less than', 'is at most', 'is one of']);
  const urgent = designer.getByRole('group', { name: 'Condition 2.2' });
  await expect(urgent.getByLabel('Operator').locator('option')).toHaveText(['equals', 'does not equal', 'is one of', 'is present', 'is missing', 'is null', 'is not null']);
  await urgent.getByLabel('Operator').selectOption('isNull');
  await expect(urgent.getByLabel('Value')).toHaveCount(0);
  const sent = await changes(page);
  expect(sent.at(-1).definition.when.all[1].any[1]).toEqual({ field: 'urgent', op: 'isNull' });
});

test('turns a single condition into a group to add another, and back', async ({ page }) => {
  const definition = rule();
  definition.when = { field: 'priority', op: 'eq', value: 'high' };
  const designer = await mount(page, definition);
  await designer.locator('[data-focus="/when#add"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/when/all/1#field');
  await designer.locator('[data-focus="/when/all/1#remove"]').focus();
  await page.keyboard.press('Enter');
  await designer.locator('[data-focus="/when#ungroup"]').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/when#field');
  const sent = await changes(page);
  expect(sent.map((change) => change.definition.when)).toEqual([
    { all: [{ field: 'priority', op: 'eq', value: 'high' }, { field: 'priority', op: 'eq', value: '' }] },
    { all: [{ field: 'priority', op: 'eq', value: 'high' }] },
    { field: 'priority', op: 'eq', value: 'high' },
  ]);
});

test('edits each value of an "is one of" condition on its own, keeping the others exactly', async ({ page }) => {
  const definition = rule();
  definition.when.all[0] = { field: 'priority', op: 'in', value: ['', 'a\nb', '  old  ', 'last'] };
  const designer = await mount(page, definition);
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  await expect(first.getByLabel('Value 2', { exact: true })).toHaveValue('a\nb');
  await first.getByLabel('Value 3', { exact: true }).fill('new');
  await first.getByLabel('Value 3', { exact: true }).press('Enter');
  await expect.poll(() => focused(page)).toBe('/when/all/0#value.2');
  await first.getByRole('button', { name: 'Add value' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/when/all/0#value.4');
  await page.keyboard.type('extra');
  await page.keyboard.press('Enter');
  await first.getByRole('button', { name: 'Remove value 4' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/when/all/0#removeValue.3');
  const sent = await changes(page);
  expect(sent.map((change) => change.definition.when.all[0].value)).toEqual([
    ['', 'a\nb', 'new', 'last'],
    ['', 'a\nb', 'new', 'last', ''],
    ['', 'a\nb', 'new', 'last', 'extra'],
    ['', 'a\nb', 'new', 'extra'],
  ]);
});

test('takes text values with line breaks, pasted or typed, as they are', async ({ page }) => {
  const designer = await mount(page, rule());
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  const value = first.getByLabel('Value');
  // A pasted value keeps its line break; the area grows to show it.
  await value.fill('');
  await value.focus();
  await page.keyboard.insertText('a\nb');
  await expect(value).toHaveAttribute('rows', '2');
  await page.keyboard.press('Enter');
  // Shift+Enter starts a line; an Enter that confirms an input method's composition commits nothing.
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('c');
  await value.evaluate((element) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, composed: true })));
  await page.keyboard.press('Enter');
  // A value added to a list starts on one line and takes line breaks the same way.
  // The value area still has focus: leaving the page as the operator changes, it reports its
  // text, which must not overwrite the new list.
  await first.getByLabel('Operator').selectOption('in');
  await first.getByRole('button', { name: 'Add value' }).click();
  await expect.poll(() => focused(page)).toBe('/when/all/0#value.1');
  await page.keyboard.insertText('x\ny');
  await page.keyboard.press('Enter');
  const sent = await changes(page);
  expect(sent.map((change) => change.definition.when.all[0].value)).toEqual(['a\nb', 'a\nb\nc', ['a\nb\nc'], ['a\nb\nc', ''], ['a\nb\nc', 'x\ny']]);
});

test("keeps a text value's carriage returns, which a text area shows as line breaks", async ({ page }) => {
  const definition = rule();
  definition.when.all[0] = { field: 'priority', op: 'eq', value: 'a\r\nb' };
  definition.when.all[1] = { field: 'region', op: 'in', value: ['x\ry\r\nz', 'w'] };
  const designer = await mount(page, definition);
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  const second = designer.getByRole('group', { name: 'Condition 2', exact: true });
  await expect(first.getByLabel('Value')).toHaveValue('a\nb');
  // Committed untouched, nothing changes.
  await first.getByLabel('Value').press('Enter');
  await second.getByLabel('Value 1', { exact: true }).press('Enter');
  expect(await changes(page)).toEqual([]);
  // Edited, the value keeps its own line break in every line.
  await first.getByLabel('Value').press('End');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('c');
  await page.keyboard.press('Enter');
  const sent = await changes(page);
  expect(sent.map((change) => change.definition.when.all[0].value)).toEqual(['a\r\nb\r\nc']);
  expect(sent[0].definition.when.all[1].value).toEqual(['x\ry\r\nz', 'w']);
});

test('keeps typed text through renders for labels, locale, theme and limits, but not a new definition', async ({ page }) => {
  const designer = await mount(page, rule());
  const value = designer.locator('[data-focus="/when/all/0#value"]');
  await value.fill('typed');
  await designer.evaluate((element) => {
    element.fieldLabels = { priority: { label: 'Level' } };
    element.setAttribute('locale', 'ja');
    element.setAttribute('theme', 'dark');
    element.options = { limits: {} };
  });
  await expect(value).toHaveValue('typed');
  await expect(value).toBeFocused();
  expect(await changes(page)).toEqual([]);
  await value.press('Enter');
  expect((await changes(page)).map((change) => change.definition.when.all[0].value)).toEqual(['typed']);
  // A definition the host assigns replaces what was typed.
  await value.fill('discarded');
  await designer.evaluate((element, definition) => { element.definition = definition; }, rule());
  await expect(value).toHaveValue('high');
});

test('completes a condition that lacks its field or operator, and keeps the member buttons', async ({ page }) => {
  const definition = rule();
  definition.when.all[0] = { op: 'eq', value: 'high' };
  const designer = await mount(page, definition);
  const first = designer.getByRole('group', { name: 'Condition 1', exact: true });
  await expect(first.locator('[part~=issue]')).toHaveText(['Required content is missing.']);
  await expect(first.getByLabel('Field').locator('option:checked')).toHaveText('(no field)');
  await expect(first.getByLabel('Field')).toHaveAttribute('aria-invalid', 'true');
  await expect(first.getByRole('button', { name: 'Remove' })).toBeVisible();
  await first.getByLabel('Field').selectOption('priority');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  expect((await changes(page)).at(-1).definition.when.all[0]).toEqual({ field: 'priority', op: 'eq', value: 'high' });

  // A rule's own condition without an operator.
  const lone = rule();
  lone.when = { field: 'priority', value: 'high' };
  await mount(page, lone);
  const condition = designer.getByRole('group', { name: 'Condition', exact: true });
  await expect(condition.getByLabel('Operator').locator('option:checked')).toHaveText('(Choose an operator)');
  await condition.getByLabel('Operator').selectOption('neq');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  expect((await changes(page)).at(-1).definition.when).toEqual({ field: 'priority', op: 'neq', value: 'high' });
});

test('lands a click on a condition\'s buttons when committing its value shows or clears an issue', async ({ page }) => {
  const designer = await mount(page, rule());
  const amount = designer.getByRole('group', { name: 'Condition 2.1' });
  await amount.getByLabel('Value').fill('1.5');
  await amount.getByRole('button', { name: 'Move down' }).click();
  await expect(designer.getByRole('group', { name: 'Condition 2.2' }).getByLabel('Value')).toHaveValue('1.5');
  const moved = designer.getByRole('group', { name: 'Condition 2.2' });
  await expect(moved.locator('[part~=issue]')).toHaveCount(1);
  await moved.getByLabel('Value').fill('150');
  await moved.getByRole('button', { name: 'Move up' }).click();
  await expect(designer.getByRole('group', { name: 'Condition 2.1' }).getByLabel('Value')).toHaveValue('150');
  await expect(designer.getByRole('status')).toHaveText('No issues');
  const sent = await changes(page);
  expect(sent.map((change) => change.definition.when.all[1].any.map((leaf) => leaf.field))).toEqual([
    ['amount', 'urgent'], ['urgent', 'amount'], ['urgent', 'amount'], ['amount', 'urgent'],
  ]);
});

test('shows a definition with accessors read-only without running them', async ({ page }) => {
  const designer = await mount(page, rule());
  const calls = await page.evaluate(() => {
    let calls = 0;
    const definition = { schema: 'draflow.rule', schemaVersion: 1, revision: 1 };
    Object.defineProperty(definition, 'title', { enumerable: true, get: () => { calls++; throw new Error('title getter'); } });
    Object.defineProperty(definition, 'id', { enumerable: true, get: () => { calls++; return 'from a getter'; } });
    Object.defineProperty(definition, 'toJSON', { enumerable: false, value: () => { calls++; return {}; } });
    document.querySelector('draflow-rule-designer').definition = definition;
    return calls;
  });
  expect(calls).toBe(0);
  await expect(designer.getByRole('status')).toHaveText('Read only');
  await expect(designer.getByRole('heading', { level: 2 })).toHaveText('Rule designer');
  await expect(designer.locator('[part~=source]')).toContainText('"title": [accessor]');
});

test('shows shared references and very large definitions read-only in bounded text', async ({ page }) => {
  const designer = await mount(page, rule());
  const length = await page.evaluate(() => {
    // 40 objects, each referring twice to the one before: written out in full, 2^40 leaves.
    let value = { leaf: 1 };
    for (let i = 0; i < 40; i++) value = { a: value, b: value };
    const definition = { schema: 'draflow.rule', schemaVersion: 1, id: 'shared', revision: 1, when: value };
    const element = document.querySelector('draflow-rule-designer');
    element.definition = definition;
    return element.shadowRoot.querySelector('[part~=source]').textContent.length;
  });
  await expect(designer.getByRole('status')).toHaveText('Read only');
  await expect(designer.locator('[part~=source]')).toContainText('"b": [shared]');
  expect(length).toBeLessThan(20_000);

  const wide = await page.evaluate(() => {
    const definition = { schema: 'draflow.rule', schemaVersion: 1, id: 'wide', revision: 1, when: Array.from({ length: 200_000 }, (_, i) => i) };
    Object.defineProperty(definition, 'title', { enumerable: true, get: () => 'from a getter' });
    const element = document.querySelector('draflow-rule-designer');
    element.definition = definition;
    return element.shadowRoot.querySelector('[part~=source]').textContent;
  });
  expect(wide.length).toBeLessThan(200_000);
  expect(wide).toContain('…');
  expect(wide).not.toContain('199999');
});

test('gives a rule without a condition, or with a malformed one, a first condition', async ({ page }) => {
  const definition = rule();
  delete definition.when;
  const designer = await mount(page, definition);
  await expect(designer.getByRole('status')).toHaveText('1 issue');
  const conditions = designer.getByRole('region', { name: 'Conditions' });
  await expect(conditions).toContainText('No condition');
  await conditions.getByRole('button', { name: 'Add condition' }).click();
  expect(await focused(page)).toBe('/when#field');
  let sent = await changes(page);
  expect(sent.at(-1).definition.when).toEqual({ field: 'priority', op: 'eq', value: '' });
  expect(Object.keys(sent.at(-1).definition)).toEqual([...Object.keys(definition), 'when']);
  expect(sent.at(-1).status).toBe('valid');

  const replaced = rule();
  // A group whose members are not a list is editable (`invalid_type`), and shown as it is.
  replaced.when = { all: 3 };
  await designer.evaluate((element, definition) => { element.definition = definition; }, replaced);
  await expect(designer.getByRole('status')).toHaveText('1 issue');
  await expect(conditions.locator('[part~=source]')).toContainText('"all": 3');
  await conditions.getByRole('button', { name: 'Replace with a condition' }).click();
  expect(await focused(page)).toBe('/when#field');
  sent = await changes(page);
  expect(sent.at(-1).definition.when).toEqual({ field: 'priority', op: 'eq', value: '' });
  expect(Object.keys(sent.at(-1).definition)).toEqual(Object.keys(replaced));
});

test('shows the field a newly assigned definition selects, when its schema adds that field', async ({ page }) => {
  const designer = await mount(page, rule());
  const field = designer.locator('[data-focus="/when/all/0#field"]');
  await expect(field).toHaveValue('priority');
  const next = rule();
  // The new field's option is past the old ones: it is moved over, not patched in place.
  next.inputSchema.fields = { ...next.inputSchema.fields, zone: { type: 'string', required: true, nullable: false } };
  next.when.all[0] = { field: 'zone', op: 'eq', value: 'east' };
  await designer.evaluate((element, definition) => { element.definition = definition; }, next);
  await expect(field).toHaveValue('zone');
  await expect(designer.locator('[data-focus="/when/all/0#value"]')).toHaveValue('east');
});

test('opens a definition it cannot read read-only, and keeps it as it was', async ({ page }) => {
  const definition = rule();
  definition.when.all[0] = { field: 'priority', op: 'matches', value: 'h.*' };
  const designer = await mount(page, definition);
  await expect(designer.getByRole('status')).toHaveText('Read only');
  await expect(designer.locator('[part~=source]')).toContainText('"op": "matches"');
  await expect(designer.locator('input, select, textarea, button')).toHaveCount(0);
  expect(await designer.evaluate((element) => JSON.stringify(element.definition))).toBe(JSON.stringify(definition));
});

test('shows everything but edits nothing with the readonly attribute', async ({ page }) => {
  const designer = await mount(page, rule(), { attributes: 'readonly' });
  await expect(designer.getByRole('group', { name: 'Condition 1', exact: true }).getByLabel('Value')).toBeDisabled();
  // Nothing edits the definition; the Simulator still runs, but saves no case.
  await expect(designer.locator(':is([part~=header], .details, [part~=conditions], [part~=output], [part~=rows], [part~=default]) button')).toHaveCount(0);
  await expect(designer.locator('[data-focus="tests#saveCase"]')).toHaveCount(0);
  await designer.evaluate((element) => element.removeAttribute('readonly'));
  await expect(designer.getByRole('group', { name: 'Condition 1', exact: true }).getByLabel('Value')).toBeEnabled();
  expect(await changes(page)).toEqual([]);
});

test('speaks Japanese and takes the editor theme and its own parts', async ({ page }) => {
  const style = `
    draflow-rule-designer { --draflow-accent: rgb(109, 40, 217); --draflow-background: rgb(251, 248, 242); --draflow-text: rgb(42, 36, 24); --draflow-radius: 4px; }
    draflow-rule-designer::part(condition) { border-radius: 0px }
    draflow-rule-designer::part(designer) { font-family: Georgia, serif }
  `;
  const designer = await mount(page, rule(), { attributes: 'locale="ja" theme="dark"', style });
  await expect(designer.getByRole('status')).toHaveText('誤りはありません');
  await expect(designer.getByRole('group', { name: '条件 1', exact: true }).getByLabel('演算子').locator('option:checked')).toHaveText('等しい');
  await expect(designer.getByRole('button', { name: '条件を追加' })).toHaveCount(2);
  const part = designer.locator('[part~=designer]');
  await expect(part).toHaveCSS('background-color', 'rgb(251, 248, 242)');
  await expect(part).toHaveCSS('border-radius', '4px');
  await expect(part).toHaveCSS('font-family', 'Georgia, serif');
  await expect(part).toHaveAttribute('data-theme', 'dark');
  await expect(designer.locator('[part~=add-button]').first()).toHaveCSS('color', 'rgb(109, 40, 217)');
  await expect(designer.locator('[part~=condition]').first()).toHaveCSS('border-radius', '0px');
  await designer.evaluate((element) => element.setAttribute('locale', 'en'));
  await expect(designer.getByRole('status')).toHaveText('No issues');
});
