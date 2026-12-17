/**
 * 在"不加载 vs_sf 的父进程"里驱动 matlab/cosim_*.m。
 *
 * 背景（实测）：vs_sf.mexw64 会在 S-Function 收尾阶段把宿主进程带崩
 * （0xC0000374 堆破坏）。因此约定：
 *   - 本模块跑的是**父** MATLAB 进程，只负责 prepare / build / 启动子进程 / 汇总；
 *   - 真正 `sim()` 的是 cosim_run 里 spawn 出来的子进程；
 *   - 判据来自磁盘产物（LastRun.csv / LastRun_log.txt），不看退出码。
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { runMatlabBatch, writeMatlabDriver, matlabAvailable } from '../core/matlab.mjs';
import { CODES, fail } from '../core/errors.mjs';
import { PROJECT_ROOT } from '../config.mjs';
import { resolveCosimRoot, cosimJobDir, newRunId } from './paths.mjs';

/** 统一的 MATLAB 调用超时（prepare+build+子进程仿真，留足余量）。 */
export const DEFAULT_COSIM_TIMEOUT_MS = 600_000;

/**
 * 跑一个 matlab/cosim_*.m 入口，返回结构化信息。
 *
 * @param {object} cfg
 * @param {{fn: string, opts?: object, jobId?: string, timeoutMs?: number, cwd?: string,
 *          signal?: AbortSignal, nextTo?: string}} p
 * @returns {Promise<{ok: boolean, json?: any, exitCode: number|null, timedOut: boolean,
 *   durationMs: number, logPath: string, stdout: string, stderr: string,
 *   error?: string, warnings: string[]}>}
 */
export async function runCosimFunction(cfg, p) {
  const fn = String(p.fn || '').trim();
  if (!fn) throw fail(CODES.ARG_INVALID, 'runCosimFunction 需要 MATLAB 入口函数名', '例如 cosim_run');
  const avail = await matlabAvailable(cfg, {});
  if (!avail.available) {
    throw fail(CODES.NOT_READY, `MATLAB 不存在：${cfg.matlabExe}`, '设置 CARSIM_MATLAB_EXE 或安装 MATLAB', {
      exe: cfg.matlabExe,
    });
  }

  const runId = newRunId();
  const { root } = await resolveCosimRoot(cfg, { artifactsRoot: p.opts?.artifactsRoot });
  const jobDir = cosimJobDir(root, p.jobId || runId);
  const jobId = p.jobId || runId;
  if (p.nextTo) await fs.mkdir(path.dirname(p.nextTo), { recursive: true }).catch(() => {});
  await fs.mkdir(jobDir, { recursive: true });

  const driverPath = path.join(jobDir, `driver_${fn}.m`);
  const opts = { jobDir, runId: jobId, ...(p.opts || {}) };
  await writeMatlabDriver({
    projectRoot: PROJECT_ROOT,
    fn,
    opts,
    outScriptPath: driverPath,
  });

  const r = await runMatlabBatch(cfg, {
    scriptPath: driverPath,
    cwd: PROJECT_ROOT,
    jobId: `cosim_${jobId}_${fn}`,
    timeoutMs: Number.isFinite(p.timeoutMs) ? p.timeoutMs : cfg.runTimeoutMs || DEFAULT_COSIM_TIMEOUT_MS,
    ...(p.signal ? { signal: p.signal } : {}),
  });

  const warnings = [];
  if (r.timedOut) warnings.push(`MATLAB ${fn} 超时（${r.durationMs} ms），子进程已被结束`);
  const json = r.json;
  const ok = Boolean(json && json.ok !== false && !r.timedOut);
  if (!json) {
    warnings.push(`MATLAB ${fn} 没有返回 JSON 结果（exitCode=${r.exitCode}），详见 ${r.logPath}`);
  }
  const error = !json
    ? (r.stderr || '').trim().split('\n').filter(Boolean).slice(-3).join(' | ') || 'no JSON envelope'
    : json.simError || (json.ok === false ? 'ok=false' : '');

  return {
    ok,
    ...(json !== undefined ? { json } : {}),
    exitCode: r.exitCode,
    timedOut: r.timedOut,
    durationMs: r.durationMs,
    logPath: r.logPath,
    stdout: r.stdout,
    stderr: r.stderr,
    jobDir,
    jobId,
    driverPath,
    warnings: [...warnings, ...(json?.warnings || [])],
    ...(error ? { error } : {}),
  };
}

export default { runCosimFunction, DEFAULT_COSIM_TIMEOUT_MS };
