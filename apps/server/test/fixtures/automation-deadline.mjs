import { once } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import { openReminderHost } from '../../../../examples/automation-wait.mjs';

const { file, organization, command, dueAt } = workerData;
const app = openReminderHost(file, organization, 'p', () => dueAt);
try {
  parentPort.postMessage('ready');
  await once(parentPort, 'message');
  parentPort.postMessage(await app.commands.execute(command));
} finally {
  app.db.close();
}
