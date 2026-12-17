import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { resolveConfig } from '../../src/config.mjs';
import {
  listChannels,
  probeRunArtifacts,
  readCsvHeader,
  readResults,
  sampleIndices,
  splitCsvLine,
} from '../../src/core/results.mjs';

const cfg = resolveConfig({});
const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'lastrun_excerpt.moose.csv');
const LIVE_RUN = 'Run_moose_fwd50_50';
const LIVE_CSV = path.join(cfg.dataDir, 'Results', LIVE_RUN, 'LastRun.csv');

// LastRun.csv 属于某个 run 的产物；精确数值/jitter 断言只对 repo 内 fixture 做，
// 真实 run 的 CSV 只做性质断言（任何一次重跑都不该让测试变红）。
test('fixture CSV：4 列、41 行、首列 Time，统计精确', async () => {
  const channels = await readCsvHeader(FIXTURE);
  assert.deepEqual(channels, ['Time', 'AAx', 'AVy', 'Beta']);

  const res = await readResults(cfg, { csvPath: FIXTURE });
  assert.equal(res.rows, 41);
  assert.equal(res.totalRows, 41);
  assert.equal(res.stride, 1);
  assert.deepEqual(res.channels, ['Time', 'AAx', 'AVy', 'Beta']);
  assert.equal(res.time[0], 0);
  assert.equal(res.time.at(-1), 1);

  assert.deepEqual(res.stats.AAx, {
    min: -2.104235087128e-14,
    max: 2.185754676958e-14,
    mean: 2.1854707780814078e-16,
    last: 1.652642779056e-15,
    rms: 9.07034816415313e-15,
  });
  assert.equal(res.stats.AVy.min, -0.03608255202793);
  assert.equal(res.stats.AVy.max, 0.03349633690303);
  assert.equal(res.stats.AVy.last, -0.003204349295202);
  assert.equal(res.warnings.length, 0);
});

test('fixture：maxRows 等间隔降采样到 N 点，stats 仍用全量算', async () => {
  const res = await readResults(cfg, { csvPath: FIXTURE, channels: ['AAx'], maxRows: 10 });
  assert.equal(res.rows, 10);
  assert.equal(res.stride, 4);
  assert.deepEqual(res.time, [0, 0.1, 0.225, 0.325, 0.45, 0.55, 0.675, 0.775, 0.9, 1]);
  assert.equal(res.data.AAx.length, 10);
  assert.equal(res.stats.AAx.last, 1.652642779056e-15);

  const all = await readResults(cfg, { csvPath: FIXTURE, maxRows: 0 });
  assert.equal(all.rows, 41);
  assert.equal(all.stride, 1);
});

test('fixture：通道名大小写不敏感；未知通道只进 warnings 不抛错', async () => {
  const res = await readResults(cfg, { csvPath: FIXTURE, channels: ['aax', 'no_such_channel'] });
  assert.ok(res.data.AAx, '应解析出 AAx');
  assert.ok(res.warnings.some((w) => /no_such_channel/u.test(w)));
  assert.equal(res.rows, 41);
});

test('fixture：timeRange 过滤与多通道子集', async () => {
  const res = await readResults(cfg, { csvPath: FIXTURE, channels: ['AAx', 'AVy'], timeRange: [0, 0.5] });
  assert.ok(res.time.at(-1) <= 0.5);
  assert.equal(res.time.length, 21, '0..0.5 含端点共 21 点');
  assert.equal(res.data.AAx.length, res.time.length);
  assert.equal(res.data.AVy.length, res.time.length);
});

test('真实 LastRun.csv：只做性质断言（run 可能被重跑）', async (t) => {
  const channels = await readCsvHeader(LIVE_CSV).catch((e) => {
    if (e.code === 'CARSIM_NOT_FOUND' || e.code === 'ENOENT') return null;
    throw e;
  });
  if (channels === null) return t.skip('本机没有 Run_moose_fwd50_50 结果');
  assert.equal(channels[0], 'Time');
  assert.ok(channels.length >= 600, `channels=${channels.length}`);
  assert.ok(channels.includes('AAx') && channels.includes('AVy'));

  const res = await readResults(cfg, { runId: LIVE_RUN, channels: ['AAx', 'aax'], maxRows: 100 });
  assert.ok(res.totalRows > 100, `totalRows=${res.totalRows}`);
  assert.equal(res.rows, Math.min(100, res.totalRows));
  assert.ok(res.stride >= 1);
  assert.ok(res.time.every((v, i, a) => i === 0 || v > a[i - 1]), 'Time 必须单调递增');
  assert.ok(res.data.AAx.every((v) => Number.isFinite(v)));
  const s = res.stats.AAx;
  assert.ok(s.min <= s.mean && s.mean <= s.max);
  assert.ok(Number.isFinite(s.last));
});

test('sampleIndices 返回恰好 n 个升序唯一下标', () => {
  const idx = sampleIndices(401, 100);
  assert.equal(idx.length, 100);
  assert.equal(idx[0], 0);
  assert.equal(idx.at(-1), 400);
  assert.equal(new Set(idx).size, 100);
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b));
  assert.equal(sampleIndices(10, 100).length, 10, 'n>total 时返回全部');
});

test('splitCsvLine 保真（trim 交给 readResults）并支持引号', () => {
  assert.deepEqual(splitCsvLine('0, 1.5, -2'), ['0', ' 1.5', ' -2']);
  assert.deepEqual(splitCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);
  assert.deepEqual(splitCsvLine(''), ['']);
});

test('listChannels 读取列名并支持 limit', async () => {
  const all = await listChannels(cfg, { runId: LIVE_RUN }).catch((e) => {
    if (e.code === 'CARSIM_NOT_FOUND' || e.code === 'ENOENT') return null;
    throw e;
  });
  if (all === null) return;
  assert.ok(all.channels.length >= 600);
  const some = await listChannels(cfg, { runId: LIVE_RUN, limit: 5 });
  assert.equal(some.channels.length, 5);
});

test('probeRunArtifacts 报告 csv/vs/log/endPar 是否存在与大小', async () => {
  const info = await probeRunArtifacts(cfg, LIVE_RUN);
  assert.ok(info.runDir.endsWith(LIVE_RUN));
  assert.ok(String(info.artifacts.csv).endsWith('LastRun.csv'));
  assert.ok(info.sizes.csv > 1_000_000, `csv 大小 ${info.sizes.csv}`);
  assert.ok(Number.isFinite(Number(info.createdAt)));
});

test('runId 非法或结果不存在时抛对应错误码', async () => {
  await assert.rejects(readResults(cfg, { runId: '../escape' }), (e) => e.code === 'CARSIM_ARG_INVALID');
  await assert.rejects(readResults(cfg, { runId: 'Run_no_such_run_xyz' }), (e) =>
    ['CARSIM_NOT_FOUND', 'CARSIM_NO_RESULTS'].includes(e.code),
  );
});

test('CSV 为空的临时夹具不会崩溃（只有表头时 0 行）', async () => {
  const dir = await fsp.mkdtemp(path.join(cfg.artifactsDir, 'test-csv-中文-'));
  try {
    const file = path.join(dir, 'empty.csv');
    await fsp.writeFile(file, 'Time, AAx\r\n', 'utf8');
    const res = await readResults(cfg, { csvPath: file, channels: ['AAx'] });
    assert.equal(res.totalRows, 0);
    assert.deepEqual(res.time, []);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
