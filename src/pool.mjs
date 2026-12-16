// A small worker pool for the parameter searches: every worker loads one scoring module once, gets the input once, then
// scores option sets. Results come back in the order asked, so a search is deterministic whatever the timing.
import os from 'node:os';
import { Worker } from 'node:worker_threads';

const WORKER = new URL('./pool-worker.mjs', import.meta.url);

export function makePool({ module, fn, input, workers }) {
  const n = Math.max(1, workers || Math.min(8, os.availableParallelism?.() || os.cpus().length));
  const idle = [], queue = [], all = [];
  for (let i = 0; i < n; i++) {
    const w = new Worker(WORKER, { workerData: { module: String(module), fn, input } });
    w.unref();
    all.push(w);
    idle.push(w);
  }
  const pump = () => {
    while (idle.length && queue.length) {
      const w = idle.pop(), { O, res, rej } = queue.shift();
      const done = (fnc, v) => { w.off('message', onMsg); w.off('error', onErr); idle.push(w); fnc(v); pump(); };
      const onMsg = (m) => done(res, m.error ? Infinity : m.score);
      const onErr = (e) => { w.off('message', onMsg); rej(e); };
      w.on('message', onMsg);
      w.once('error', onErr);
      w.postMessage(O);
    }
  };
  return {
    score: (O) => new Promise((res, rej) => { queue.push({ O, res, rej }); pump(); }),
    close: () => Promise.all(all.map((w) => w.terminate())),
  };
}
