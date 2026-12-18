/**
 * Checks that the published packages work outside this repository.
 *
 *   pnpm build
 *   pnpm package:check                      # pack, verify, install into an empty host
 *   pnpm package:check --out packages-dist  # also keep the tarballs for another host
 *   pnpm release:prepare                   # build and stage only public packages with SHA256SUMS
 *
 * 1. `pnpm pack` each package (workspace:* becomes the real version).
 * 2. Verify each tarball: every export target exists, no build cache is shipped,
 *    and runtime dependencies are only other @draflow packages.
 * 3. `npm install` the tarballs offline into an empty project, then:
 *    - type-check the embedding guide's Rule Evaluate snippet, and type-check and bundle its custom element and vanilla
 *      snippets from that project, with no aliases or source conditions;
 *    - run a headless Manual → Set → If workflow in Node;
 *    - register @draflow/rule-node (outside the standard node set) and route an
 *      item by the proposal's due-date rule through Manual → Set → Rule Evaluate;
 *    - import @draflow/human-task, confirm the standard node set leaves out the
 *      approval node, and that the node refuses to run without a durable host;
 *    - bundle the element and vanilla snippets, which use only the legacy packages, and
 *      check from the bundle's metafile that none of the new packages is in them (§14.1);
 *    - bundle a headless host of core, nodes, runtime, storage and human-task for
 *      browsers and run it in a Node process stripped of every global but the ECMAScript
 *      built-ins and the web platform's: no DOM and no Node-only driver (§14.1).
 * 4. Install only the legacy tarballs (core, nodes, element, runtime, storage) into a
 *    second empty project: type-check and run a workflow from Node, and build the element
 *    and vanilla snippets to the same bytes as in the first project.
 * 5. Install @draflow/rules alone into a third empty project, type-check a host
 *    against it with only the ES2022 library (no DOM or Node types), evaluate the
 *    proposal's due-date rule from Node, and bundle that host for browsers from
 *    the installed dist files only. A State-only host there imports only
 *    @draflow/rules/state; its bundle holds neither the table nor the manage code.
 * 6. Pack @draflow/host-conformance, which is never published but which hosts vendor
 *    as a tarball (I1a-05). Check it has no runtime dependency at all, install it alone
 *    into a fourth empty project, type-check a host against its contract types, and run
 *    every conformance case against its test host from Node. `--out` keeps this
 *    tarball too and prints its sha256 for the host's provenance record.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
// What a host without the extension proposal's features installs (the legacy configuration, §14.1).
const legacyPackages = ['core', 'nodes', 'element', 'runtime', 'storage'];
// The proposal's packages. A legacy bundle holds none of them, even where they are installed.
const newPackages = ['rules', 'rule-node', 'rule-designer', 'human-task', 'host-command', 'automation', 'automation-editor'];
// Published packages. host-conformance is never published; step 6 packs it on its own.
const packages = [...legacyPackages, ...newPackages];
/** `draflow-rule-node-0.1.0.tgz` → `rule-node`. */
const packageOf = (file) => file.replace(/^draflow-/, '').replace(/-\d.*\.tgz$/, '');
// Web platform globals a browser and a worker share. No DOM (document, window, localStorage)
// and nothing Node-only (process, Buffer, require): headless code must run with these alone.
const webGlobals = [
  'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'structuredClone',
  'crypto', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'Event',
  'EventTarget', 'DOMException', 'fetch', 'Request', 'Response', 'Headers', 'atob', 'btoa', 'performance',
];

