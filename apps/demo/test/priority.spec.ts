import { expect, test } from '@playwright/test';
import type {} from '@draflow/element/define';

test('runs the weekday demo, inspects each branch and connects the fallback', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('ワークフローを選択').selectOption('priority');
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(page.getByRole('heading', { name: '優先度で振り分け' })).toBeVisible();
  const dialog = page.getByRole('dialog');
  const close = dialog.getByRole('button', { name: '閉じる', exact: true });
  await page.locator('[data-node-id=timer]').dblclick();
  await expect(dialog.getByLabel('Cron 式')).toHaveValue('*/15 9-17 * * MON-FRI');
  await expect(dialog.getByLabel('タイムゾーン')).toHaveValue('Asia/Tokyo');
  await close.click();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  const card = page.locator('[data-node-id=switch]');
  const counts = card.locator('.port-count');
  await expect(counts).toHaveText(['条件 1 1', '条件 2 1', '条件 3 1', 'その他 1']);
  const boxes = await counts.evaluateAll(elements => elements.map(e => e.getBoundingClientRect().toJSON()));
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i].top).toBeGreaterThanOrEqual(boxes[i - 1].bottom - 0.1);
    expect(boxes[i].right).toBeLessThan(page.viewportSize()!.width);
  }
  await card.dblclick();
  await expect(dialog.locator('.task-hints strong')).toHaveText([
    'アイテム 1 → 条件 1', 'アイテム 2 → 条件 2', 'アイテム 3 → 条件 3', 'アイテム 4 → その他',
  ]);
  for (const [slot, id] of ['A', 'B', 'E', 'D'].entries()) {
    await dialog.getByLabel('出力ポート').selectOption(String(slot));
    await expect(dialog.locator('.details-output pre')).toContainText('"id": "' + id + '"');
  }
  await close.click();
  await card.locator('.output[data-index="3"]').click();
  await dialog.getByRole('searchbox').fill('件数');
  await dialog.getByRole('button', { name: 'Limit', exact: true }).click();
  const edge = await page.evaluate(() => document.querySelector('draflow-editor')!.workflow!.connections.at(-1));
  expect(edge?.from).toEqual({ node: 'switch', port: 'main', index: 3 });
});

test('maps a sort key, edits the limit and restores the changes after reload', async ({ page }) => {
  await page.goto('/?example=priority');
  const dialog = page.getByRole('dialog');
  const close = dialog.getByRole('button', { name: '閉じる', exact: true });
  await page.locator('[data-node-id=sort]').dblclick();
  await dialog.getByRole('button', { name: '上流ノードを実行' }).click();
  await dialog.getByRole('button', { name: 'data.id', exact: true }).click();
  await dialog.getByRole('button', { name: '挿入先 フィールドパス' }).click();
  await expect(dialog.getByLabel('フィールドパス', { exact: true })).toHaveValue('data.id');
  await dialog.getByLabel('並び順', { exact: true }).selectOption('asc');
  await close.click();
  await page.locator('[data-node-id=limit]').dblclick();
  await dialog.getByLabel('最大件数', { exact: true }).fill('2');
  await dialog.getByLabel('残す位置', { exact: true }).selectOption('last');
  await close.click();
  await expect(page.getByText('保存済み', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-node-id=switch]')).toBeVisible();
  const result = await page.evaluate(async () => {
    const r = await document.querySelector('draflow-editor')!.run().done;
    return r.runData.limit![0]!.output!.main![0]!.map(i => i.json.data);
  });
  expect(result).toEqual([{ id: 'D', score: 48 }, { id: 'E', score: 76 }]);
});

test('finds all new nodes using Japanese search terms', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'ノードを追加', exact: true }).click();
  const dialog = page.getByRole('dialog');
  for (const [term, name] of [['分岐', 'Switch'], ['並べ替え', 'Sort'], ['件数', 'Limit'], ['重複', 'Remove Duplicates']] as const) {
    await dialog.getByRole('searchbox').fill(term);
    await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
  }
});
