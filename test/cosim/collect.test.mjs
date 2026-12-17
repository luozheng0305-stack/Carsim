import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { collectCosimResults, TEARDOWN_CRASH_CODE } from '../../src/cosim/collect.mjs';
import { resolveConfig } from '../../src/config.mjs';

const CSV = [
  'Time,Vx,Vy,AVz,Ay,Beta,Steer_SW,Yaw',
  '0.000000,30.000000,0.000000,0.000000,0.000000,0.000000,0.000000,0.000000',
  '0.025000,40.000000,0.100000,-0.150000,0.250000,0.010000,0.500000,0.020000',
  '0.050000,49.479326,0.200000,-0.300000,0.500000,0.030000,1.000000,0.040000',
  '',
].join('\r\n');

async function makeJob({ csv = CSV, result = {}, withCsv = true } = {}) {
  const jobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cosim-collect-'));
  if (withCsv) {
    await fs.mkdir(path.join(jobDir, 'Results'), { recursive: true });
    await fs.writeFile(path.join(jobDir, 'Results', 'LastRun.csv'), csv, 'utf8');
    await fs.writeFile(path.join(jobDir, 'Results', 'LastRun_log.txt'), 'Run stopped at t = 0.05. Stop time reached.\r\nComputational time ratio: RTIME = 0.268813\r\n', 'utf8');
  }
  await fs.writeFile(path.join(jobDir, 'result.json'), JSON.stringify({
    status: 'completed',
    runId: path.basename(jobDir),
    csvPath: path.join(jobDir, 'Results', 'LastRun.csv'),
    logPath: path.join(jobDir, 'Results', 'LastRun_log.txt'),
    modelPath: 'C:\\proj\\models\\carsim_cosim.slx',
    blockPath: 'carsim_cosim/Mux6',
    rtime: 0.268813,
    stoppedAtText: 'Run stopped at t = 0.05.',
    matlabExitCode: 0,
    ...result,
  }), 'utf8');
  return jobDir;
}

const cfg = resolveConfig();

test('collectCosimResults 从 CSV 回收行数/通道/末值', async () => {
  const jobDir = await makeJob();
  const r = await collectCosimResults(cfg, { jobDir, runId: 'cosim_collect_1' });
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'success');
  assert.equal(r.rows, 3);
  assert.equal(r.totalRows, 3);
  assert.equal(r.channels, 8);
  assert.equal(r.t0, 0);
  assert.equal(r.t1, 0.05);
  assert.equal(r.sampleValues.Vx, 49.479326);
  assert.equal(r.sampleValues.Time, 0.05);
  assert.equal(r.rtime, 0.268813);
  assert.equal(r.blockPath, 'carsim_cosim/Mux6');
});

test('collectCosimResults 缺少 CSV 时 ok=false 并给警告', async () => {
  const jobDir = await makeJob({ withCsv: false });
  const r = await collectCosimResults(cfg, { jobDir, runId: 'cosim_collect_2' });
  assert.equal(r.ok, false);
  assert.equal(r.verdict, 'no_results');
  assert.equal(r.rows, 0);
  assert.ok(r.warnings.some((w) => w.includes('CSV 不存在')));
});

test('collectCosimResults：teardown 崩溃码不影响成功判定，只产生可容错警告', async () => {
  const jobDir = await makeJob({ result: { matlabExitCode: TEARDOWN_CRASH_CODE, status: 'completed_with_sim_error' } });
  const r = await collectCosimResults(cfg, { jobDir, runId: 'cosim_collect_3' });
  assert.equal(r.ok, true, 'CSV 有数据就应判成功');
  assert.equal(r.matlabExitCode, TEARDOWN_CRASH_CODE);
  assert.ok(r.warnings.some((w) => w.includes('teardown')), JSON.stringify(r.warnings));
});

test('collectCosimResults 支持自定义抽样通道与 maxRows（抽样只收敛中间行，末值仍是最后一行）', async () => {
  const jobDir = await makeJob();
  const r = await collectCosimResults(cfg, { jobDir, runId: 'cosim_collect_4', samples: ['Yaw'], maxRows: 2 });
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(r.sampleValues).sort(), ['Time', 'Yaw']);
  assert.equal(r.sampleValues.Yaw, 0.04);
  assert.equal(r.sampleValues.Time, 0.05);
  assert.equal(r.rows, 3, 'rows 报告 CSV 总行数而非抽样行数');
  assert.equal(r.stats.Yaw.last, 0.04);
});

test('collectCosimResults 返回真实列名（channelNames 与 channels 自洽）', async () => {
  const jobDir = await makeJob();
  const r = await collectCosimResults(cfg, { jobDir, runId: 'cosim_collect_5' });
  assert.equal(r.channels, 8);
  assert.equal(r.channelNames.length, 8);
  assert.deepEqual(r.channelNames.slice(0, 3), ['Time', 'Vx', 'Vy']);
});

test('CSV 末行是半行时丢弃该半行并重建文件', async () => {
  const partial = `${CSV.trimEnd()}\r\n0.075000,1.0`;
  const jobDir = await makeJob({ csv: partial });
  const r = await collectCosimResults(cfg, { jobDir, runId: 'cosim_collect_6' });
  assert.equal(r.csvRepaired, true);
  assert.ok(r.warnings.some((w) => w.includes('末行不完整')), JSON.stringify(r.warnings));
  assert.equal(r.rows, 3, '半行不算数据行');
  assert.equal(r.t1, 0.05);
  const text = await fs.readFile(path.join(jobDir, 'Results', 'LastRun.csv'), 'utf8');
  assert.equal(text.trimEnd().split(/\r?\n/u).length, 4, '表头 + 3 行完整数据');
  assert.equal(text.includes('0.075000'), false);
});
