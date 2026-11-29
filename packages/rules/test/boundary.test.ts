/// <reference types="node" />
/**
 * Package boundaries for @draflow/rules (docs/rules-r1a-plan.md, ADR-A):
 * - no runtime dependencies, so hosts can take Rules without the workflow packages;
 * - its sources import only each other and read no clock, randomness, IO or host globals;
 * - the existing packages do not depend on it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RULES_BUILD } from '../src/index.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const rules = join(root, 'packages/rules');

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

function specifiers(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g)) found.push(match[1]!);
  for (const match of text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)) found.push(match[1]!);
  for (const match of text.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) found.push(match[1]!);
  return found;
}

const manifest = (path: string) => JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) as {
  version: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

describe('@draflow/rules boundaries', () => {
  it('has no runtime dependencies', () => {
    const own = manifest('packages/rules');
    expect(own.dependencies ?? {}).toEqual({});
    expect(own.peerDependencies ?? {}).toEqual({});
    expect(own.optionalDependencies ?? {}).toEqual({});
  });

  it('reports the package version as its build', () => {
    expect(RULES_BUILD).toBe(manifest('packages/rules').version);
  });

  it('imports only its own modules', () => {
    for (const file of sources(join(rules, 'src'))) {
      for (const specifier of specifiers(readFileSync(file, 'utf8'))) {
        expect(specifier, relative(root, file)).toMatch(/^\.\.?\//);
      }
    }
  });

  it('reads no clock, randomness, IO or host globals', () => {
    const forbidden =
      /\b(?:Date|performance|Math\s*\.\s*random|crypto|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|queueMicrotask|globalThis|window|self|document|navigator|process|require|module|Buffer|eval|Function|TextEncoder|TextDecoder|structuredClone)\b/;
    for (const file of sources(join(rules, 'src'))) {
      const match = code(readFileSync(file, 'utf8')).match(forbidden);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  it('is not a dependency of the existing packages', () => {
    for (const path of ['packages/core', 'packages/nodes', 'packages/runtime', 'packages/storage', 'packages/element', 'apps/server']) {
      const own = manifest(path);
      for (const field of [own.dependencies, own.peerDependencies, own.optionalDependencies]) {
        expect(Object.keys(field ?? {}), path).not.toContain('@draflow/rules');
      }
      for (const file of sources(join(root, path, 'src'))) {
        const imported = specifiers(readFileSync(file, 'utf8')).filter((specifier) => specifier.startsWith('@draflow/rules'));
        expect(imported, relative(root, file)).toEqual([]);
      }
    }
  });
});
