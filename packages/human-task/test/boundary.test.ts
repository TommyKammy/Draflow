/// <reference types="node" />
/**
 * Package boundaries for H1a (docs/adr/0003-approval-binding.md):
 * - @draflow/human-task depends on @draflow/core only, and takes only types from it;
 * - it reads no clock, randomness or IO itself: the host port does that;
 * - no workflow package depends on it (apps/server may, as the opt-in host extension);
 * - @draflow/host-conformance is private, and nothing that is published depends on it; it
 *   has no runtime dependency itself, so hosts vendor its tarball unpatched (I1a-05).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { APPROVAL_NODE_TYPE, APPROVAL_WAIT_KIND } from '../src/index.js';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const humanTask = join(root, 'packages/human-task');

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

describe('@draflow/human-task boundaries', () => {
  it('depends on @draflow/core only', () => {
    const own = manifest('packages/human-task');
    expect(Object.keys(own.dependencies ?? {})).toEqual(['@draflow/core']);
    expect(own.peerDependencies ?? {}).toEqual({});
    expect(own.optionalDependencies ?? {}).toEqual({});
  });

  it('names the node type and the host wait kind', () => {
    expect(APPROVAL_NODE_TYPE).toBe('draflow.approval');
    expect(APPROVAL_WAIT_KIND).toBe('approval');
  });

  it('imports its own modules and only types from @draflow/core', () => {
    for (const file of sources(join(humanTask, 'src'))) {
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
    for (const file of sources(join(humanTask, 'src'))) {
      const match = code(readFileSync(file, 'utf8')).match(forbidden);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  // P-02: the workflow packages do not depend on human-task.
  it('is not a dependency of the workflow packages', () => {
    for (const path of published.filter((path) => path !== 'packages/human-task')) {
      expect(runtimeDependencies(manifest(path)), path).not.toContain('@draflow/human-task');
      for (const file of sources(join(root, path, 'src'))) {
        const imported = references(readFileSync(file, 'utf8')).filter(({ specifier }) => specifier.startsWith('@draflow/human-task'));
        expect(imported, relative(root, file)).toEqual([]);
      }
    }
  });
});

describe('@draflow/host-conformance boundaries', () => {
  it('is private', () => {
    expect(manifest('packages/host-conformance').private).toBe(true);
  });

  it('is not a dependency of anything published or of the server', () => {
    for (const path of [...published, 'apps/server']) {
      expect(runtimeDependencies(manifest(path)), path).not.toContain('@draflow/host-conformance');
      for (const file of sources(join(root, path, 'src'))) {
        const imported = references(readFileSync(file, 'utf8')).filter(({ specifier }) =>
          specifier.startsWith('@draflow/host-conformance'),
        );
        expect(imported, relative(root, file)).toEqual([]);
      }
    }
  });

  it('is packed by package:check on its own, outside the published packages', () => {
    const script = readFileSync(join(root, 'scripts/package-check.mjs'), 'utf8');
    // The published packages are the legacy ones and the proposal's new ones (C1-03).
    const list = (name: string) => script.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))?.[1] ?? '';
    expect(list('packages')).toBe('...legacyPackages, ...newPackages');
    expect(list('newPackages')).toContain("'human-task'");
    expect(list('legacyPackages')).not.toContain('human-task');
    for (const name of ['legacyPackages', 'newPackages']) expect(list(name)).not.toContain('host-conformance');
    expect(script).toContain("join(root, 'packages', 'host-conformance')");
  });

  it('has no runtime dependency, so a host vendors its tarball without patches (I1a-05)', () => {
    const kit = manifest('packages/host-conformance');
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies'] as const) expect(kit[field], field).toBeUndefined();
    for (const file of sources(join(root, 'packages/host-conformance/src'))) {
      const imported = references(readFileSync(file, 'utf8')).filter(({ specifier }) => specifier.startsWith('@draflow/'));
      expect(imported, relative(root, file)).toEqual([]);
    }
  });
});
