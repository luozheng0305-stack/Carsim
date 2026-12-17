/**
 * R14 / R13 / R8 回归：sweep points 归一、animate/export runId-vs-vsFile 互斥、get_params 只回 params。
 * 用 fixtures/stub-root 注入 core/gui 桩，不真跑 CarSim。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callTool } from '../../src/mcp/dispatch.mjs';
import { resetModuleCache } from '../../src/mcp/modules.mjs';
import { normalizeSweepPoints, groupSweepPoints } from '../../src/mcp/tools/sweep.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUB_ROOT = path.join(HERE, 'fixtures', 'stub-root');

function makeDatadir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-sweep-'));
  fs.mkdirSync(path.join(dir, 'Runs'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'Runs', 'Run_a.par'),
    'PARSFILE\nMODEL_LAYOUT i_i\nTSTOP 10\nTSTEP 0.0005\nPARSFILE Procedures\\Proc_A.par\n',
    'utf8',
  );
  fs.mkdirSync(path.join(dir, 'Results', 'Run_a'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Results', 'Run_a', 'LastRun.csv'), 'Time,AAx\n0,0\n0.01,0.1\n', 'utf8');
  return dir;
}

function prepare() {
  const datadir = makeDatadir();
  const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-sweep-art-'));
  process.env.CARSIM_MCP_MODULE_ROOT = STUB_ROOT;
  process.env.CARSIM_MCP_ARTIFACTS = artifacts;
  resetModuleCache();
  return { datadir, artifacts };
}

function payloadOf(result) {
  assert.equal(result.content[0].type, 'text');
  return JSON.parse(result.content[0].text);
}

test('R14 扁平点归一为 {target:"run", set:{...}}', () => {
  const [point] = normalizeSweepPoints([{ SPEED_TARGET_CONSTANT: 40 }]);
  assert.equal(point.target, 'run');
  assert.deepEqual(point.set, { SPEED_TARGET_CONSTANT: 40 });
  assert.equal(point.index, 0);
});

test('R14 结构化 procedure 点保留 target，并按 target 分组', () => {
  const points = normalizeSweepPoints([
    { target: 'procedure', set: { SPEED_TARGET_CONSTANT: 30 } },
    { target: 'procedure', set: { SPEED_TARGET_CONSTANT: 50 } },
    { target: 'run', set: { TSTOP: 5 } },
  ]);
  assert.deepEqual(points.map((p) => p.target), ['procedure', 'procedure', 'run']);
  const groups = groupSweepPoints(points);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].target, 'procedure');
  assert.deepEqual(groups[0].items.map((i) => i.index), [0, 1]);
  assert.deepEqual(groups[1].items.map((i) => i.index), [2]);
});

test('R14 同一点既给 set 又给顶层参数键 → CARSIM_ARG_INVALID + 唯一写法 hint', () => {
  assert.throws(
    () => normalizeSweepPoints([{ set: { TSTOP: 5 }, SPEED_TARGET_CONSTANT: 40 }]),
    (err) => {
      assert.equal(err.code, 'CARSIM_ARG_INVALID');
      assert.match(err.hint, /混用|二选一/);
      assert.match(err.message, /points\[0\]/);
      return true;
    },
  );
});

test('R14 target:"file" 必须给 parPath；非 file 不接受 parPath', () => {
  assert.throws(() => normalizeSweepPoints([{ target: 'file', set: { TSTOP: 5 } }]), (err) => err.code === 'CARSIM_ARG_INVALID');
  assert.throws(
    () => normalizeSweepPoints([{ target: 'procedure', parPath: 'x.par', set: { TSTOP: 5 } }]),
    (err) => err.code === 'CARSIM_ARG_INVALID',
  );
});

test('R14 结构化 procedure 扫描：core.runSweep 收到 target=procedure 与扁平点集', async () => {
  const { datadir } = prepare();
  globalThis.__carsimSweepCalls = [];
  const result = await callTool('carsim_run_sweep', {
    datadir,
    baseRunId: 'Run_a',
    points: [
      { target: 'procedure', set: { SPEED_TARGET_CONSTANT: 30 } },
      { target: 'procedure', set: { SPEED_TARGET_CONSTANT: 50 } },
    ],
  });
  assert.equal(result.isError, false, JSON.stringify(result));
  const payload = payloadOf(result);
  assert.equal(payload.succeeded, 2);
  assert.equal(payload.points.length, 2);
  assert.deepEqual(payload.points.map((p) => p.target), ['procedure', 'procedure']);
  assert.notEqual(payload.points[0].runId, payload.points[1].runId);
  assert.deepEqual(payload.points[0].edits, [{ name: 'SPEED_TARGET_CONSTANT', value: 30 }]);

  const calls = globalThis.__carsimSweepCalls;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, 'procedure');
  assert.deepEqual(calls[0].points, [{ SPEED_TARGET_CONSTANT: 30 }, { SPEED_TARGET_CONSTANT: 50 }]);
});

test('R13 animate/export 同时给 runId 与 vsFile → CARSIM_ARG_INVALID（不再静默）', async () => {
  const { datadir } = prepare();
  for (const tool of ['carsim_animate', 'carsim_export_animation']) {
    const args = { datadir, runId: 'Run_a', vsFile: 'x.vs' };
    if (tool === 'carsim_export_animation') args.outFile = 'out.vsrap';
    const result = await callTool(tool, args);
    assert.equal(result.isError, true, `${tool} 应拒绝双给`);
    const payload = payloadOf(result);
    assert.equal(payload.code, 'CARSIM_ARG_INVALID');
    assert.match(payload.hint, /互斥/);
  }
});

test('R8 get_params 只返回 params，不再有 entries 键', async () => {
  const { datadir } = prepare();
  const result = await callTool('carsim_get_params', { datadir, runId: 'Run_a', source: 'run' });
  assert.equal(result.isError, false, JSON.stringify(result));
  const payload = payloadOf(result);
  assert.ok(Array.isArray(payload.params));
  assert.equal(Object.hasOwn(payload, 'entries'), false);
  assert.ok(payload.params.some((p) => p.name === 'TSTOP'));
});

test('R14 多组命名：第二组首点为 _g2_p1，单组不出现 _g', async () => {
  const { datadir } = prepare();
  globalThis.__carsimSweepCalls = [];
  const multi = await callTool('carsim_run_sweep', {
    datadir,
    baseRunId: 'Run_a',
    prefix: 'sw',
    points: [
      { target: 'run', set: { tstep: 0.001 } },
      { target: 'procedure', set: { SPEED_TARGET_CONSTANT: 40 } },
    ],
  });
  assert.equal(multi.isError, false, JSON.stringify(multi));
  const mp = payloadOf(multi);
  assert.equal(mp.groups.length, 2);
  assert.match(mp.points[1].runId, /^Run_[A-Za-z0-9_.-]+_g2_p1$/u);
  assert.match(mp.points[0].runId, /_g1_p1$/u);

  const single = await callTool('carsim_run_sweep', {
    datadir,
    baseRunId: 'Run_a',
    prefix: 'sw',
    points: [{ target: 'procedure', set: { SPEED_TARGET_CONSTANT: 40 } }],
  });
  const sp = payloadOf(single);
  assert.equal(single.isError, false, JSON.stringify(single));
  assert.equal(/_g\d/u.test(sp.points[0].runId), false);
  assert.match(sp.points[0].runId, /^Run_[A-Za-z0-9_.-]+_p1$/u);
});

test('R14 参数不存在且名字已知跨文档归属时，补 target 提示与 detail', async () => {
  const { datadir } = prepare();
  globalThis.__carsimSweepFailWith = { code: 'CARSIM_NOT_FOUND', message: '参数不存在：TSTOP' };
  try {
    const result = await callTool('carsim_run_sweep', {
      datadir,
      baseRunId: 'Run_a',
      prefix: 'hint',
      points: [{ target: 'run', set: { TSTOP: 1 } }],
      readResults: false,
    });
    assert.equal(result.isError, false, JSON.stringify(result));
    const payload = payloadOf(result);
    const point = payload.points[0];
    assert.equal(point.ok, false);
    assert.equal(point.error.code, 'CARSIM_NOT_FOUND');
    assert.match(point.error.hint, /Procedure/u);
    assert.match(point.error.hint, /target:"procedure"/u);
    assert.deepEqual(
      { target: point.error.detail.target, suggestTarget: point.error.detail.suggestTarget },
      { target: 'run', suggestTarget: 'procedure' },
    );
    assert.ok(point.error.detail.triedDoc, 'detail.triedDoc 应指向实际尝试的 par');
    assert.ok(point.runId, '失败点也要回填 runId');
    assert.equal(point.plannedRunId, point.runId);
    assert.match(point.runId, /_p1$/u);
  } finally {
    delete globalThis.__carsimSweepFailWith;
  }
});
