import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { openReminderRuntime } from '../../../examples/automation-runtime.mjs';
import { reminderWorkflow } from '../../../examples/automation-wait.mjs';
import { permissions } from '../automation-catalog.ts';
import { rules, sampleFields } from '../automation-rules.ts';
import { configureReminder } from './reminder.ts';

test('run a browser publication, restore v1 and resume the original v2 wait after restart', async ({ page }, info) => {
  const directory = info.outputPath('host');
  mkdirSync(directory, { recursive: true });
  const scope = { organization: 'demo', project: 'sample' };
  const start = Date.parse('2026-05-01T10:00:00Z');
  const minute = 60_000;
  let time = start;
  const open = () => openReminderRuntime({ directory, ...scope, now: () => time });
  let runtime = open();
  async function restart(minutes) {
    await runtime.close();
    time = start + minutes * minute;
    runtime = open();
  }
  const state = run => runtime.host.receipt(run.runId).state;
  const notifications = () => runtime.app.db.prepare('SELECT payload FROM notifications').all().map(r => JSON.parse(r.payload));
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('draflow-demo-automation-custom')));
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('dialog');
  async function publish(revision) {
    await button('公開する').click();
    await expect(page.locator('#host-status')).toContainText('v' + revision + ' を公開しました');
    return (await stored()).published.at(-1);
  }
  // The test bridges only the published definition. Catalog, rules and grants come from the host.
  const deliver = (definition, event) => runtime.app.deliver(runtime.host, {
    definition, catalog: permissions('normal'), rules,
  }, event);

  try {
    runtime.host.activate('reminder', runtime.host.publish(reminderWorkflow()));
    runtime.app.setNotifyPermission('custom', true);
    await page.goto('/automation.html?blank');
    await configureReminder(page, 'direct');
    await button('下書きを保存').click();
    const before = await stored();
    const requests = [];
    const observe = request => requests.push(request.url());
    page.on('request', observe);
    await button('下書きを試す').click();
    await button('期限まで進める').click();
    await expect(panel.locator('.result')).toContainText('試行完了 · 操作予定 1件');
    await panel.getByLabel('待機中のイベント').selectOption({ label: '返信が届いた' });
    await button('期限まで進める').click();
    await expect(panel.locator('.result')).toContainText('見送り · 操作予定 0件');
    await page.keyboard.press('Escape');
    page.off('request', observe);
    expect(requests).toEqual([]);
    expect(await stored()).toEqual(before);
    for (const table of ['current_entries', 'reminders', 'reminder_stops', 'reminder_rejections', 'notifications', 'reminder_audit']) {
      expect(runtime.app.db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n).toBe(0);
    }

    const v1 = await publish(1);
    await page.getByLabel('待ち時間', { exact: true }).fill('90');
    await page.getByLabel('案内文の固定値').selectOption({ label: '再確認のお願い' });
    const v2 = await publish(2);
    const fields = sampleFields('entered', 'normal');
    const entry = { ...scope, event: 'entered', eventId: 'one', occurredAt: start, fields, parentRunId: null };
    runtime.app.setCurrent(fields.record, { entryId: entry.eventId, fields });
    const run = await deliver(v2, entry);
    await expect.poll(() => state(run)).toBe('waiting');

    await button('公開履歴').click();
    await expect(panel.getByRole('table')).toContainText('45分');
    await expect(panel.getByRole('table')).toContainText('90分');
    await button('下書きに復元').click();
    expect((await stored()).published).toEqual([v1, v2]);
    const v3 = await publish(3);
    await page.reload();
    expect(v3).toEqual({ ...v1, revision: 3 });
    expect(await stored()).toMatchObject({ published: [v1, v2, v3], restoredFrom: { 3: 1 } });

    await restart(45);
    const replay = await deliver(v3, entry);
    expect(replay.runId).toBe(run.runId);
    expect(replay.schedule.definition).toEqual(v2);
    expect(replay.schedule.dueAt).toBe(start + 90 * minute);
    await expect.poll(() => state(run)).toBe('waiting');
    expect(notifications()).toEqual([]);
    await restart(90);
    await expect.poll(() => state(run)).toBe('finished');
    const queued = [{ to: fields.owner, template: 'followup', priority: false }];
    expect(notifications()).toEqual(queued);

    // No cancellation message arrives. Recheck the actual record at the new deadline.
    runtime.app.setCurrent(fields.record, { entryId: 'two', fields });
    const next = await deliver(v3, { ...entry, eventId: 'two', occurredAt: time });
    expect(next.schedule.dueAt).toBe(start + 135 * minute);
    await expect.poll(() => state(next)).toBe('waiting');
    runtime.app.setCurrent(fields.record, { entryId: 'two', fields: { ...fields, pending: false } });
    await restart(135);
    await expect.poll(() => state(next)).toBe('finished');
    // An entry rejected at intake must not become eligible under a later publication.
    const rejected = { ...entry, eventId: 'three', occurredAt: time, fields: { ...fields, pending: false } };
    runtime.app.setCurrent(fields.record, { entryId: rejected.eventId, fields: rejected.fields });
    const skipped = await deliver(v3, rejected);
    expect(skipped).toMatchObject({ status: 'skipped', reason: 'condition_failed', revision: 3 });
    await page.getByLabel('実行条件', { exact: true }).selectOption({ label: '条件なし' });
    await page.getByLabel('期限時の再判定', { exact: true }).selectOption({ label: '条件なし' });
    const v4 = await publish(4);
    await restart(181);
    expect(await deliver(v4, rejected)).toEqual(skipped);
    expect(runtime.app.db.prepare('SELECT COUNT(*) AS n FROM reminders').get().n).toBe(2);
    expect(notifications()).toEqual(queued);
    expect(runtime.app.db.prepare('SELECT revision, outcome FROM reminder_audit ORDER BY rowid').all()).toEqual([
      { revision: 2, outcome: 'queued' }, { revision: 3, outcome: 'recheck_failed' },
      { revision: 3, outcome: 'condition_failed' },
    ]);
  } finally {
    await runtime.close();
  }
});
