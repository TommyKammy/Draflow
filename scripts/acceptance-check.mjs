/**
 * Checks docs/acceptance.md, the acceptance matrix of extension proposal v0.3 (C1-01):
 * - each of the 47 cases is in the matrix exactly once, and nothing else is;
 * - the status is 確認済み (covered), 一部 (partial) or 対象外 (out of scope);
 * - covered and partial cases name at least one evidence file, and each one exists and
 *   writes the case ID, so a test rewritten without it fails this check;
 * - a partial case names the C1 issue that finishes it; an out-of-scope case names the
 *   condition for revisiting it (見直す条件) and no evidence;
 * - the summary line matches the matrix.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const range = (prefix, from, to, width = 2) =>
  Array.from({ length: to - from + 1 }, (_, index) => `${prefix}${String(from + index).padStart(width, '0')}`);
const CASES = [
  ...range('H-A', 1, 13), 'H-B01',
  ...range('I-0', 1, 3, 1),
  ...range('R-', 1, 12),
  ...range('S-0', 1, 5, 1),
  ...range('X-', 1, 10),
  'P-01', 'P-02', 'U-01',
];
const STATUSES = { covered: '確認済み', partial: '一部', outOfScope: '対象外' };

/** The ID as a token: `R-01` but not `R-010`, `XR-01` or part of `H-A01`'s neighbours. */
const cites = (text, id) => new RegExp(`(?<![A-Za-z0-9-])${id}(?![0-9])`).test(text);

const problems = [];
const text = readFileSync(join(root, 'docs/acceptance.md'), 'utf8');
const rows = new Map();
for (const line of text.split('\n')) {
  const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
  if (cells.length !== 6 || !/^[A-Z]-|^H-[AB]/.test(cells[0])) continue;
  const [id, , status, evidence, ci, rest] = cells;
  if (rows.has(id)) problems.push(`${id}: listed twice`);
  rows.set(id, { status, evidence, ci, rest });
}

for (const id of CASES) if (!rows.has(id)) problems.push(`${id}: missing from the matrix`);
for (const [id, row] of rows) {
  if (!CASES.includes(id)) {
    problems.push(`${id}: not an acceptance case of the proposal`);
    continue;
  }
  const files = [...row.evidence.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  switch (row.status) {
    case STATUSES.covered:
    case STATUSES.partial:
      if (files.length === 0) problems.push(`${id}: no evidence file`);
      if (!row.ci) problems.push(`${id}: no CI job`);
      for (const file of files) {
        const path = join(root, file);
        if (!existsSync(path)) problems.push(`${id}: ${file} does not exist`);
        else if (!cites(readFileSync(path, 'utf8'), id)) problems.push(`${id}: ${file} does not cite ${id}`);
      }
      if (row.status === STATUSES.partial && !/C1-/.test(row.rest)) problems.push(`${id}: partial without the C1 issue that finishes it`);
      if (row.status === STATUSES.covered && row.rest) problems.push(`${id}: covered, yet something is left`);
      break;
    case STATUSES.outOfScope:
      if (files.length > 0) problems.push(`${id}: out of scope, yet evidence is listed`);
      if (!row.rest.includes('見直す条件')) problems.push(`${id}: out of scope without the condition for revisiting it`);
      break;
    default:
      problems.push(`${id}: unknown status "${row.status}"`);
  }
}

const count = (status) => [...rows.values()].filter((row) => row.status === status).length;
const summary = text.match(/\*\*集計：\*\* 確認済み (\d+)・一部 (\d+)・対象外 (\d+)（計 (\d+)）/);
const counts = [count(STATUSES.covered), count(STATUSES.partial), count(STATUSES.outOfScope), rows.size];
if (!summary) problems.push('no summary line');
else if (summary.slice(1).map(Number).join() !== counts.join()) {
  problems.push(`summary says ${summary.slice(1).join('/')}, the matrix has ${counts.join('/')}`);
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  process.exit(1);
}
console.log(`✓ ${rows.size} acceptance cases: ${counts[0]} covered, ${counts[1]} partial, ${counts[2]} out of scope; every evidence file cites its case`);