const outIndex = process.argv.indexOf('--out');
const out = outIndex === -1 ? undefined : resolve(process.argv[outIndex + 1] ?? 'packages-dist');
const release = process.argv.includes('--release');
if (release && out) throw new Error('--release and --out are mutually exclusive');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
if (release && !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a numeric release version in package.json');

// Stage the exact bytes installed by the host checks. The private test kit stays separate.
function stageRelease(tarballs, files) {
  const parent = join(root, 'release-dist');
  const destination = join(parent, `v${version}`);
  mkdirSync(parent, { recursive: true });
  mkdirSync(destination); // Never merge with or overwrite a previous candidate.
  try {
    const sums = files.map((file) => {
      const bytes = readFileSync(join(tarballs, file));
      writeFileSync(join(destination, file), bytes);
      return `${createHash('sha256').update(bytes).digest('hex')}  ${file}\n`;
    });
    writeFileSync(join(destination, 'SHA256SUMS'), sums.join(''));
    console.log(`Staged ${files.length} packages and SHA256SUMS in ${destination}`);
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}
const work = mkdtempSync(join(tmpdir(), 'draflow-packages-'));
const problems = [];
const run = (command, args, cwd) => execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Bundled inputs that are neither the host's own `files` nor the dist files of the installed `allowed` packages. */
function strayInputs(metafile, cwd, allowed, files) {
  return Object.keys(metafile.inputs).map((input) => resolve(cwd, input)).filter((path) =>
    !files.some((file) => path === join(cwd, file))
    && !allowed.some((name) => path.startsWith(join(cwd, 'node_modules', '@draflow', name, 'dist') + sep)))
    .map((path) => relative(cwd, path));
}

/**
 * Bundles `entry` for browsers and runs it in a Node process that first deletes every global
 * except the ECMAScript built-ins and `webGlobals`. A `node:` import fails the bundle; a DOM or
 * Node global fails the run. The entry sets `globalThis.__draflowHeadless` to a promise of its report.
 */
async function runWithoutDomOrNode(cwd, entry) {
  const result = await build({
    entryPoints: [join(cwd, entry)], absWorkingDir: cwd, bundle: true, write: false, format: 'esm',
    platform: 'browser', target: 'es2022', metafile: true, logLevel: 'silent',
  });
  const bundled = join(cwd, entry.replace(/\.m?[jt]s$/, '') + '.bundle.mjs');
  writeFileSync(bundled, result.outputFiles[0].text);
  const keep = [...Object.getOwnPropertyNames(runInNewContext('globalThis')), ...webGlobals];
  try {
    const report = run('node', ['--input-type=module', '-e', `
const keep = new Set(${JSON.stringify(keep)});
for (const name of Object.getOwnPropertyNames(globalThis)) if (!keep.has(name)) delete globalThis[name];
await import(${JSON.stringify(pathToFileURL(bundled).href)});
console.log(await globalThis.__draflowHeadless);
`], cwd).trim();
    return { metafile: result.metafile, report };
  } catch (error) {
    const reason = String(error.stderr || error.message).split('\n').find((line) => /Error/.test(line)) ?? error.message;
    throw new Error(`${entry} failed with only the ECMAScript built-ins and the web platform globals: ${reason.trim()}`);
  }
}

/**
 * A host script that publishes, activates and fires Manual → Set → If with the runtime, and
 * round-trips the stores. With `web`, it also runs the approval node, which refuses without a
 * durable host, checks that its realm has no DOM or Node globals, and leaves its report in
 * `globalThis.__draflowHeadless` for `runWithoutDomOrNode`. Without, it uses only the legacy
 * packages and prints its report from Node.
 */
function headlessScript({ web }) {
  return `// @ts-check
import { ExecutionEngine, NodeRegistry, createConnection, createNode, createWorkflow } from '@draflow/core';
import { ifNode, manualTriggerNode, setNode } from '@draflow/nodes';
import { MemoryRuntime } from '@draflow/runtime';
import { MemoryExecutionStore, MemoryWorkflowStore } from '@draflow/storage';
${web ? "import { APPROVAL_NODE_TYPE, approvalNode } from '@draflow/human-task';\n" : ''}
async function main() {
${web ? `  for (const name of ['document', 'window', 'localStorage', 'process', 'Buffer', 'require'])
    if (name in globalThis) throw new Error('This realm has ' + name);
` : ''}  const registry = new NodeRegistry().registerAll([manualTriggerNode, setNode, ifNode${web ? ', approvalNode' : ''}]);
  const workflow = createWorkflow({
    id: 'headless', name: 'Headless',
    nodes: [
      createNode({ id: 'm', type: 'draflow.manualTrigger', name: 'Manual', position: { x: 0, y: 0 } }),
      createNode({ id: 's', type: 'draflow.set', name: 'Set', position: { x: 240, y: 0 },
        parameters: { mode: 'manual', includeOtherFields: false, assignments: [{ name: 'color', value: 'green' }] } }),
      createNode({ id: 'i', type: 'draflow.if', name: 'If', position: { x: 480, y: 0 },
        parameters: { conditions: { combinator: 'and', conditions: [{ left: '={{ $json.color }}', operator: 'equals', right: 'green' }] } } }),
    ],
    connections: [
      createConnection({ node: 'm', port: 'main', index: 0 }, { node: 's', port: 'main', index: 0 }),
      createConnection({ node: 's', port: 'main', index: 0 }, { node: 'i', port: 'main', index: 0 }),
    ],
  });
  const runtime = new MemoryRuntime({ registry });
  runtime.saveDraft(workflow);
  const { revision } = runtime.publish('headless');
  await runtime.activate('headless', revision);
  const fired = await runtime.fire('headless', 'm', { items: [{ json: {} }] });
  const branches = fired.result.runData['i']?.[0]?.output?.['main']?.map((items) => items?.length ?? 0);
  if (fired.result.status !== 'success' || branches?.join() !== '1,0') throw new Error('Unexpected If result: ' + JSON.stringify(branches));
  const store = new MemoryWorkflowStore();
  await store.save(workflow);
  if ((await store.load('headless'))?.nodes.length !== 3) throw new Error('MemoryWorkflowStore did not round-trip');
  if ((await new MemoryExecutionStore().list('headless')).length !== 0) throw new Error('A new execution store is not empty');
${web ? `  const approval = await new ExecutionEngine({ registry }).run(createWorkflow({
    id: 'headless-approval', name: 'Headless approval',
    nodes: [
      createNode({ id: 'm', type: 'draflow.manualTrigger', name: 'Manual', position: { x: 0, y: 0 } }),
      createNode({ id: 'a', type: APPROVAL_NODE_TYPE, name: 'Approve', position: { x: 240, y: 0 },
        parameters: { operationId: 'op-1', approvalStepId: 'manager', policyId: 'due-change', policyRevision: 1 } }),
    ],
    connections: [createConnection({ node: 'm', port: 'main', index: 0 }, { node: 'a', port: 'main', index: 0 })],
  })).done;
  if (approval.status !== 'error' || !/durable host/.test(approval.error?.message ?? '')) throw new Error('The approval node ran without a durable host');
  return 'headless: core, nodes, runtime, storage and human-task run a published workflow without the DOM or Node (web platform globals only)';
` : `  if (typeof ExecutionEngine !== 'function') throw new Error('Missing ExecutionEngine');
  return 'legacy: an empty host with only ${legacyPackages.map((name) => '@draflow/' + name).join(', ')} publishes and runs a workflow from Node';
`}}
${web ? '/** @type {any} */ (globalThis).__draflowHeadless = main();' : 'console.log(await main());'}
`;
}

try {
  const tarballs = join(work, 'tarballs');
  mkdirSync(tarballs);
  for (const name of packages) {
    run('pnpm', ['pack', '--pack-destination', tarballs], join(root, 'packages', name));
  }
  const files = readdirSync(tarballs).filter((file) => file.endsWith('.tgz')).sort();
  if (release) {
    const missing = packages.filter((name) => !files.includes(`draflow-${name}-${version}.tgz`));
    if (files.length !== packages.length || missing.length) {
      throw new Error(`Expected ${packages.length} public v${version} tarballs, found ${files.length}. Missing: ${missing.join(', ')}`);
    }
  }

  for (const file of files) {
    const tarball = join(tarballs, file);
    const entries = new Set(run('tar', ['-tzf', tarball]).split('\n').filter(Boolean).map((entry) => entry.replace(/^package\//, '')));
    const manifest = JSON.parse(run('tar', ['-xzOf', tarball, 'package/package.json']));
    const where = `${manifest.name} (${file})`;
    if (release) {
      if (manifest.private || manifest.version !== version || manifest.name !== '@draflow/' + packageOf(file)) {
        problems.push(`${where}: expected a public v${version} package matching the filename`);
      }
      if (manifest.license !== 'MIT' || !entries.has('LICENSE')) problems.push(`${where}: missing MIT license`);
    }
    const targets = [manifest.types, ...Object.values(manifest.exports ?? {}).flatMap((entry) =>
      typeof entry === 'string' ? [entry] : Object.values(entry))].filter(Boolean);
    for (const target of targets) {
      if (!entries.has(target.replace(/^\.\//, ''))) problems.push(`${where}: export target ${target} is not in the tarball`);
    }
    for (const entry of entries) {
      if (entry.endsWith('.tsbuildinfo')) problems.push(`${where}: ships build cache ${entry}`);
    }
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [dependency, range] of Object.entries(manifest[field] ?? {})) {
        if (String(range).startsWith('workspace:')) problems.push(`${where}: ${field}.${dependency} is still ${range}`);
        if (!dependency.startsWith('@draflow/')) problems.push(`${where}: runtime dependency ${dependency} breaks the zero-dependency promise`);
      }
    }
  }

  // Installing would fail or mislead on a broken manifest, so report those first.
  if (problems.length) throw new Error('tarballs are not publishable');

  const host = join(work, 'host');
  mkdirSync(host);
  writeFileSync(join(host, 'package.json'), JSON.stringify({
    name: 'draflow-empty-host', private: true, type: 'module',
    dependencies: Object.fromEntries(files.map((file) => [
      '@draflow/' + packageOf(file), 'file:' + join(tarballs, file),
    ])),
  }, null, 2));
  run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock'], host);

  // The guide's own snippets, so the documentation and the packages cannot drift apart.
  const snippet = (heading, file = 'docs/embedding.md') => {
    const guide = readFileSync(join(root, file), 'utf8');
    const section = guide.split(/^## /m).find((part) => part.startsWith(heading));
    const code = section?.match(/```ts\n([\s\S]*?)```/)?.[1];
    if (!code) throw new Error(`${file}: no ts example under "## ${heading}"`);
    return code;
  };
  writeFileSync(join(host, 'element.ts'), snippet('Web Component をホストする'));
  writeFileSync(join(host, 'vanilla.ts'), snippet('通常の HTML 要素に埋め込む'));
  writeFileSync(join(host, 'rules.ts'), snippet('Rule Evaluate ノードをつなぐ'));
  writeFileSync(join(host, 'rule-designer.ts'), snippet('ホストに置く', 'docs/rule-designer.md'));
  writeFileSync(join(host, 'automation.ts'), snippet('登録と検証', 'docs/automation.md'));
  writeFileSync(join(host, 'automation-host.ts'), snippet('共通アダプターと適合性試験', 'docs/automation-conformance.md'));
  writeFileSync(join(host, 'automation-editor.ts'), snippet('ホストに置く', 'docs/automation-editor.md'));
  // Plain JS so Node resolves the installed packages' exports itself; type-checked with checkJs.
  writeFileSync(join(host, 'headless.mjs'), `
import { ExecutionEngine, NodeRegistry, createConnection, createNode, createWorkflow } from '@draflow/core';
import { ifNode, manualTriggerNode, setNode, standardNodes } from '@draflow/nodes';
import { MemoryRuntime } from '@draflow/runtime';
import { createAutomationHostAdapter } from '@draflow/automation';
import { runAutomationConformance } from '@draflow/automation/conformance';
if (typeof createAutomationHostAdapter !== 'function' || typeof runAutomationConformance !== 'function')
  throw Error('Missing automation host exports');
import { MemoryWorkflowStore } from '@draflow/storage';
import { RULE_EVALUATE_NODE_TYPE, createRuleEvaluateNode } from '@draflow/rule-node';
import { APPROVAL_NODE_TYPE, approvalNode } from '@draflow/human-task';
import { HOST_COMMAND_NODE_TYPE } from '@draflow/host-command';
import { applyEdit, defineRuleDesigner, openDraft } from '@draflow/rule-designer';

const registry = new NodeRegistry().registerAll([manualTriggerNode, setNode, ifNode]);
const workflow = createWorkflow({
  id: 'packed', name: 'Packed',
  nodes: [
    createNode({ id: 'm', type: 'draflow.manualTrigger', name: 'Manual', position: { x: 0, y: 0 } }),
    createNode({ id: 's', type: 'draflow.set', name: 'Set', position: { x: 240, y: 0 },
      parameters: { mode: 'manual', includeOtherFields: false, assignments: [{ name: 'color', value: 'green' }] } }),
    createNode({ id: 'i', type: 'draflow.if', name: 'If', position: { x: 480, y: 0 },
      parameters: { conditions: { combinator: 'and', conditions: [{ left: '={{ $json.color }}', operator: 'equals', right: 'green' }] } } }),
  ],
  connections: [
    createConnection({ node: 'm', port: 'main', index: 0 }, { node: 's', port: 'main', index: 0 }),
    createConnection({ node: 's', port: 'main', index: 0 }, { node: 'i', port: 'main', index: 0 }),
  ],
});
const result = await new ExecutionEngine({ registry }).run(workflow).done;
const branches = result.runData['i']?.[0]?.output?.['main']?.map((items) => items?.length ?? 0);
if (result.status !== 'success' || branches?.join() !== '1,0') throw new Error('Unexpected If result: ' + JSON.stringify(branches));
const store = new MemoryWorkflowStore();
await store.save(workflow);
if ((await store.load('packed'))?.nodes.length !== 3) throw new Error('MemoryWorkflowStore did not round-trip');
if (typeof MemoryRuntime !== 'function' || standardNodes.length === 0) throw new Error('Missing runtime exports');
// The Rule Evaluate node is opt-in: hosts register it themselves.
if (new NodeRegistry().registerAll(standardNodes).has(RULE_EVALUATE_NODE_TYPE))
  throw new Error('@draflow/rule-node must stay outside the standard node set');
// The approval node is opt-in too, and needs a host with an approvals port.
if (APPROVAL_NODE_TYPE !== 'draflow.approval' || new NodeRegistry().registerAll(standardNodes).has(APPROVAL_NODE_TYPE))
  throw new Error('@draflow/human-task must be installable and outside the standard node set');
// The host command node is opt-in as well, and needs a host with a commands port.
if (HOST_COMMAND_NODE_TYPE !== 'draflow.hostCommand' || new NodeRegistry().registerAll(standardNodes).has(HOST_COMMAND_NODE_TYPE))
  throw new Error('@draflow/host-command must be installable and outside the standard node set');
// Registered by hand, it refuses to run without a durable host instead of taking a branch.
{
  const approvalRegistry = new NodeRegistry().registerAll([manualTriggerNode, approvalNode]);
  const approvalFlow = createWorkflow({
    id: 'packed-approval', name: 'Packed approval',
    nodes: [
      createNode({ id: 'm', type: 'draflow.manualTrigger', name: 'Manual', position: { x: 0, y: 0 } }),
      createNode({ id: 'a', type: APPROVAL_NODE_TYPE, name: 'Approve', position: { x: 240, y: 0 },
        parameters: { operationId: 'op-1', approvalStepId: 'manager', policyId: 'due-change', policyRevision: 1 } }),
    ],
    connections: [createConnection({ node: 'm', port: 'main', index: 0 }, { node: 'a', port: 'main', index: 0 })],
  });
  const approvalRun = await new ExecutionEngine({ registry: approvalRegistry }).run(approvalFlow).done;
  if (approvalRun.status !== 'error' || !/durable host/.test(approvalRun.error?.message ?? ''))
    throw new Error('The approval node ran without a durable host: ' + JSON.stringify(approvalRun.error));
}
/** @type {import('@draflow/rules').ResolvedRuleDefinition} */
const dueChange = {
  definition: {
    schema: 'draflow.rule', schemaVersion: 1, id: 'due-change.long-delay-route', revision: 1, semanticsVersion: 'strict/1',
    inputSchema: { id: 'due-change.approval-facts', revision: 1, fields: { delayDays: { type: 'number', integer: true, required: true, nullable: false } } },
    outputSchema: { id: 'due-change.approval-route', revision: 1, type: 'object', fields: { approvalRoute: { type: 'string', required: true, nullable: false } } },
    when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] },
    then: { approvalRoute: 'projectAdmin' },
  },
  contentDigest: 'sha256:package-check',
  dependencies: [],
};
const ruleRegistry = new NodeRegistry().registerAll([manualTriggerNode, setNode])
  .register(createRuleEvaluateNode({ resolve: ({ id, revision }) => id === dueChange.definition.id && revision === 1 ? dueChange : undefined }));
const routed = await new ExecutionEngine({ registry: ruleRegistry }).run(createWorkflow({
  id: 'packed-rule', name: 'Packed rule',
  nodes: [
    createNode({ id: 'm', type: 'draflow.manualTrigger', name: 'Manual', position: { x: 0, y: 0 } }),
    createNode({ id: 's', type: 'draflow.set', name: 'Set', position: { x: 240, y: 0 },
      parameters: { mode: 'manual', includeOtherFields: false, assignments: [{ name: 'delayDays', value: '21', type: 'number' }] } }),
    createNode({ id: 'r', type: RULE_EVALUATE_NODE_TYPE, name: 'Route', position: { x: 480, y: 0 },
      parameters: { ruleId: 'due-change.long-delay-route', revision: 1, contentDigest: 'sha256:package-check' } }),
  ],
  connections: [
    createConnection({ node: 'm', port: 'main', index: 0 }, { node: 's', port: 'main', index: 0 }),
    createConnection({ node: 's', port: 'main', index: 0 }, { node: 'r', port: 'main', index: 0 }),
  ],
})).done;
/** @type {import('@draflow/rule-node').RuleEvaluateResult | undefined} */
const matched = /** @type {any} */ (routed.runData['r']?.[0]?.output?.['main']?.[0]?.[0]?.json?.['rule']);
if (routed.status !== 'success' || JSON.stringify(matched?.output) !== '{"approvalRoute":"projectAdmin"}')
  throw new Error('Unexpected Rule Evaluate result: ' + JSON.stringify(matched));
// The same node evaluates a pinned decision table through @draflow/rules/table (R2-06).
/** @type {import('@draflow/rules/table').ResolvedDecisionTable} */
const routeTable = {
  definition: {
    schema: 'draflow.decisionTable', schemaVersion: 1, id: 'due-change.approval-route', revision: 1, semanticsVersion: 'strict/1', hitPolicy: 'first',
    inputSchema: dueChange.definition.inputSchema,
    outputSchema: { id: 'due-change.approval-route', revision: 1, type: 'object', fields: { approvalRoute: { type: 'string', required: true, nullable: false } } },
    rows: [{ id: 'long-delay', when: { field: 'delayDays', op: 'gte', value: 14 }, then: { approvalRoute: 'workspaceAdmin' } }],
    default: { then: { approvalRoute: 'none' } },
  },
  contentDigest: 'sha256:package-check-table',
  dependencies: [],
};
const tableRun = await new ExecutionEngine({
  registry: new NodeRegistry().registerAll([manualTriggerNode, setNode])
    .register(createRuleEvaluateNode({ resolve: ({ id, revision }) => id === routeTable.definition.id && revision === 1 ? routeTable : undefined })),
}).run(createWorkflow({
  id: 'packed-table', name: 'Packed table',
  nodes: [
    createNode({ id: 'm', type: 'draflow.manualTrigger', name: 'Manual', position: { x: 0, y: 0 } }),
    createNode({ id: 's', type: 'draflow.set', name: 'Set', position: { x: 240, y: 0 },
      parameters: { mode: 'manual', includeOtherFields: false, assignments: [{ name: 'delayDays', value: '21', type: 'number' }] } }),
    createNode({ id: 'r', type: RULE_EVALUATE_NODE_TYPE, name: 'Route', position: { x: 480, y: 0 },
      parameters: { ruleId: 'due-change.approval-route', revision: 1, contentDigest: 'sha256:package-check-table' } }),
  ],
  connections: [
    createConnection({ node: 'm', port: 'main', index: 0 }, { node: 's', port: 'main', index: 0 }),
    createConnection({ node: 's', port: 'main', index: 0 }, { node: 'r', port: 'main', index: 0 }),
  ],
})).done;
const tableHit = /** @type {any} */ (tableRun.runData['r']?.[0]?.output?.['main']?.[0]?.[0]?.json?.['rule'])?.hit;
if (tableRun.status !== 'success' || JSON.stringify(tableHit) !== '{"kind":"row","id":"long-delay","index":0}')
  throw new Error('Unexpected Rule Evaluate table result: ' + JSON.stringify(tableHit));
// The rule designer's document model opens the same table and moves a row (R1c-01). Its main
// entry defines no element, so it runs in Node (R1c-02).
defineRuleDesigner();
if (typeof globalThis.customElements !== 'undefined') throw new Error('Node has no custom elements to define');
const draft = openDraft(routeTable.definition);
const inserted = applyEdit(draft, { type: 'insertRow', index: 0, when: { field: 'delayDays', op: 'gte', value: 30 }, then: { approvalRoute: 'director' } });
if (draft.status !== 'valid' || !inserted.ok || inserted.draft.status !== 'valid'
  || JSON.stringify(/** @type {any} */ (inserted.draft.document).rows.map((/** @type {any} */ row) => row.id)) !== '["row-2","long-delay"]')
  throw new Error('Unexpected rule designer draft: ' + JSON.stringify(inserted));
console.log('headless: Manual → Set → If routed 1 item to True; Rule Evaluate routed 1 item to Matched, by a rule and by a decision table row; the rule designer inserted a row');
`);
  writeFileSync(join(host, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', lib: ['ES2022', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler',
      strict: true, noEmit: true, skipLibCheck: false, types: [], allowJs: true, checkJs: true,
    },
    files: ['element.ts', 'vanilla.ts', 'rules.ts', 'rule-designer.ts', 'automation.ts', 'automation-host.ts', 'automation-editor.ts', 'headless.mjs'],
  }, null, 2));
  try {
    run(join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], host);
  } catch (error) {
    problems.push('type-check of the guide snippets against the installed packages failed:\n' + (error.stdout || error.message));
  }

  const sizes = [];
  // The element and vanilla snippets use only the legacy packages. Bundled here, beside every
  // new package, they must hold none of them: what a host does not use stays out (§14.1).
  const legacyEntries = ['element.ts', 'vanilla.ts'];
  /** @type {Map<string, Uint8Array>} */
  const legacyBundles = new Map();
  for (const entry of [...legacyEntries, 'rule-designer.ts', 'automation.ts', 'automation-editor.ts']) {
    const result = await build({
      entryPoints: [join(host, entry)], absWorkingDir: host, bundle: true, write: false, format: 'esm',
      platform: 'browser', target: 'es2022', minify: true, metafile: true, logLevel: 'silent',
    });
    const legacy = legacyEntries.includes(entry);
    for (const path of strayInputs(result.metafile, host, legacy ? legacyPackages : packages, [entry])) {
      problems.push(legacy
        ? `${entry}: the legacy bundle holds ${path}, which is not a legacy package's dist file`
        : `${entry}: bundled ${path} instead of an installed dist file`);
    }
    if (legacy) legacyBundles.set(entry, result.outputFiles[0].contents);
    if (entry === 'automation.ts') {
      writeFileSync(join(host, 'automation.mjs'), result.outputFiles[0].contents);
      run('node', ['automation.mjs'], host);
    }
    sizes.push(`${entry.replace('.ts', '')} ${(gzipSync(result.outputFiles[0].contents, { level: 9 }).length / 1024).toFixed(1)} KB gzip`);
  }
  console.log(run('node', ['headless.mjs'], host).trim());

  // Headless use needs neither the DOM nor a Node-only driver (§14.1): core, nodes, runtime,
  // storage and human-task run a workflow in a realm with only the web platform globals.
  writeFileSync(join(host, 'web.mjs'), headlessScript({ web: true }));
  {
    const web = ['core', 'nodes', 'runtime', 'storage', 'human-task'];
    const { metafile, report } = await runWithoutDomOrNode(host, 'web.mjs');
    for (const path of strayInputs(metafile, host, web, ['web.mjs'])) problems.push(`web.mjs: bundled ${path}, which is not a dist file of ${web.join(', ')}`);
    console.log(report);
  }

  // The legacy configuration alone: an empty host installs only the legacy tarballs, runs a
  // workflow from Node, and builds the guide's element and vanilla snippets to the same bytes
  // as beside the new packages.
  const legacyHost = join(work, 'legacy-host');
  mkdirSync(legacyHost);
  writeFileSync(join(legacyHost, 'package.json'), JSON.stringify({
    name: 'draflow-legacy-host', private: true, type: 'module',
    dependencies: Object.fromEntries(files.filter((file) => legacyPackages.includes(packageOf(file)))
      .map((file) => ['@draflow/' + packageOf(file), 'file:' + join(tarballs, file)])),
  }, null, 2));
  run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock'], legacyHost);
  const legacyInstalled = readdirSync(join(legacyHost, 'node_modules', '@draflow')).sort();
  const legacyOthers = readdirSync(join(legacyHost, 'node_modules')).filter((entry) => !entry.startsWith('.') && entry !== '@draflow');
  if (legacyInstalled.join() !== [...legacyPackages].sort().join() || legacyOthers.length > 0) {
    problems.push(`the legacy host installed ${[...legacyOthers, ...legacyInstalled.map((name) => '@draflow/' + name)].join(', ')}, not just ${legacyPackages.map((name) => '@draflow/' + name).join(', ')}`);
  }
  for (const entry of legacyEntries) cpSync(join(host, entry), join(legacyHost, entry));
  writeFileSync(join(legacyHost, 'legacy.mjs'), headlessScript({ web: false }));
  writeFileSync(join(legacyHost, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', lib: ['ES2022', 'DOM', 'DOM.Iterable'], module: 'ESNext', moduleResolution: 'Bundler',
      strict: true, noEmit: true, skipLibCheck: false, types: [], allowJs: true, checkJs: true,
    },
    files: [...legacyEntries, 'legacy.mjs'],
  }, null, 2));
  try {
    run(join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], legacyHost);
  } catch (error) {
    problems.push('type-check of the legacy host against the legacy packages alone failed:\n' + (error.stdout || error.message));
  }
  console.log(run('node', ['legacy.mjs'], legacyHost).trim());
  for (const entry of legacyEntries) {
    const result = await build({
      entryPoints: [join(legacyHost, entry)], absWorkingDir: legacyHost, bundle: true, write: false, format: 'esm',
      platform: 'browser', target: 'es2022', minify: true, metafile: true, logLevel: 'silent',
    });
    for (const path of strayInputs(result.metafile, legacyHost, legacyPackages, [entry])) problems.push(`legacy host ${entry}: bundled ${path}`);
    if (Buffer.compare(result.outputFiles[0].contents, legacyBundles.get(entry) ?? new Uint8Array()) !== 0) {
      problems.push(`legacy host ${entry}: the bundle differs from the one built beside the new packages`);
    }
  }
  console.log(`legacy: ${legacyEntries.join(' and ')} build from the legacy packages alone, byte for byte as beside the new packages`);

  // R-08: @draflow/rules alone, from its tarball: no UI, DB, server or workflow packages.
  // Rules alone: a host that only needs conditions must not pull in the workflow packages.
  const rulesTarball = files.find((file) => file.startsWith('draflow-rules-'));
  if (!rulesTarball) throw new Error('no @draflow/rules tarball');
  const rulesHost = join(work, 'rules-host');
  mkdirSync(rulesHost);
  writeFileSync(join(rulesHost, 'package.json'), JSON.stringify({
    name: 'draflow-rules-host', private: true, type: 'module',
    dependencies: { '@draflow/rules': 'file:' + join(tarballs, rulesTarball) },
  }, null, 2));
  run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock'], rulesHost);
  const installedPackages = readdirSync(join(rulesHost, 'node_modules')).filter((entry) => !entry.startsWith('.'));
  const installedScoped = readdirSync(join(rulesHost, 'node_modules', '@draflow'));
  if (installedPackages.join() !== '@draflow' || installedScoped.join() !== 'rules') {
    problems.push(`@draflow/rules installed more than itself: ${[...installedPackages, ...installedScoped.map((name) => '@draflow/' + name)].join(', ')}`);
  }
  writeFileSync(join(rulesHost, 'rules.mjs'), `// @ts-check
import { evaluateRule, RULES_BUILD, validateRuleDefinition } from '@draflow/rules';
import { planTransition, validateStateDefinition } from '@draflow/rules/state';
import { evaluateDecisionTable, validateDecisionTable } from '@draflow/rules/table';
import { canonicalJson, checkPublication, computeContentDigest, diffDefinitions } from '@draflow/rules/manage';

/** The due-date change rule from the extension proposal (6.3). @type {import('@draflow/rules').ResolvedRuleDefinition} */
const resolved = {
  definition: {
    schema: 'draflow.rule', schemaVersion: 1, id: 'due-change.long-delay-route', revision: 1, semanticsVersion: 'strict/1',
    inputSchema: { id: 'due-change.approval-facts', revision: 1, fields: { delayDays: { type: 'number', integer: true, required: true, nullable: false } } },
    outputSchema: { id: 'due-change.approval-route', revision: 1, type: 'object', fields: { approvalRoute: { type: 'string', required: true, nullable: false } } },
    when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] },
    then: { approvalRoute: 'projectAdmin' },
  },
  contentDigest: 'sha256:package-check',
  dependencies: [],
};
if (!validateRuleDefinition(resolved).ok) throw new Error('The proposal rule did not validate');
const long = evaluateRule(resolved, { delayDays: 14 });
if (long.status !== 'matched' || JSON.stringify(long.output) !== '{"approvalRoute":"projectAdmin"}') throw new Error('Expected a match with its route');
const short = evaluateRule(resolved, { delayDays: 3 }, { trace: 'none' });
if (short.status !== 'notMatched' || 'output' in short || 'trace' in short) throw new Error('Expected no match, no output and no trace');
const wrong = evaluateRule(resolved, { delayDays: '14' });
if (wrong.status !== 'invalid' || wrong.issues[0]?.reason !== 'type_mismatch') throw new Error('Expected invalid input');
console.log('rules: @draflow/rules ' + RULES_BUILD + ' evaluates alone in Node (matched, notMatched, invalid)');

// The state subpath plans a guarded transition with the same rule evaluator.
/** @type {import('@draflow/rules/state').ResolvedStateDefinition} */
const machine = {
  definition: {
    schema: 'draflow.state', schemaVersion: 1, id: 'due-change.request', revision: 1, semanticsVersion: 'flat/1',
    initial: 'Requested',
    states: [{ id: 'Requested' }, { id: 'Approved' }, { id: 'Applied', terminal: true }],
    transitions: [
      { from: 'Requested', event: 'approve', to: 'Approved' },
      { from: 'Approved', event: 'apply', to: 'Applied', guard: { id: 'due-change.apply-guard', revision: 1 } },
    ],
  },
  contentDigest: 'sha256:package-check-state',
  guards: [{
    definition: {
      schema: 'draflow.rule', schemaVersion: 1, id: 'due-change.apply-guard', revision: 1, semanticsVersion: 'strict/1',
      inputSchema: { id: 'due-change.apply-facts', revision: 1, fields: { dueOnUnchanged: { type: 'boolean', required: true, nullable: false } } },
      when: { all: [{ field: 'dueOnUnchanged', op: 'eq', value: true }] },
    },
    contentDigest: 'sha256:package-check-guard',
    dependencies: [],
  }],
};
if (!validateStateDefinition(machine).ok) throw new Error('The state definition did not validate');
const applied = planTransition(machine, { state: 'Approved', recordVersion: 4, facts: { dueOnUnchanged: true } }, { type: 'apply' });
if (applied.status !== 'planned' || applied.to !== 'Applied' || applied.expectedRecordVersion !== 4) throw new Error('Expected a planned transition');
const stale = planTransition(machine, { state: 'Approved', recordVersion: 4, facts: { dueOnUnchanged: false } }, { type: 'apply' });
if (stale.status !== 'notAllowed' || stale.reason !== 'guardNotMatched') throw new Error('Expected the guard to stop the transition');
console.log('rules: @draflow/rules/state plans guarded transitions alone in Node (planned, notAllowed)');

// The table subpath checks a decision table against the same schemas and limits.
/** @type {import('@draflow/rules/table').ResolvedDecisionTable} */
const table = {
  definition: {
    schema: 'draflow.decisionTable', schemaVersion: 1, id: 'due-change.approval-route', revision: 1, semanticsVersion: 'strict/1',
    hitPolicy: 'first',
    inputSchema: resolved.definition.inputSchema,
    outputSchema: { id: 'due-change.approval-route', revision: 1, type: 'object', fields: { approvalRoute: { type: 'string', required: true, nullable: false } } },
    rows: [
      { id: 'long-delay', when: { all: [{ field: 'delayDays', op: 'gte', value: 14 }] }, then: { approvalRoute: 'workspaceAdmin' } },
      { id: 'short-delay', when: { all: [{ field: 'delayDays', op: 'gte', value: 1 }] }, then: { approvalRoute: 'projectLead' } },
    ],
    default: { then: { approvalRoute: 'none' } },
  },
  contentDigest: 'sha256:package-check-table',
  dependencies: [],
};
if (!validateDecisionTable(table).ok) throw new Error('The decision table did not validate');
const duplicated = validateDecisionTable({ ...table, definition: { ...table.definition, rows: [table.definition.rows[0], { ...JSON.parse(JSON.stringify(table.definition.rows[1])), id: 'long-delay' }] } });
if (duplicated.ok || duplicated.issues[0]?.reason !== 'duplicate_id') throw new Error('Expected a duplicate row ID');
if (evaluateRule(/** @type {any} */ (table), { delayDays: 14 }).status !== 'invalid') throw new Error('Expected evaluateRule to refuse a decision table');
const hit = evaluateDecisionTable(table, { delayDays: 3 });
if (hit.status !== 'matched' || hit.hit.kind !== 'row' || hit.hit.id !== 'short-delay') throw new Error('Expected the second row to decide');
const fallback = evaluateDecisionTable(table, { delayDays: 0 }, { trace: 'none' });
if (fallback.status !== 'matched' || fallback.hit.kind !== 'default' || 'trace' in fallback) throw new Error('Expected the default, without a trace');
const conflict = evaluateDecisionTable({ ...table, definition: { ...table.definition, hitPolicy: 'unique' } }, { delayDays: 20 });
if (conflict.status !== 'invalid' || conflict.issues[0]?.code !== 'conflict') throw new Error('Expected a UNIQUE conflict');
console.log('rules: @draflow/rules/table checks and evaluates decision tables alone in Node (row, default, conflict)');

// The manage subpath computes the content digest by the published rule (ADR 0005 section 3).
const canonical = canonicalJson({ b: 1, a: [true, null] });
if (!canonical.ok || canonical.json !== '{"a":[true,null],"b":1}') throw new Error('Expected canonical JSON');
const digest = await computeContentDigest({ b: 1, a: [true, null] });
// The SHA-256 of that text, computed with node:crypto.
if (!digest.ok || digest.contentDigest !== 'sha256:51705a2c9eb3e7e410a58f696a770c3ac3885a0cf43eb7fc88f5e47c11d4d30d') throw new Error('Expected the SHA-256 of the canonical JSON');
const revised = { ...table.definition, revision: 2, rows: [...table.definition.rows].reverse() };
const changes = diffDefinitions(table.definition, revised);
if (!changes.ok || changes.changes.map((change) => change.part + ':' + change.change).join() !== 'header:changed,row:moved') throw new Error('Expected a revision and a moved row');
/** @type {import('@draflow/rules/manage').SavedTests} */
const saved = {
  schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: table.definition.id },
  cases: [{ id: 'two-weeks', input: { delayDays: 14 }, expect: { status: 'matched', hit: { kind: 'row', id: 'long-delay' } } }],
};
const ready = await checkPublication({ candidate: { ...table.definition, revision: 2 }, previous: table, tests: saved });
if (!ready.publishable || ready.tests?.passed !== true || ready.changes?.length !== 1 || !ready.contentDigest?.startsWith('sha256:')) throw new Error('Expected revision 2 to be publishable');
const refused = await checkPublication({ candidate: revised, previous: table, tests: saved });
if (refused.publishable || refused.reasons.join() !== 'tests_failed') throw new Error('Expected the reordered rows to fail the saved test');
console.log('rules: @draflow/rules/manage computes digests and diffs, runs saved tests and checks publication alone in Node');
`);
  // A State-only host: it imports @draflow/rules/state and nothing else (§14.1), so its bundle
  // holds neither the decision tables nor the management code.
  writeFileSync(join(rulesHost, 'state.mjs'), `// @ts-check
import { planTransition, validateStateDefinition } from '@draflow/rules/state';

/** @type {import('@draflow/rules/state').ResolvedStateDefinition} */
const machine = {
  definition: {
    schema: 'draflow.state', schemaVersion: 1, id: 'due-change.request', revision: 1, semanticsVersion: 'flat/1',
    initial: 'Requested',
    states: [{ id: 'Requested' }, { id: 'Approved' }, { id: 'Rejected', terminal: true }, { id: 'Applied', terminal: true }],
    transitions: [
      { from: 'Requested', event: 'approve', to: 'Approved' },
      { from: 'Requested', event: 'reject', to: 'Rejected' },
      { from: 'Approved', event: 'apply', to: 'Applied', guard: { id: 'due-change.apply-guard', revision: 1 } },
    ],
  },
  contentDigest: 'sha256:package-check-state',
  guards: [{
    definition: {
      schema: 'draflow.rule', schemaVersion: 1, id: 'due-change.apply-guard', revision: 1, semanticsVersion: 'strict/1',
      inputSchema: { id: 'due-change.apply-facts', revision: 1, fields: { dueOnUnchanged: { type: 'boolean', required: true, nullable: false } } },
      when: { all: [{ field: 'dueOnUnchanged', op: 'eq', value: true }] },
    },
    contentDigest: 'sha256:package-check-guard',
    dependencies: [],
  }],
};
if (!validateStateDefinition(machine).ok) throw new Error('The state definition did not validate');
const approved = planTransition(machine, { state: 'Requested', recordVersion: 1, facts: {} }, { type: 'approve' });
if (approved.status !== 'planned' || approved.to !== 'Approved') throw new Error('Expected approve to be planned');
const applied = planTransition(machine, { state: 'Approved', recordVersion: 2, facts: { dueOnUnchanged: true } }, { type: 'apply' });
if (applied.status !== 'planned' || applied.to !== 'Applied' || applied.expectedRecordVersion !== 2) throw new Error('Expected a planned transition');
const guarded = planTransition(machine, { state: 'Approved', recordVersion: 2, facts: { dueOnUnchanged: false } }, { type: 'apply' });
if (guarded.status !== 'notAllowed' || guarded.reason !== 'guardNotMatched') throw new Error('Expected the guard to stop the transition');
const finished = planTransition(machine, { state: 'Rejected', recordVersion: 3, facts: {} }, { type: 'approve' });
if (finished.status !== 'notAllowed') throw new Error('Expected no transition out of a terminal state');
console.log('state: a host that imports only @draflow/rules/state plans transitions in Node (planned, guarded, terminal)');
`);
  // Only what an ES2022 host without DOM or Node types has, plus console for the check itself.
  writeFileSync(join(rulesHost, 'console.d.ts'), 'declare const console: { log(...values: unknown[]): void };\n');
  writeFileSync(join(rulesHost, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', lib: ['ES2022'], module: 'NodeNext', moduleResolution: 'NodeNext',
      strict: true, noEmit: true, skipLibCheck: false, types: [], allowJs: true, checkJs: true,
    },
    files: ['rules.mjs', 'state.mjs', 'console.d.ts'],
  }, null, 2));
  try {
    run(join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], rulesHost);
  } catch (error) {
    problems.push('type-check of the rules host against the installed @draflow/rules failed:\n' + (error.stdout || error.message));
  }
  console.log(run('node', ['rules.mjs'], rulesHost).trim());
  console.log(run('node', ['state.mjs'], rulesHost).trim());
  const rulesInstalled = join(rulesHost, 'node_modules', '@draflow', 'rules', 'dist') + sep;
  const rulesBundle = await build({
    entryPoints: [join(rulesHost, 'rules.mjs')], absWorkingDir: rulesHost, bundle: true, write: false, format: 'esm',
    platform: 'browser', target: 'es2022', minify: true, metafile: true, logLevel: 'silent',
  });
  for (const input of Object.keys(rulesBundle.metafile.inputs)) {
    const path = resolve(rulesHost, input);
    if (path !== join(rulesHost, 'rules.mjs') && !path.startsWith(rulesInstalled)) {
      problems.push(`rules.mjs: bundled ${relative(rulesHost, path)} instead of an installed @draflow/rules dist file`);
    }
  }
  sizes.push(`rules ${(gzipSync(rulesBundle.outputFiles[0].contents, { level: 9 }).length / 1024).toFixed(1)} KB gzip`);
  const stateBundle = await build({
    entryPoints: [join(rulesHost, 'state.mjs')], absWorkingDir: rulesHost, bundle: true, write: false, format: 'esm',
    platform: 'browser', target: 'es2022', minify: true, metafile: true, logLevel: 'silent',
  });
  const unused = ['table', 'manage'].map((subpath) => join(rulesInstalled, subpath) + sep);
  for (const path of strayInputs(stateBundle.metafile, rulesHost, ['rules'], ['state.mjs'])) problems.push(`state.mjs: bundled ${path}`);
  for (const input of Object.keys(stateBundle.metafile.inputs)) {
    const path = resolve(rulesHost, input);
    if (unused.some((directory) => path.startsWith(directory))) problems.push(`state.mjs: the State-only bundle holds ${relative(rulesHost, path)}`);
  }
  sizes.push(`state ${(gzipSync(stateBundle.outputFiles[0].contents, { level: 9 }).length / 1024).toFixed(1)} KB gzip`);

  // The conformance kit alone: hosts vendor this tarball, with no local patches (I1a-05).
  const kitTarballs = join(work, 'kit-tarballs');
  mkdirSync(kitTarballs);
  run('pnpm', ['pack', '--pack-destination', kitTarballs], join(root, 'packages', 'host-conformance'));
  const [kitTarball] = readdirSync(kitTarballs).filter((file) => file.endsWith('.tgz'));
  if (!kitTarball) throw new Error('no @draflow/host-conformance tarball');
  const kitPath = join(kitTarballs, kitTarball);
  const kitEntries = new Set(run('tar', ['-tzf', kitPath]).split('\n').filter(Boolean).map((entry) => entry.replace(/^package\//, '')));
  const kitManifest = JSON.parse(run('tar', ['-xzOf', kitPath, 'package/package.json']));
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const dependency of Object.keys(kitManifest[field] ?? {})) {
      problems.push(`@draflow/host-conformance (${kitTarball}): ${field}.${dependency}: the kit must have no runtime dependency`);
    }
  }
  for (const target of [kitManifest.types, ...Object.values(kitManifest.exports?.['.'] ?? {})].filter(Boolean)) {
    if (!kitEntries.has(target.replace(/^\.\//, ''))) problems.push(`@draflow/host-conformance: export target ${target} is not in the tarball`);
  }
  for (const entry of kitEntries) {
    if (entry.endsWith('.tsbuildinfo')) problems.push(`@draflow/host-conformance: ships build cache ${entry}`);
  }
  const kitHost = join(work, 'kit-host');
  mkdirSync(kitHost);
  writeFileSync(join(kitHost, 'package.json'), JSON.stringify({
    name: 'draflow-kit-host', private: true, type: 'module',
    devDependencies: { '@draflow/host-conformance': 'file:' + kitPath },
  }, null, 2));
  run('npm', ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock'], kitHost);
  const kitInstalled = readdirSync(join(kitHost, 'node_modules', '@draflow'));
  const kitOthers = readdirSync(join(kitHost, 'node_modules')).filter((entry) => !entry.startsWith('.') && entry !== '@draflow');
  if (kitInstalled.join() !== 'host-conformance' || kitOthers.length > 0) {
    problems.push(`@draflow/host-conformance installed more than itself: ${[...kitOthers, ...kitInstalled.map((name) => '@draflow/' + name)].join(', ')}`);
  }
  // The rule publication cases need checkPublication, which the kit does not ship: take it
  // from the rules host, as installed from its tarball.
  writeFileSync(join(rulesHost, 'manage.mjs'), "export { checkPublication } from '@draflow/rules/manage';\n");
  writeFileSync(join(kitHost, 'kit.mjs'), `// @ts-check
import { conformanceCases, createTestHost, rulePublicationCases, runConformance } from '@draflow/host-conformance';

/** A host's adapters as Draflow takes them, typed by the kit alone. @type {(host: import('@draflow/host-conformance').ConformanceHost, tenantId: string) => { approvals: import('@draflow/host-conformance').ApprovalPort, commands: import('@draflow/host-conformance').CommandPort | undefined }} */
const adapters = (host, tenantId) => ({ approvals: host.approvals(tenantId), commands: host.commands?.port(tenantId) });
const probe = createTestHost();
const scene = await probe.setup();
if (typeof adapters(probe, scene.tenantId).approvals.create !== 'function') throw new Error('The test host has no approval port');
await probe.close?.();
// Alone, the test host has no rule publication, and those cases are skipped.
const alone = await runConformance(() => createTestHost(), conformanceCases);
const skipped = alone.filter((result) => result.status === 'skipped').map((result) => result.id).sort();
if (alone.some((result) => result.status === 'failed') || skipped.join() !== rulePublicationCases.map((check) => check.id).sort().join())
  throw new Error('Alone, the kit should skip only the rule publication cases: ' + JSON.stringify(alone.filter((result) => result.status !== 'passed').map((result) => [result.id, result.status])));
const manage = ${JSON.stringify(pathToFileURL(join(rulesHost, 'manage.mjs')).href)};
/** @type {{ checkPublication: NonNullable<import('@draflow/host-conformance').TestHostOptions['checkPublication']> }} */
const { checkPublication } = await import(manage);
const results = await runConformance(() => createTestHost({ checkPublication }), conformanceCases);
const failed = results.filter((result) => result.status !== 'passed');
if (results.length !== conformanceCases.length || failed.length > 0)
  throw new Error('Cases that did not pass: ' + failed.map((result) => result.id + ' ' + result.status).join(', '));
console.log('kit: @draflow/host-conformance runs alone in Node; ' + results.length + ' cases pass against its test host, ' + rulePublicationCases.length + ' of them with checkPublication from the @draflow/rules tarball');
`);
  writeFileSync(join(kitHost, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', lib: ['ES2022', 'DOM'], module: 'NodeNext', moduleResolution: 'NodeNext',
      strict: true, noEmit: true, skipLibCheck: false, types: [], allowJs: true, checkJs: true,
    },
    files: ['kit.mjs'],
  }, null, 2));
  try {
    run(join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], kitHost);
  } catch (error) {
    problems.push('type-check of a host against the installed @draflow/host-conformance failed:\n' + (error.stdout || error.message));
  }
  console.log(run('node', ['kit.mjs'], kitHost).trim());
  const kitDigest = createHash('sha256').update(readFileSync(kitPath)).digest('hex');

  if (problems.length) {
    console.error(problems.map((problem) => '✗ ' + problem).join('\n'));
    process.exitCode = 1;
  } else {
    if (release) stageRelease(tarballs, files);
    if (out) {
      mkdirSync(out, { recursive: true });
      for (const file of files) cpSync(join(tarballs, file), join(out, file));
      cpSync(kitPath, join(out, kitTarball));
    }
    console.log(`✓ ${files.length} packages install into an empty host; guide snippets build from them (${sizes.join(', ')})`);
    if (out) console.log(`Tarballs: ${relative(process.cwd(), out) || '.'}/ — install with: npm install ${files.map((f) => relative(process.cwd(), join(out, f))).join(' ')}`);
    console.log(`✓ ${kitTarball} has no runtime dependency and passes its own cases alone (sha256 ${kitDigest}${out ? '' : ', not kept: use --out'})`);
  }
} catch (error) {
  console.error([...problems.map((problem) => '✗ ' + problem), '✗ ' + (error.stderr?.trim() || error.message)].join('\n'));
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
