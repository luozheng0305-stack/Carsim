/** 测试桩：core/datasets.mjs —— 固定数据集列表，验证 MCP 侧的 kind 映射与截断。 */
export async function listDatasets(cfg, options = {}) {
  const { filter = null, limit = 2000 } = options;
  const all = [
    { name: 'Run_stub_a', path: `${cfg.dataDir}/Runs/Run_stub_a.par`, kind: 'Run', dir: `${cfg.dataDir}/Runs`, size: 2048, mtimeMs: 1700000000000 },
    { name: 'Run_moose_fwd50_50', path: `${cfg.dataDir}/Runs/Run_moose_fwd50_50.par`, kind: 'Run', dir: `${cfg.dataDir}/Runs`, size: 4096, mtimeMs: 1700000001000 },
    { name: 'Vehicle_A', path: `${cfg.dataDir}/Vehicles/Vehicle_A.par`, kind: 'Vehicle', dir: `${cfg.dataDir}/Vehicles`, size: 512, mtimeMs: 1700000002000 },
  ];
  const filtered = filter ? all.filter((row) => row.name.toLowerCase().includes(String(filter).toLowerCase())) : all;
  return filtered.slice(0, limit);
}
