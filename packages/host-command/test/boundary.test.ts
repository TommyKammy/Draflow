/// <reference types="node" />
/**
 * Package boundaries for I1a (docs/adr/0004-modes-commands-lifecycle.md):
 * - @draflow/host-command depends on @draflow/core only, and takes only types from it;
 * - it reads no clock, randomness or IO itself: the host port does that;
 * - no workflow package depends on it (apps/server may, as the opt-in host extension);
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOST_COMMAND_NODE_TYPE, HOST_COMMAND_WAIT_KIND } from '../src/index.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const hostCommand = join(root, 'packages/host-command');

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

interface Manifest {
  private?: boolean;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}
const manifest = (path: string) => JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')) as Manifest;
const runtimeDependencies = (own: Manifest) =>
  [own.dependencies, own.peerDependencies, own.optionalDependencies].flatMap((field) => Object.keys(field ?? {}));

const published = ['core', 'nodes', 'runtime', 'storage', 'element', 'rules', 'rule-node', 'human-task', 'host-command'].map(
  (name) => `packages/${name}`,
);

describe('@draflow/host-command boundaries', () => {
  it('depends on @draflow/core only', () => {
    const own = manifest('packages/host-command');
    expect(Object.keys(own.dependencies ?? {})).toEqual(['@draflow/core']);
    expect(own.peerDependencies ?? {}).toEqual({});
    expect(own.optionalDependencies ?? {}).toEqual({});
  });

  it('names the node type and the host wait kind', () => {
    expect(HOST_COMMAND_NODE_TYPE).toBe('draflow.hostCommand');
    expect(HOST_COMMAND_WAIT_KIND).toBe('command');
  });

  it('imports its own modules and only types from @draflow/core', () => {
    for (const file of sources(join(hostCommand, 'src'))) {
      for (const { specifier, typeOnly } of references(readFileSync(file, 'utf8'))) {
        const where = `${relative(root, file)}: ${specifier}`;
        if (specifier === '@draflow/core') expect(typeOnly, where).toBe(true);
        else expect(specifier, where).toMatch(/^\.\.?\//);
      }
    }
  });

  it('reads no clock, randomness, IO or host globals', () => {
    const forbidden =
      /\b(?:Date|performance|Math\s*\.\s*random|crypto|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|globalThis|window|self|document|navigator|process|require|module|Buffer|eval|Function)\b/;
    for (const file of sources(join(hostCommand, 'src'))) {
      const match = code(readFileSync(file, 'utf8')).match(forbidden);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  it('is not a dependency of the workflow packages', () => {
    for (const path of published.filter((path) => path !== 'packages/host-command')) {
      expect(runtimeDependencies(manifest(path)), path).not.toContain('@draflow/host-command');
      for (const file of sources(join(root, path, 'src'))) {
        const imported = references(readFileSync(file, 'utf8')).filter(({ specifier }) => specifier.startsWith('@draflow/host-command'));
        expect(imported, relative(root, file)).toEqual([]);
      }
    }
  });
});
