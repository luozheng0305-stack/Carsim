/**
 * 生成联合仿真用的 simfile + 派生 run control par 闭包（调用 matlab/cosim_prepare.m）。
 *
 * 为什么在 MATLAB 里做：一个 run 的 PARSFILE 闭包有约 100 个文件，且引用是
 * 相对 `<DATADIR>` 的；把每个引用改写成绝对路径这件事已经在
 * matlab/cosim_prepare.m 里实现并实测通过，Node 侧只负责驱动与校验，避免两份
 * 实现漂移。
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { runCosimFunction } from './matlab.mjs';
import { stageJobDir } from './stage.mjs';
import {
  assertAsciiPath,
  extStepFromSimfileText,
  newRunId,
  portsFromSimfileText,
  sanitizeRunId,
} from './paths.mjs';

/**
 * @param {object} cfg
 * @param {{runId?: string, jobDir?: string, baseRunPar?: string, datadir?: string, progDir?: string,
 *   extModelStep?: number, iprint?: number, imports?: string[], exports?: string[],
 *   stopTime?: number, signal?: AbortSignal, timeoutMs?: number}} [opts]
 */
export async function prepareCosim(cfg, opts = {}) {
  const runId = sanitizeRunId(opts.runId || newRunId('cosim'));
  const staged = await stageJobDir(cfg, { runId, jobDir: opts.jobDir });
  const r = await runCosimFunction(cfg, {
    fn: 'cosim_prepare',
    jobId: runId,
    timeoutMs: opts.timeoutMs ?? 180_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    opts: {
      jobDir: staged.jobDir,
      runId,
      ...(opts.baseRunPar ? { baseRunPar: opts.baseRunPar } : {}),
      ...(opts.datadir ? { datadir: opts.datadir } : {}),
      ...(opts.progDir ? { progDir: opts.progDir } : {}),
      ...(opts.extModelStep ? { extModelStep: opts.extModelStep } : {}),
      ...(opts.iprint ? { iprint: opts.iprint } : {}),
      ...(opts.imports ? { imports: opts.imports } : {}),
      ...(opts.exports ? { exports: opts.exports } : {}),
    },
  });

  const info = r.json || {};
  const simfilePath = info.simfilePath || path.join(staged.jobDir, 'simfile.sim');
  let text = '';
  try {
    text = await fs.readFile(simfilePath, 'utf8');
  } catch {
    /* simfile 没生成时保持空串，下面用默认值 */
  }
  const ports = portsFromSimfileText(text);
  const extModelStep = info.extModelStep || extStepFromSimfileText(text);

  return {
    ok: Boolean(r.ok && info.ok !== false),
    runId,
    jobDir: staged.jobDir,
    staging: { staged: staged.staged, stageRoot: staged.stageRoot, mirrorDir: staged.mirrorDir },
    simfilePath,
    runParPath: info.runParPath || '',
    resultsDir: info.resultsDir || path.join(staged.jobDir, 'Results'),
    parFileCount: info.parFileCount || 0,
    imports: info.imports || opts.imports || [],
    exports: info.exports || opts.exports || [],
    ports: { in: ports.countIn, out: ports.countOut },
    portsDefaulted: ports.defaulted,
    fixedStep: extModelStep,
    simfileText: text,
    matlabExitCode: r.exitCode,
    logPath: r.logPath,
    warnings: [...r.warnings, ...staged.warnings, ...ports.warnings],
    ...(r.error ? { error: r.error } : {}),
  };
}

/**
 * 生成（但不运行）一份联合仿真 simfile，用于 carsim_build_cosim_model。
 * 返回 DESIGN §11.4 约定的 {simfilePath, text, ports, extModelStep, parPath}。
 */
export async function generateSimfileForCosim(cfg, opts = {}) {
  const r = await prepareCosim(cfg, opts);
  const text = r.simfileText || '';
  if (r.simfilePath) assertAsciiPath(r.simfilePath, 'simfile.sim');
  return {
    ok: r.ok,
    runId: r.runId,
    simfilePath: r.simfilePath,
    parPath: r.runParPath,
    jobDir: r.jobDir,
    text,
    ports: r.ports,
    extModelStep: r.fixedStep,
    resultsDir: r.resultsDir,
    warnings: r.warnings,
    ...(r.error ? { error: r.error } : {}),
  };
}

export default { prepareCosim, generateSimfileForCosim };
