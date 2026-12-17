/**
 * 端到端真实运行（默认跳过，需显式开关）：
 *   CARSIM_COSIM_E2E=1 node --test test/cosim
 *
 * 会真的调用 MATLAB + CarSim：生成模型、跑仿真、回收 CSV。
 * 单次约 40~90 s；需要已安装 MATLAB R2023b 与 CarSim 2022.1 授权。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { runCosim } from '../../src/cosim/run.mjs';
import { resolveConfig } from '../../src/config.mjs';

const E2E = process.env.CARSIM_COSIM_E2E === '1';

test('runCosim：一条调用完成 CarSim+Simulink 联合仿真并回收结果', { skip: !E2E && '设置 CARSIM_COSIM_E2E=1 才跑真实仿真', timeout: 300_000 }, async () => {
  const cfg = resolveConfig();
  const r = await runCosim(cfg, { runId: 'cosim_e2e', stopTime: 0.2, rebuild: true, samples: ['Vx', 'Ay', 'Beta'] });

  assert.equal(r.ok, true, `联合仿真失败: ${JSON.stringify({ status: r.status, warnings: r.warnings, simError: r.simError })}`);
  assert.ok(r.rows > 0, 'CSV 至少要有一行数据');
  assert.ok(r.channels > 20, `通道数异常: ${r.channels}`);
  assert.ok(Number.isFinite(r.sampleValues.Vx), `Vx 不是有效数值: ${r.sampleValues.Vx}`);
  assert.ok(r.sampleValues.Vx > 0, `Vx 应为正: ${r.sampleValues.Vx}`);
  assert.match(r.blockPath, /Mux6$/u);
  assert.ok(r.csvPath.length > 0);
  assert.ok(r.rtime > 0, `RTIME 应大于 0: ${r.rtime}`);
  assert.ok(r.t1 >= 0.19, `末时刻应到达 0.2 附近: ${r.t1}`);
  console.log(
    `[cosim e2e] rows=${r.rows} channels=${r.channels} t1=${r.t1} Vx=${r.sampleValues.Vx} rtime=${r.rtime} exit=${r.matlabExitCode} ${r.csvPath}`,
  );
});
