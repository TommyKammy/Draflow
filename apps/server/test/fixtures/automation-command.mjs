// Two independent connections race the same business commit in automation.test.mjs.
import { once } from 'node:events';
import { parentPort, workerData } from 'node:worker_threads';
import { openAutomationHost } from '../../../../examples/automation-host.mjs';

const { file, organization, command } = workerData;
const app = openAutomationHost(file, organization, 'project');
try {
  parentPort.postMessage('ready');
  await once(parentPort, 'message');
  parentPort.postMessage(await app.commands.execute(command));
} finally {
  app.db.close();
}
