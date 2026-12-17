import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  LOCAL_DIRS,
  cleanupSolverRoot,
  prepareSolverRoot,
  solverRootPath,
} from '../../src/core/sandbox.mjs';
import { exists } from '../../src/core/paths.mjs';
import { cfg, inData, makeTestRunId } from './helpers.mjs';

test('prepareSolverRoot 缺 simfile 入参 → CARSIM_ARG_INVALID（不是 INTERNAL），保留 runId', async () => {
  const runId = makeTestRunId('sbxarg');
  await assert.rejects(
    prepareSolverRoot(cfg, { runId }),
    (e) => {
      assert.equal(e.code, 'CARSIM_ARG_INVALID', `实际 code=${e.code}`);
      assert.equal(e.detail?.runId, runId);
      assert.match(e.message, /simfileText 或 simfilePath/u);
      return true;
    },
  );
  await cleanupSolverRoot(cfg, runId);
});

test('prepareSolverRoot 给了不存在的 simfilePath → CARSIM_NOT_FOUND', async () => {
  const runId = makeTestRunId('sbxmiss');
  try {
    await assert.rejects(
      prepareSolverRoot(cfg, { runId, simfilePath: inData('Runs', 'no_such.sim') }),
      (e) => e.code === 'CARSIM_NOT_FOUND',
    );
  } finally {
    await cleanupSolverRoot(cfg, runId);
  }
});

test('prepareSolverRoot 建本地目录 + junction，cleanup 不伤 DATADIR 目标', { timeout: 60_000 }, async () => {
  const runId = makeTestRunId('sbx');
  const root = solverRootPath(cfg, runId);
  try {
    const r = await prepareSolverRoot(cfg, {
      runId,
      simfileText: 'SIMFILE\nEND\n',
    });
    assert.equal(r.root, root);
    assert.equal(r.simfilePath, path.join(root, 'simfile.sim'));
    for (const d of LOCAL_DIRS) assert.ok(await exists(path.join(root, d)), `缺本地目录 ${d}`);
    assert.equal(await fsp.readFile(r.simfilePath, 'utf8'), 'SIMFILE\nEND\n');

    // 本地可写目录是真目录；其余 DATADIR 子目录以 junction 挂入
    assert.equal((await fsp.lstat(path.join(root, 'Runs'))).isDirectory(), true);
    assert.equal((await fsp.lstat(path.join(root, 'Runs'))).isSymbolicLink(), false);
    const link = path.join(root, 'Procedures');
    const st = await fsp.lstat(link);
    assert.equal(st.isSymbolicLink(), true, 'Procedures 应是 junction/symlink');
    assert.ok(await exists(link), 'junction 应可访问');
    assert.ok(await exists(path.join(link, 'Proc_moose_fwd50_50.par')), 'junction 应指向真实数据');

    // 重复调用幂等
    const again = await prepareSolverRoot(cfg, { runId, simfileText: 'SIMFILE\nEND\n' });
    assert.equal(again.root, root);
  } finally {
    const removed = await cleanupSolverRoot(cfg, runId);
    assert.equal(removed, true);
  }
  assert.equal(await exists(root), false, '沙箱根应删除');
  // 绝不能跟进 junction 删掉真实数据
  assert.ok(await exists(inData('Runs')), 'DATADIR\\Runs 必须还在');
  assert.ok(await exists(inData('Runs', 'Run_moose_fwd50_50.par')), '真实 par 必须还在');
});
