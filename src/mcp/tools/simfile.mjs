/**
 * `carsim_build_simfile` —— 为一次 run 生成 22 行 simfile（TOOL_SPEC §6）。
 *
 * 默认写 artifacts\sim\<runId>\simfile.sim，不污染 DATADIR 根；
 * writeRootSimfile:true 时才占运行槽并覆盖 <DATADIR>\simfile.sim。
 */
import path from 'node:path';
import { z } from 'zod';
import { argInvalid } from '../errors.mjs';
import { loadCore } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import {
  assertFileExists,
  defineTool,
  intTuple,
  lineCountOf,
  resolveInputPath,
  runIdFromParPath,
  runParPath,
} from './common.mjs';

function checkRange(name, tuple) {
  if (!Array.isArray(tuple) || tuple.length !== 2) throw argInvalid(`${name} 必须是 [first,last]`, '例如 [1,6]。');
  const [first, last] = tuple;
  if (last < first) throw argInvalid(`${name} 的 last 不能小于 first（收到 ${first},${last}）`, '例如 portsIn:[1,6]。');
  return [first, last];
}

export const buildSimfileTool = defineTool({
  name: 'carsim_build_simfile',
  title: '生成 simfile',
  description:
    '为一次 run 生成 22 行 simfile（默认落 artifacts，不污染 DATADIR 根）；可指定端口与外部模型步长。' +
    '什么时候用：要确认输入/输出端口、联合仿真前、排查输出路径时。写入：artifacts\\sim\\<runId>\\simfile.sim；writeRootSimfile:true 时占锁并覆盖 DATADIR\\simfile.sim。',
  inputSchema: {
    runId: z.string().nullish(),
    parPath: z.string().nullish(),
    outputPath: z.string().nullish(),
    writeRootSimfile: z.boolean().nullish(),
    extModelStep: z.number().nullish(),
    portsIn: intTuple(1).nullish(),
    portsOut: intTuple(1).nullish(),
    vehicleCode: z.string().nullish(),
    productVer: z.string().nullish(),
  },
  gui: false,
  locks: (args) => args.writeRootSimfile === true,
  writes: true,
  timeoutMs: 30000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    if (!args.runId && !args.parPath) {
      throw argInvalid('需要 runId 或 parPath 之一', 'runId 指向 DATADIR\\Runs\\<runId>.par；parPath 直接指向任意 run par。');
    }
    if (args.runId) assertRunId(args.runId);
    const portsIn = checkRange('portsIn', args.portsIn ?? [1, 6]);
    const portsOut = checkRange('portsOut', args.portsOut ?? [1, 28]);
    const extModelStep = args.extModelStep ?? 0.001;
    if (!(extModelStep > 0)) throw argInvalid('extModelStep 必须 > 0', '联合仿真要求固定步长，例如 0.001。');

    const parPath = args.parPath ? resolveInputPath(cfg, args.parPath) : runParPath(cfg, args.runId);
    assertFileExists(parPath, 'run par', '先用 carsim_list_datasets 确认 Run_*，或先 carsim_set_params 派生新 run。');

    const runId = args.runId || runIdFromParPath(parPath);
    if (!args.runId) assertRunId(runId);

    let outputPath;
    if (args.outputPath) {
      outputPath = path.isAbsolute(args.outputPath)
        ? args.outputPath
        : path.resolve(cfg.artifactsDir, args.outputPath);
    }

    const core = await loadCore('simfile');
    const result = await core.buildSimfile(cfg, {
      runId,
      parPath,
      outputPath,
      writeRootSimfile: args.writeRootSimfile === true,
      extModelStep,
      portsIn,
      portsOut,
      vehicleCode: args.vehicleCode || 'i_i',
      productVer: args.productVer || '2022.1',
    });

    const text = String(result?.text ?? '');
    const lineCount = lineCountOf(text);
    const warnings = [...(result?.warnings || [])];
    if (lineCount !== 22) warnings.push(`simfile 行数为 ${lineCount}，预期 22 —— 请核对 product/build 版本。`);

    return {
      ok: true,
      runId,
      parPath,
      simfilePath: result?.simfilePath,
      lineCount,
      wroteRoot: Boolean(result?.wroteRoot),
      ports: { in: portsIn, out: portsOut },
      extModelStep,
      textPreview: text
        .replace(/\r\n/g, '\n')
        .split('\n')
        .slice(0, 6)
        .join('\n'),
      warnings,
    };
  },
});
