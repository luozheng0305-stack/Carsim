/**
 * t14：watch_results 解释层单测（fixture 造目录，不跑真仿真）。
 *
 * 覆盖：
 *   ① 缺 CSV + 默认口径 → matched:null + skipped[reason:no-csv] + warnings + hint；
 *   ② 缺 CSV + requireCsv:false → 命中且 csvMissing:true + availableArtifacts；
 *   ③ 目录原地重写（includeExisting:false）→ rewrittenInPlace + 首尾 mtime + warnings；
 *   ④ 正常带 CSV 的 run 行为不变（回归）；
 *   ⑤ runId 过滤可直接盯某一条 run。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, utimes, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { watchExplained, parseLogMadeAt, snapshotResultsDir, inspectRunDir } from '../../src/mcp/watch-explain.mjs';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function madeLine(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `Run made by CarSim 2022.1 at ${hh}:${mm} on ${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}.`;
}

const FINISHED_LINES = [
  'Run stopped at t = 50. Stop time reached.',
  'Computational time ratio: RTIME = 2.02744',
  'Time to read input = 0.122422',
];

async function makeDatadir() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'carsim-watch-'));
  const dataDir = path.join(root, 'data');
  await mkdir(path.join(dataDir, 'Results'), { recursive: true });
  return { root, dataDir };
}

async function makeRun(dataDir, runId, { csv = false, finished = true, madeAt = new Date(), extra = [] } = {}) {
  const dir = path.join(dataDir, 'Results', runId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'LastRun.vs'), Buffer.from('VSRAP-DUMMY'));
  await writeFile(path.join(dir, 'LastRun.vsb'), Buffer.from('VSB-DUMMY'));
  await writeFile(path.join(dir, 'LastRun_all.par'), 'PARSFILE x.par\n');
  await writeFile(path.join(dir, 'LastRun_echo.par'), 'PARSFILE x.par\n');
  await writeFile(path.join(dir, 'LastRun_end.par'), 'TSTOP 50\n');
  for (const [name, body] of extra) await writeFile(path.join(dir, name), body);
  await writeFile(
    path.join(dir, 'LastRun_log.txt'),
    [madeLine(madeAt), ...(finished ? FINISHED_LINES : ['Computing...'])].join('\r\n') + '\r\n',
  );
  if (csv) await writeFile(path.join(dir, 'LastRun.csv'), 'Time,AAx\n0,1\n1,2\n');
  return dir;
}

/** 永远不返回、直到被 abort 的 watch 桩：模拟「界面点了 Run，但 gui watch 判定不完成」。 */
function hangingWatch() {
  return (cfg, opts) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ scanned: 0, waitedMs: 0, runs: [] }), 60000);
      if (opts.signal) {
        opts.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            const err = new Error('watch aborted');
            err.code = 'CARSIM_CANCELLED';
            reject(err);
          },
          { once: true },
        );
      }
    });
}

function cfgOf(dataDir) {
  return { dataDir, artifactsDir: path.join(dataDir, '..', 'artifacts') };
}

test('① 缺 CSV + 默认 requireCsv：不静默，返回 skipped/warnings/hint', async (t) => {
  const { root, dataDir } = await makeDatadir();
  t.after(() => rm(root, { recursive: true, force: true }));
  await makeRun(dataDir, 'Run_gui_nocsv', { csv: false });

  const started = Date.now();
  const payload = await watchExplained(
    cfgOf(dataDir),
    { includeExisting: true, timeoutMs: 10000, pollMs: 50 },
    { watchFn: hangingWatch() },
  );

  assert.equal(payload.ok, true);
  assert.equal(payload.matched, null, '默认口径不应把缺 CSV 的 run 当命中');
  assert.equal(payload.runs.length, 0);
  assert.equal(payload.skipped.length, 1);
  assert.equal(payload.skipped[0].runId, 'Run_gui_nocsv');
  assert.equal(payload.skipped[0].reason, 'no-csv');
  assert.ok(payload.skipped[0].availableArtifacts.includes('LastRun.vsb'));
  assert.equal(payload.warnings.length, 1);
  assert.match(payload.warnings[0], /缺 LastRun\.csv/);
  assert.match(payload.hint, /requireCsv:false/);
  assert.ok(Date.now() - started < 5000, '应尽早返回，而不是一直等到超时');
});

test('② 缺 CSV + requireCsv:false：命中并给 csvMissing + availableArtifacts', async (t) => {
  const { root, dataDir } = await makeDatadir();
  t.after(() => rm(root, { recursive: true, force: true }));
  await makeRun(dataDir, 'Run_gui_nocsv', { csv: false });

  const payload = await watchExplained(
    cfgOf(dataDir),
    { includeExisting: true, requireCsv: false, timeoutMs: 10000, pollMs: 50 },
    { watchFn: hangingWatch() },
  );

  assert.equal(payload.ok, true);
  assert.ok(payload.matched, 'requireCsv:false 应命中');
  assert.equal(payload.matched.runId, 'Run_gui_nocsv');
  assert.equal(payload.matched.csvMissing, true);
  assert.ok(payload.matched.availableArtifacts.includes('LastRun.vsb'));
  assert.ok(payload.matched.availableArtifacts.includes('LastRun_end.par'));
  assert.equal(payload.skipped.length, 0);
});

