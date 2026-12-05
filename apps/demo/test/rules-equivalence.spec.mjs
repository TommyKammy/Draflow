/**
 * R-04: the shipped @draflow/rules build decides every shared fixture the same in
 * Chromium as in Node. Both sides run packages/rules/dist (run `pnpm build` first),
 * bundled for the browser the way a host would, and read the fixtures with
 * JSON.parse so `-0` and an own `__proto__` key reach the evaluator unchanged.
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { evaluateRule } from '../../../packages/rules/dist/index.js';

const root = new URL('../../../', import.meta.url);
const fixtureText = readFileSync(new URL('packages/rules/test/fixtures/evaluation.json', root), 'utf8');
const fixtures = JSON.parse(fixtureText);

test('Chromium decides every rules fixture exactly as Node does', async ({ page }) => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('packages/rules/dist/index.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'DraflowRules',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  });
  await page.setContent('<!doctype html><title>rules equivalence</title>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });

  // Results cross as JSON text on both sides, so both are compared in the same form.
  const inBrowser = await page.evaluate(
    (text) => JSON.parse(text).map((f) => JSON.stringify(globalThis.DraflowRules.evaluateRule(f.definition, f.input, f.options))),
    fixtureText,
  );
  const inNode = fixtures.map((f) => JSON.stringify(evaluateRule(f.definition, f.input, f.options)));

  expect(inBrowser).toHaveLength(fixtures.length);
  fixtures.forEach((fixture, index) => {
    expect(inBrowser[index], fixture.name).toBe(inNode[index]);
    // And both agree with the fixture itself, not merely with each other.
    const result = JSON.parse(inBrowser[index]);
    const checked = Object.fromEntries(Object.keys(fixture.expected).map((key) => [key, result[key]]));
    expect(checked, fixture.name).toEqual(fixture.expected);
    for (const key of fixture.absent ?? []) expect(Object.hasOwn(result, key), `${fixture.name}: ${key}`).toBe(false);
  });
});

test('Chromium plans the due-date change transitions exactly as Node does', async ({ page }) => {
  const { planTransition } = await import('../../../packages/rules/dist/state/index.js');
  const machineText = readFileSync(new URL('packages/rules/test/fixtures/due-change-state.json', root), 'utf8');
  const { definition, contentDigest, guards } = JSON.parse(machineText);
  const machine = { definition, contentDigest, guards };
  const same = { dueOnUnchanged: true, contentVersionMatches: true };
  // Every transition, a guard that does not match, no transition, and a guard that cannot decide.
  const cases = [
    ['Requested', 'approve', same], ['Requested', 'reject', same], ['Requested', 'expire', same],
    ['Requested', 'cancel', same], ['Approved', 'cancel', same], ['Approved', 'apply', same],
    ['Approved', 'markStale', { dueOnUnchanged: false }], ['Approved', 'apply', { dueOnUnchanged: false, contentVersionMatches: true }],
    ['Applied', 'cancel', same], ['Approved', 'apply', { dueOnUnchanged: true }],
  ].map(([state, type, facts]) => [{ state, recordVersion: 7, facts }, { type }]);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('packages/rules/dist/state/index.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'DraflowState',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  });
  await page.setContent('<!doctype html><title>state equivalence</title>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const inBrowser = await page.evaluate(
    ([machine, cases]) => cases.map(([snapshot, event]) => JSON.stringify(globalThis.DraflowState.planTransition(machine, snapshot, event))),
    [machine, cases],
  );
  const inNode = cases.map(([snapshot, event]) => JSON.stringify(planTransition(machine, snapshot, event)));
  expect(inBrowser).toEqual(inNode);
  expect(inNode.map((text) => JSON.parse(text).status)).toEqual([
    'planned', 'planned', 'planned', 'planned', 'planned', 'planned', 'planned', 'notAllowed', 'notAllowed', 'invalid',
  ]);
});

test('Chromium decides every decision table fixture exactly as Node does', async ({ page }) => {
  const { evaluateDecisionTable } = await import('../../../packages/rules/dist/table/index.js');
  const tableText = readFileSync(new URL('packages/rules/test/fixtures/table-evaluation.json', root), 'utf8');
  const tables = JSON.parse(tableText);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('packages/rules/dist/table/index.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'DraflowTable',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  });
  await page.setContent('<!doctype html><title>table equivalence</title>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const inBrowser = await page.evaluate(
    (text) => JSON.parse(text).map((f) => JSON.stringify(globalThis.DraflowTable.evaluateDecisionTable(f.definition, f.input, f.options))),
    tableText,
  );
  const inNode = tables.map((f) => JSON.stringify(evaluateDecisionTable(f.definition, f.input, f.options)));
  expect(inBrowser).toHaveLength(tables.length);
  tables.forEach((fixture, index) => {
    expect(inBrowser[index], fixture.name).toBe(inNode[index]);
    const result = JSON.parse(inBrowser[index]);
    const checked = Object.fromEntries(Object.keys(fixture.expected).map((key) => [key, result[key]]));
    expect(checked, fixture.name).toEqual(fixture.expected);
    for (const key of fixture.absent ?? []) expect(Object.hasOwn(result, key), `${fixture.name}: ${key}`).toBe(false);
  });
});

test('Chromium computes every content digest vector exactly as Node does', async ({ page }) => {
  const { computeContentDigest } = await import('../../../packages/rules/dist/manage/index.js');
  const vectorText = readFileSync(new URL('packages/rules/test/fixtures/digest-vectors.json', root), 'utf8');
  const vectors = JSON.parse(vectorText);
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('packages/rules/dist/manage/index.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'DraflowManage',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  });
  // Browsers offer crypto.subtle only in secure contexts, so the page is served over HTTPS.
  await page.route('https://rules.draflow.test/', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>digest equivalence</title>' }));
  await page.goto('https://rules.draflow.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const inBrowser = await page.evaluate(
    (text) => Promise.all(JSON.parse(text).map(async (v) => JSON.stringify(await globalThis.DraflowManage.computeContentDigest(JSON.parse(v.value))))),
    vectorText,
  );
  const inNode = await Promise.all(vectors.map(async (v) => JSON.stringify(await computeContentDigest(JSON.parse(v.value)))));
  expect(inBrowser).toEqual(inNode);
  vectors.forEach((vector, index) => expect(JSON.parse(inBrowser[index]), vector.name).toEqual({ ok: true, contentDigest: vector.contentDigest }));
});
