/** 测试桩：gui/watch.mjs。 */
export async function watchResults(cfg, options = {}) {
  return {
    scanned: 1,
    waitedMs: 0,
    runs: [
      {
        runId: 'Run_stub_watch',
        status: 'completed',
        artifacts: { csv: `${cfg.dataDir}\\Results\\Run_stub_watch\\LastRun.csv` },
      },
    ],
    requestedTimeoutMs: options.timeoutMs ?? null,
  };
}
