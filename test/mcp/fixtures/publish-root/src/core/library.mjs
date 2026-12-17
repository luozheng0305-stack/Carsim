/** 测试桩：core/library.mjs —— 记录调用并返回可预测的发布结果，不写磁盘。 */
import path from 'node:path';
import { fail, record } from '../../record.mjs';

export const RUN_LIBRARY = 'CarSim Run Control';
export const AGENT_CATEGORY = 'Agent';

export async function publishRunToLibrary(cfg, runId, opts = {}) {
  record({ fn: 'publishRunToLibrary', runId, opts, dataDir: cfg.dataDir, workDir: cfg.workDir });
  if (String(process.env.CARSIM_TEST_PUBLISH_FAIL || '') === '1') {
    throw fail(
      'CARSIM_NOT_FOUND',
      `Run Control 数据集不存在：${path.join(cfg.dataDir, 'Runs', `${runId}.par`)}`,
      '先完成一次 carsim_run 或确认 runId 正确',
      { runId },
    );
  }
  const name = opts.name ?? `Agent ${runId}`;
  const id = `${runId}_pub`;
  const filePath = path.join(cfg.dataDir, 'Runs', `${id}.par`);
  const runDataset = {
    id,
    path: filePath,
    relPath: path.relative(cfg.dataDir, filePath),
    library: RUN_LIBRARY,
    category: AGENT_CATEGORY,
    dataSet: name,
    fileId: id,
  };
  return {
    ok: true,
    name,
    runDataset,
    datasets: [
      {
        ...runDataset,
        sourceOverride: null,
        original: null,
      },
    ],
    warnings: [],
  };
}

export default { publishRunToLibrary, RUN_LIBRARY, AGENT_CATEGORY };
