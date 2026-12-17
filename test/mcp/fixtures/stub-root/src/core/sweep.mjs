/** 测试桩：core/sweep.mjs —— 不真跑，只记录每次调用的 target/points，按点返回成功或注入的失败。 */
const calls = (globalThis.__carsimSweepCalls ||= []);

export async function runSweep(cfg, opts = {}) {
  calls.push({ target: opts.target, points: opts.points, concurrency: opts.concurrency, prefix: opts.prefix });
  const failure = globalThis.__carsimSweepFailWith || null;
  const points = (opts.points || []).map((set, index) => {
    if (failure) {
      return { index, runId: '', params: set, ok: false, error: { ...failure } };
    }
    return {
      index,
      runId: `Run_stub_${opts.prefix || 'p'}_p${index + 1}`,
      params: set,
      ok: true,
      result: { exitCode: 0, durationMs: 1 + index, status: { stopTime: 10 }, stopTime: 10 },
    };
  });
  const succeeded = points.filter((p) => p.ok).length;
  return {
    total: points.length,
    succeeded,
    failed: points.length - succeeded,
    durationMs: 2,
    points,
    warnings: [],
  };
}
