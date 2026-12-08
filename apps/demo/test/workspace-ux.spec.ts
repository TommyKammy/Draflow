import { expect, test } from '@playwright/test';

test('starts an empty workflow, finds Japanese nodes and keeps the previous output identifiable', async ({ page }) => {
  await page.goto('/?example=workspace');
  const start = page.getByRole('button', { name: '手動実行から始める' });
  await start.click();
  await expect(start).toBeHidden();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  const output = page.locator('.results-output pre');
  await expect(output).toContainText('{}');
  await page.getByRole('button', { name: 'ノードを追加' }).click();
  await page.getByRole('searchbox').fill('条件');
  const picker = page.getByRole('dialog');
  await expect(picker.getByRole('button', { name: 'Filter', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'If', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('編集前の出力');
  await expect(output).toContainText('{}');
  await page.getByRole('button', { name: '実行結果をクリア' }).click();
  await expect(output).toBeEmpty();
});

test('keeps real output visible and the simulator sample across narrow view switches', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: '実行', exact: true }).click();
  const output = page.locator('.results-output pre');
  await expect(output).toContainText('Hello Draflow');
  await expect(output).toBeInViewport({ ratio: 1 });
  await page.getByRole('link', { name: 'ルール', exact: true }).click();
  const testView = page.getByRole('button', { name: 'サンプルで試す' });
  await testView.click();
  await expect(page.locator('.mismatch')).toContainText('優先度');
  await page.locator('[data-focus="sample/priority#simValue"]').fill('high');
  const amount = page.locator('[data-focus="sample/amount#simValue"]');
  await amount.fill('150');
  await expect(page.locator('.result-status')).toHaveAttribute('data-status', 'matched');
  await page.getByRole('button', { name: '条件を編集' }).click();
  await expect(amount).toBeHidden();
  await testView.click();
  await expect(amount).toHaveValue('150');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
