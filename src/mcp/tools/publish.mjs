/**
 * carsim_publish_run（TOOL_SPEC §19）：
 * 把一次派生 run 发布为 CarSim 库内可见的新数据集，供界面数据集树直接打开。
 *
 * - 纯适配层：真正落盘与幂等由 core/library.mjs 的 publishRunToLibrary(cfg, runId, {name}) 完成；
 * - 动态加载（loadCore('library')），模块缺失 → CARSIM_NOT_READY；
 * - 不占 DATADIR 运行槽（只新增 Runs 下的新 uuid 文件，不写共享状态）。
 */
import { loadCore } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import { defineTool, publishNameSchema, runIdSchema } from './common.mjs';

export const publishRunTool = defineTool({
  name: 'carsim_publish_run',
  title: '发布 run 到 CarSim 数据集库',
  description:
    '把一次已完成的派生 run 发布为 CarSim 数据集库里的新数据集（Run Control + 被引用 override 副本），发布后界面数据集列表可见、可直接打开。' +
    '什么时候用：想让 GUI 数据集树里出现 Agent 生成的 run（或配合 carsim_open_gui 的 showRunId 使用）时。' +
    '写入：DATADIR\\Runs\\ 下的新 Run_<uuid>.par（DataSet 文本含原类别名 + name；不覆盖既有文件），以及被引用 override 原目录下的子数据集副本 <prefix>_<uuid>.par（prefix 仅用于子数据集文件名）；同名已发布则幂等复用，不写盘。',
  inputSchema: {
    runId: runIdSchema,
    name: publishNameSchema,
  },
  gui: false,
  locks: false,
  writes: true,
  timeoutMs: 60000,
  async handler(args, ctx) {
    assertRunId(args.runId);
    const library = await loadCore(
      'library',
      '发布模块（core/library.mjs）尚未就绪；先完成 core-dev 的发布任务（t21）。',
    );
    const opts = {};
    if (args.name !== undefined && args.name !== null) opts.name = args.name;
    const result = await library.publishRunToLibrary(ctx.cfg, args.runId, opts);
    return {
      ok: true,
      name: result?.name ?? null,
      runDataset: result?.runDataset ?? null,
      datasets: Array.isArray(result?.datasets) ? result.datasets : [],
      warnings: Array.isArray(result?.warnings) ? result.warnings : [],
    };
  },
});

export const publishTools = [publishRunTool];
