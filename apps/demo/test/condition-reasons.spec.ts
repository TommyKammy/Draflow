import { expect, test } from '@playwright/test';
import type {} from '@draflow/element/define';

// Manual → Set(color: blue) → If, whose left operand is missing its leading "=".
test('explains why If took a branch and flags text that looks like an expression', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
  await page.evaluate(() => {
    const editor = document.querySelector('draflow-editor')!;
    const sample = editor.workflow!;
    const [manual, set] = sample.nodes;
    editor.workflow = {
      ...sample,
      nodes: [manual!, { ...set!, parameters: { mode: 'manual', includeOtherFields: false, assignments: [{ name: 'color', value: 'blue' }] } }, {
        ...set!, id: 'if', name: 'If', type: 'draflow.if', typeVersion: 1,
        position: { x: set!.position.x + 240, y: set!.position.y },
        parameters: { conditions: { combinator: 'and', conditions: [{ left: '$json.color', operator: 'equals', right: 'blue' }] } },
      }],
      connections: [
        sample.connections[0]!,
        { id: 'set-if', from: { node: set!.id, port: 'main', index: 0 }, to: { node: 'if', port: 'main', index: 0 } },
      ],
    };
  });
  const literal = 'この値は文字列のまま使われます。式として評価するには ={{ $json.color }} と書いてください。';
  const card = page.locator('.node-card[data-node-id="if"]');
  const dialog = page.getByRole('dialog');
  const reasons = dialog.locator('.task-hints');

  // Before running, the editor already warns about the literal left operand.
  await card.dblclick();
  const left = dialog.getByLabel('左辺', { exact: true });
  await expect(dialog.locator('small[data-hint=literal-expression]')).toHaveText(literal);
  await expect(reasons).toBeHidden();

  await dialog.getByRole('button', { name: 'このノードを実行' }).click();
  await expect(reasons.getByRole('heading', { name: '条件の評価' })).toBeVisible();
  await expect(reasons.locator(':scope > ol > li > strong')).toHaveText('アイテム 1 → False');
  const row = reasons.locator('li[data-passed]');
  await expect(row).toContainText('"$json.color" 等しい "blue" → 偽');
  await expect(row.locator('small[data-hint=literal-expression]')).toHaveText(literal);

  // Adding only "=" still leaves literal text, so the full syntax is still suggested.
  await left.fill('=$json.color');
  await expect(dialog.locator('small[data-hint=literal-expression]').first()).toHaveText(literal);

  // Fixing the operand clears the warning, and the rerun explains the True branch with the resolved value.
  await left.fill('={{ $json.color }}');
  await expect(dialog.locator('small[data-hint=literal-expression]')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'このノードを実行' }).click();
  await expect(reasons.locator(':scope > ol > li > strong')).toHaveText('アイテム 1 → True');
  await expect(row).toHaveText('"blue" 等しい "blue" → 真');
});
