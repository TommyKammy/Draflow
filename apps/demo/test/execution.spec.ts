import { openEnglishDemo } from './locale.js';
import { expect, test, type Page } from '@playwright/test';
import type {} from '@draflow/element/define';

async function mockHttp(page: Page, mode: 'success' | 'slow' | 'error') {
  await openEnglishDemo(page);
  await expect(page.getByRole('heading', { name: 'Manual → Set' })).toBeVisible();
  return page.evaluateHandle(mode => {
    const editor = document.querySelector('draflow-editor')!;
    const original = editor.workflow!;
    const state = { calls: 0, body: '', aborted: false, release() {}, switchDocument() { editor.workflow = original; } };
    editor.ports = { fetch: async (_url, init) => {
      const call = ++state.calls;
      state.body = String(init?.body ?? '');
      if (mode === 'slow' && call === 1) {
        init?.signal?.addEventListener('abort', () => { state.aborted = true; });
        await new Promise<void>(resolve => { state.release = resolve; });
      }
      return mode === 'error' ? new Response('mock error', { status: 503 }) : Response.json({ call });
    } };
    const edge = original.connections[0]!;
    editor.workflow = { ...original, id: 'http-demo', name: 'HTTP demo', nodes: [...original.nodes,
      { id: 'http', name: 'Fetch', type: 'draflow.httpRequest', typeVersion: 1,
        position: { x: 50, y: 160 }, parameters: { url: 'https://example.test/items' } }],
      connections: [{ ...edge, to: { ...edge.to, node: 'http' } },
        { ...edge, id: 'after-http', from: { ...edge.from, node: 'http' } }] };
    return state;
  }, mode);
}

