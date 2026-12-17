import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { resolveConfig } from '../../src/config.mjs';
import {
  SIMFILE_LINE_COUNT,
  buildSimfile,
  generateSimfileForCosim,
  parseSimfile,
  renderSimfile,
} from '../../src/core/simfile.mjs';

const cfg = resolveConfig({});
const REAL_SIMFILE = path.join(cfg.dataDir, 'simfile.sim');
const FIXTURE_DIR = path.join(import.meta.dirname, '..', 'fixtures');
const CANONICAL = path.join(FIXTURE_DIR, 'simfile.moose22.sim');

const bytesOf = (s) => Buffer.byteLength(s, 'utf8');
const readUtf8 = (p) => fsp.readFile(p, 'utf8');

// 说明：DATADIR\simfile.sim 是 CarSim GUI 随时会重写的生活文件（08:09 由 pid 8152 改成 24 行，
// 带 GUI_REFRESH_V/ANIFILE），因此逐字节/行数断言只对 repo 内 fixture 做，真文件只做性质断言。

test('规范样板 fixture：22 行 CRLF，宏/端口/步长都能解析', async () => {
  const text = await readUtf8(CANONICAL);
  assert.equal(bytesOf(text), 717);
  assert.equal(text.split('\r\n').length - 1, SIMFILE_LINE_COUNT);
  const spec = parseSimfile(text);
  assert.equal(spec.format, 'simfile');
  assert.equal(spec.lineCount, SIMFILE_LINE_COUNT);
  // 末尾 CRLF 会多出一个空行（raw === ''），所以 raw 行数是 23
  assert.equal(spec.doc.lines.length, SIMFILE_LINE_COUNT + 1);
  assert.equal(spec.runId, 'Run_fixture_22');
  assert.equal(spec.productId, 'CarSim');
  assert.equal(spec.productVer, '2022.1');
  assert.equal(spec.vehicleCode, 'i_i');
  assert.equal(spec.extModelStep, 0.001);
  assert.deepEqual(spec.portsIn, [1, 6]);
  assert.deepEqual(spec.portsOut, [1, 28]);
  assert.ok(spec.macros['$(OUTPUT_FILE_PREFIX)$'].endsWith('Results\\Run_fixture_22\\LastRun'));
  assert.equal(spec.prefix, 'C:\\carsim_data\\Results\\Run_fixture_22\\LastRun');
  assert.equal(spec.parPath, 'C:\\carsim_data\\Runs\\Run_fixture_22.par');
  // 末尾 CRLF 会多出一个空行，其余不应有未知键/注释
  assert.deepEqual(spec.extras.filter((e) => e.kind !== 'blank'), []);
  assert.deepEqual(
    spec.extras.map((e) => e.lineNo),
    [SIMFILE_LINE_COUNT + 1],
  );
});

test('parse → render 对 fixture 逐字节相等', async () => {
  const text = await readUtf8(CANONICAL);
  assert.equal(renderSimfile(parseSimfile(text)), text);
});

test('真实 DATADIR simfile.sim：只做性质断言（GUI 会重写，禁止写死行数/字节）', async (t) => {
  const text = await fsp.readFile(REAL_SIMFILE, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return null;
    throw e;
  });
  if (text === null) return t.skip('本机没有 DATADIR\\simfile.sim');
  const spec = parseSimfile(text);
  assert.equal(spec.format, 'simfile');
  assert.ok(spec.lineCount >= SIMFILE_LINE_COUNT, `lineCount=${spec.lineCount} 应 ≥ ${SIMFILE_LINE_COUNT}`);
  // lineCount 与原始文本行数一致（末尾有 CRLF 时少算最后空行）
  const rawLines = text.split(/\r\n|\n/u);
  const endsWithEol = rawLines.at(-1) === '';
  assert.equal(spec.lineCount, endsWithEol ? rawLines.length - 1 : rawLines.length);
  assert.match(spec.runId, /^Run_[A-Za-z0-9_.-]+$/u);
  assert.deepEqual(spec.portsIn, [1, 6]);
  assert.deepEqual(spec.portsOut, [1, 28]);
  assert.ok(Number.isFinite(spec.extModelStep) && spec.extModelStep > 0, `EXT_MODEL_STEP=${spec.extModelStep}`);
  assert.ok(Array.isArray(spec.extras), 'extras 必须是数组（未知键不抛错）');
  // 有损 render 是最初的 bug；性质上任何真实变体都必须原字节回吐
  assert.equal(renderSimfile(spec), text);
});

