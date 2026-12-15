// Run after build. The shared ledger is optional and must never replace the SQLite suite.
import { spawnSync } from 'node:child_process';

const { DRAFLOW_TEST_POSTGRES: postgres, ...local } = process.env;
const server = ['apps/server/test/automation.test.mjs', 'apps/server/test/automation-wait.test.mjs'];
const results = [];
function check(name, args, env = local) {
  console.log('\n--- ' + name + ' ---');
  const { status, error } = spawnSync(process.execPath, args, { stdio: 'inherit', env });
  if (error) console.error(error.message);
  results.push([name, status === 0 ? 'PASS' : 'FAIL']);
  if (status !== 0) process.exitCode = 1;
}

const pnpm = process.env.npm_execpath;
check('Automation definitions and trials', [pnpm, 'exec', 'vitest', 'run', 'packages/automation']);
check('SQLite', ['--test', ...server, 'apps/server/test/automation-trial.test.mjs']);
if (postgres) check('PostgreSQL + SQLite', ['--test', ...server], process.env);
else results.push(['PostgreSQL + SQLite', 'SKIP (DRAFLOW_TEST_POSTGRES unset)']);
check('Chromium + SQLite', [pnpm, 'exec', 'playwright', 'test', 'automation']);
check('Packed packages and legacy host', [pnpm, 'package:check']);
check('Existing workflow example', ['examples/run-workflow.mjs']);

console.log('\nAutomation conformance');
for (const [name, result] of results) console.log(result.padEnd(6), name);
