/// <reference types="node" />
/**
 * Package boundaries for @draflow/rule-designer (ADR 0006 section 2):
 * - its only runtime dependency is @draflow/rules; it depends on neither @draflow/element
 *   nor @draflow/core, so hosts that do not edit rules ship none of it (P-02);
 * - the document model reads no clock, randomness, IO, DOM or host globals; the custom
 *   element (src/element, src/define.ts) uses the DOM but no clock, randomness, IO or storage;
 * - no other package depends on it: hosts opt in. The demo is such a host (its Rule Designer
 *   page, R1c-07), and its workflow page still loads none of it.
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

  it('imports its own modules and @draflow/rules with its table and manage subpaths only', () => {
    for (const file of sources(join(designer, 'src'))) {
      for (const { specifier } of references(readFileSync(file, 'utf8'))) {
        expect(specifier, `${relative(root, file)}: ${specifier}`).toMatch(/^(?:\.\.?\/|@draflow\/rules(?:\/(?:table|manage))?$)/);
      }
    }
  });

  const element = (file: string) => file.includes(join('src', 'element')) || file.endsWith(join('src', 'define.ts'));
  const impure =
    /\b(?:Date|performance|Math\s*\.\s*random|crypto|fetch|XMLHttpRequest|WebSocket|setTimeout|setInterval|requestAnimationFrame|localStorage|sessionStorage|indexedDB|globalThis|window|self|navigator|process|require|module|Buffer|eval|Function|structuredClone)\b/;

  // The model names definitions `document`, so only the DOM document's own members are matched.
  it('keeps the document model free of clock, randomness, IO, DOM and host globals', () => {
    const forbidden = new RegExp(`${impure.source}|\\b(?:customElements|HTMLElement|ShadowRoot|CustomEvent|EventTarget)\\b|\\bdocument\\s*\\.\\s*(?:create\\w*|query\\w*|getElement\\w*|body|head|documentElement|cookie|location|defaultView|activeElement)\\b`);
    const model = sources(join(designer, 'src')).filter((file) => !element(file));
    expect(model.map((file) => relative(designer, file)).sort()).toEqual(['src/draft.ts', 'src/edits.ts', 'src/index.ts', 'src/leaf.ts', 'src/manage.ts', 'src/operators.ts', 'src/output.ts', 'src/pointer.ts', 'src/simulate.ts']);
    for (const file of model) {
      const match = code(readFileSync(file, 'utf8')).match(forbidden);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  it('keeps the custom element free of clock, randomness, IO and storage', () => {
    const files = sources(join(designer, 'src')).filter(element);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const match = code(readFileSync(file, 'utf8')).match(impure);
      expect(match?.[0], relative(root, file)).toBeUndefined();
    }
  });

  it('defines nothing when its main entry is imported, so it runs in Node', async () => {
    const entry = await import('../src/index.js');
    expect(typeof entry.defineRuleDesigner).toBe('function');
    entry.defineRuleDesigner(); // no custom elements in Node: a no-op
    expect(typeof (globalThis as { customElements?: unknown }).customElements).toBe('undefined');
  });

  it('is not a dependency of any other package', () => {
    for (const path of ['packages/core', 'packages/nodes', 'packages/runtime', 'packages/storage', 'packages/element', 'packages/rules', 'packages/rule-node', 'apps/server']) {
      const own = manifest(path);
      for (const field of [own.dependencies, own.peerDependencies, own.optionalDependencies]) {
        expect(Object.keys(field ?? {}), path).not.toContain('@draflow/rule-designer');
      }
    }
  });

  it("is loaded by the demo's Rule Designer page only, not by its workflow page", () => {
    const demo = join(root, 'apps/demo');
    const specifiers = (file: string) => references(readFileSync(join(demo, file), 'utf8')).map(({ specifier }) => specifier);
    expect(specifiers('rules.ts')).toContain('@draflow/rule-designer/define');
    expect(specifiers('main.ts').filter((specifier) => specifier.startsWith('@draflow/rule') || specifier.startsWith('./rule'))).toEqual([]);
    expect(readFileSync(join(demo, 'index.html'), 'utf8')).not.toMatch(/rules\.ts|rule-designer/);
  });
});
