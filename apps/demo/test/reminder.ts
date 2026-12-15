import { expect, type Page } from '@playwright/test';

export const label = (page: Page, name: string) => page.getByLabel(name, { exact: true });
export const choose = (page: Page, name: string, choice: string) => label(page, name).selectOption({ label: choice });
export const publish = (page: Page) => page.getByRole('button', { name: '公開する' });

export async function configureReminder(page: Page, route: 'workflow' | 'direct') {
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
  if (route === 'workflow') await choose(page, 'ワークフロー', '案内の送信 · v3');
  await choose(page, '宛先（必須）', '入力項目');
  const sources = label(page, '宛先の入力項目');
  await expect(sources.locator('option')).toHaveText(['選んでください', 'レコード ID', '担当者 ID']);
  await choose(page, '宛先の入力項目', '担当者 ID');
  await choose(page, '案内文（必須）', '固定値');
  await choose(page, '案内文の固定値', '確認のお願い');
  await choose(page, '優先通知', '固定値');
  await expect(publish(page)).toBeDisabled();
  await choose(page, '優先通知の固定値', 'いいえ');
}
