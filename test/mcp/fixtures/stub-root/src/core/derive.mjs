/** 测试桩：core/derive.mjs —— 供 sweep 的 target:"file" 分支用。 */
import path from 'node:path';

export async function deriveRun(cfg, options = {}) {
  const runId = options.newRunId || 'Run_stub_derived';
  const parPath = path.join(cfg.dataDir, 'Runs', `${runId}.par`);
  return {
    runId,
    parPath,
    overrides: { dir: path.dirname(parPath) },
    provenancePath: path.join(cfg.artifactsDir, 'runs', runId, 'provenance.json'),
    edits: Object.entries(options.edits || {}).map(([name, to]) => ({ name, to })),
  };
}
