import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const packages = ['core', 'nodes', 'rules', 'rule-node', 'rule-designer', 'human-task'];

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) files.push(...walk(path));
    else if (entry.endsWith('.js')) files.push(path);
  }
  return files;
}

let totalRaw = 0;
let totalGzip = 0;

console.log('package        files      raw       gzip');
console.log('------------------------------------------');

for (const name of packages) {
  const directory = join(root, 'packages', name, 'dist');
  const files = walk(directory);
  let raw = 0;
  let gzip = 0;
  for (const file of files) {
    const buffer = readFileSync(file);
    raw += buffer.length;
    gzip += gzipSync(buffer, { level: 9 }).length;
  }
  totalRaw += raw;
  totalGzip += gzip;
  console.log(
    `${name.padEnd(14)} ${String(files.length).padStart(5)} ${format(raw).padStart(9)} ${format(gzip).padStart(9)}`,
  );
}

console.log('------------------------------------------');
console.log(
  `${'total'.padEnd(14)} ${''.padStart(5)} ${format(totalRaw).padStart(9)} ${format(totalGzip).padStart(9)}`,
);
console.log('');
console.log('gzip is the sum of per-file gzip streams (a conservative estimate).');

const elementBundle = await build({
  entryPoints: [join(root, 'packages/element/dist/define.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  external: ['@draflow/core'],
});
// Rules alone, as a host that only evaluates conditions would ship it. The budget is the
// R1a-04 measurement (5.25 KB) plus 20%; see docs/rules-r1a-plan.md.
const rulesBundle = await build({
  entryPoints: [join(root, 'packages/rules/dist/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
});
// State planning with its Rule guards, as a host that plans transitions would ship it. It
// includes the rule evaluator. Budget: the I1a-02 measurement (7.33 KB) plus 20%; see
// docs/i1a-plan.md.
const stateBundle = await build({
  entryPoints: [join(root, 'packages/rules/dist/state/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
});
// Decision tables with their checks, as a host that validates or evaluates tables would ship
// them. Budget: the R2-02 measurement with the evaluator (6.03 KB) plus 20%; see docs/rules-r2-plan.md.
const tableBundle = await build({
  entryPoints: [join(root, 'packages/rules/dist/table/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
});
// Publication helpers, as a host's publishing service would ship them: the digest rule, diffs,
// saved tests and the publication check, with both evaluators the tests run. Budget: the R2-05
// measurement (9.56 KB) plus 20%; see docs/rules-r2-plan.md.
const manageBundle = await build({
  entryPoints: [join(root, 'packages/rules/dist/manage/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
});
// The Rule Evaluate node's own code, with @draflow/rules and its table subpath external. It
// takes only types from @draflow/core, so no core module may be bundled. Budget: the R2-06
// measurement with decision tables (1.98 KB) plus 20%; see docs/rules-r2-plan.md.
const ruleNodeBundle = await build({
  entryPoints: [join(root, 'packages/rule-node/dist/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  external: ['@draflow/rules', '@draflow/rules/table'],
  metafile: true,
});
const ruleNodeInputs = Object.keys(ruleNodeBundle.metafile.inputs);
if (ruleNodeInputs.some((input) => !input.startsWith('packages/rule-node/'))) {
  console.log(`rule-node bundled code outside its package: ${ruleNodeInputs.join(', ')}`);
  process.exitCode = 1;
}
// The rule designer with @draflow/rules and its subpaths external: its own code only, the
// document model and the custom element together. Budget: the R1c-05 measurement (25.2 KB,
// 25,813 B, with the Simulator and the management views) plus 20%; see docs/rules-r1c-plan.md.
const ruleDesignerBundle = await build({
  entryPoints: [join(root, 'packages/rule-designer/dist/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  external: ['@draflow/rules', '@draflow/rules/table', '@draflow/rules/manage'],
  metafile: true,
});
const ruleDesignerInputs = Object.keys(ruleDesignerBundle.metafile.inputs);
if (ruleDesignerInputs.some((input) => !input.startsWith('packages/rule-designer/'))) {
  console.log(`rule-designer bundled code outside its package: ${ruleDesignerInputs.join(', ')}`);
  process.exitCode = 1;
}
// The approval node and its contract. It takes only types from @draflow/core, so no
// other module may be bundled. Budget: the H1a-02 measurement (1.65 KB) plus 20%; see
// docs/h1a-plan.md.
const humanTaskBundle = await build({
  entryPoints: [join(root, 'packages/human-task/dist/index.js')],
  bundle: true,
  write: false,
  minify: true,
  format: 'esm',
  target: 'es2022',
  platform: 'browser',
  metafile: true,
});
const humanTaskInputs = Object.keys(humanTaskBundle.metafile.inputs);
if (humanTaskInputs.some((input) => !input.startsWith('packages/human-task/'))) {
  console.log(`human-task bundled code outside its package: ${humanTaskInputs.join(', ')}`);
  process.exitCode = 1;
}
const demoFiles = walk(join(root, 'apps/demo/dist/assets'));
if (demoFiles.length === 0) throw new Error('Build the demo before measuring its bundle');
const demoGzip = demoFiles.reduce((sum, path) => sum + gzipSync(readFileSync(path)).length, 0);
// P-02: unused packages stay out of each budgeted bundle.
for (const [name, bytes, budget] of [
  ['element (external core)', gzipSync(elementBundle.outputFiles[0].contents).length, 120],
  ['rules (bundled alone)', gzipSync(rulesBundle.outputFiles[0].contents).length, 6.3],
  ['rules/state (bundled alone)', gzipSync(stateBundle.outputFiles[0].contents).length, 8.8],
  ['rules/table (bundled alone)', gzipSync(tableBundle.outputFiles[0].contents).length, 7.3],
  ['rules/manage (bundled alone)', gzipSync(manageBundle.outputFiles[0].contents).length, 11.5],
  ['rule-node (external rules)', gzipSync(ruleNodeBundle.outputFiles[0].contents).length, 2.4],
  ['rule-designer (external rules)', gzipSync(ruleDesignerBundle.outputFiles[0].contents).length, 30.2],
  ['human-task (bundled alone)', gzipSync(humanTaskBundle.outputFiles[0].contents).length, 2.0],
  ['demo (shipped JS)', demoGzip, 250],
]) {
  console.log(`${name}: ${format(bytes)} gzip (budget ${budget} KB)`);
  if (bytes > budget * 1024) process.exitCode = 1;
}

function format(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
