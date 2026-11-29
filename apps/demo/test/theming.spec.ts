import { expect, test } from '@playwright/test';
import type {} from '@draflow/element/define';

const theme = `
  draflow-editor {
    --draflow-accent: rgb(109, 40, 217);
    --draflow-on-accent: rgb(255, 250, 240);
    --draflow-background: rgb(251, 248, 242);
    --draflow-text: rgb(42, 36, 24);
    --draflow-font-family: Georgia, serif;
    --draflow-radius: 4px;
    --draflow-edge: rgb(180, 83, 9);
    --draflow-category-transform: rgb(194, 65, 12);
  }
  draflow-editor::part(node) { border-radius: 2px }
  draflow-editor::part(header) { background-color: rgb(243, 234, 216) }
  draflow-editor::part(node-details) { border-radius: 0px }
`;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
});

test('keeps the default look when no theme is set', async ({ page }) => {
  const editor = page.locator('draflow-editor');
  await expect(editor.locator('[part~=run-button]')).toHaveCSS('background-color', 'rgb(31, 111, 80)');
  await expect(editor.locator('[part~=editor]')).toHaveCSS('border-radius', '12px');
  // Every token resolves to its default (a self-reference would make it invalid at computed time).
  const tokens = await editor.locator('[part~=editor]').evaluate(el => {
    const style = getComputedStyle(el);
    return Object.fromEntries(['--surface', '--text', '--accent', '--on-accent', '--ok', '--error', '--warning', '--selection', '--group',
      '--line', '--line-strong', '--muted', '--edge', '--font', '--mono', '--radius'].map(name => [name, style.getPropertyValue(name).trim()]));
  });
  for (const [name, value] of Object.entries(tokens)) expect(value, name).not.toBe('');
  expect(tokens['--selection']).toBe('#518fe4');
  expect(tokens['--group']).toBe('#708da5');
  await expect(editor.locator('[part~=editor]')).toHaveCSS('font-family', /Inter/);
  await editor.evaluate(el => el.setAttribute('theme', 'dark'));
  const background = await editor.locator('[part~=editor]').evaluate(el => getComputedStyle(el).backgroundColor);
  const [r, g, b] = background.match(/\d+/g)!.map(Number);
  expect(r! + g! + b!).toBeLessThan(3 * 80);
});

test('exposes stable parts for the main regions, nodes and dialogs', async ({ page }) => {
  const names = await page.locator('draflow-editor').evaluate(el =>
    [...el.shadowRoot!.querySelectorAll('[part]')].flatMap(element => element.getAttribute('part')!.split(' ')));
  for (const name of ['editor', 'header', 'title', 'run-button', 'canvas', 'toolbar', 'view-controls', 'add-node', 'node-actions',
    'node', 'node-icon', 'results', 'dialog', 'command-palette', 'node-creator', 'connect-dialog', 'note-dialog', 'group-dialog',
    'node-details', 'execution-history']) {
    expect(names, name).toContain(name);
  }
});

test('applies the public theme variables and part rules across the editor and its dialogs', async ({ page }) => {
  await page.addStyleTag({ content: theme });
  const editor = page.locator('draflow-editor');
  const shell = editor.locator('[part~=editor]');
  await expect(shell).toHaveCSS('background-color', 'rgb(251, 248, 242)');
  await expect(shell).toHaveCSS('color', 'rgb(42, 36, 24)');
  await expect(shell).toHaveCSS('font-family', 'Georgia, serif');
  await expect(shell).toHaveCSS('border-radius', '4px');
  await expect(editor.locator('[part~=header]')).toHaveCSS('background-color', 'rgb(243, 234, 216)');
  const run = editor.locator('[part~=run-button]');
  await expect(run).toHaveCSS('background-color', 'rgb(109, 40, 217)');
  await expect(run).toHaveCSS('color', 'rgb(255, 250, 240)');
  const set = editor.locator('.node-card[data-node-id="set"]');
  await expect(set).toHaveCSS('border-radius', '2px');
  await expect(set.locator('[part~=node-icon]')).toHaveCSS('color', 'rgb(194, 65, 12)');
  await expect(editor.locator('svg.edges path').first()).toHaveCSS('stroke', 'rgb(180, 83, 9)');

  await set.dblclick();
  const details = page.getByRole('dialog');
  await expect(details).toHaveCSS('background-color', 'rgb(251, 248, 242)');
  await expect(details).toHaveCSS('border-radius', '0px');
  await expect(details.getByRole('button', { name: 'このノードを実行' })).toHaveCSS('background-color', 'rgb(109, 40, 217)');
  await details.getByRole('button', { name: '閉じる', exact: true }).click();

  // The connect dialog is a small centred form with themed buttons, not a side panel.
  await page.getByRole('button', { name: 'ノードを接続' }).click();
  const connect = page.getByRole('dialog', { name: 'ノードを接続' });
  expect((await connect.boundingBox())!.height).toBeLessThan(400);
  await expect(connect.getByRole('button', { name: '接続', exact: true })).toHaveCSS('background-color', 'rgb(109, 40, 217)');
});
