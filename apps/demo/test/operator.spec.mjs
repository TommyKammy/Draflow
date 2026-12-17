import { test, expect } from '@playwright/test';
import { NodeRegistry } from '@draflow/core';
import { standardNodes } from '@draflow/nodes';
import { NodeHost } from '../../server/dist/host.js';
import { approvalFlow, approvalNode, trigger } from '../../server/test/operator-approval-fixture.mjs';
import { publish as publishCompensations } from '../../server/test/compensation-fixture.mjs';
import { createOperatorServer } from '../../server/dist/operator-http.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

function hostOptions(organization) {
  const connectionString = process.env.DRAFLOW_TEST_POSTGRES;
  return {
    organization,
    registry: new NodeRegistry().registerAll(standardNodes),
    ...(connectionString && { shared: { organization, connectionString, pollMs: 50 } }),
  };
}

test('a viewer can follow a failed approval query and a pending cancellation', async ({ page }) => {
  const organization = randomUUID();
  const token = randomUUID();
  const options = hostOptions(organization);
  let available = false;
  const h = new NodeHost(':memory:', {
    ...options,
    registry: options.registry.registerAll([trigger, approvalNode]),
    approvalQueryMs: 50,
    approvals: {
      create: async () => ({ status: 'created', requestId: 'request-42' }),
      query: async () => { throw Error('private diagnostic'); },
      cancel: async () => {
        if (!available) throw Error('private diagnostic');
        return { status: 'canceled' };
      },
    },
  });
  const srv = createOperatorServer([h], () => [
    { organization, actor: 'viewer', role: 'viewer', grants: [], sha256: createHash('sha256').update(token).digest('hex') },
  ]);
  try {
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    h.activate('approval', h.publish(approvalFlow));
    const id = h.accept('approval', 'a', { key: randomUUID(), items: [{ json: { operationId: randomUUID() } }] });
    await page.goto('http://127.0.0.1:' + srv.address().port + '/operator/');
    await page.getByLabel('組織 ID').fill(organization);
    await page.getByLabel('アクセストークン').fill(token);
    await page.getByRole('button', { name: 'ログイン' }).click();
    await page.getByRole('link', { name: '照会に失敗した実行' }).press('Enter');
    const record = page.locator('#record');
    await expect(record).toContainText(id);
    await expect(record).toContainText('request-42');
    await expect(record).toContainText(/連続照会失敗\s+[1-9]/);
    h.cancel(id);
    const pending = page.getByRole('link', { name: '取消を伝播中の実行' });
    await pending.click();
    await expect(record).toContainText('取消の伝播　伝播中');
    available = true;
    await expect(pending).toHaveCount(0);
    await page.getByRole('button', { name: '詳細を更新' }).click();
    await expect(record).toContainText('取消の伝播　確認済み');
    await expect(page.locator('body')).not.toContainText('private diagnostic');
  } finally {
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
    await h.close();
  }
});

