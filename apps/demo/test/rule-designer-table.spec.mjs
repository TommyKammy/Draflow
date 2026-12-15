/**
 * R1c-03: decision tables and outputs in <draflow-rule-designer>, in Chromium. As in
 * rule-designer.spec.mjs, the shipped build (packages/rule-designer/dist, run `pnpm build`
 * first) is bundled for the browser and mounted on a blank page.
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

const outputSchema = {
  id: 'route',
  revision: 1,
  type: 'object',
  fields: {
    queue: { type: 'string', required: true, nullable: false },
    level: { type: 'number', integer: true, required: true, nullable: false },
    note: { type: 'string', required: false, nullable: true },
    tags: { type: 'array', items: { type: 'string' }, maxItems: 3, required: false, nullable: false },
  },
};

/** A table with metadata and keys in a non-alphabetical order, so a round trip can be checked. */
function table() {
  return {
    schema: 'draflow.decisionTable',
    schemaVersion: 1,
    id: 'routing',
    revision: 4,
    semanticsVersion: 'strict/1',
    title: 'Routing',
    metadata: { owner: 'ops' },
    hitPolicy: 'first',
    inputSchema: {
      id: 'ticket',
      revision: 2,
      fields: {
        priority: { type: 'string', required: true, nullable: false },
        amount: { type: 'number', required: true, nullable: false, integer: true },
      },
    },
    outputSchema,
    rows: [
      { id: 'high', when: { field: 'priority', op: 'eq', value: 'high' }, then: { queue: 'urgent', level: 2 } },
      { id: 'big', when: { field: 'amount', op: 'gte', value: 1000 }, then: { queue: 'finance', level: 1, tags: ['money'] } },
    ],
  };
}

function rule() {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'escalation',
    revision: 1,
    semanticsVersion: 'strict/1',
    inputSchema: { id: 'ticket', revision: 2, fields: { priority: { type: 'string', required: true, nullable: false } } },
    outputSchema,
    when: { field: 'priority', op: 'eq', value: 'high' },
    then: { queue: 'urgent', level: 2 },
  };
}

async function mount(page, definition, { attributes = '' } = {}) {
  await page.setContent(`<!doctype html><title>rule designer</title><draflow-rule-designer ${attributes}></draflow-rule-designer>`);
  await page.addScriptTag({ content: bundle });
  await page.evaluate((definition) => {
    const designer = document.querySelector('draflow-rule-designer');
    designer.fieldLabels = { priority: { label: 'Priority' }, amount: { label: 'Amount' } };
    designer.definition = definition;
    globalThis.changes = [];
    designer.addEventListener('draflow-rule-change', (event) => globalThis.changes.push(JSON.parse(JSON.stringify(event.detail))));
  }, definition);
  return page.locator('draflow-rule-designer');
}

const changes = (page) => page.evaluate(() => globalThis.changes);
const last = async (page) => (await changes(page)).at(-1);
const focused = (page) => page.evaluate(() => document.querySelector('draflow-rule-designer').shadowRoot.activeElement?.dataset.focus);
const control = (designer, key) => designer.locator(`[data-focus="${key}"]`);