test('③ 目录被原地重写：includeExisting:false 也能识别，给 rewrittenInPlace 与首尾 mtime', async (t) => {
  const { root, dataDir } = await makeDatadir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = await makeRun(dataDir, 'Run_rewritten', { csv: false });

  // 造「旧目录」：把目录与文件 mtime 推到 1 小时前。
  const old = new Date(Date.now() - 3600 * 1000);
  for (const f of ['LastRun.vs', 'LastRun.vsb', 'LastRun_log.txt']) await utimes(path.join(dir, f), old, old);
  await utimes(dir, old, old);
  const before = (await snapshotResultsDir(path.join(dataDir, 'Results'))).get('Run_rewritten');
  assert.ok(before.mtimeMs < Date.now() - 30 * 60 * 1000);

  const promise = watchExplained(
    cfgOf(dataDir),
    { includeExisting: false, requireCsv: false, timeoutMs: 10000, pollMs: 50 },
    { watchFn: hangingWatch() },
  );

  // 200 ms 后模拟「同一 par 再点一次 Run」：目录内容与 mtime 换新。
  await new Promise((r) => setTimeout(r, 200));
  await makeRun(dataDir, 'Run_rewritten', { csv: false });
  const payload = await promise;

  assert.equal(payload.ok, true);
  assert.ok(payload.matched, '重写后的 run 应被当作本次结果回收');
  assert.equal(payload.matched.rewrittenInPlace, true);
  assert.ok(Number.isFinite(payload.matched.firstMtimeMs));
  assert.ok(payload.matched.lastMtimeMs > payload.matched.firstMtimeMs);
  assert.equal(payload.rewritten.length, 1);
  assert.match(payload.warnings.join(' '), /原地重写/);
  assert.match(payload.hint, /includeExisting:true/);
});

test('④ 正常带 CSV 的 run：行为不变（回归）', async (t) => {
  const { root, dataDir } = await makeDatadir();
  t.after(() => rm(root, { recursive: true, force: true }));
  await makeRun(dataDir, 'Run_with_csv', { csv: true });

  const watchFn = async (cfg, opts) => ({
    scanned: 1,
    waitedMs: 12,
    runs: [
      {
        runId: 'Run_with_csv',
        createdAt: Date.now(),
        status: { finished: true, stopTime: 50 },
        artifacts: { csv: path.join(cfg.dataDir, 'Results', 'Run_with_csv', 'LastRun.csv') },
        csvSize: 16,
      },
    ],
  });

  const payload = await watchExplained(
    cfgOf(dataDir),
    { includeExisting: true, timeoutMs: 5000, pollMs: 50 },
    { watchFn },
  );

  assert.equal(payload.ok, true);
  assert.equal(payload.runs.length, 1);
  assert.equal(payload.matched.runId, 'Run_with_csv');
  assert.equal(payload.matched.csvMissing, undefined);
  assert.equal(payload.skipped.length, 0);
  assert.equal(payload.warnings.length, 0);
  assert.equal(payload.hint, null);
});

test('⑤ runId 过滤：只盯某一条 run，缺 CSV 默认口径立即给 skipped', async (t) => {
  const { root, dataDir } = await makeDatadir();
  t.after(() => rm(root, { recursive: true, force: true }));
  await makeRun(dataDir, 'Run_target', { csv: false });
  await makeRun(dataDir, 'Run_other', { csv: false });

  const payload = await watchExplained(
    cfgOf(dataDir),
    { runId: 'Run_target', timeoutMs: 10000, pollMs: 50 },
    { watchFn: hangingWatch() },
  );

  assert.equal(payload.skipped.length, 1);
  assert.equal(payload.skipped[0].runId, 'Run_target');
  assert.equal(payload.matched, null);
});

test('parseLogMadeAt 解析界面 run 的日志首行', async () => {
  const ms = parseLogMadeAt('Run made by CarSim 2022.1 at 04:05 on December 14, 2026.');
  assert.ok(ms);
  const d = new Date(ms);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 11);
  assert.equal(d.getDate(), 14);
  assert.equal(d.getHours(), 4);
  assert.equal(d.getMinutes(), 5);
  assert.equal(parseLogMadeAt('no header'), null);
});

test('inspectRunDir 实列目录文件，不硬编码清单', async (t) => {
  const { root, dataDir } = await makeDatadir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = await makeRun(dataDir, 'Run_files', { csv: true, extra: [['LastRun_custom.bin', 'x']] });
  const det = await inspectRunDir(dir);
  assert.ok(det.files.includes('LastRun.vsb'));
  assert.ok(det.files.includes('LastRun_custom.bin'));
  assert.equal(det.csv.exists, true);
  assert.equal(det.finished, true);
});
