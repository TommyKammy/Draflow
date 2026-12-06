/// <reference types="node" />
/**
 * Package boundaries for @draflow/rule-designer (ADR 0006 section 2):
 * - its only runtime dependency is @draflow/rules; it depends on neither @draflow/element
 *   nor @draflow/core, so hosts that do not edit rules ship none of it (P-02);
 * - the document model reads no clock, randomness, IO or host globals;
 * - no other package depends on it: hosts opt in.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const designer = join(root, 'packages/rule-designer');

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

describe('@draflow/rule-designer boundaries', () => {
  it('depends on @draflow/rules only', () => {
    const own = manifest('packages/rule-designer');
    expect(Object.keys(own.dependencies ?? {})).toEqual(['@draflow/rules']);
    expect(own.peerDependencies ?? {}).toEqual({});
    expect(own.optionalDependencies ?? {}).toEqual({});
  });

  it('imports its own modules and @draflow/rules with its table subpath only', () => {
    for (const file of sources(join(designer, 'src'))) {
      for (const { specifier } of references(readFileSync(file, 'utf8'))) {
        expect(specifier, `${relative(root, file)}: ${specifier}`).toMatch(/^(?:\.\.?\/|@draflow\/rules(?:\/table)?$)/);
      }
    }
  });

  // `document` is not listed: the model names definitions so. The package's tsconfig leaves
  // out the DOM library, so the DOM's `document` would not compile.
  it('reads no clock, randomness, IO or host globals', () => {
    const forbidden =
      /\b(?:Date|performance|Math\s*\.\s*random|crypto|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|globalThis|window|self|navigator|process|require|module|Buffer|eval|Function|structuredClone)\b/;
    for (const file of sources(join(designer, 'src'))) {
      const match = code(readFileSync(file, 'utf8')).match(forbidden);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  it('is not a dependency of any other package', () => {
    for (const path of ['packages/core', 'packages/nodes', 'packages/runtime', 'packages/storage', 'packages/element', 'packages/rules', 'packages/rule-node', 'apps/server', 'apps/demo']) {
      const own = manifest(path);
      for (const field of [own.dependencies, own.peerDependencies, own.optionalDependencies]) {
        expect(Object.keys(field ?? {}), path).not.toContain('@draflow/rule-designer');
      }
    }
  });
});