test('operators reconcile the same delivery in two tabs; a viewer can inspect the outcome', async ({
  context,
}) => {
  const organization = randomUUID();
  const grants = ['operator', 'operator', 'viewer'].map((role, i) => ({
    organization,
    role,
    actor: 'person' + i,
    token: randomUUID(),
    grants: role === 'operator' ? ['reconcile'] : [],
  }));
  let sends = 0;
  const h = new NodeHost(':memory:', {
    ...hostOptions(organization),
    fetch: async () => {
      sends++;
      throw Error('private response');
    },
  });
  const srv = createOperatorServer([h], () =>
    grants.map(({ token, ...p }) => ({ ...p, sha256: createHash('sha256').update(token).digest('hex') })),
  );
  try {
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + srv.address().port + '/operator/';
    const flow = JSON.parse(readFileSync(new URL('../../../examples/order-import.json', import.meta.url)));
    flow.nodes[1] = {
      ...flow.nodes[1],
      type: 'draflow.httpRequest',
      typeVersion: 2,
      parameters: { method: 'POST', url: 'https://upstream.test/order', delivery: 'manual' },
    };
    h.activate(flow.id, h.publish(flow));
    const id = h.accept(flow.id, 'schedule', { items: [{ json: { value: 'private order' } }] });
    await expect.poll(() => h.receipt(id).state).toBe('review');
    const pages = [];
    for (const account of grants) {
      const p = await context.newPage();
      pages.push(p);
      if (account.role === 'viewer') {
        await p.route(
          '**/api?op=metrics',
          (route) =>
            route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: '{}',
            }),
          { times: 1 },
        );
      }
      await p.goto(url);
      await p.getByLabel('組織 ID').fill(organization);
      await p.getByLabel('アクセストークン').fill(account.token);
      const [session] = await Promise.all([
        p.waitForResponse((response) => new URL(response.url()).searchParams.get('op') === 'session'),
        p.getByRole('button', { name: 'ログイン' }).click(),
      ]);
      expect(session.status()).toBe(200);
      await p.getByRole('combobox', { name: '状態', exact: true }).selectOption('review');
      await p.getByRole('button', { name: '検索', exact: true }).press('Enter');
      await p.getByRole('link', { name: flow.id, exact: true }).press('Enter');
      await expect(p.getByRole('heading', { name: '実行詳細' })).toBeFocused();
    }
    const [first, second, viewer] = pages;
    await expect(viewer.getByRole('region', { name: '稼働状況' })).toContainText('最終ハートビート');
    await expect(viewer.getByRole('region', { name: '稼働状況' })).toContainText('承認待ち0 件');
    await expect(viewer.locator('#monitorError')).toBeHidden();
    await expect(viewer.locator('#record')).toContainText('外部操作の結果が不明');
    await expect(viewer.getByRole('button', { name: '配送結果を照合' })).toHaveCount(0);
    await second.getByRole('combobox', { name: '受信先の確認結果' }).selectOption('notApplied');
    await first.getByRole('button', { name: '配送結果を照合' }).press('Enter');
    await expect(first.getByRole('status')).toContainText('操作を記録');
    await second.getByRole('button', { name: '配送結果を照合' }).press('Enter');
    await expect(second.getByRole('status')).toContainText('最新の状態');
    await expect(second.getByRole('button', { name: '配送結果を照合' })).toHaveCount(0);
    await expect.poll(() => h.receipt(id).outcome).toBe('success');
    await viewer.getByRole('button', { name: '詳細を更新' }).press('Enter');
    await expect(viewer.locator('#record')).toContainText('成功');
    await first.reload();
    expect(sends).toBe(1);
    expect(
      h
        .operate(grants[0], { op: 'audit' })
        .filter((a) => a.action === 'reconcile' && JSON.parse(a.result) === true),
    ).toHaveLength(1);
    await expect(viewer.locator('body')).not.toContainText('private order');
  } finally {
    await new Promise((r) => {
      srv.close(r);
      srv.closeAllConnections();
    });
    await h.close();
  }
});

test('an operator refreshing an expired event wait sees the deadline and can still cancel', async ({ page }) => {
  const organization = randomUUID(), token = randomUUID();
  let now = Date.now();
  const dueAt = now + 60000;
  const h = new NodeHost(':memory:', {
    ...hostOptions(organization),
    scheduleClock: { now: () => now, arm: () => () => {} },
  });
  const srv = createOperatorServer([h], () => [{
    organization, actor: 'oncall', role: 'operator', sha256: createHash('sha256').update(token).digest('hex'),
  }]);
  try {
    const flow = JSON.parse(readFileSync(new URL('../../../examples/order-import.json', import.meta.url)));
    flow.nodes[1] = { ...flow.nodes[1], type: 'draflow.wait', typeVersion: 1, parameters: { mode: 'event', dueAt } };
    h.activate(flow.id, h.publish(flow));
    const id = h.accept(flow.id, 'schedule', { items: [{ json: {} }] });
    await expect.poll(() => h.receipt(id).state).toBe('waiting');
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    await page.goto('http://127.0.0.1:' + srv.address().port + '/operator/');
    await page.getByLabel('組織 ID').fill(organization);
    await page.getByLabel('アクセストークン').fill(token);
    await page.getByLabel('アクセストークン').press('Enter');
    await page.getByRole('link', { name: flow.id, exact: true }).press('Enter');
    const resume = page.getByRole('button', { name: '待機を再開' });
    await expect(resume).toBeVisible();
    now = dueAt;
    await resume.press('Enter');
    await expect(page.getByRole('status')).toContainText('最新の状態');
    await expect(resume).toHaveCount(0);
    await expect(page.locator('#record')).toContainText('イベントの受付期限を過ぎました');
    await page.getByRole('button', { name: '取消', exact: true }).press('Enter');
    await expect.poll(() => h.receipt(id).outcome).toBe('canceled');
  } finally {
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
    await h.close();
  }
});

