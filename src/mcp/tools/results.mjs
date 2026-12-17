/**
 * `carsim_read_results` —— 读 LastRun.csv 的通道数值与统计（TOOL_SPEC §8）。
 *
 * 默认 maxRows:500 降采样，避免 2.9 MB CSV 撑爆协议；超 48KB 由 dispatch 落盘。
 * 只读，不占运行槽。
 */
import path from 'node:path';
import { z } from 'zod';
import { argInvalid } from '../errors.mjs';
import { loadCore } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import { defineTool, isRunId, resolveInputPath } from './common.mjs';

export const readResultsTool = defineTool({
  name: 'carsim_read_results',
  title: '读取仿真结果通道',
  description:
    '从 LastRun.csv 取通道数值与统计，默认降采样避免 2.9 MB 撑爆响应；stats 始终按全量行计算。' +
    '什么时候用：仿真结束后取曲线极值/均值做对比。写入：超 48 KB 时落 artifacts\\reports\\。',
  inputSchema: {
    runId: z.string().nullish(),
    csvPath: z.string().nullish(),
    channels: z.array(z.string().min(1)).min(1).nullish(),
    match: z.enum(['exact', 'contains', 'glob']).nullish(),
    maxRows: z.number().int().min(1).max(100000).nullish(),
    stride: z.number().int().min(1).nullish(),
    timeRange: z.tuple([z.number(), z.number()]).nullish(),
    stats: z.boolean().nullish(),
    includeColumns: z.boolean().nullish(),
  },
  gui: false,
  locks: false,
  writes: false,
  timeoutMs: 60000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    let runId = args.runId;
    if (runId) {
      assertRunId(runId);
    } else if (args.csvPath) {
      const guess = path.basename(path.dirname(resolveInputPath(cfg, args.csvPath)));
      if (!isRunId(guess)) {
        throw argInvalid(
          `无法从 csvPath 推断 runId：${args.csvPath}`,
          'csv 需位于 Results\\<runId>\\ 下；或直接给合法的 runId。',
        );
      }
      runId = guess;
    } else {
      throw argInvalid('需要 runId 或 csvPath 之一', '例如 runId:"Run_moose_fwd50_50"。');
    }

    const core = await loadCore('results');
    const res = await core.readResults(cfg, {
      runId,
      channels: args.channels || undefined,
      match: args.match || undefined,
      maxRows: args.maxRows ?? 500,
      stride: args.stride || undefined,
      stats: args.stats !== false,
      timeRange: args.timeRange || undefined,
    });

    const warnings = [...(res?.warnings || [])];
    if (args.csvPath && res?.csvPath && path.resolve(res.csvPath) !== path.resolve(resolveInputPath(cfg, args.csvPath))) {
      warnings.push(`csvPath 仅作提示；实际读取 ${res.csvPath}。`);
    }

    const payload = {
      ok: true,
      runId,
      csvPath: res?.csvPath ?? null,
      totalRows: res?.totalRows ?? 0,
      rows: res?.rows ?? 0,
      stride: res?.stride ?? 1,
      channels: res?.channels ?? [],
      time: res?.time ?? [],
      data: res?.data ?? {},
      stats: res?.stats ?? {},
      truncated: Boolean(res?.truncated),
      warnings,
    };

    if (args.includeColumns === true && typeof core.listChannels === 'function') {
      try {
        payload.columns = await core.listChannels(cfg, { runId });
      } catch (err) {
        payload.warnings.push(`listChannels 失败：${err?.message || err}`);
      }
    }
    return payload;
  },
});
