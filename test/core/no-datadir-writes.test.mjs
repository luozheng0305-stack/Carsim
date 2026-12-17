/**
 * 守护：真实仿真的用例不得写用户 DATADIR。
 *
 * 背景（2026-12-14 实害）：stageRoot 模式把 DATADIR\simfile.sim 顶替成测试内容后还原失败，
 * 用户的 CarSim 配置被换成 4 行残 file。该能力已删除；本用例守住底线——
 * 用真实 cfg 跑一次真实仿真（sandbox 模式），跑前跑后 simfile.sim 与 Runs\animator.par
 * 的 size/mtime/sha256 必须完全一致。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildSimfile } from '../../src/core/simfile.mjs';
import { runSolver } from '../../src/core/solver.mjs';
import { cleanupRun, cfg, inData, makeTestRunId, realRunPar, realSimfile, solverReady } from './helpers.mjs';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** @param {string} p */
async function fingerprint(p) {
  try {
    const st = await fsp.stat(p);
    const buf = await fsp.readFile(p);
    return { path: p, size: st.size, mtimeMs: st.mtimeMs, sha256: sha256(buf) };
  } catch {
    return { path: p, missing: true };
  }
}

test('真实仿真不写 DATADIR：simfile.sim 与 Runs\\animator.par 跑前跑后完全一致', { timeout: 240_000 }, async (t) => {
  if (!(await solverReady())) {
    t.skip(`求解器不存在：${cfg.solverExe}`);
    return;
  }
  const guarded = [realSimfile(), inData('Runs', 'animator.par')];
  const before = await Promise.all(guarded.map(fingerprint));
  const runId = makeTestRunId('guard');
  let ranCsv = '';
  try {
    const sim = await buildSimfile(cfg, { runId, parPath: realRunPar() });
    const run = await runSolver(cfg, { simfilePath: sim.simfilePath, runId, timeoutMs: 180_000 });
    assert.equal(run.exitCode, 0, `求解器退出码 ${run.exitCode}；尾部：${run.stdoutTail?.slice(-800)}`);
    assert.equal(run.timedOut, false);
    const csv = path.join(inData('Results', runId), 'LastRun.csv');
    const st = await fsp.stat(csv).catch(() => null);
    assert.ok(st && st.size > 0, `真实运行应产出非空 CSV：${csv}`);
    ranCsv = `${st.size} B`;
  } finally {
    await cleanupRun(runId);
  }
  const after = await Promise.all(guarded.map(fingerprint));
  assert.deepEqual(
    after,
    before,
    `测试改了用户 CarSim 配置（跑了一次 ${ranCsv || '?'} 的真实 run）：${JSON.stringify({ before, after })}`,
  );
});
