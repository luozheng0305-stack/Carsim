/**
 * 构建 / 重建 models\carsim_cosim.slx（调用 matlab/cosim_build.m）。
 *
 * 模型形态（DESIGN §11.1）：In1..In6 → Mux6 → CarSim S-Function → Demux28 → 28 个
 * Terminator（开环）或 Out1..Out28；固定步长 0.001（= simfile EXT_MODEL_STEP）。
 *
 * 注意：这里**不**运行仿真——28 路输出一旦接 Outport/开启输出记录，vs_sf 会在
 * 仿真过程中崩溃（实测），所以默认开环 + 只从 CarSim 的 CSV 取结果。
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { PROJECT_ROOT } from '../config.mjs';
import { CODES, fail } from '../core/errors.mjs';
import { runCosimFunction } from './matlab.mjs';
import { generateSimfileForCosim } from './simfile.mjs';
import { assertAsciiPath, newRunId, sanitizeRunId } from './paths.mjs';
import { mirrorJobArtifacts, stageJobDir } from './stage.mjs';

/**
 * @param {object} cfg
 * @param {{modelName?: string, modelPath?: string, simfilePath?: string, runId?: string,
 *   jobDir?: string, stopTime?: number, fixedStep?: number, rebuild?: boolean, openModel?: boolean,
 *   openLoop?: boolean, inputNames?: string[], outputNames?: string[], prepare?: boolean,
 *   baseRunPar?: string, signal?: AbortSignal, timeoutMs?: number}} [opts]
 */
export async function buildModel(cfg, opts = {}) {
  const modelName = sanitizeRunId(opts.modelName || 'carsim_cosim', 'carsim_cosim');
  const runId = sanitizeRunId(opts.runId || newRunId('build'));
  const modelPath = opts.modelPath
    ? path.resolve(opts.modelPath)
    : path.join(PROJECT_ROOT, 'models', `${modelName}.slx`);

  let simfilePath = opts.simfilePath ? path.resolve(opts.simfilePath) : '';
  let prepared;
  const warnings = [];
  if (!simfilePath) {
    if (opts.prepare === false) {
      throw fail(CODES.ARG_INVALID, 'buildModel 需要 simfilePath 或允许自动 prepare', '传 simfilePath，或去掉 prepare:false');
    }
    prepared = await generateSimfileForCosim(cfg, {
      runId,
      ...(opts.jobDir ? { jobDir: opts.jobDir } : {}),
      ...(opts.baseRunPar ? { baseRunPar: opts.baseRunPar } : {}),
      stopTime: opts.stopTime,
      signal: opts.signal,
    });
    if (!prepared.ok) {
      return {
        ok: false,
        modelName,
        modelPath,
        simfilePath: prepared.simfilePath,
        jobDir: prepared.jobDir,
        blockPath: `${modelName}/Mux6`,
        ports: prepared.ports,
        fixedStep: prepared.extModelStep,
        warnings: [...prepared.warnings, 'prepare 失败，未构建模型'],
        ...(prepared.error ? { error: prepared.error } : {}),
      };
    }
    simfilePath = prepared.simfilePath;
    warnings.push(...prepared.warnings);
  }
  assertAsciiPath(simfilePath, 'simfile.sim');

  const staged = await stageJobDir(cfg, { runId, jobDir: opts.jobDir || prepared?.jobDir });
  const r = await runCosimFunction(cfg, {
    fn: 'cosim_build',
    jobId: runId,
    timeoutMs: opts.timeoutMs ?? 240_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
    opts: {
      jobDir: staged.jobDir,
      runId,
      modelName,
      modelPath,
      simfilePath,
      ...(Number.isFinite(opts.stopTime) ? { stopTime: opts.stopTime } : {}),
      ...(Number.isFinite(opts.fixedStep) ? { fixedStep: opts.fixedStep } : {}),
      ...(opts.rebuild !== undefined ? { rebuild: Boolean(opts.rebuild) } : {}),
      ...(opts.openModel !== undefined ? { openModel: Boolean(opts.openModel) } : {}),
      ...(opts.openLoop !== undefined ? { openLoop: Boolean(opts.openLoop) } : {}),
      ...(opts.inputNames ? { inputNames: opts.inputNames } : {}),
      ...(opts.outputNames ? { outputNames: opts.outputNames } : {}),
    },
  });

  const info = r.json || {};
  const portsMeta = prepared?.ports || { in: 6, out: 28 };
  const fixedStep = info.solver?.fixedStep || prepared?.extModelStep || opts.fixedStep || 0.001;
  const ok = Boolean(r.ok && info.ok !== false && (await existsPath(info.modelPath || modelPath)));

  if (staged.staged) {
    const mirrored = await mirrorJobArtifacts(staged.jobDir, staged.mirrorDir, { runId });
    warnings.push(...mirrored.warnings);
  }

  return {
    ok,
    modelName: info.modelName || modelName,
    modelPath: info.modelPath || modelPath,
    simfilePath,
    jobDir: staged.jobDir,
    staging: { staged: staged.staged, stageRoot: staged.stageRoot, mirrorDir: staged.mirrorDir },
    blockPath: info.blockPath || `${modelName}/Mux6`,
    sfunctionPath: info.sfunctionPath || `${modelName}/SF`,
    ports: portsMeta,
    fixedStep,
    solver: info.solver || { type: 'Fixed-step', solver: 'FixedStepDiscrete', fixedStep, stopTime: info.stopTime },
    reused: Boolean(info.reused),
    matlabExitCode: r.exitCode,
    logPath: r.logPath,
    durationMs: r.durationMs,
    warnings: [...warnings, ...r.warnings],
    ...(r.error ? { error: r.error } : {}),
  };
}

async function existsPath(p) {
  if (!p) return false;
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export default { buildModel };
