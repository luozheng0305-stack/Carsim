/** 测试桩：cosim/run.mjs。 */
export async function runCosim(cfg, options = {}) {
  return {
    ok: true,
    jobId: 'job_stub',
    csvPath: `${cfg.artifactsDir}\\cosim\\job_stub.csv`,
    rows: 11,
    channels: ['Time', 'y01'],
    t0: 0,
    t1: options.stopTime || 10,
    matlabExitCode: 0,
    logPath: `${cfg.artifactsDir}\\cosim\\job_stub.log`,
    warnings: [],
  };
}
