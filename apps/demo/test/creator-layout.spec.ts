import { expect, test } from '@playwright/test';
import type {} from '@draflow/element/define';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
});

test('docks the node creator on the right with its source, categories and described items', async ({ page }) => {
  await page.locator('.node-card[data-node-id="set"] .output').first().click();
  const dialog = page.getByRole('dialog', { name: '次のノードを接続' });
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.x + box.width).toBeGreaterThan(1280 - 2);
  expect(box.height).toBeGreaterThan(800 - 2);
  expect(box.width).toBeLessThan(500);

  await expect(dialog.locator('.creator-source')).toContainText('接続元');
  await expect(dialog.locator('.source-chip')).toHaveText(/Set.*main\[0\]/);
  await expect(dialog.getByRole('button', { name: '閉じる', exact: true })).toHaveAttribute('title', '閉じる');

  // Items are named by their label alone and described by their description.
  const merge = dialog.getByRole('button', { name: 'Merge', exact: true });
  await expect(merge).toHaveAttribute('data-category', 'flow');
  await expect(merge).toHaveAccessibleDescription('Combine items from two inputs');
  await expect(merge.locator('.node-icon svg')).toHaveCount(1);

  const categories = dialog.getByRole('group', { name: 'カテゴリ' });
  await expect(categories.getByRole('button', { name: 'すべて' })).toHaveAttribute('aria-pressed', 'true');
  await categories.getByRole('button', { name: '変換' }).click();
  await expect(categories.getByRole('button', { name: '変換' })).toHaveAttribute('aria-pressed', 'true');
  await expect(categories.getByRole('button', { name: 'すべて' })).toHaveAttribute('aria-pressed', 'false');
  await expect(merge).toHaveCount(0);
  await expect(dialog.locator('.creator-item').first()).toHaveAttribute('data-category', 'transform');
  await categories.getByRole('button', { name: 'すべて' }).click();

  // Enter adds the first, highlighted match, but an IME's confirmation Enter does not.
  const search = dialog.getByRole('searchbox');
  await search.fill('merg');
  await expect(dialog.locator('.creator-item.suggested')).toHaveAccessibleName('Merge');
  for (const init of [{ isComposing: true }, { keyCode: 229 }]) {
    await search.dispatchEvent('keydown', { bubbles: true, key: 'Enter', ...init });
    await expect(dialog).toBeVisible();
  }
  await search.dispatchEvent('compositionstart');
  await search.dispatchEvent('keydown', { bubbles: true, key: 'Enter' });
  await expect(dialog).toBeVisible();
  await search.dispatchEvent('compositionend');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  const state = await page.evaluate(() => document.querySelector('draflow-editor')!.workflow!);
  const added = state.nodes.at(-1)!;
  expect(added.type).toBe('draflow.merge');
  expect(state.connections.at(-1)).toMatchObject({ from: { node: 'set' }, to: { node: added.id } });
});

test('hides the source and fills the screen on a narrow viewport when adding a node from the toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.getByRole('button', { name: 'ノードを追加' }).click();
  const dialog = page.getByRole('dialog', { name: 'ノードを追加' });
  await expect(dialog.locator('.creator-source')).toBeHidden();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeLessThan(1);
  expect(box.width).toBeGreaterThan(375 - 2);
  await dialog.getByRole('searchbox').fill('absent');
  await expect(dialog.getByText('該当するノードがありません')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
});
