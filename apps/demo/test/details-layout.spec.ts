import { expect, test } from '@playwright/test';
import type {} from '@draflow/element/define';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
});

test('lays out the node details as a full dialog with input, parameters and output side by side', async ({ page }) => {
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await page.locator('.node-card[data-node-id="set"]').dblclick();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAttribute('data-category', 'transform');
  await expect(dialog.locator('header .node-icon svg')).toHaveCount(1);
  await expect(dialog.getByRole('heading', { name: 'Set', level: 2 })).toBeVisible();

  const box = (await dialog.boundingBox())!;
  expect(box.height).toBeGreaterThan(860 - 60);
  const [input, node, output] = await Promise.all(['.details-input', '.details-node', '.details-output']
    .map(async selector => (await dialog.locator(selector).boundingBox())!));
  expect(input!.x).toBeLessThan(node!.x);
  expect(node!.x).toBeLessThan(output!.x);
  expect(Math.abs(input!.y - output!.y)).toBeLessThan(1);

  // Icon-only actions keep their names for assistive technology and as tooltips.
  for (const name of ['複製', 'ノード名を変更', '閉じる']) {
    await expect(dialog.getByRole('button', { name, exact: true })).toHaveAttribute('title', name);
  }

  const parameters = dialog.getByRole('button', { name: 'パラメーター' });
  const settings = dialog.getByRole('button', { name: '設定', exact: true });
  await expect(parameters).toHaveAttribute('aria-pressed', 'true');
  await settings.click();
  await expect(settings).toHaveAttribute('aria-pressed', 'true');
  await expect(parameters).toHaveAttribute('aria-pressed', 'false');
  await parameters.click();

  // Editing a parameter clears the stale output, so check the output views first.
  const view = dialog.locator('.details-output').getByRole('group', { name: '出力の表示形式' });
  await expect(view.getByRole('button', { name: 'JSON' })).toHaveAttribute('aria-pressed', 'true');
  await view.getByRole('button', { name: '表' }).click();
  await expect(dialog.locator('.details-output').getByRole('columnheader', { name: 'message' })).toBeVisible();

  // Expression values are marked so they read as code.
  const value = dialog.getByLabel('値', { exact: true });
  const field = dialog.locator('.field').filter({ has: page.getByLabel('値', { exact: true }) });
  await expect(field).not.toHaveClass(/\bexpression\b/);
  await value.fill('={{ $json.message }}');
  await expect(field).toHaveClass(/\bexpression\b/);

});

test('shows one pane at a time on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.locator('.node-card[data-node-id="set"]').dblclick();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.details-node')).toBeVisible();
  await expect(dialog.locator('.details-input')).toBeHidden();
  await dialog.locator('.details-tabs').getByRole('button', { name: '入力' }).click();
  await expect(dialog.locator('.details-input')).toBeVisible();
  await expect(dialog.locator('.details-node')).toBeHidden();
});