test('publisher previews an order draft before publication', async ({ page }) => {
  const organization = randomUUID(), token = randomUUID();
  const grants = [{ workflowId: 'order-sync', nodeId: 'read', id: 'orders-read', origin: 'https://orders.example.test', kind: 'bearer' }];
  const h = new NodeHost(':memory:', { ...hostOptions(organization), httpAuth: { organization, grants,
    resolve() { throw Error('unexpected secret resolution'); },
  } });
  const srv = createOperatorServer([h], () => [{
    organization, actor: 'publisher', role: 'publisher', sha256: createHash('sha256').update(token).digest('hex'),
  }]);
  try {
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    await page.goto('http://127.0.0.1:' + srv.address().port + '/operator/');
    await page.getByLabel('組織 ID').fill(organization);
    await page.getByLabel('アクセストークン').fill(token);
    await page.getByLabel('アクセストークン').press('Enter');
    const previewPanel = page.getByText('公開前の影響を確認', { exact: true });
    await expect(previewPanel).toBeVisible();
    await previewPanel.press('Enter');
    const input = page.getByLabel('フロー定義（JSON）');
    const file = readFileSync(new URL('../../../examples/order-sync.json', import.meta.url));
    await input.setInputFiles({ name: 'orders.json', mimeType: 'application/json', buffer: file });
    await page.getByRole('button', { name: '影響を確認' }).press('Enter');
    const result = page.locator('#previewResult');
    await expect(result).toContainText('Order webhook');
    await expect(result).toContainText('60 秒ごと');
    await expect(result.getByText(/読み取り · GET · https:.*orders · 資格情報 orders-read/)).toHaveCount(2);
    await expect(result.getByText(/書き込み · POST · https:.*totals · 資格情報 orders-send/)).toHaveCount(2);
    const grantCheck = page.getByRole('button', { name: '下書きの送信許可を確認' });
    await grantCheck.press('Enter');
    await expect(result.getByText(/読み取り · GET .*このホストの許可設定と一致 · 資格情報 orders-read/)).toHaveCount(2);
    await expect(result.getByText(/書き込み · POST .*一致する送信許可なし · 資格情報 orders-send/)).toHaveCount(2);
    await expect(page.getByRole('status')).toContainText('このホストの送信許可を確認しました');
    const changed = JSON.parse(file);
    const read = changed.nodes.find((n) => n.id === 'read');
    delete read.credentials;
    read.parameters.authentication = 'none';
    changed.nodes.find((n) => n.id === 'send').parameters.authentication = 'none';
    await input.setInputFiles({ name: 'changed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(changed)) });
    await page.getByRole('button', { name: '影響を確認' }).press('Enter');
    await expect(result.getByText(/リダイレクト先へ送信する可能性あり/)).toHaveCount(2);
    await expect(result.getByText(/認証設定の不一致により送信不可/)).toHaveCount(2);
    await expect(result).not.toContainText('orders-send');
    await input.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') });
    await expect(result).toBeEmpty();
    await page.getByRole('button', { name: '影響を確認' }).press('Enter');
    await expect(page.getByRole('status')).toContainText('JSON 形式');
    expect(h.publish(JSON.parse(file))).toBe(1);
    h.activate(changed.id, 1);
    const compare = page.getByRole('checkbox', { name: '稼働版と比較' });
    await compare.check();
    await input.setInputFiles({ name: 'changed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(changed)) });
    await grantCheck.press('Enter');
    await expect(result).toContainText('比較元：稼働版 v1');
    await expect(result.getByText(/GET .*このホストの許可設定と一致 · 資格情報 orders-read/)).toHaveCount(2);
    await expect(result.getByText(/POST .*一致する送信許可なし · 資格情報 orders-send/)).toHaveCount(2);
    await expect(result.getByText(/資格情報なし（照合対象外）/)).toHaveCount(2);
    await expect(result.getByText(/送信不可 · POST · https:.*totals · 認証設定の不一致 · 資格情報 orders-send/)).toHaveCount(2);
    await expect(page.getByRole('status')).toContainText('稼働版との差分と送信許可');
    await expect(result.getByRole('button', { name: '比較した下書きを公開・有効化' })).toHaveCount(0);
    await page.getByRole('button', { name: '影響を確認' }).press('Enter');
    await expect(result).toContainText('比較元：稼働版 v1');
    await expect(result).toContainText('削除 · ');
    await expect(result).toContainText('資格情報 orders-read');
    await expect(result).toContainText('追加 · ');
    await expect(result).toContainText('認証設定の不一致により送信不可');
    await input.setInputFiles({ name: 'original.json', mimeType: 'application/json', buffer: file });
    await page.getByRole('button', { name: '影響を確認' }).press('Enter');
    await expect(result).toContainText('表示対象の差分はありません。');
    const release = page.getByRole('button', { name: '比較した下書きを公開・有効化' });
    const requireGrants = page.getByRole('checkbox', { name: '公開時にこのホストの組み込みHTTP送信許可を必須にする' });
    await requireGrants.check();
    await release.press('Enter');
    await expect(page.getByRole('status')).toContainText('公開を中止しました');
    await expect(compare).toBeFocused();
    expect(h.webhook('/webhook/orders').revision).toBe(1);
    h.activate(changed.id, h.publish(changed)); // Another publisher switches the baseline.
    await release.click();
    await expect(page.getByRole('status')).toContainText('比較結果が古くなりました');
    await expect(release).toHaveCount(0);
    await page.getByRole('button', { name: '影響を確認' }).click();
    await expect(result).toContainText('比較元：稼働版 v2');
    await release.click();
    await expect(page.getByRole('status')).toContainText('公開を中止しました');
    expect(h.webhook('/webhook/orders').revision).toBe(2);
    await expect(requireGrants).toBeChecked();
    grants.push({ ...grants[0], id: 'orders-send', nodeId: 'send' });
    await release.click();
    await expect(page.getByRole('status')).toContainText('v3 を公開し、有効化しました');
    expect(h.webhook('/webhook/orders').revision).toBe(3);
    const audit = h.operate({ organization, actor: 'publisher', role: 'publisher' }, { op: 'audit' });
    expect(audit.filter((row) => row.action === 'release')).toHaveLength(0);
    expect(audit.filter((row) => row.action === 'releaseWithHttpGrants').map((row) => {
      const result = JSON.parse(row.result);
      return result.status ?? result;
    }).sort((a, b) => a - b)).toEqual([3, 409, 422, 422]);
    let compensationDraft;
    publishCompensations(h, false, false, (flow) => { compensationDraft = structuredClone(flow); });
    compensationDraft.nodes[1].parameters.compensation.onFailure = true;
    await input.setInputFiles({ name: 'undo.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(compensationDraft)) });
    await page.getByRole('button', { name: '影響を確認' }).press('Enter');
    await expect(requireGrants).not.toBeChecked();
    await expect(result).toContainText('削除 · 補償 · order-import / reserve');
    await expect(result).toContainText('自動開始なし');
    await expect(result).toContainText('追加 · 補償 · order-import / reserve');
    await expect(result).toContainText('release v1 · 実行順 3 · 失敗時の自動補償を開始');
    await compare.uncheck();
    await expect(result).toBeEmpty();
  } finally {
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
    await h.close();
  }
});
