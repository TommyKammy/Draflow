import { expect, test, type Page } from '@playwright/test';
import type { AutomationEditorElement } from '@draflow/automation-editor';

const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const choose = (page: Page, name: string, choice: string) => label(page, name).selectOption({ label: choice });
const editor = (page: Page) => page.locator('draflow-automation-editor');
const draft = (page: Page) => editor(page).evaluate((el: AutomationEditorElement) => el.definition);
const save = (page: Page) => page.getByRole('button', { name: '下書きを保存' });
const publish = (page: Page) => page.getByRole('button', { name: '公開する' });

test('creates a delayed reminder without expressions, saves, edits and publishes through the host', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: '自動化' }).click();
  await page.getByRole('link', { name: '空の定義から作成' }).click();
  await expect(publish(page)).toBeDisabled();
  await label(page, '起点イベント').focus();
  await choose(page, '起点イベント', '確認待ちになった');
  await expect(label(page, '起点イベント')).toBeFocused();
  await choose(page, '実行条件', '確認待ちが続いている · v2');
  await choose(page, '実行時期', '一定時間後に実行');
  await label(page, '待ち時間').fill('45');
  await choose(page, '単位', '分');
  await choose(page, '待機対象', 'レコード ID');
  await choose(page, '取り消しイベント', '返信が届いた');
  await choose(page, '取り消し対象', 'レコード ID');
  await choose(page, '取り消し条件', '担当者からの返信 · v1');
  await choose(page, '期限時の再判定', '確認待ちが続いている · v2');
  await choose(page, '操作', '案内を送る');
  await choose(page, 'ワークフロー', '案内の送信 · v3');
  await choose(page, '宛先（必須）', '入力項目');
  const sources = label(page, '宛先の入力項目');
  await expect(sources.locator('option')).toHaveText(['選んでください', 'レコード ID', '担当者 ID']);
  await choose(page, '宛先の入力項目', '担当者 ID');
  await choose(page, '案内文（必須）', '固定値');
  await choose(page, '案内文の固定値', '確認のお願い');
  await choose(page, '優先通知', '固定値');
  await expect(publish(page)).toBeDisabled();
  await choose(page, '優先通知の固定値', 'いいえ');
  const reminder = await draft(page);
  expect(reminder).toMatchObject({
    event: 'entered', condition: { id: 'pending', revision: 2, contentDigest: 'sha256:demo-pending' },
    wait: { afterMs: 2700000, key: 'record', cancel: { event: 'reply', key: 'record', condition: { id: 'answered' } },
      recheck: { id: 'pending', revision: 2 } },
    operation: 'notify', workflow: { id: 'send', revision: 3 },
    arguments: { to: { field: 'owner' }, template: { value: 'first' }, priority: { value: false } },
  });
  await save(page).click();
  await page.reload();
  expect(await draft(page)).toEqual(reminder);
  await label(page, '待ち時間').fill('60');
  await publish(page).click();
  await expect(page.locator('#host-status')).toContainText('v1 を公開しました');
  await page.reload();
  expect(await draft(page)).toMatchObject({ revision: 2, wait: { afterMs: 3600000 } });
  await expect(page.locator('#host-status')).toContainText('公開中 v1');
});

