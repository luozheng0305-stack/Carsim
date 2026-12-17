/** 测试桩：gui/state.mjs —— 记录 prepareGuiForDataset 调用并返回固定准备结果，不写 gui.state。 */
import { record } from '../../record.mjs';

export const INDEX_REBUILD_WARNING = '首次打开会重建数据库索引，约 30–60 秒';

export async function prepareGuiForDataset(cfg, opts = {}) {
  record({ fn: 'prepareGuiForDataset', runDatasetId: opts.runDatasetId, dataDir: cfg.dataDir });
  return {
    ok: true,
    runDatasetId: opts.runDatasetId,
    screen: 'CarSim Run Control',
    guiState: { path: `${cfg.dataDir}/Configuration/gui.state`, backupPath: `${cfg.dataDir}/Configuration/gui.state.bak` },
    indexCache: { moved: true },
    indexRebuildExpected: true,
    warnings: [INDEX_REBUILD_WARNING],
  };
}
