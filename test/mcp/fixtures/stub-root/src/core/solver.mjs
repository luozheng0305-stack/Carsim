/** 测试桩：core/solver.mjs —— 可控延时，验证占锁、超时与取消；不真的调用 CarSim。 */
import fs from 'node:fs';
import path from 'node:path';

function abortError() {
  const error = new Error('aborted');
  error.name = 'AbortError';
  return error;
}

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });

export async function runSolver(cfg, options = {}) {
  const started = Date.now();
  const delay = Number(process.env.CARSIM_STUB_SOLVER_DELAY_MS || 0);
  await sleep(delay, options.signal);

  const runId = options.runId || 'Run_stub';
  const dir = path.join(cfg.dataDir, 'Results', runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'LastRun.csv'), 'Time,AAx,Vx\n0,0,50\n0.01,0.1,50\n');
  fs.writeFileSync(
    path.join(dir, 'LastRun_log.txt'),
    'Time to read input = 0.01\nRun stopped at t = 10. Stop time reached.\nComputational time ratio: RTIME = 0.05\n',
  );

  return {
    exitCode: 0,
    timedOut: false,
    durationMs: Date.now() - started,
    outLog: '',
    errLog: '',
    parsed: {
      stopTime: 10,
      stopReason: 'Stop time reached',
      rtime: 0.05,
      readTime: 0.01,
      licenseSuspected: false,
      errors: [],
      raw: '',
    },
  };
}
