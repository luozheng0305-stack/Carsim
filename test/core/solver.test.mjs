import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { buildSimfile } from '../../src/core/simfile.mjs';
import { deriveRun } from '../../src/core/derive.mjs';
import { readResults } from '../../src/core/results.mjs';
import {
  killTree,
  parseSolverLog,
  runSolver,
  solverLogTail,
  waitForResults,
} from '../../src/core/solver.mjs';
import { exists } from '../../src/core/paths.mjs';
import {
  BASE_RUN,
  cfg,
  cleanupRun,
  makeTempDataDir,
  makeTestRunId,
  realResultDir,
  solverReady,
} from './helpers.mjs';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const FIXTURE_LOG = path.join(import.meta.dirname, '..', 'fixtures', 'solver_log.moose.txt');

test('parseSolverLog 解析 fixture 健康日志：停时/原因/RTIME/读取耗时', async () => {
  const text = await fsp.readFile(FIXTURE_LOG, 'utf8');
  const p = parseSolverLog(text);
  assert.equal(p.stopTime, 10);
  assert.match(p.stopReason, /Stop time reached/u);
  assert.equal(p.rtime, 0.0389052);
  assert.equal(p.readTime, 0.096127);
  assert.equal(p.licenseSuspected, false);
  assert.deepEqual(p.errors, []);
});

test('真实 LastRun_log.txt：只做性质断言（run 重跑会改写日志数值）', async (t) => {
  const live = path.join(realResultDir(BASE_RUN), 'LastRun_log.txt');
  const text = await fsp.readFile(live, 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (text === null) return t.skip('本机没有该 run 的日志');
  const p = parseSolverLog(text);
  assert.ok(p.stopTime >= 0, `stopTime=${p.stopTime}`);
  assert.ok(p.rtime > 0 && p.rtime < 10, `rtime=${p.rtime}`);
  assert.ok(p.readTime > 0, `readTime=${p.readTime}`);
});

test('parseSolverLog 识别失败日志：停时 0、错误与许可嫌疑', () => {
  const failed = [
    '========================CarSim 2022.1',
    'License checkout failed: no license available for CarSim.',
    'Error: there was a problem opening PARSFILE "Animator\\Cameras\\Camera_x.par". No such file or directory.',
    'Termination at simulation time = 0 s.',
  ].join('\n');
  const p = parseSolverLog(failed);
  assert.equal(p.stopTime, 0);
  assert.equal(p.licenseSuspected, true);
  assert.ok(p.errors.length >= 2, `errors=${JSON.stringify(p.errors)}`);
});

test('killTree 结束整棵进程树', async (t) => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已退出 */
    }
  });
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  await killTree(child.pid);
  const r = await Promise.race([exit, new Promise((resolve) => setTimeout(() => resolve('timeout'), 15_000))]);
  assert.notEqual(r, 'timeout', 'killTree 后进程应退出');
});

test('真实仿真（sandbox 模式）：exit 0、停时 3 s、CSV 有数据、临时 DATADIR', { timeout: 240_000 }, async (t) => {
  if (!(await solverReady())) {
    t.skip(`求解器不存在：${cfg.solverExe}`);
    return;
  }
  const temp = await makeTempDataDir('solver');
  t.after(temp.cleanup);
  const tcfg = temp.cfg;
  const runId = makeTestRunId('coretest');
  try {
    const derived = await deriveRun(tcfg, {
      baseRunId: BASE_RUN,
      newRunId: runId,
      target: 'procedure',
      edits: { TSTOP: 3 },
    });
    assert.ok(derived.written, '派生 par 应落盘');
    const simfilePath = (await buildSimfile(tcfg, { runId, parPath: derived.parPath })).simfilePath;

    const run = await runSolver(tcfg, { simfilePath, runId, timeoutMs: 180_000 });
    assert.equal(run.exitCode, 0, `求解器退出码 ${run.exitCode}；尾部：${run.stdoutTail?.slice(-800)}`);
    assert.equal(run.timedOut, false);
    assert.equal(run.parsed.stopTime, 3, `stopTime=${run.parsed.stopTime}`);
    assert.match(run.parsed.stopReason, /Stop time reached/u);
    assert.ok(run.parsed.rtime > 0, `rtime=${run.parsed.rtime}`);

    const watched = await waitForResults(tcfg, { runId, since: Date.now() - 120_000, timeoutMs: 60_000 });
    assert.ok(String(watched.artifacts.csv).endsWith('LastRun.csv'), `csv=${watched.artifacts.csv}`);
    assert.ok(watched.waitedMs >= 0);

    const res = await readResults(tcfg, { runId, channels: ['AAx', 'Vx'], maxRows: 0 });
    assert.ok(res.totalRows > 100, `CSV 行数 ${res.totalRows}`);
    assert.ok(Math.abs(res.time.at(-1) - 3) < 0.03, `末时刻 ${res.time.at(-1)}`);
    assert.ok(res.data.Vx.every((v) => Number.isFinite(v)));

    const tail = await solverLogTail(tcfg, runId, 5);
    assert.ok(tail.length > 0);
  } finally {
    await cleanupRun(runId);
    await temp.cleanup();
  }
});

test('waitForResults 对不存在的 run 在超时后抛 CARSIM_TIMEOUT', { timeout: 30_000 }, async () => {
  await assert.rejects(
    waitForResults(cfg, { runId: 'Run_no_such_run_xyz', timeoutMs: 400, pollMs: 100 }),
    (e) => e.code === 'CARSIM_TIMEOUT',
  );
});
