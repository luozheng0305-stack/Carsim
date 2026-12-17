import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { resolveConfig } from '../../src/config.mjs';
import {
  assertKnownParams,
  findEndParams,
  getEndParam,
  numericValueOf,
  parseEndParams,
  readEndParams,
} from '../../src/core/params.mjs';

const cfg = resolveConfig({});
const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'lastrun_end.moose.par');
const LIVE = path.join(cfg.dataDir, 'Results', 'Run_moose_fwd50_50', 'LastRun_end.par');

// LastRun_end.par 是 CarSim 每次 run 重写的产物；精确计数只对 repo 内 fixture 做，
// 真实文件只做性质断言（任一 run 的 end.par 都能解析）。
test('fixture lastrun_end：3582 行、1462 条、537 标量/925 索引（TOOL_SPEC 口径）', async () => {
  const { rows, stats } = await readEndParams(FIXTURE);
  assert.equal(rows.length, 1462);
  assert.deepEqual(
    { lines: stats.lines, total: stats.total, scalar: stats.scalar, indexed: stats.indexed },
    { lines: 3582, total: 1462, scalar: 537, indexed: 925 },
  );
  assert.equal(rows.filter((r) => r.isSetUnits).length, stats.setUnits);
  assert.equal(stats.setUnits, 4);
});

test('fixture：TSTEP 与 SPEED_TARGET_CONSTANT(1) 解析出数值/单位/行号', async () => {
  const { rows } = await readEndParams(FIXTURE);
  const tstep = getEndParam(rows, 'TSTEP');
  assert.equal(tstep.value, '0.0005');
  assert.equal(tstep.numericValue, 0.0005);
  assert.equal(tstep.unit, 's');
  assert.equal(tstep.lineNo, 79);
  assert.match(tstep.doc, /Time step for numerical integration/u);

  const spd = getEndParam(rows, 'SPEED_TARGET_CONSTANT(1)');
  assert.equal(spd.name, 'SPEED_TARGET_CONSTANT');
  assert.equal(spd.index, '1');
  assert.equal(spd.numericValue, 50);
  assert.equal(spd.unit, 'km/h');
});

test('真实 LastRun_end.par：只做性质断言（每次 run 都会重写）', async (t) => {
  const { rows, stats } = await readEndParams(LIVE).catch((e) => {
    if (e.code === 'CARSIM_NOT_FOUND' || e.code === 'ENOENT') return null;
    throw e;
  });
  if (rows === null) return t.skip('本机没有 Run_moose_fwd50_50 结果');
  assert.ok(stats.total > 1000, `total=${stats.total}`);
  assert.equal(rows.length, stats.total);
  assert.ok(stats.scalar > 100);
  const tstep = getEndParam(rows, 'TSTEP');
  assert.ok(tstep.numericValue > 0 && tstep.numericValue < 0.01, `TSTEP=${tstep.numericValue}`);
  assert.equal(tstep.unit, 's');
  // 每条记录都能定位回原始行，且 doc 不抛
  const last = rows.at(-1);
  assert.ok(last.lineNo > 0 && last.lineNo <= stats.lines);
});

test('findEndParams 支持 exact / contains / glob 与大小写开关', async () => {
  const { rows } = await readEndParams(FIXTURE);
  assert.equal(findEndParams(rows, ['TSTEP']).length, 1);
  assert.equal(findEndParams(rows, ['tstep']).length, 1, '默认 ci');
  assert.equal(findEndParams(rows, ['tstep'], { ci: false }).length, 0);
  const contains = findEndParams(rows, ['SPEED_TARGET'], { match: 'contains' });
  assert.ok(contains.length >= 4, `contains 只命中 ${contains.length}`);
  const glob = findEndParams(rows, ['SPEED_TARGET_*'], { match: 'glob' });
  assert.ok(glob.length >= 4, `glob 只命中 ${glob.length}`);
  assert.equal(findEndParams(rows, ['NO_SUCH_PARAM']).length, 0);
});

test('assertKnownParams 对未知键抛 ARG_INVALID；numericValueOf 解析数字与单位串', async () => {
  const { rows } = await readEndParams(FIXTURE);
  assert.doesNotThrow(() => assertKnownParams(rows, ['TSTEP', 'TSTOP']));
  assert.throws(() => assertKnownParams(rows, ['TSTEP', 'NOPE_XYZ']), (e) => e.code === 'CARSIM_ARG_INVALID');
  assert.equal(numericValueOf('1.5'), 1.5);
  assert.equal(numericValueOf('-2e3'), -2000);
  assert.equal(numericValueOf('abc'), null);
  assert.equal(numericValueOf('50 km/h'), null);
});

test('parseEndParams 处理 SET_UNITS、续行与 ! 注释', () => {
  const text = [
    'PARSFILE',
    '!CarSim 2022.1',
    '!Revision 1',
    'MODEL_LAYOUT I_I',
    'TSTEP          0.0005 ; s ! Time step for numerical integration [L]',
    '            continued doc line',
    'SET_UNITS SPEED_TARGET_S_TABLE(1) km/h ;',
    'A_CAMBER(1,1) 0 ; deg ! camber',
    '',
  ].join('\r\n');
  const { rows, stats } = parseEndParams(text);
  assert.equal(stats.total, 4);
  const tstep = rows.find((r) => r.name === 'TSTEP');
  assert.equal(tstep.unit, 's');
  assert.match(tstep.doc, /continued doc line/u);
  const setUnits = rows.find((r) => r.isSetUnits);
  assert.equal(setUnits.indexedName, 'SPEED_TARGET_S_TABLE(1)');
  assert.equal(setUnits.numericValue, null);
});
