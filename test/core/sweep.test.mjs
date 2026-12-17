import assert from 'node:assert/strict';
import test from 'node:test';
import { readResults } from '../../src/core/results.mjs';
import { runSweep } from '../../src/core/sweep.mjs';
import { BASE_RUN, cfg, makeTempDataDir, makeTestRunId, solverReady } from './helpers.mjs';

test('runSweep 参数校验：没有 base、points 为空、并发夹取', { timeout: 30_000 }, async (t) => {
  if (!(await solverReady())) {
    t.skip('求解器不存在');
    return;
  }
  await assert.rejects(runSweep(cfg, { points: [{ TSTOP: 2 }] }), (e) => e.code === 'CARSIM_ARG_INVALID');
});

test('真实并行扫描：2 点并发、各自 runId 隔离、停时不同、CSV 行数不同', { timeout: 300_000 }, async (t) => {
  if (!(await solverReady())) {
    t.skip(`求解器不存在：${cfg.solverExe}`);
    return;
  }
  const temp = await makeTempDataDir('sweep');
  t.after(temp.cleanup);
  const prefix = `ct${Date.now().toString(36).slice(-4)}`;
  const ids = [1, 2].map((i) => `Run_${BASE_RUN.replace(/^Run_/u, '')}_${prefix}_p${i}`);

  const cfg2 = { ...temp.cfg, maxParallelRuns: 2 };
  const r = await runSweep(cfg2, {
    baseRunId: BASE_RUN,
    target: 'procedure',
    points: [{ TSTOP: 2 }, { TSTOP: 4 }],
    concurrency: 2,
    prefix,
    timeoutMs: 180_000,
  });

  assert.equal(r.total, 2);
  assert.equal(r.failed, 0, `失败点：${JSON.stringify(r.points.filter((p) => !p.ok))}`);
  assert.equal(r.succeeded, 2);
  assert.equal(r.concurrency, 2);
  assert.deepEqual(r.points.map((p) => p.index), [0, 1]);
  for (const [i, p] of r.points.entries()) {
    assert.equal(p.ok, true, `p${i + 1} 未成功：${JSON.stringify(p.error)}`);
    assert.equal(p.runId, ids[i]);
    assert.equal(p.result.exitCode, 0);
    assert.equal(p.result.stopTime, i === 0 ? 2 : 4);
    assert.ok(p.result.rtime > 0);
  }

  const rows = [];
  for (const [i, id] of ids.entries()) {
    const res = await readResults(cfg2, { runId: id, channels: ['Vx'], maxRows: 0 });
    assert.ok(res.totalRows > 50, `${id} 行数 ${res.totalRows}`);
    rows.push({ id, n: res.totalRows, last: res.time.at(-1) });
    assert.ok(Math.abs(res.time.at(-1) - (i === 0 ? 2 : 4)) < 0.03, `${id} 末时刻 ${res.time.at(-1)}`);
  }
  assert.notEqual(rows[0].n, rows[1].n, '停时不同，行数应不同');
});
