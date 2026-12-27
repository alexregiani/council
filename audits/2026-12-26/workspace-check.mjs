// Offline concurrency check. Every workspace and dummy project is created by this script.
// Counts illustrate a race under contention. They do not estimate a real failure rate.
import { Worker, isMainThread, workerData, parentPort } from 'node:worker_threads';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSandboxDir, unlockWritableTree } from '../../lib/harness.ts';

const workers = 4, callsPerWorker = 50;

async function exercise(folder, shared) {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const group = [];
  try {
    for (let index = 0; index < workers; index++) {
      const project = join(folder, 'dummy-' + index);
      const sandbox = join(folder, shared ? 'shared' : 'isolated-' + index);
      mkdirSync(project, { recursive: true });
      const worker = new Worker(new URL(import.meta.url), { workerData: { gate, project, sandbox } });
      group.push({worker, ready: once(worker,'message')});
    }
    await Promise.all(group.map(x => x.ready));
    const results = group.map(x => once(x.worker,'message'));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    const errors = {};
    for (const [counts] of await Promise.all(results)) {
      for (const [code,n] of Object.entries(counts)) errors[code] = (errors[code] ?? 0) + n;
    }
    return { shared, calls: workers * callsPerWorker, errors };
  } finally {
    await Promise.all(group.map(x => x.worker.terminate()));
  }
}

if (isMainThread) {
  const tmp = mkdtempSync(join(tmpdir(), 'council-owned-control-'));
  try {
    const runs = [];
    for (const shared of [false, true, true, false, false, true]) {
      runs.push(await exercise(join(tmp, String(runs.length)), shared));
    }
    console.log(JSON.stringify({ workers, callsPerWorker, runs }, null, 2));
  } finally {
    unlockWritableTree(tmp);
    rmSync(tmp, {recursive:true, force:true});
  }
} else {
  const { gate, project, sandbox } = workerData;
  process.env.COUNCIL_SANDBOX_DIR = sandbox;
  parentPort.postMessage('ready');
  if (Atomics.wait(gate, 0, 0, 30000) === 'timed-out') throw new Error('Barrier timeout');
  const errors = {};
  for (let i = 0; i < callsPerWorker; i++) {
    try { resolveSandboxDir(project); }
    catch (e) {
      if (!e.code) throw e;
      errors[e.code] = (errors[e.code] ?? 0) + 1;
    }
  }
  parentPort.postMessage(errors);
}
