// I1b-01: no business of a host is built into Draflow (proposal 13.1, I1b; I1b plan B-04).
// The due-date change of I1a lives in Prood, in the conformance kit's test host and in test
// fixtures. The published packages and the server's own code name none of it. The one
// exception is the default workflow `prood-worker.mjs` starts for a request without an
// operation type, which I1b-03-P removes. Comments may use the flow as an example.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const published = ['core', 'nodes', 'runtime', 'storage', 'element', 'rules', 'rule-node', 'human-task', 'host-command'];
const directories = [...published.map((name) => join(root, 'packages', name, 'src')), join(root, 'apps/server/src')];

/** Words of the due-date change flow. `calendar` is left out: cron schedules use it too. */
const VOCABULARY = /dueChange|due-change|dueOn|DueOn|delayDays|longDelay|long-delay/;
const EXCEPTIONS = new Map([
  ['apps/server/src/prood-worker.mjs', ["workflowId: process.env.DRAFLOW_WORKFLOW_ID ?? 'due-change',"]],
]);

function sources(directory) {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mts|js|mjs)$/.test(entry) && !entry.endsWith('.d.ts') ? [path] : [];
  });
}

/** The file without comments, line by line. Strings stay: a default value is code. */
function codeLines(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`\\])\/\/.*$/, '$1').trim());
}

test('the published packages and the server name no business of a host (I1b plan B-04)', () => {
  const files = directories.flatMap(sources);
  assert.ok(files.length > 50, 'the sources were found');
  for (const file of files) {
    const path = relative(root, file).split('\\').join('/');
    const found = codeLines(readFileSync(file, 'utf8')).filter((line) => VOCABULARY.test(line));
    assert.deepEqual(found, EXCEPTIONS.get(path) ?? [], path);
  }
});