test('adds, moves and removes rows with the keyboard, keeping every row ID', async ({ page }) => {
  const designer = await mount(page, table());
  await expect(designer.getByRole('status')).toHaveText('No issues');
  await designer.getByRole('button', { name: 'Add row' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/rows/2/when#field');
  let sent = await last(page);
  expect(sent.definition.rows[2]).toEqual({ id: 'row-3', when: { field: 'priority', op: 'eq', value: '' }, then: { queue: '', level: 0 } });
  expect(sent.status).toBe('valid');

  await designer.getByRole('button', { name: 'Move row 3 up' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/rows/1#rowUp');
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/rows/0#rowDown');
  sent = await last(page);
  expect(sent.definition.rows.map((row) => row.id)).toEqual(['row-3', 'high', 'big']);

  await designer.getByRole('button', { name: 'Remove row 3' }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => focused(page)).toBe('/rows/1#rowRemove');
  sent = await last(page);
  expect(sent.definition.rows.map((row) => row.id)).toEqual(['row-3', 'high']);

  await control(designer, 'hitPolicy').selectOption('unique');
  sent = await last(page);
  expect(sent.definition.hitPolicy).toBe('unique');
  // Untouched parts keep their values and key order.
  expect(Object.keys(sent.definition)).toEqual(Object.keys(table()));
  expect(sent.definition.metadata).toEqual({ owner: 'ops' });
  // A row's condition is edited like a rule's.
  await designer.getByRole('region', { name: 'Row 2' }).getByLabel('Value', { exact: true }).first().fill('top');
  await page.keyboard.press('Enter');
  expect((await last(page)).definition.rows[1].when).toEqual({ field: 'priority', op: 'eq', value: 'top' });
});

test('edits an output by its schema: text, integers, optional and nullable properties, lists', async ({ page }) => {
  const designer = await mount(page, table());
  const row = designer.getByRole('region', { name: 'Row 1' });
  await control(designer, '/rows/0/then/queue#out').fill('night');
  await page.keyboard.press('Enter');
  expect((await last(page)).definition.rows[0].then).toEqual({ queue: 'night', level: 2 });

  // Text that is no number stays in the input; a fraction goes in and is shown as an issue (R-11).
  const level = control(designer, '/rows/0/then/level#out');
  await level.fill('two');
  await page.keyboard.press('Enter');
  await expect(row.locator('.local-error').filter({ hasText: 'Enter a number.' })).toHaveCount(1);
  await expect(level).toHaveAttribute('aria-invalid', 'true');
  await level.fill('2.5');
  await page.keyboard.press('Enter');
  expect((await last(page)).definition.rows[0].then.level).toBe(2.5);
  await expect(row.locator('[part~=issue][data-reason=not_integer]')).toHaveCount(1);
  await level.fill('3');
  await page.keyboard.press('Enter');

  // An optional property is added with its default, set to null and back, and removed.
  await row.getByRole('button', { name: 'Add note' }).click();
  await expect.poll(() => focused(page)).toBe('/rows/0/then/note#out');
  expect((await last(page)).definition.rows[0].then).toEqual({ queue: 'night', level: 3, note: '' });
  await control(designer, '/rows/0/then/note#outNull').check();
  expect((await last(page)).definition.rows[0].then.note).toBeNull();
  await expect(control(designer, '/rows/0/then/note#out')).toHaveCount(0);
  await control(designer, '/rows/0/then/note#outNull').uncheck();
  expect((await last(page)).definition.rows[0].then.note).toBe('');
  await row.getByRole('button', { name: 'Remove note' }).click();
  await expect.poll(() => focused(page)).toBe('/rows/0/then/note#outAdd');
  expect((await last(page)).definition.rows[0].then).toEqual({ queue: 'night', level: 3 });

  // A list: items are added up to maxItems, edited, moved and removed.
  await row.getByRole('button', { name: 'Add tags' }).click();
  await expect.poll(() => focused(page)).toBe('/rows/0/then/tags#outAddItem');
  for (const tag of ['a', 'b', 'c']) {
    await control(designer, '/rows/0/then/tags#outAddItem').click();
    await page.keyboard.insertText(tag);
    await page.keyboard.press('Enter');
  }
  expect((await last(page)).definition.rows[0].then.tags).toEqual(['a', 'b', 'c']);
  await expect(control(designer, '/rows/0/then/tags#outAddItem')).toBeDisabled();
  await control(designer, '/rows/0/then/tags/2#outUp').click();
  await expect.poll(() => focused(page)).toBe('/rows/0/then/tags/1#outUp');
  expect((await last(page)).definition.rows[0].then.tags).toEqual(['a', 'c', 'b']);
  await control(designer, '/rows/0/then/tags/0#outRemove').click();
  await expect.poll(() => focused(page)).toBe('/rows/0/then/tags/0#outRemove');
  expect((await last(page)).definition.rows[0].then.tags).toEqual(['c', 'b']);
  await expect(control(designer, '/rows/0/then/tags#outAddItem')).toBeEnabled();
  // The other row's output is untouched.
  expect((await last(page)).definition.rows[1].then).toEqual({ queue: 'finance', level: 1, tags: ['money'] });
});

test('editing one row refreshes sample hits and keeps other rows’ error descriptions linked', async ({ page }) => {
  const definition = table();
  definition.rows[0].when.value = '';
  definition.rows[1].when.value = 0;
  const designer = await mount(page, definition);
  const first = designer.getByRole('region', { name: 'Row 1' });
  const second = designer.getByRole('region', { name: 'Row 2' });
  await expect(first).toHaveAttribute('data-hit', 'true');
  const level = control(designer, '/rows/1/then/level#out');
  const description = await level.getAttribute('aria-describedby');
  await first.getByRole('button', { name: 'Add tags' }).click();
  await control(designer, '/rows/0/then/tags#outAddItem').click();
  await expect(level).toHaveAttribute('aria-describedby', description);
  expect(await level.evaluate(input => {
    const root = input.getRootNode();
    return input.getAttribute('aria-describedby').split(' ').every(id =>
      root.querySelectorAll('#' + id).length === 1 && input.closest('[part~=row]').contains(root.getElementById(id)));
  })).toBe(true);

  // Editing the first condition changes the sample hit on the otherwise unchanged second row.
  await control(designer, '/rows/0/when#value').fill('urgent');
  await page.keyboard.press('Enter');
  await expect(first).not.toHaveAttribute('data-hit', 'true');
  await expect(second).toHaveAttribute('data-hit', 'true');
  await expect(designer.locator('[data-hit]')).toHaveCount(1);

  // A different row's edit must clear uncommitted text and its local error.
  await level.fill('bad');
  await page.keyboard.press('Enter');
  await expect(level).toHaveAttribute('aria-invalid', 'true');
  await control(designer, '/rows/0/then/queue#out').fill('changed');
  await page.keyboard.press('Enter');
  await expect(level).toHaveValue('1');
  await expect(level).not.toHaveAttribute('aria-invalid', 'true');
  await expect(designer.locator('[data-retain]')).toHaveCount(0);
});

test('adds, edits and removes the default output', async ({ page }) => {
  const designer = await mount(page, table());
  const section = designer.getByRole('region', { name: 'Default output' });
  await expect(section).toContainText('No default output');
  await section.getByRole('button', { name: 'Add default output' }).click();
  await expect.poll(() => focused(page)).toBe('/default/then/queue#out');
  expect((await last(page)).definition.default).toEqual({ then: { queue: '', level: 0 } });
  await page.keyboard.insertText('general');
  await page.keyboard.press('Enter');
  expect((await last(page)).definition.default).toEqual({ then: { queue: 'general', level: 0 } });
  await section.getByRole('button', { name: 'Remove default output' }).click();
  await expect.poll(() => focused(page)).toBe('/default#addDefault');
  expect('default' in (await last(page)).definition).toBe(false);
});

test("edits a rule's output, and adds or removes it to match the output schema", async ({ page }) => {
  const designer = await mount(page, rule());
  const output = designer.getByRole('region', { name: 'Then' });
  await control(designer, '/then/level#out').fill('5');
  await page.keyboard.press('Enter');
  expect((await last(page)).definition.then).toEqual({ queue: 'urgent', level: 5 });

  // An output schema without an output: the output is added from the schema.
  const missing = rule();
  delete missing.then;
  await designer.evaluate((element, definition) => { element.definition = definition; }, missing);
  // The level input still has focus: leaving the page as the definition is replaced, it must not write into it.
  await expect(output.locator('[part~=issue][data-reason=output_schema_without_then]')).toHaveCount(1);
  await output.getByRole('button', { name: 'Add output' }).click();
  expect((await last(page)).definition.then).toEqual({ queue: '', level: 0 });
  await expect.poll(() => focused(page)).toBe('/then/queue#out');

  // An output without an output schema: it can only be removed.
  const extra = rule();
  delete extra.outputSchema;
  await designer.evaluate((element, definition) => { element.definition = definition; }, extra);
  await expect(output.locator('[part~=issue][data-reason=then_without_output_schema]')).toHaveCount(1);
  await output.getByRole('button', { name: 'Remove output' }).click();
  const sent = await last(page);
  expect('then' in sent.definition).toBe(false);
  expect(sent.status).toBe('valid');
});

test('repairs outputs of the wrong type, a row without an output, and a table without rows', async ({ page }) => {
  const definition = table();
  definition.rows[0].then = { queue: 3, level: 1 };
  delete definition.rows[1].then;
  const designer = await mount(page, definition);
  await expect(designer.getByRole('status')).toHaveText('2 issues');
  const first = designer.getByRole('region', { name: 'Row 1' });
  await expect(first.locator('[part~=source]')).toHaveText('3');
  await first.getByRole('button', { name: 'Replace with a value' }).click();
  expect((await last(page)).definition.rows[0].then).toEqual({ queue: '', level: 1 });
  await expect.poll(() => focused(page)).toBe('/rows/0/then/queue#out');
  await designer.getByRole('region', { name: 'Row 2' }).getByRole('button', { name: 'Add output' }).click();
  const sent = await last(page);
  expect(sent.definition.rows[1]).toEqual({ id: 'big', when: { field: 'amount', op: 'gte', value: 1000 }, then: { queue: '', level: 0 } });
  expect(sent.status).toBe('valid');

  const empty = table();
  empty.rows = [];
  await designer.evaluate((element, definition) => { element.definition = definition; }, empty);
  const rows = designer.getByRole('region', { name: 'Rows' });
  await expect(rows.locator('[part~=issue][data-reason=no_rows]')).toHaveText('The table needs at least one row.');
  await rows.getByRole('button', { name: 'Add row' }).click();
  expect((await last(page)).status).toBe('valid');
});

test('shows a table read-only with the readonly attribute, in Japanese, with its parts', async ({ page }) => {
  const definition = table();
  definition.rows[1].then.note = null;
  const designer = await mount(page, definition, { attributes: 'readonly locale="ja"' });
  // Nothing edits the definition; the Simulator still runs, but saves no case.
  await expect(designer.locator(':is([part~=header], .details, [part~=conditions], [part~=output], [part~=rows], [part~=default]) button')).toHaveCount(0);
  await expect(designer.locator('[data-focus="tests#saveCase"]')).toHaveCount(0);
  await expect(control(designer, 'hitPolicy')).toBeDisabled();
  await expect(control(designer, '/rows/0/then/queue#out')).toBeDisabled();
  await expect(control(designer, '/rows/1/then/note#outNull')).toBeDisabled();
  await expect(designer.getByRole('region', { name: '行 1' })).toBeVisible();
  await expect(designer.getByRole('region', { name: '既定の出力' })).toContainText('既定の出力はありません');
  await expect(designer.getByLabel('ヒットポリシー')).toHaveValue('first');
  for (const part of ['rows', 'row', 'default', 'output-object', 'output-list', 'output-value']) {
    await expect(designer.locator(`[part~="${part}"]`).first(), part).toBeAttached();
  }
  await designer.evaluate((element) => element.removeAttribute('readonly'));
  await expect(designer.getByRole('button', { name: '行を追加' })).toBeEnabled();
  expect(await changes(page)).toEqual([]);
});