test('repairs expired choices and changed field types without silently changing the saved draft', async ({ page }) => {
  await page.goto('/automation.html');
  await save(page).click();
  const original = await draft(page);
  await choose(page, 'ホスト設定', '案内文を廃止');
  await page.reload();
  expect(await draft(page)).toEqual(original);
  const template = label(page, '案内文の固定値');
  await expect(template).toHaveAttribute('aria-invalid', 'true');
  await expect(template).toHaveAccessibleDescription(/選択肢/);
  await expect(publish(page)).toBeDisabled();
  await choose(page, '案内文の固定値', '再確認のお願い');
  await expect(publish(page)).toBeEnabled();
  await choose(page, 'ホスト設定', '項目の型を変更');
  await expect(label(page, '宛先の入力項目')).toHaveAccessibleDescription(/型が合いません/);
  await expect(publish(page)).toBeDisabled();
  await choose(page, '宛先の入力項目', 'レコード ID');
  // A changed input schema must not silently repin an existing draft.
  expect((await draft(page))!.condition).toEqual(original!.condition);
  await expect(label(page, '実行条件')).toHaveAttribute('aria-invalid', 'true');
  await expect(label(page, '期限時の再判定')).toHaveAttribute('aria-invalid', 'true');
  await choose(page, '実行条件', '確認待ちが続いている · v3');
  await expect(publish(page)).toBeDisabled();
  await choose(page, '期限時の再判定', '確認待ちが続いている · v3');
  await save(page).click();
  await page.reload();
  await expect(publish(page)).toBeEnabled();
  expect((await draft(page))!.arguments).toEqual({ to: { field: 'record' }, template: { value: 'followup' } });
  const numeric = { id: 'pending', revision: 3, contentDigest: 'sha256:demo-pending-v3' };
  expect(await draft(page)).toMatchObject({ condition: numeric, wait: { recheck: numeric } });
  await page.getByRole('button', { name: '下書きを試す' }).click();
  const trial = page.getByRole('dialog');
  await expect(trial.getByLabel('起点の担当者 ID')).toHaveValue('8');
  await trial.getByRole('button', { name: '期限まで進める' }).click();
  await expect(trial).toContainText('試行完了 · 操作予定 1件');
  await page.keyboard.press('Escape');
  await publish(page).click();
  await expect(page.locator('#host-status')).toContainText('v1 を公開しました');
  await choose(page, 'ホスト設定', '閲覧のみ');
  await expect(publish(page)).toBeDisabled();
  await expect(save(page)).toBeDisabled();
  await expect(label(page, '起点イベント')).toBeDisabled();
});

test('preserves incomplete numbers, switches operations and handles narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto('/automation.html');
  await label(page, '待ち時間').fill('1.5');
  await choose(page, '単位', '分');
  await expect(label(page, '待ち時間')).toHaveValue('1.5');
  await expect(save(page)).toBeDisabled();
  await choose(page, '実行時期', 'すぐに実行');
  await choose(page, '操作', '状態を変更する');
  expect((await draft(page))!.arguments).toEqual({});
  expect((await draft(page))!.workflow).toBeUndefined();
  await choose(page, 'レコード ID（必須）', '固定値');
  await label(page, 'レコード IDの固定値').fill('R-14');
  await choose(page, '変更先（必須）', '固定値');
  await choose(page, '変更先の固定値', '確認済み');
  await choose(page, '確認回数', '固定値');
  await label(page, '確認回数の固定値').fill('9007199254740993');
  await expect(save(page)).toBeDisabled();
  await expect(publish(page)).toBeDisabled();
  await label(page, '確認回数の固定値').fill('0');
  await save(page).click();
  await page.reload();
  expect((await draft(page))!.arguments).toEqual({ record: { value: 'R-14' }, state: { value: 'done' }, count: { value: 0 } });
  await expect(publish(page)).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('keeps the original pinned digest until repaired and lets the host refuse publication', async ({ page }) => {
  await page.goto('/automation.html');
  await editor(page).evaluate((el: AutomationEditorElement) => {
    const catalog = el.catalog;
    catalog.events[0]!.rules![0]!.contentDigest = 'sha256:other';
    el.catalog = catalog;
  });
  await expect(label(page, '実行条件')).toHaveAttribute('aria-invalid', 'true');
  await expect(label(page, '期限時の再判定')).toHaveAttribute('aria-invalid', 'true');
  await expect(publish(page)).toBeDisabled();
  await choose(page, '実行条件', '確認待ちが続いている · v2');
  await choose(page, '期限時の再判定', '条件なし');
  await publish(page).click();
  await expect(page.locator('#host-status')).toContainText('公開できません');
  expect(await page.evaluate(() => localStorage.getItem('draflow-demo-automation-reminder'))).toBeNull();
});
