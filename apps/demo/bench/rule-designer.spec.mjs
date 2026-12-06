/**
 * R1c-02: the condition builder at the default limit (256 conditions, plan section 7). Times
 * the first render of a definition, and one edit of a value through to the re-checked,
 * re-rendered view. Uses the shipped build (run `pnpm build` first), as a host would.
 */
import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../../../', import.meta.url);

/** A valid rule of exactly `count` conditions: groups of 15 leaves under one root group. */
function rule(count) {
  const groups = [];
  let left = count - 1;
  let value = 0;
  while (left >= 2) {
    const size = Math.min(15, left - 1);
    groups.push({ any: Array.from({ length: size }, () => ({ field: 'amount', op: 'gte', value: ++value })) });
    left -= size + 1;
  }
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'large',
    revision: 1,
    semanticsVersion: 'strict/1',
    inputSchema: { id: 'ticket', revision: 1, fields: { amount: { type: 'number', required: true, nullable: false, integer: true } } },
    when: { all: groups },
  };
}

test('condition builder at 256 conditions', async ({ page }, info) => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('packages/rule-designer/dist/define.js', root))],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
  });
  await page.setContent('<!doctype html><title>rule designer bench</title><draflow-rule-designer></draflow-rule-designer>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const definition = rule(256);
  const result = await page.evaluate(async (definition) => {
    const designer = document.querySelector('draflow-rule-designer');
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const times = { render256: [], edit256: [] };
    for (let index = 0; index < 9; index++) {
      designer.definition = undefined;
      await frame();
      const start = performance.now();
      designer.definition = definition;
      await frame();
      await frame();
      if (index > 0) times.render256.push(performance.now() - start);
    }
    const shadow = designer.shadowRoot;
    for (let index = 0; index < 9; index++) {
      const input = shadow.querySelector('[data-focus="/when/all/8/any/7#value"]');
      input.value = String(1000 + index);
      const start = performance.now();
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await frame();
      await frame();
      if (index > 0) times.edit256.push(performance.now() - start);
    }
    return { times, status: designer.status, conditions: shadow.querySelectorAll('[part~=condition], [part~=group]').length, value: designer.definition.when.all[8].any[7].value };
  }, definition);
  expect(result.status).toBe('valid');
  expect(result.conditions).toBe(256);
  expect(result.value).toBe(1008);
  const report = Object.fromEntries(
    Object.entries(result.times).map(([name, samples]) => {
      const sorted = [...samples].sort((a, b) => a - b);
      const percentile = (p) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] * 10) / 10;
      return [name, { samples: sorted.length, medianMs: percentile(0.5), p95Ms: percentile(0.95) }];
    }),
  );
  console.log(JSON.stringify(report, null, 2));
  await info.attach('rule-designer-baseline.json', { body: JSON.stringify(report), contentType: 'application/json' });
  // Budgets from the R1c-02 measurement (docs/rules-r1c-plan.md section 7), with room for CI.
  expect(report.render256.medianMs).toBeLessThan(150);
  expect(report.edit256.medianMs).toBeLessThan(100);
  expect(report.edit256.p95Ms).toBeLessThan(200);
});
