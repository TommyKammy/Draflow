import { test, expect } from '@playwright/test';
import type { AutomationEditorElement } from '@draflow/automation-editor';

test('compares reminder delivery and cancellation locally without changing the draft or saving anything', async ({ page }) => {
  await page.goto('/automation.html');
  await page.getByRole('button', { name: '公開する' }).click();
  await expect(page.locator('#host-status')).toContainText('v1 を公開しました');
  await page.getByLabel('待ち時間', { exact: true }).fill('2');
  const snapshot = () => page.locator('draflow-automation-editor').evaluate((el: AutomationEditorElement) => ({
    draft: el.definition, storage: { ...localStorage },
  }));
  const before = await snapshot();
  const requests: string[] = [];
  page.on('request', r => requests.push(r.url()));
  await page.evaluate(() => {
    const fail = () => { document.body.dataset.trialWrite = 'yes'; throw Error('unexpected storage change'); };
    Storage.prototype.setItem = Storage.prototype.removeItem = Storage.prototype.clear = fail;
  });
  await page.getByRole('button', { name: '下書きを試す' }).click();
  const panel = page.getByRole('dialog');
  const result = panel.locator('.result');
  const advance = panel.getByRole('button', { name: '期限まで進める' });
  await panel.getByLabel('開始時刻').fill('2026-05-01T10:00');
  await panel.getByLabel('起点の担当者 ID').fill('employee-9');
  await panel.getByLabel('仮想時計の経過分数').fill('90');
  await panel.getByText('指定時刻で試す').click();
  await expect(result).toContainText('待機中');
  await expect(result).toContainText('12:00:00');
  await advance.click();
  await expect(result).toContainText('試行完了 · 操作予定 1件');
  await expect(result).toContainText('実際の送信 0件');
  await expect(result).toContainText('employee-9');
  await expect(result).toContainText('確認のお願い');
  await expect(result).toContainText('期限時の確認');
  await panel.getByLabel('待機中のイベント').selectOption({ label: '返信が届いた' });
  await advance.click();
  await expect(result).toContainText('見送り · 操作予定 0件');
  await expect(result).toContainText('前回　試行完了');
  await expect(result).toContainText('取り消しイベント');
  await panel.getByLabel('待機中のイベント').selectOption({ label: '状態を変更' });
  await panel.getByLabel('変更後の確認待ち').selectOption({ label: 'いいえ' });
  await advance.click();
  await expect(result).toContainText('期限時の条件が成立しませんでした');
  await expect(result).toContainText('不成立');
  await panel.getByLabel('待機中のイベント').selectOption({ label: '変更なし' });
  await panel.getByLabel('模擬応答').selectOption({ label: '応答なし' });
  await advance.click();
  await expect(result.getByRole('alert')).toContainText('操作で停止');
  await expect(result.getByRole('alert')).toContainText('模擬応答がありません');
  await page.keyboard.press('Escape');
  expect(await snapshot()).toEqual(before);
  expect(requests).toEqual([]);
  await expect(page.locator('body')).not.toHaveAttribute('data-trial-write', 'yes');
});

test('trial refuses pending inputs and fits the mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto('/automation.html');
  const open = page.getByRole('button', { name: '下書きを試す' });
  await page.getByLabel('待ち時間', { exact: true }).fill('-');
  await open.click();
  await expect(page.getByRole('dialog')).toContainText('未確定の入力');
  await page.keyboard.press('Escape');
  await page.getByLabel('待ち時間', { exact: true }).fill('1');
  await open.click();
  await page.getByText('期限まで進める').click();
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('試行完了');
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('the trial accepts an empty required string but rejects an empty wait key', async ({ page }) => {
  await page.goto('/automation.html');
  await page.getByRole('button', { name: '下書きを試す' }).click();
  const panel = page.getByRole('dialog');
  const advance = panel.getByRole('button', { name: '期限まで進める' });
  await panel.getByLabel('起点の担当者 ID').fill('');
  await advance.click();
  await expect(panel.locator('.result')).toContainText('試行完了 · 操作予定 1件');
  await expect(panel.locator('dt', { hasText: '宛先' }).locator('+ dd')).toHaveText('""');
  await panel.getByLabel('起点のレコード ID').fill('');
  await advance.click();
  await expect(panel.getByRole('alert')).toContainText('イベントの入力値や引数を確認してください');
  await expect(panel.locator('.plan')).toHaveCount(0);
});

test('points to the invalid intermediate state before the virtual deadline', async ({ page }) => {
  await page.goto('/automation.html');
  await page.getByRole('button', { name: '下書きを試す' }).click();
  const panel = page.getByRole('dialog');
  await panel.getByLabel('待機中のイベント').selectOption({ label: '状態を変更' });
  await panel.getByLabel('変更後のレコード ID').fill('  ');
  await panel.getByLabel('変更までの分数').fill('1');
  await panel.getByLabel('仮想時計の経過分数').fill('2');
  await panel.getByRole('button', { name: '指定時刻で試す' }).click();
  await expect(panel.getByRole('alert')).toContainText('/changes/1/current/fields');
  await expect(panel.locator('.result')).toContainText('状態変更 · 停止');
  await expect(panel.locator('.plan')).toHaveCount(0);
});

test('an optional string can be omitted, explicitly empty or populated in a trial', async ({ page }) => {
  await page.goto('/automation.html');
  await page.locator('draflow-automation-editor').evaluate((el: AutomationEditorElement) => {
    const catalog = el.catalog;
    const notify = catalog.operations.find(o => o.id === 'notify')!;
    notify.arguments = [...notify.arguments, { id: 'note', label: 'メモ', type: 'string', required: false }];
    el.catalog = catalog;
    const draft = el.definition!;
    draft.arguments['note'] = { field: 'memo' };
    el.definition = draft;
  });
  await page.getByRole('button', { name: '下書きを試す' }).click();
  const panel = page.getByRole('dialog');
  const advance = panel.getByRole('button', { name: '期限まで進める' });
  const note = panel.locator('dt', { hasText: 'メモ' });
  await advance.click();
  await expect(panel.locator('.plan')).toBeVisible();
  await expect(note).toHaveCount(0);
  await panel.getByRole('checkbox', { name: '起点の備考を空文字として渡す' }).check();
  await advance.click();
  await expect(note.locator('+ dd')).toHaveText('""');
  await panel.getByLabel('待機中のイベント').selectOption({ label: '状態を変更' });
  await expect(panel.getByRole('checkbox', { name: '変更後の備考を空文字として渡す' })).toBeChecked();
  await panel.getByLabel('起点の備考', { exact: true }).fill('確認中\n担当者へ連絡');
  await advance.click();
  await expect(note.locator('+ dd')).toHaveJSProperty('textContent', '確認中\n担当者へ連絡');
});
