import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  isLogComplete,
  listRunDirs,
  parseRunLog,
  watchResults,
} from '../../src/gui/watch.mjs';
import { COMPLETE_LOG, makeGuiFixture } from './fixture.mjs';

test('parseRunLog: 从真实 LastRun_log 格式抽 stopTime/rtime/readTime', () => {
  const st = parseRunLog(COMPLETE_LOG);
  assert.equal(st.finished, true);
  assert.equal(st.stopTime, 10);
  assert.equal(st.stopReason, 'Stop time reached');
  assert.equal(st.rtime, 0.0504028);
  assert.equal(st.readTime, 0.122422);
  assert.equal(isLogComplete('Run started: CSV output file = x'), false);
  assert.equal(isLogComplete('Computational time ratio: RTIME = 0.1'), true);
});

test('listRunDirs: 只收 Run_* 目录', async () => {
  const fx = makeGuiFixture();
  mkdirSync(path.join(fx.resultsDir, 'not_a_run'), { recursive: true });
  mkdirSync(path.join(fx.resultsDir, 'Run_test_2'), { recursive: true });
  writeFileSync(path.join(fx.resultsDir, 'Run_afile'), 'x');
  const dirs = await listRunDirs(fx.resultsDir);
  const ids = dirs.map((d) => d.runId).sort();
  assert.deepEqual(ids, ['Run_test_1', 'Run_test_2']);
});

test('listRunDirs: Results 不存在 → CARSIM_NOT_FOUND', async () => {
  await assert.rejects(
    listRunDirs('C:\\definitely\\missing\\Results'),
    (err) => err.code === 'CARSIM_NOT_FOUND',
  );
});

test('watchResults: includeExisting 返回已完整 run 与状态摘要', async () => {
  const fx = makeGuiFixture();
  const res = await watchResults(
    { datadir: fx.datadir },
    { includeExisting: true, sinceMs: 600000, stableMs: 60, pollMs: 20, timeoutMs: 3000 },
  );
  assert.equal(res.ok, true);
  assert.equal(res.runs.length, 1);
  assert.equal(res.runs[0].runId, fx.runId);
  assert.equal(res.runs[0].status.stopTime, 10);
  assert.equal(res.runs[0].status.stopReason, 'Stop time reached');
  assert.equal(res.runs[0].status.rtime, 0.0504028);
  assert.ok(res.runs[0].artifacts.csv.endsWith('LastRun.csv'));
  assert.ok(res.runs[0].artifacts.vs.endsWith('LastRun.vs'));
  assert.equal(typeof res.waitedMs, 'number');
  assert.ok(res.waitedMs >= 60, `stability 至少等 stableMs，实际 ${res.waitedMs}ms`);
  assert.ok(res.scanned >= 1);
});

test('watchResults: 空 Results → CARSIM_TIMEOUT 且 candidates 为数组', async () => {
  const fx = makeGuiFixture({ complete: false, runId: 'Run_other' });
  await assert.rejects(
    watchResults(
      { datadir: fx.datadir },
      { includeExisting: true, sinceMs: 600000, stableMs: 50, pollMs: 25, timeoutMs: 300 },
    ),
    (err) => {
      assert.equal(err.code, 'CARSIM_TIMEOUT');
      assert.ok(Array.isArray(err.detail.candidates));
      assert.equal(typeof err.detail.waitedMs, 'number');
      return true;
    },
  );
});

test('watchResults: 日志未完成 → 候选 missing 含 log-not-finished', async () => {
  const fx = makeGuiFixture({ complete: false, runId: 'Run_half' });
  writeFileSync(path.join(fx.runDir, 'LastRun_log.txt'), 'Run started: CSV output file = ...\r\n', 'utf8');
  writeFileSync(path.join(fx.runDir, 'LastRun.csv'), 'Time,AAx\n0,1\n', 'utf8');
  await assert.rejects(
    watchResults(
      { datadir: fx.datadir },
      { includeExisting: true, sinceMs: 600000, stableMs: 40, pollMs: 20, timeoutMs: 300 },
    ),
    (err) => {
      assert.equal(err.code, 'CARSIM_TIMEOUT');
      const cand = err.detail.candidates.find((c) => c.runId === 'Run_half');
      assert.ok(cand, '候选里应有 Run_half');
      assert.ok(cand.missing.includes('log-not-finished'));
      return true;
    },
  );
});

test('watchResults: 缺少 CSV（requireCsv）→ 候选 missing 含 csv-missing', async () => {
  const fx = makeGuiFixture({ csv: false });
  await assert.rejects(
    watchResults(
      { datadir: fx.datadir },
      { includeExisting: true, sinceMs: 600000, stableMs: 40, pollMs: 20, timeoutMs: 300 },
    ),
    (err) => {
      assert.equal(err.code, 'CARSIM_TIMEOUT');
      const cand = err.detail.candidates.find((c) => c.runId === fx.runId);
      assert.ok(cand && cand.missing.includes('csv-missing'));
      return true;
    },
  );
});

test('watchResults: 仍在增长的 CSV 不会被提前收（稳定性算法）', async () => {
  const fx = makeGuiFixture();
  const csv = path.join(fx.runDir, 'LastRun.csv');
  writeFileSync(csv, 'Time,AAx\n0,0\n', 'utf8');
  const timer = setInterval(() => appendFileSync(csv, '1,0\n', 'utf8'), 80);
  const stopTimer = setTimeout(() => clearInterval(timer), 640);

  try {
    const res = await watchResults(
      { datadir: fx.datadir },
      { includeExisting: true, sinceMs: 600000, stableMs: 220, pollMs: 25, timeoutMs: 6000 },
    );
    assert.equal(res.runs.length, 1);
    // 至少覆盖“写 640ms + 稳定 220ms”的大部分时间，证明没有在文件仍在写时提前返回
    assert.ok(res.waitedMs >= 600, `应在写入停止后才返回，实际 ${res.waitedMs}ms`);
    clearInterval(timer);
  } finally {
    clearInterval(timer);
    clearTimeout(stopTimer);
  }
});

test('watchResults: AbortSignal → CARSIM_CANCELLED', async () => {
  const fx = makeGuiFixture();
  const ac = new AbortController();
  const p = watchResults(
    { datadir: fx.datadir },
    { includeExisting: false, stableMs: 500, pollMs: 20, timeoutMs: 10000, signal: ac.signal },
  );
  setTimeout(() => ac.abort(), 80);
  await assert.rejects(p, (err) => err.code === 'CARSIM_CANCELLED');
});

test('watchResults: includeExisting:false 不返回调用前已有的 run', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    watchResults(
      { datadir: fx.datadir },
      { includeExisting: false, stableMs: 40, pollMs: 20, timeoutMs: 250 },
    ),
    (err) => err.code === 'CARSIM_TIMEOUT',
  );
});