test('an unfinished request can preview and map upstream data without executing or losing invalid drafts', async ({ page }) => {
  const state = await mockHttp(page, 'success');
  await page.evaluate(() => {
    const editor = document.querySelector('draflow-editor')!;
    const w = editor.workflow!;
    const target = w.nodes.find(n => n.id === 'set')!;
    target.type = 'draflow.httpRequest';
    target.typeVersion = 2;
    target.parameters = { method: 'POST', url: '', body: { nested: [{ count: null }], keep: true } };
    editor.workflow = w;
  });
  const card = page.locator('[data-node-id=set]');
  await card.dblclick();
  const dialog = page.getByRole('dialog');
  const previous = dialog.getByRole('button', { name: 'Execute previous nodes' });
  const close = dialog.getByRole('button', { name: 'Close' });
  const url = dialog.getByLabel('URL', { exact: true });
  const body = dialog.getByLabel('Body', { exact: true });
  await body.fill('{');
  await previous.click();
  await expect(body).toBeFocused();
  await close.click();
  await expect(body).toHaveValue('{');
  expect(await state.evaluate(s => s.calls)).toBe(0);
  await body.fill('{\n  "nested": [{ "count": null }],\n  "keep": true\n}');
  await close.click();
  await expect(dialog).toBeHidden();
  await card.dblclick();
  await previous.click();
  await expect(dialog.locator('.details-input pre')).toContainText('"call": 1');
  await expect(dialog.getByRole('button', { name: 'Pin output' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Execute step' }).click();
  await expect(url).toBeFocused();
  expect(await state.evaluate(s => s.calls)).toBe(1);
  await dialog.getByLabel('Mapping insertion').selectOption('cursor');
  await dialog.getByRole('button', { name: 'call', exact: true }).click();
  await body.evaluate((el: HTMLTextAreaElement) => {
    const start = el.value.indexOf('null');
    el.setSelectionRange(start, start + 4);
  });
  await dialog.getByRole('button', { name: 'Insert into Body' }).click();
  expect(JSON.parse(await body.inputValue())).toEqual({ nested: [{ count: '={{ $json.call }}' }], keep: true });
  await expect(dialog.locator('small[data-type=object]')).toContainText('"count":1');
  const add = dialog.getByRole('button', { name: 'Body · Add property' });
  await add.click();
  const mapped = await body.inputValue();
  expect(JSON.parse(mapped)).toMatchObject({ call: '={{ $json.call }}', keep: true });
  await add.click();
  await expect(body).toHaveValue(mapped);
  await url.fill('https://example.test/{{ $json.call }}');
  await dialog.getByRole('button', { name: 'URL · Expression' }).click();
  await expect(url).toHaveValue('=https://example.test/{{ $json.call }}');
  await expect(dialog.locator('small[data-type=string]')).toContainText('https://example.test/1');
  await dialog.getByRole('button', { name: 'URL · Fixed' }).click();
  await expect(url).toHaveValue('https://example.test/{{ $json.call }}');
  await dialog.getByRole('button', { name: 'URL · Expression' }).click();
  await dialog.getByRole('button', { name: 'Execute step' }).click();
  await expect(dialog.locator('.details-output pre')).toContainText('"call": 2');
  expect(await state.evaluate(s => s.calls)).toBe(2);
  expect(await state.evaluate(s => JSON.parse(s.body))).toEqual({ nested: [{ count: 1 }], keep: true, call: 1 });
});

test('a repaired step reuses successful sends after failure and invalidates them on upstream edits', async ({ page }) => {
  const state = await mockHttp(page, 'success');
  await page.evaluate(async () => {
    const editor = document.querySelector('draflow-editor')!;
    const w = editor.workflow!;
    w.nodes.find(n => n.id === 'http')!.parameters.method = 'POST';
    const target = w.nodes.find(n => n.id === 'set')!;
    target.type = 'draflow.httpRequest';
    target.parameters = { url: 'https://example.test', timeout: '={{ $json.missing }}' };
    editor.workflow = w;
    await editor.run().done;
  });
  expect(await state.evaluate(s => s.calls)).toBe(1);
  const dialog = page.getByRole('dialog');
  const close = dialog.getByRole('button', { name: 'Close' });
  await page.locator('[data-node-id=http]').dblclick();
  await expect(dialog.locator('.details-feedback')).toBeEmpty();
  await close.click();
  await page.locator('[data-node-id=set]').dblclick();
  await expect(dialog.locator('.details-feedback')).toContainText('Timeout must be');
  await dialog.getByRole('button', { name: 'Timeout (ms) · Fixed' }).click();
  await expect(dialog.locator('.details-feedback')).toBeEmpty();
  await dialog.getByRole('button', { name: 'Execute step' }).click();
  await expect(dialog.locator('.details-output pre')).toContainText('"call": 2');
  await close.click();
  await page.locator('[data-node-id=http]').dblclick();
  await dialog.getByLabel('URL', { exact: true }).fill('https://example.test/changed');
  await close.click();
  await page.evaluate(() => document.querySelector('draflow-editor')!.runNode('set').done);
  expect(await state.evaluate(s => s.calls)).toBe(4);
});

test('previous nodes exclude the target and subsequent steps reuse HTTP until clear or full run', async ({ page }) => {
  const state = await mockHttp(page, 'success');
  const log = page.getByRole('region', { name: 'Execution log' });
  await page.locator('[data-node-id=set]').dblclick();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Execute previous nodes' }).click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('status')).toHaveText('Fetch · 1 item');
  await expect(log.locator('summary')).toHaveCount(2);
  const fetch = log.locator('details').filter({ hasText: 'Fetch · Run 0' });
  await log.getByRole('button', { name: 'Execution log' }).click();
  await fetch.locator('summary').click();
  await expect(fetch.locator('code')).toContainText('"call": 1');
  for (let i = 0; i < 2; i++) {
    await page.locator('[data-node-id=set]').dblclick();
    await dialog.getByRole('button', { name: 'Execute step' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(fetch.locator('summary')).toContainText('reused');
    await expect(page.getByRole('status')).toHaveText('Set · 1 item');
  }
  expect(await state.evaluate(s => s.calls)).toBe(1);
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(fetch.locator('summary')).not.toContainText('reused');
  expect(await state.evaluate(s => s.calls)).toBe(2);
  const before = await page.evaluate(() => document.querySelector('draflow-editor')!.workflow);
  await log.getByRole('button', { name: 'Clear execution' }).click();
  await expect(log).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('Run the workflow to see its output.');
  expect(await page.evaluate(() => document.querySelector('draflow-editor')!.workflow)).toEqual(before);
  await page.evaluate(() => document.querySelector('draflow-editor')!.runNode('set').done);
  expect(await state.evaluate(s => s.calls)).toBe(3);
});

for (const action of ['stop', 'switch'] as const) {
  test('a late HTTP response cannot replace the current view after ' + action, async ({ page }) => {
    const state = await mockHttp(page, 'slow');
    const oldRun = await page.evaluateHandle(() => document.querySelector('draflow-editor')!.run());
    const log = page.getByRole('region', { name: 'Execution log' });
    const fetch = log.locator('details').filter({ hasText: 'Fetch · Run 0' });
    await expect(fetch.locator('summary')).toContainText('running · In 1');
    await log.getByRole('button', { name: 'Execution log' }).click();
    await fetch.locator('summary').click();
    await expect(fetch.locator('code')).toContainText('"input"');
    await expect.poll(() => state.evaluate(s => s.calls)).toBe(1);
    await expect(page.getByRole('button', { name: 'Tidy Up' })).toBeDisabled();
    if (action === 'stop') {
      await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Command palette' }).click();
      await expect(page.getByRole('listbox').getByRole('option', { disabled: false })).toHaveCount(2);
      await expect(page.getByRole('option', { name: 'Fit view' })).toBeEnabled();
      await page.getByRole('option', { name: 'Stop', exact: true }).click();
      await expect(log).toContainText('canceled');
    } else {
      await state.evaluate(s => s.switchDocument());
      await expect(log).toBeHidden();
    }
    expect(await oldRun.evaluate(h => h.done.then(r => r.status))).toBe('canceled');
    expect(await state.evaluate(s => s.aborted)).toBe(true);
    await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Set · 1 item');
    const current = await log.innerText();
    const output = await page.locator('draflow-editor pre').innerText();
    await state.evaluate(async s => { s.release(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(await log.innerText()).toBe(current);
    expect(await page.locator('draflow-editor pre').innerText()).toBe(output);
    await expect(page.getByRole('status')).toHaveText('Set · 1 item');
    expect(await state.evaluate(s => s.calls)).toBe(action === 'stop' ? 2 : 1);
  });
}

test('upstream HTTP failure is visible inside the destination dialog and in its task log', async ({ page }) => {
  await mockHttp(page, 'error');
  await page.locator('[data-node-id=set]').dblclick();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Execute step' }).click();
  await expect(dialog).toContainText('mock error');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('status')).toContainText('503');
  const row = page.locator('summary').filter({ hasText: 'Fetch · Run 0' });
  await expect(row).toContainText(/error · In 1 · Out 0 · [\d.]+ ms.*mock error/);
});

test('a handled failure invalidates downstream results when the request succeeds on retry', async ({ page }) => {
  await openEnglishDemo(page);
  await expect(page.locator('[data-node-id=set]')).toBeVisible();
  const values = await page.evaluate(async () => {
    const editor = document.querySelector('draflow-editor')!;
    let calls = 0;
    editor.ports = { fetch: async () => ++calls === 1 ? new Response('unavailable', { status: 503 }) : Response.json({ ok: true }) };
    const w = editor.workflow!;
    const set = w.nodes.find(n => n.id === 'set')!;
    set.parameters = { assignments: [{ name: 'received', value: '={{ $json.ok === true }}' }] };
    w.nodes.push({ ...set, id: 'fetch', type: 'draflow.httpRequest', name: 'Fetch',
      parameters: { url: 'https://example.test' }, settings: { onError: 'continue' } },
      { ...set, id: 'last', name: 'Last', parameters: {} });
    const edge = w.connections[0]!;
    w.connections = ['manual', 'fetch', 'set'].map((node, i) => ({
      id: String(i), from: { ...edge.from, node }, to: { ...edge.to, node: ['fetch', 'set', 'last'][i]! },
    }));
    editor.workflow = w;
    const first = await editor.run().done;
    const second = await editor.runNode('last').done;
    return [first, second].map(result => result.runData.set?.[0]?.output?.main?.[0]?.[0]?.json.received);
  });
  expect(values).toEqual([false, true]);
});

test('opens the node that stopped the run after an earlier HTTP failure was handled', async ({ page }) => {
  await mockHttp(page, 'error');
  await page.evaluate(() => {
    const editor = document.querySelector('draflow-editor')!;
    const workflow = editor.workflow!;
    const first = workflow.nodes.find(node => node.id === 'http')!;
    const fatal = { ...first, id: 'fatal', name: 'Final request' };
    first.settings = { onError: 'continue' };
    workflow.nodes.push(fatal);
    workflow.connections.find(edge => edge.id === 'after-http')!.to.node = fatal.id;
    editor.workflow = workflow;
  });
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('503');
  await page.getByRole('button', { name: 'Open Final request', exact: true }).click({ timeout: 3000 });
  await expect(page.getByRole('dialog', { name: 'Final request' })).toBeVisible();
});

test('a rejected run shows a clearable error and releases the editor for another run', async ({ page }) => {
  await mockHttp(page, 'success');
  const error = await page.evaluate(async () => {
    const run = document.querySelector('draflow-editor')!.runNode('missing');
    return run.done.catch((e: Error) => e.message);
  });
  expect(error).toContain('missing');
  const log = page.getByRole('region', { name: 'Execution log' });
  await expect(log).toContainText('error');
  await log.getByRole('button', { name: 'Clear execution' }).click();
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Set · 1 item');
});

test('tidying and undoing a layout keep the clean upstream HTTP result', async ({ page }) => {
  const state = await mockHttp(page, 'success');
  const read = () => page.evaluate(() => document.querySelector('draflow-editor')!.workflow!.nodes.map(n => n.position));
  const before = await read();
  await page.getByRole('button', { name: 'Run workflow', exact: true }).click();
  const status = page.getByRole('status');
  await expect(status).toHaveText('Set · 1 item');
  await page.getByRole('button', { name: 'Tidy Up' }).click();
  expect(await read()).not.toEqual(before);
  await expect(status).toHaveText('Set · 1 item');
  for (const undo of [false, true]) {
    if (undo) await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.locator('[data-node-id=set]').dblclick();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Execute step' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(status).toHaveText('Set · 1 item');
    expect(await state.evaluate(s => s.calls)).toBe(1);
  }
});

test('sticky edits retain pins, the current result and cached HTTP output', async ({ page }) => {
  const state = await mockHttp(page, 'success');
  await page.evaluate(() => {
    const el = document.querySelector('draflow-editor')!;
    el.workflow = { ...el.workflow!, pinData: { manual: [{ json: { pinned: true } }] } };
  });
  const runStep = () => page.evaluate(() => document.querySelector('draflow-editor')!.runNode('set').done.then(r => r.status));
  expect(await runStep()).toBe('success');
  const log = page.getByRole('region', { name: 'Execution log' });
  const initialLog = await log.innerText();
  const output = page.locator('draflow-editor pre');
  const initialOutput = await output.innerText();
  await page.getByRole('button', { name: 'Add sticky note' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Note text').fill('Review');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Sticky note · Review' }).click();
  await dialog.getByLabel('Note text').fill('Reviewed');
  await dialog.getByRole('button', { name: 'Save' }).click();
  expect(await log.innerText()).toBe(initialLog);
  expect(await output.innerText()).toBe(initialOutput);
  expect(await page.evaluate(() => document.querySelector('draflow-editor')!.workflow!.pinData)).toEqual({ manual: [{ json: { pinned: true } }] });
  expect(await runStep()).toBe('success');
  expect(await state.evaluate(s => s.calls)).toBe(1);
});

test('checks the current draft for unstable inputs without executing or modifying it', async ({ page }) => {
  const state = await mockHttp(page, 'success');
  await page.evaluate(() => {
    const editor = document.querySelector('draflow-editor')!;
    const draft = editor.workflow!;
    draft.nodes.find(n => n.id === 'http')!.parameters.url = '={{ $env.API }}';
    editor.workflow = draft;
  });
  const before = await page.evaluate(() => document.querySelector('draflow-editor')!.workflow);
  await page.getByRole('button', { name: '決定性を確認' }).click();
  const report = page.getByRole('dialog', { name: '決定性の確認' });
  await expect(report).toContainText('parameters.url');
  await expect(report).toContainText('外部応答を保存');
  await report.getByRole('button', { name: 'Fetch' }).click();
  await expect(report).toBeHidden();
  expect(await state.evaluate(s => s.calls)).toBe(0);
  expect(await page.evaluate(() => document.querySelector('draflow-editor')!.workflow)).toEqual(before);
});
