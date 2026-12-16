import { parentPort, workerData } from 'node:worker_threads';

const { module, fn, input } = workerData;
const score = (await import(module))[fn];
parentPort.on('message', (O) => {
  try {
    parentPort.postMessage({ score: score(input, O) });
  } catch (e) {
    parentPort.postMessage({ error: String(e?.message || e) });
  }
});
