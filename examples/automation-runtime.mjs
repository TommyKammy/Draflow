// Wire the optional reminder route to a persistent NodeHost after pnpm build.
import { join } from 'node:path';
import { NodeRegistry } from '../packages/core/dist/index.js';
import { hostCommandNode } from '../packages/host-command/dist/index.js';
import { standardNodes } from '../packages/nodes/dist/index.js';
import { NodeHost } from '../apps/server/dist/host.js';
import { hostEventTrigger } from '../apps/server/dist/workflow-worker.js';
import { openReminderHost } from './automation-wait.mjs';

export function openReminderRuntime({ directory, organization, project, now = Date.now, connectionString }) {
  const app = openReminderHost(join(directory, 'business.db'), organization, project, now);
  try {
    const host = new NodeHost(join(directory, 'ledger.db'), {
      organization, commands: app.commands,
      registry: new NodeRegistry().registerAll([...standardNodes, hostCommandNode, hostEventTrigger]),
      ...(connectionString ? { shared: { organization, connectionString, pollMs: 50 } } : {
        clock: { now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) },
        scheduleClock: { now, arm(fn, delay) {
          const timer = setTimeout(fn, delay);
          return () => clearTimeout(timer);
        } },
      }),
    });
    return {
      app, host,
      async close() {
        try { await host.close(); } finally { app.db.close(); }
      },
    };
  } catch (error) {
    app.db.close();
    throw error;
  }
}
