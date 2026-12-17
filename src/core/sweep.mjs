/**
 * 参数扫描。DESIGN §12.11。
 * 只做「派生 → 生成 simfile → 跑 → 等结果」与汇总；逐点采样由 MCP 层对每个成功点调 readResults。
 */
import path from 'node:path';
import { CODES, fail, isCarSimError } from './errors.mjs';
import { assertRunId, runParPath } from './paths.mjs';
import { buildSimfile } from './simfile.mjs';
import { runSolver, waitForResults } from './solver.mjs';
import { deriveRun } from './derive.mjs';
import { withRunSlot } from './lock.mjs';

function safePrefix(prefix) {
  const p = String(prefix ?? 'p').replace(/[^A-Za-z0-9_.-]/gu, '_').slice(0, 24);
  return p || 'p';
}

/** 运行一个点 */
async function runPoint(cfg, ctx, point, index) {
  const { baseRunId, baseParPath, target, prefix, timeoutMs, signal } = ctx;
  const baseClean = String(baseRunId || path.basename(String(baseParPath), '.par')).replace(/^Run_/u, '');
  const runId = assertRunId(`Run_${baseClean}_${prefix}_p${index + 1}`);
  const derived = await deriveRun(cfg, {
    baseRunId,
    baseParPath,
    newRunId: runId,
    target,
    edits: point,
    signal,
  });
  const sim = await buildSimfile(cfg, { runId, parPath: derived.parPath });
  const started = Date.now();
  const run = await withRunSlot(cfg, { runId, waitMs: 5_000, signal }, async () =>
    runSolver(cfg, { simfilePath: sim.simfilePath, runId, timeoutMs, signal }),
  );
  const watched = await waitForResults(cfg, {
    runId,
    since: started - 2_000,
    timeoutMs: Math.min(timeoutMs ?? 30_000, 60_000),
    signal,
  });
  return {
    index,
    runId,
    params: point,
    ok: run.exitCode === 0,
    result: {
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      simfilePath: sim.simfilePath,
      parPath: derived.parPath,
      overrides: derived.overrides,
      stopTime: run.parsed.stopTime,
      stopReason: run.parsed.stopReason,
      rtime: run.parsed.rtime,
      artifacts: watched.artifacts,
      logPath: run.logPath,
    },
  };
}

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {{baseRunId?: string, baseParPath?: string, target?: 'run'|'procedure'|'vehicle',
 *   points: Array<Record<string, string|number>>, concurrency?: number, timeoutMs?: number,
 *   mode?: 'headless'|'browser-license', prefix?: string, signal?: AbortSignal}} opts
 */
export async function runSweep(cfg, opts) {
  const points = Array.isArray(opts.points) ? opts.points : [];
  if (points.length === 0) {
    throw fail(CODES.ARG_INVALID, 'points 为空', '至少给一组 edits，例如 [{"SPEED_TARGET_CONSTANT": 30}]');
  }
  if (!opts.baseRunId && !opts.baseParPath) {
    throw fail(CODES.ARG_INVALID, '需要 baseRunId 或 baseParPath', '例如 baseRunId:"Run_moose_fwd50_50"');
  }
  if (opts.baseRunId) assertRunId(opts.baseRunId);
  const target = opts.target || 'procedure';
  const maxConc = Math.max(1, Math.min(Number(cfg.maxParallelRuns) || 1, 4));
  const concurrency = Math.max(1, Math.min(Number(opts.concurrency) || 1, maxConc, points.length));
  const ctx = {
    baseRunId: opts.baseRunId,
    baseParPath: opts.baseParPath,
    target,
    prefix: safePrefix(opts.prefix),
    timeoutMs: Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : cfg.runTimeoutMs,
    signal: opts.signal,
  };

  const startedAt = Date.now();
  /** @type {Array<{index:number, runId:string, params:Record<string,any>, ok:boolean, result?:any, error?:{code:string,message:string}}>} */
  const results = new Array(points.length);
  let cursor = 0;
  let succeeded = 0;
  let failed = 0;

  async function worker() {
    for (;;) {
      const i = cursor;
      cursor += 1;
      if (i >= points.length) return;
      if (opts.signal?.aborted) {
        results[i] = { index: i, runId: '', params: points[i], ok: false, error: { code: CODES.CANCELLED, message: '扫描被取消' } };
        failed += 1;
        continue;
      }
      try {
        const r = await runPoint(cfg, ctx, points[i], i);
        results[i] = r;
        if (r.ok) succeeded += 1;
        else failed += 1;
      } catch (err) {
        failed += 1;
        results[i] = {
          index: i,
          runId: '',
          params: points[i],
          ok: false,
          error: isCarSimError(err)
            ? { code: err.code, message: err.message }
            : { code: CODES.INTERNAL, message: err?.message || String(err) },
        };
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return {
    total: points.length,
    succeeded,
    failed,
    durationMs: Date.now() - startedAt,
    concurrency,
    mode: opts.mode || 'headless',
    points: results,
    baseParPath: runParPath(cfg, opts.baseRunId || path.basename(String(opts.baseParPath), '.par')),
  };
}

export default { runSweep };