test('parseSimfile 对空/残缺输入不抛异常，回落到默认端口', () => {
  const empty = parseSimfile('');
  assert.equal(empty.lineCount, 1, '空文本解析为 1 个空行');
  assert.deepEqual(empty.portsIn, [1, 6], 'CarSim 端口 1-based，缺省 1..6');
  assert.deepEqual(empty.portsOut, [1, 28]);
  assert.equal(empty.extModelStep, 0.001);
  assert.equal(empty.runId, '');

  // 非法端口值也要回落，不能把 NaN 透出去
  const junk = parseSimfile('SIMFILE\nPORTS_IMP\nPORTS_EXP 1,abc\nEXT_MODEL_STEP xyz\nEND\n');
  assert.deepEqual(junk.portsIn, [1, 6]);
  assert.deepEqual(junk.portsOut, [1, 28]);
  assert.equal(junk.extModelStep, 0.001);
  const partial = parseSimfile('SIMFILE\r\nPORTS_IMP 1,4\r\nEND\r\n', {});
  assert.deepEqual(partial.portsIn, [1, 4]);
  assert.deepEqual(partial.portsOut, [1, 28]);
});

test('renderSimfile 按 runId 隔离前缀、固定 8 位步长', () => {
  const text = renderSimfile({
    runId: 'Run_core_test',
    parPath: path.join(cfg.dataDir, 'Runs', 'Run_core_test.par'),
    datadir: cfg.dataDir,
    progDir: cfg.progDir,
  });
  const lines = text.split('\r\n').filter((l) => l !== '');
  assert.equal(lines.length, SIMFILE_LINE_COUNT);
  assert.ok(lines.includes('SET_MACRO $(OUTPUT_FILE_PREFIX)$ $(WORK_DIR)$Results\\Run_core_test\\LastRun'));
  assert.ok(lines.includes('INPUT ' + path.join(cfg.dataDir, 'Runs', 'Run_core_test.par')));
  assert.ok(lines.includes('EXT_MODEL_STEP 0.00100000'));
  assert.ok(lines.includes('PORTS_IMP 1,6'));
  assert.ok(lines.includes('PORTS_EXP 1,28'));
  assert.ok(text.endsWith('END\r\n'));
  assert.throws(() => renderSimfile({ runId: 'bad', parPath: 'x', datadir: 'x', progDir: 'x' }), (e) => e.code === 'CARSIM_ARG_INVALID');
  assert.throws(
    () => renderSimfile({ runId: 'Run_a', parPath: 'x', datadir: 'x', progDir: 'x', portsIn: [2, 3] }),
    (e) => e.code === 'CARSIM_ARG_INVALID',
  );
});

test('buildSimfile 默认写 artifacts/sim/<runId>/simfile.sim，且不触碰 DATADIR 根', async () => {
  const runId = 'Run_core_simtest';
  const out = await buildSimfile(cfg, {
    runId,
    parPath: path.join(cfg.dataDir, 'Runs', 'Run_moose_fwd50_50.par'),
  });
  try {
    assert.equal(out.simfilePath, path.join(cfg.artifactsDir, 'sim', runId, 'simfile.sim'));
    assert.equal(out.wroteRoot, false);
    assert.equal(Object.hasOwn(out, 'rootPath'), false, '未要求写根时不应返回 rootPath');
    const text = await fsp.readFile(out.simfilePath, 'utf8');
    assert.ok(text.includes(`Results\\${runId}\\LastRun`), 'OUTPUT_FILE_PREFIX 应按 runId 隔离');
    assert.match(text, /\r\n/u);
  } finally {
    await fsp.rm(path.dirname(out.simfilePath), { recursive: true, force: true });
  }
});

test('buildSimfile 的 par 不存在时抛 NOT_FOUND', async () => {
  await assert.rejects(
    buildSimfile(cfg, { runId: 'Run_core_missing', parPath: path.join(cfg.dataDir, 'Runs', 'Run_core_missing.par') }),
    (e) => e.code === 'CARSIM_NOT_FOUND',
  );
});

test('generateSimfileForCosim 输出 6 进 28 出与固定步长（同步、不落盘）', () => {
  const out = generateSimfileForCosim(cfg, {
    runId: 'Run_core_cosim',
    parPath: path.join(cfg.dataDir, 'Runs', 'Run_moose_fwd50_50.par'),
    extModelStep: 0.001,
  });
  assert.match(out.text, /^PORTS_IMP 1,6$/mu);
  assert.match(out.text, /^PORTS_EXP 1,28$/mu);
  assert.match(out.text, /^EXT_MODEL_STEP 0\.00100000$/mu);
  assert.match(out.simfilePath, /Run_core_cosim/u);
});
