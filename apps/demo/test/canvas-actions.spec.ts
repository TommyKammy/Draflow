import { expect, test } from '@playwright/test';
import type {} from '@draflow/element/define';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
});

test('labels each card with its node icon and counts items on edges after a run', async ({ page }) => {
  const editor = page.locator('draflow-editor');
  await expect(editor.locator('.node-card[data-node-id="set"] .node-icon svg')).toHaveCount(1);
  await expect(editor.locator('.node-card[data-node-id="manual"]')).toHaveAttribute('data-category', 'trigger');
  const count = editor.locator('.edge-count');
  await expect(count).toBeHidden();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await expect(count).toHaveText('1件');
  await page.getByRole('button', { name: '実行結果をクリア' }).click();
  await expect(count).toBeHidden();
});

test('runs, opens and deletes the selected node from its action bar', async ({ page }) => {
  const editor = page.locator('draflow-editor');
  const bar = editor.getByRole('toolbar').filter({ has: page.getByRole('button', { name: '詳細を開く' }) });
  await expect(bar).toBeHidden();

  await editor.locator('.node-card[data-node-id="manual"]').click();
  await expect(bar).toBeVisible();
  await expect(bar.getByRole('button', { name: '前のノードまで実行' })).toBeDisabled();

  await editor.locator('.node-card[data-node-id="set"]').click();
  await expect(bar.getByRole('button', { name: '前のノードまで実行' })).toBeEnabled();
  await bar.getByRole('button', { name: 'このノードまで実行' }).click();
  await expect(editor.locator('.node-card[data-node-id="set"] .node-state')).toHaveText('成功 · 1件');
  await expect(bar).toBeVisible();

  await bar.getByRole('button', { name: '詳細を開く' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '閉じる' }).click();

  await bar.getByRole('button', { name: 'ノードを削除' }).click();
  await expect(editor.locator('.node-card[data-node-id="set"]')).toHaveCount(0);
  await expect(bar).toBeHidden();
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(editor.locator('.node-card[data-node-id="set"]')).toHaveCount(1);

  await editor.evaluate(el => el.setAttribute('readonly', ''));
  await editor.locator('.node-card[data-node-id="set"]').click();
  await expect(bar).toBeHidden();
});
