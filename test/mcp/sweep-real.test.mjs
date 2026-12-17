/**
 * 真数据回归（**临时 DATADIR 镜像**，不写用户 CarSim 库）：
 *
 * 1) `target:'run'` 里设 `TSTOP` 属于跨文档误用（TSTOP 在 Procedure 里），
 *    必须返回 CARSIM_NOT_FOUND + 「用 target:"procedure"` 的 hint，并且失败点仍回填 runId。
 * 2) 同一镜像里真跑一次 `target:'procedure'` 的 sweep 点（真实求解器），证明临时根
 *    （junction 镜像 + 空 Runs/Results + 种子 par）能完整支撑真仿真，而写入只落临时目录。
 *
 * 镜像由 test/core/helpers.mjs 的 makeTempDataDir() 生成：只读子目录 junction 到真实库，
 * Runs/Results 是空真目录，并复制 `<BASE>.par` 与 `animator.par`。用例结束整棵树删除
 * （removeTreeNoFollow 先删链接再删树，不会顺着 junction 删到用户数据）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { callTool } from '../../src/mcp/dispatch.mjs';
import { DATADIR, makeTempDataDir } from '../core/helpers.mjs';

const BASE = 'Run_moose_fwd50_50';

/** 一次调用整体搬到临时镜像：dataDir + artifacts + locks + work 全部在临时根下。 */
function toolOpts(mirror) {
  return {
    datadir: mirror.root,
    artifactsDir: mirror.cfg.artifactsDir,
    lockDir: mirror.cfg.lockDir,
    workDir: mirror.cfg.workDir,
  };
}

test('真数据（临时镜像）：target:"run" 设 TSTOP → NOT_FOUND + 指向 procedure 的 hint', { timeout: 120_000 }, async (t) => {
  const mirror = await makeTempDataDir('mcp-sweep-real');
  t.after(() => mirror.cleanup());
  if (!fs.existsSync(path.join(mirror.root, 'Runs', `${BASE}.par`))) {
    t.skip(`镜像里缺少基线 run：${path.join(mirror.root, 'Runs', `${BASE}.par`)}`);
    return;
  }

  const result = await callTool(
    'carsim_run_sweep',
    {
      baseRunId: BASE,
      prefix: 'realtst',
      points: [{ target: 'run', set: { TSTOP: 1 } }],
      readResults: false,
    },
    toolOpts(mirror),
  );
  const payload = JSON.parse(result.content[0].text);
  if (result.isError) assert.fail(`工具层不应失败：${result.content[0].text}`);

  const point = payload.points[0];
  assert.equal(
    point.ok,
    false,
    `环境模块根=${process.env.CARSIM_MCP_MODULE_ROOT ?? '(unset)'} 点时=${JSON.stringify(point)}`,
  );
  assert.equal(point.error.code, 'CARSIM_NOT_FOUND');
  assert.match(point.error.hint, /Procedure/u);
  assert.match(point.error.hint, /target:"procedure"/u);
  assert.equal(point.error.detail.suggestTarget, 'procedure');
  assert.equal(point.error.detail.target, 'run');
  assert.match(String(point.error.detail.triedDoc), /Run_moose_fwd50_50\.par$/u);
  assert.match(String(point.runId), /^Run_moose_fwd50_50_realtst_p1$/u);
  assert.equal(point.plannedRunId, point.runId);
  // 失败点没有产出：临时 Results 里不应出现这个 runId。
  assert.equal(fs.existsSync(path.join(mirror.root, 'Results', point.runId)), false);
});

test('真数据（临时镜像）：procedure 扫描真跑求解器，产物只落临时目录', { timeout: 180_000 }, async (t) => {
  const mirror = await makeTempDataDir('mcp-sweep-run');
  t.after(() => mirror.cleanup());
  if (!fs.existsSync(path.join(mirror.root, 'Runs', `${BASE}.par`))) {
    t.skip(`镜像里缺少基线 run：${path.join(mirror.root, 'Runs', `${BASE}.par`)}`);
    return;
  }

  const result = await callTool(
    'carsim_run_sweep',
    {
      baseRunId: BASE,
      prefix: 'mirror',
      points: [{ target: 'procedure', set: { SPEED_TARGET_CONSTANT: 40 } }],
      readResults: { channels: ['AAx', 'Vx'], maxRows: 5 },
    },
    toolOpts(mirror),
  );
  const payload = JSON.parse(result.content[0].text);
  if (result.isError) assert.fail(`工具层不应失败：${result.content[0].text}`);

  assert.equal(payload.ok, true);
  assert.equal(payload.total, 1);
  assert.equal(payload.succeeded, 1, `扫描点应成功：${JSON.stringify(payload.points?.[0]?.error ?? payload)}`);

  const point = payload.points[0];
  assert.equal(point.ok, true);
  assert.equal(Number(point.stopTime), 10, `stopTime 应为 10，实际 ${point.stopTime}`);
  assert.ok(point.samples && Number.isFinite(point.samples.AAx?.mean), `应回填 AAx 统计：${JSON.stringify(point.samples)}`);

  const csv = path.join(mirror.root, 'Results', point.runId, 'LastRun.csv');
  assert.ok(fs.existsSync(csv), `临时镜像里应有 CSV：${csv}`);
  assert.ok(fs.statSync(csv).size > 0);
  // 用户 DATADIR 不应出现这次镜像 run 的目录（写入必须只落临时根）。
  assert.equal(
    fs.existsSync(path.join(DATADIR, 'Results', point.runId)),
    false,
    `镜像 run 不应写进真实 DATADIR：${path.join(DATADIR, 'Results', point.runId)}`,
  );
});
