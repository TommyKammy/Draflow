import { expect, test, type Page } from '@playwright/test';
import type {} from '@draflow/element/define';

// Manual → Set(color) → If(color equals green), built from the demo's Manual → Set sample.
async function load(page: Page, color: string) {
  await page.evaluate(color => {
    const editor = document.querySelector('draflow-editor')!;
    const sample = editor.workflow!;
    const [manual, set] = sample.nodes;
    const branch = {
      ...set!, id: 'if', name: 'If', type: 'draflow.if', typeVersion: 1,
      position: { x: set!.position.x + 240, y: set!.position.y },
      parameters: { conditions: { combinator: 'and', conditions: [{ left: '={{ $json.color }}', operator: 'equals', right: 'green' }] } },
    };
    editor.workflow = {
      ...sample,
      nodes: [manual!, { ...set!, parameters: { mode: 'manual', includeOtherFields: false, assignments: [{ name: 'color', value: color }] } }, branch],
      connections: [
        sample.connections[0]!,
        { id: 'set-if', from: { node: set!.id, port: 'main', index: 0 }, to: { node: 'if', port: 'main', index: 0 } },
      ],
    };
  }, color);
}

test('shows which If branch each run took on the canvas and in the output summary', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
  const tallies = page.locator('.node-card[data-node-id="if"] .port-count');
  const status = page.locator('draflow-editor').getByRole('status').filter({ hasText: /^If · / });

  await load(page, 'green');
  await expect(tallies.first()).toBeHidden();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await expect(tallies).toHaveText(['True 1', 'False 0']);
  await expect(tallies.nth(1)).toHaveAttribute('data-count', '0');
  await expect(status).toHaveText('If · True 1件 · False 0件');

  await load(page, 'blue');
  await expect(tallies.first()).toBeHidden();
  await page.getByRole('button', { name: '実行', exact: true }).click();
  await expect(tallies).toHaveText(['True 0', 'False 1']);
  await expect(status).toHaveText('If · True 0件 · False 1件');
  await expect(page.locator('draflow-editor').locator('pre').filter({ hasText: '"False"' })).toContainText('"blue"');

  // The details dialog names each port alongside its slot.
  await page.locator('.node-card[data-node-id="if"]').dblclick();
  const dialog = page.getByRole('dialog');
  const outputPort = dialog.getByLabel('出力ポート');
  await expect(outputPort.locator('option')).toHaveText(['True · main[0] · 0', 'False · main[1] · 1']);
  await expect(outputPort).toHaveValue('1');
});
