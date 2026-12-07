/// <reference types="node" />
/**
 * Package boundaries for @draflow/rule-node (docs/rules-r1b-plan.md):
 * - its runtime dependencies are @draflow/core and @draflow/rules only, and of the rules
 *   subpaths it imports `./table` alone (ADR 0005 section 9), never `./manage` or `./state`;
 * - it takes only types from @draflow/core, so it adds no core code of its own;
 * - it reads no clock, randomness or IO except through the node context;
 * - no other package depends on it: hosts opt in by registering the node. The one
 *   exception is the Prood worker entry point, which registers it for the I1a reference
 *   workflow (docs/i1a-plan.md section 6); it loads the node only when Prood supplies a
 *   rule lookup, so the server still declares no dependency on it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RULE_EVALUATE_NODE_TYPE } from '../src/index.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const ruleNode = join(root, 'packages/rule-node');
/** Deployment entry points that may register the node (docs/i1a-plan.md section 6). */
const registering = new Set(['apps/server/src/prood-worker.mjs']);

function sources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mts|js|mjs)$/.test(entry) && !entry.endsWith('.d.ts') ? [path] : [];
  });
}

/** Removes comments and string contents so only code is matched. */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, '``')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

interface ModuleReference {
  specifier: string;
  /** `import type` / `export type`: erased from the build. */
  typeOnly: boolean;
}

function references(text: string): ModuleReference[] {
  const found: ModuleReference[] = [];
  for (const match of text.matchAll(/\b(?:import|export)\b(\s+type\b)?[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g)) {
    found.push({ specifier: match[2]!, typeOnly: match[1] !== undefined });
  }
  for (const match of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)) found.push({ specifier: match[1]!, typeOnly: false });
  for (const match of text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) found.push({ specifier: match[1]!, typeOnly: false });
  return found;
}

const manifest = (path: string) => JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

describe('@draflow/rule-node boundaries', () => {
  it('depends on @draflow/core and @draflow/rules only', () => {
    const own = manifest('packages/rule-node');
    expect(Object.keys(own.dependencies ?? {}).sort()).toEqual(['@draflow/core', '@draflow/rules']);
    expect(own.peerDependencies ?? {}).toEqual({});
    expect(own.optionalDependencies ?? {}).toEqual({});
  });

  it('names the node type it will register', () => {
    expect(RULE_EVALUATE_NODE_TYPE).toBe('draflow.ruleEvaluate');
  });

  it('imports its own modules, @draflow/rules and its table subpath, and only types from @draflow/core', () => {
    for (const file of sources(join(ruleNode, 'src'))) {
      for (const { specifier, typeOnly } of references(readFileSync(file, 'utf8'))) {
        const where = `${relative(root, file)}: ${specifier}`;
        if (specifier === '@draflow/core') expect(typeOnly, where).toBe(true);
        else expect(specifier, where).toMatch(/^(?:\.\.?\/|@draflow\/rules(?:\/table)?$)/);
      }
    }
  });

  it('reads no clock, randomness, IO or host globals', () => {
    const forbidden =
      /\b(?:Date|performance|Math\s*\.\s*random|crypto|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|globalThis|window|self|document|navigator|process|require|module|Buffer|eval|Function)\b/;
    for (const file of sources(join(ruleNode, 'src'))) {
      const match = code(readFileSync(file, 'utf8')).match(forbidden);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  // P-02: no other package depends on the Rule Evaluate node.
  it('is not a dependency of any other package', () => {
    for (const path of [
      'packages/core',
      'packages/nodes',
      'packages/runtime',
      'packages/storage',
      'packages/element',
      'packages/rules',
      'apps/server',
    ]) {
      const own = manifest(path);
      for (const field of [own.dependencies, own.peerDependencies, own.optionalDependencies]) {
        expect(Object.keys(field ?? {}), path).not.toContain('@draflow/rule-node');
      }
      for (const file of sources(join(root, path, 'src'))) {
        if (registering.has(relative(root, file))) continue;
        const imported = references(readFileSync(file, 'utf8')).filter(({ specifier }) => specifier.startsWith('@draflow/rule-node'));
        expect(imported, relative(root, file)).toEqual([]);
      }
    }
  });

  it('leaves the editor general: it pins rules through parameter sets, depending on no rules package (ADR 0006 §6)', () => {
    const own = manifest('packages/element');
    for (const field of [own.dependencies, own.peerDependencies, own.optionalDependencies]) {
      expect(Object.keys(field ?? {}).filter((name) => /^@draflow\/rule/.test(name))).toEqual([]);
    }
    for (const file of sources(join(root, 'packages/element/src'))) {
      const imported = references(readFileSync(file, 'utf8')).filter(({ specifier }) => specifier.startsWith('@draflow/rule'));
      expect(imported, relative(root, file)).toEqual([]);
    }
  });

  it('is registered only by the entry points allowed to, which do register it', () => {
    for (const path of registering) {
      const imported = references(readFileSync(join(root, path), 'utf8')).map(({ specifier }) => specifier);
      expect(imported, path).toContain('@draflow/rule-node');
    }
  });
});
