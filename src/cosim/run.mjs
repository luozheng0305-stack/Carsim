/**
 * 一键联合仿真：prepare → build → 子进程 sim() → 结果回收。
 *
 * MATLAB 侧分工（见 matlab/cosim_run.m）：
 *   父进程（不加载 vs_sf）写 job.json / driver，spawn 子进程跑 cosim_run_worker；
 *   子进程里才 `sim(model)`，退出时的 teardown 崩溃由 parent 忽略并从磁盘回收。
 */

import fs from 'node:fs/promises';
import path from 'node:path';

import { CODES, fail } from '../core/errors.mjs';
import { runCosimFunction } from './matlab.mjs';
import { stageJobDir, mirrorJobArtifacts } from './stage.mjs';
import { collectCosimResults, DEFAULT_SAMPLE_CHANNELS } from './collect.mjs';
import { assertAsciiPath, newRunId, sanitizeRunId } from './paths.mjs';

/**
 * @param {object} cfg
 * @param {{runId?: string, jobDir?: string, modelName?: string, modelPath?: string,
 *   simfilePath?: string, stopTime?: number, fixedStep?: number, rebuild?: boolean,
 *   samples?: string[], timeoutMs?: number, signal?: AbortSignal, keepStaged?: boolean}} [opts]
 * @returns {Promise<{ok: boolean, runId: string, rowId?: string, modelPath: string, blockPath: string,
 *   csvPath: string, rows: number, channels: number, t0: number, t1: number,
 *   sampleValues: Record<string, number>, rtime: number, matlabExitCode: number,
 *   status: string, verdict: string, warnings: string[]}>}
 */
export async function runCosim(cfg, opts = {}) {
  const runId = sanitizeRunId(opts.runId || newRunId('cosim'));
  if (opts.simfilePath) assertAsciiPath(opts.simfilePath, 'simfile.sim');

  const staged = await stageJobDir(cfg, { runId, jobDir: opts.jobDir });
  const warnings = [...staged.warnings];

  const r = await runCosimFunction(cfg, {
    fn: 'cosim_run',
    jobId: runId,
    timeoutMs: Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : cfg.runTimeoutMs || 600_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    opts: {
      jobDir: staged.jobDir,
      runId,
      ...(opts.modelName ? { modelName: opts.modelName } : {}),
      ...(opts.modelPath ? { modelPath: opts.modelPath } : {}),
      ...(opts.simfilePath ? { simfilePath: opts.simfilePath } : {}),
      ...(Number.isFinite(opts.stopTime) ? { stopTime: opts.stopTime } : {}),
      ...(Number.isFinite(opts.fixedStep) ? { fixedStep: opts.fixedStep } : {}),
      ...(opts.rebuild !== undefined ? { rebuild: Boolean(opts.rebuild) } : {}),
      ...(opts.samples ? { samples: opts.samples } : {}),
    },
  });

  const info = r.json || {};
  warnings.push(...r.warnings);

  let mirrored = { copied: [], destDir: staged.mirrorDir, warnings: [] };
  if (staged.staged) {
    mirrored = await mirrorJobArtifacts(staged.jobDir, staged.mirrorDir, { runId });
    warnings.push(...mirrored.warnings);
  }

  // 结果回收：优先项目镜像目录（跑在 ASCII 暂存根时），否则就是当前 jobDir
  const harvestDir = staged.staged ? staged.mirrorDir : staged.jobDir;
  let collected;
  try {
    collected = await collectCosimResults(cfg, {
      jobDir: harvestDir,
      runId,
      samples: opts.samples && opts.samples.length > 0 ? opts.samples : DEFAULT_SAMPLE_CHANNELS,
    });
  } catch (err) {
    collected = { ok: false, rows: 0, channels: 0, csvPath: '', warnings: [`结果回收失败：${err.message}`] };
  }
  warnings.push(...(collected.warnings || []));

  if (r.timedOut) {
    throw fail(CODES.TIMEOUT, `联合仿真超时：${r.durationMs} ms`, '调大 timeoutMs 或缩短 stopTime', {
      runId,
      jobDir: staged.jobDir,
      logPath: r.logPath,
    });
  }

  const matlabExitCode = Number.isFinite(info.matlabExitCode) ? info.matlabExitCode : r.exitCode;
  const ok = Boolean(collected.ok);

  const result = {
    ok,
    runId,
    jobId: runId,
    status: info.status || (ok ? 'completed' : 'failed'),
    verdict: collected.verdict || (ok ? 'success' : 'no_results'),
    modelName: info.modelName || opts.modelName || 'carsim_cosim',
    modelPath: info.modelPath || opts.modelPath || '',
    blockPath: info.blockPath || `${info.modelName || opts.modelName || 'carsim_cosim'}/Mux6`,
    sfunctionPath: info.sfunctionPath || '',
    simfilePath: info.simfilePath || opts.simfilePath || '',
    csvPath: collected.csvPath,
    logPath: info.logPath ? info.logPath : r.logPath,
    carsimLogPath: collected.logPath,
    rows: collected.rows,
    channels: collected.channels,
    channelNames: collected.channelNames,
    t0: collected.t0,
    t1: collected.t1,
    sampleValues: collected.sampleValues || {},
    stats: collected.stats || {},
    rtime: collected.rtime,
    stoppedAtText: collected.stoppedAtText || '',
    stopTime: Number.isFinite(info.stopTime) ? info.stopTime : opts.stopTime,
    fixedStep: Number.isFinite(info.fixedStep) ? info.fixedStep : opts.fixedStep,
    matlabExitCode,
    parentMatlabExitCode: r.exitCode,
    jobDir: staged.jobDir,
    staging: { staged: staged.staged, stageRoot: staged.stageRoot, mirrorDir: staged.mirrorDir },
    mirroredFiles: mirrored.copied,
    matlabLogPath: r.logPath,
    durationMs: r.durationMs,
    warnings,
    ...(info.simError ? { simError: info.simError } : {}),
    ...(r.error ? { error: r.error } : {}),
  };

  // 收口 result.json：MATLAB 子进程在 teardown 崩溃时来不及写最终态（文件停在
  // status=running），而且它落盘的路径里中文段编码不可靠。这里由 Node 用 UTF-8
  // 无 BOM 原子重写完成态，暂存目录与项目镜像目录各写一份。
  result.resultJsonPaths = await finalizeResultJson([staged.jobDir, staged.staged ? staged.mirrorDir : ''], result);
  return result;
}

/**
 * 把联合仿真的最终结果写进 result.json（原子替换，UTF-8 无 BOM）。
 * @param {string[]} dirs
 * @param {object} payload
 * @returns {Promise<string[]>}
 */
async function finalizeResultJson(dirs, payload) {
  const written = [];
  const body = `${JSON.stringify(
    { ...payload, finishedAt: new Date().toISOString(), resultJsonSource: 'node/cosim-run' },
    null,
    2,
  )}\n`;
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      await fs.mkdir(dir, { recursive: true });
      const target = path.join(dir, 'result.json');
      const tmp = path.join(dir, `.result-${process.pid}-${Date.now()}.tmp`);
      await fs.writeFile(tmp, body, 'utf8');
      await fs.rename(tmp, target);
      written.push(target);
    } catch {
      /* 写不进去不致命：CSV 才是判据 */
    }
  }
  return written;
}

export { finalizeResultJson };

export default { runCosim };
