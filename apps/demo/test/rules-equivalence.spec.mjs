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
