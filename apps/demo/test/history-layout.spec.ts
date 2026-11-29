import { expect, test, type Page } from '@playwright/test';
import type {} from '@draflow/element/define';

async function openHistory(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
  await page.evaluate(async () => {
    const el = document.querySelector('draflow-editor')!;
    await el.run({ runId: 'first' }).done;
    await el.run({ runId: 'second' }).done;
  });
  await page.getByRole('button', { name: '実行履歴' }).click();
  const dialog = page.getByRole('dialog', { name: '実行履歴' });
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  return dialog;
}

test('lists runs beside the replay of the chosen run', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const dialog = await openHistory(page);
  expect((await dialog.boundingBox())!.height).toBeGreaterThan(860 - 60);
  await expect(dialog.getByText('Manual → Set', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '閉じる', exact: true })).toHaveAttribute('title', '閉じる');
  await expect(dialog.getByText('実行を選ぶとリプレイを表示します。')).toBeVisible();

  const row = dialog.getByRole('listitem').filter({ hasText: 'first' });
  const card = row.getByRole('button', { name: /^リプレイ/ });
  await expect(card.locator('.run-status')).toHaveAttribute('data-status', 'success');
  await expect(card.locator('.run-status')).toHaveText('成功');
  await expect(card.locator('.run-duration')).toHaveText(/^\d+ ms$/);
  await expect(card).toContainText('全体実行');
  await expect(row.getByRole('button', { name: '削除', exact: true })).toHaveAttribute('title', '削除');

  await card.click();
  await expect(card).toHaveAttribute('aria-current', 'true');
  const replay = dialog.getByRole('region', { name: '実行リプレイ' });
  await expect(replay.getByRole('heading', { name: /^リプレイ · / })).toBeFocused();
  await expect(replay).toContainText('記録を読むだけで、ノードは実行しません');
  await expect(replay.locator('.replay-head').getByRole('button', { name: 'エディタへコピー' })).toBeVisible();
  await expect(replay.locator('.replay-stepper [aria-live]')).toContainText('タスク 1 / 2');
  await expect(dialog.getByText('実行を選ぶとリプレイを表示します。')).toBeHidden();

  // Dialog button styles leave the recorded canvas's node cards at their canvas size.
  const node = replay.locator('.replay-graph .node-card').first();
  await expect(node).toHaveCSS('display', 'grid');
  await expect(node).toHaveCSS('height', '72px');

  const [list, pane] = await Promise.all([dialog.locator('.history-runs').boundingBox(), replay.boundingBox()]);
  expect(list!.x + list!.width).toBeLessThanOrEqual(pane!.x + 1);
  const panels = await replay.locator('.replay-data > .data-panel').all();
  const [input, output] = await Promise.all(panels.map(panel => panel.boundingBox()));
  expect(input!.x).toBeLessThan(output!.x);
  expect(Math.abs(input!.y - output!.y)).toBeLessThan(1);

  // Choosing another run moves the highlight.
  const other = dialog.getByRole('listitem').filter({ hasText: 'second' }).getByRole('button', { name: /^リプレイ/ });
  await other.click();
  await expect(other).toHaveAttribute('aria-current', 'true');
  await expect(card).not.toHaveAttribute('aria-current');
});

test('stacks the runs above the replay on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const dialog = await openHistory(page);
  await dialog.getByRole('listitem').first().getByRole('button', { name: /^リプレイ/ }).click();
  const box = (await dialog.boundingBox())!;
  expect(box.x).toBeLessThan(1);
  expect(box.width).toBeGreaterThan(375 - 2);
  const [list, pane] = await Promise.all([dialog.locator('.history-runs').boundingBox(),
    dialog.getByRole('region', { name: '実行リプレイ' }).boundingBox()]);
  expect(list!.y + list!.height).toBeLessThanOrEqual(pane!.y + 1);
});
