/**
 * `carsim_build_cosim_model` / `carsim_run_cosim` —— CarSim↔Simulink 联合仿真（TOOL_SPEC §10/§11）。
 *
 * 本层只做入参校验、路径解析与日志截取；MATLAB 全流程在 src/cosim（动态 import）。
 */
import path from 'node:path';
import { z } from 'zod';
import { PROJECT_ROOT } from '../config.mjs';
import { CODES, CarSimError, argInvalid } from '../errors.mjs';
import { loadCosim } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import { defineTool, resolveInputPath, tailLines } from './common.mjs';

function resolveModelPath(modelPath, modelName) {
  if (modelPath) return path.isAbsolute(modelPath) ? modelPath : path.resolve(PROJECT_ROOT, modelPath);
  return path.join(PROJECT_ROOT, 'models', `${modelName || 'carsim_cosim'}.slx`);
}

export const buildCosimModelTool = defineTool({
  name: 'carsim_build_cosim_model',
  title: '搭建联合仿真模型',
  description:
    '一键生成/更新 CarSim S-Function 联合仿真模型（6 进 28 出，固定步长 0.001），可带开关重建。' +
    '什么时候用：要在 Simulink 里跑 CarSim 闭环之前。写入：models\\<modelName>.slx、artifacts\\matlab 下的日志。',
  inputSchema: {
    modelName: z.string().nullish(),
    modelPath: z.string().nullish(),
    runId: z.string().nullish(),
    simfilePath: z.string().nullish(),
    stopTime: z.number().nullish(),
    fixedStep: z.number().nullish(),
    inputNames: z.array(z.string().min(1)).nullish(),
    outputNames: z.array(z.string().min(1)).nullish(),
    rebuild: z.boolean().nullish(),
    openModel: z.boolean().nullish(),
    timeoutMs: z.number().int().min(1000).nullish(),
  },
  gui: false,
  locks: false,
  writes: true,
  timeoutMs: 600000,
  deadlineGraceMs: 8000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    if (args.runId) assertRunId(args.runId);
    const fixedStep = args.fixedStep ?? 0.001;
    const stopTime = args.stopTime ?? 10;
    if (!(fixedStep > 0)) throw argInvalid('fixedStep 必须 > 0', '联合仿真要求固定步长，常用 0.001。');
    if (!(stopTime > 0)) throw argInvalid('stopTime 必须 > 0', '例如 stopTime:10。');
    if (args.inputNames && args.inputNames.length !== 6) {
      throw argInvalid(`inputNames 需要 6 个（收到 ${args.inputNames.length}）`, '默认 u01..u06，对应 PORTS_IMP 1,6 输入。');
    }
    if (args.outputNames && args.outputNames.length !== 28) {
      throw argInvalid(`outputNames 需要 28 个（收到 ${args.outputNames.length}）`, '默认 y01..y28，对应 PORTS_EXP 1,28 输出。');
    }

    const modelPath = resolveModelPath(args.modelPath, args.modelName);
    const cosim = await loadCosim('build');
    const res = await cosim.buildModel(cfg, {
      modelName: args.modelName || path.basename(modelPath, '.slx'),
      modelPath,
      runId: args.runId || undefined,
      simfilePath: args.simfilePath ? resolveInputPath(cfg, args.simfilePath) : undefined,
      stopTime,
      fixedStep,
      inputNames: args.inputNames || undefined,
      outputNames: args.outputNames || undefined,
      rebuild: args.rebuild === true,
      openModel: args.openModel === true,
      timeoutMs: args.timeoutMs ?? 600000,
      signal: ctx.signal,
    });

    return {
      ok: true,
      modelPath: res?.modelPath || modelPath,
      simfilePath: res?.simfilePath || args.simfilePath || null,
      blockPath: res?.blockPath || null,
      ports: res?.ports || { in: 6, out: 28 },
      solver: res?.solver || { type: 'FixedStepDiscrete', fixedStep, stopTime },
      matlabLogTail: tailLines(res?.matlabLog || '', 20),
      warnings: res?.warnings || [],
    };
  },
});

export const runCosimTool = defineTool({
  name: 'carsim_run_cosim',
  title: '运行联合仿真',
  description:
    '跑一次 CarSim-Simulink 联合仿真并回收 28 通道 CSV（Time + 28 个输出量），附运行时间范围。' +
    '什么时候用：模型已建好，需要真实 co-sim 结果时。写入：artifacts\\cosim\\<jobId>\\ 与 matlab.log、cosim_*.csv。',
  inputSchema: {
    modelPath: z.string().nullish(),
    modelName: z.string().nullish(),
    runId: z.string().nullish(),
    simfilePath: z.string().nullish(),
    stopTime: z.number().nullish(),
    fixedStep: z.number().nullish(),
    timeoutMs: z.number().int().min(1000).nullish(),
  },
  gui: false,
  locks: false,
  writes: true,
  timeoutMs: 900000,
  deadlineGraceMs: 8000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    if (args.runId) assertRunId(args.runId);
    const modelPath = resolveModelPath(args.modelPath, args.modelName);
    const cosim = await loadCosim('run');
    const res = await cosim.runCosim(cfg, {
      modelPath,
      modelName: args.modelName || path.basename(modelPath, '.slx'),
      runId: args.runId || undefined,
      simfilePath: args.simfilePath ? resolveInputPath(cfg, args.simfilePath) : undefined,
      stopTime: args.stopTime ?? 10,
      fixedStep: args.fixedStep ?? 0.001,
      timeoutMs: args.timeoutMs ?? 900000,
      signal: ctx.signal,
    });

    if (res?.ok === false) {
      throw new CarSimError(
        CODES.MATLAB_FAILED,
        `联合仿真失败：${res?.message || 'matlab -batch 返回失败'}`,
        '看 logPath 里的 MATLAB 输出定位原因：模型未编译、S-Function 路径缺失或参数越界。',
        { logPath: res?.logPath ?? null, matlabExitCode: res?.matlabExitCode ?? null },
      );
    }

    return {
      ok: true,
      jobId: res?.jobId || null,
      modelPath: res?.modelPath || modelPath,
      csvPath: res?.csvPath || null,
      rows: res?.rows ?? 0,
      channels: res?.channels ?? [],
      t0: res?.t0 ?? null,
      t1: res?.t1 ?? null,
      matlabExitCode: res?.matlabExitCode ?? 0,
      logPath: res?.logPath ?? null,
      logTail: tailLines(res?.matlabLog || '', 20),
      warnings: res?.warnings || [],
    };
  },
});

export const cosimTools = [buildCosimModelTool, runCosimTool];
