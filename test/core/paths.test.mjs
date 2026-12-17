import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveConfig } from '../../src/config.mjs';
import {
  RUN_ID_RE,
  assertInside,
  assertRunId,
  atomicWriteFile,
  exists,
  isPidAlive,
  isSubPath,
  makeRunId,
  normalizeDatadir,
  readUtf8,
  resultsCsvPath,
  resultsDir,
  runParPath,
  tailFile,
  tailLines,
} from '../../src/core/paths.mjs';

const cfg = resolveConfig({});
const ARG_INVALID = (e) => e.code === 'CARSIM_ARG_INVALID';

test('runId 正则与 makeRunId', () => {
  assert.ok(RUN_ID_RE.test('Run_moose_fwd50_50'));
  assert.ok(RUN_ID_RE.test('Run_a'));
  assert.ok(!RUN_ID_RE.test('Run_'));
  assert.ok(!RUN_ID_RE.test('run_lower'));
  assert.ok(!RUN_ID_RE.test('Run_bad/slash'));
  assert.ok(!RUN_ID_RE.test('Run_空格'));
  assert.equal(assertRunId('Run_ok'), 'Run_ok');
  // 正则允许点号，但 assertRunId 额外拒绝 . / .. 路径段
  assert.throws(() => assertRunId('Run_..'), ARG_INVALID);
  assert.throws(() => assertRunId('Run_a\\..\\b'), ARG_INVALID);
  assert.equal(makeRunId('Run_base', 'mcp001'), 'Run_base_mcp001');
});

test('路径拼接使用 DATADIR 且使用 Windows 分隔符', () => {
  assert.equal(normalizeDatadir('C:/Users/x/carsim_data/'), 'C:\\Users\\x\\carsim_data');
  assert.equal(resultsDir(cfg, 'Run_a'), path.join(cfg.dataDir, 'Results', 'Run_a'));
  assert.equal(resultsCsvPath(cfg, 'Run_a'), path.join(cfg.dataDir, 'Results', 'Run_a', 'LastRun.csv'));
  assert.equal(runParPath(cfg, 'Run_a'), path.join(cfg.dataDir, 'Runs', 'Run_a.par'));
  assert.throws(() => resultsDir(cfg, '../escape'), ARG_INVALID);
});

test('isSubPath(child,parent) / assertInside 阻止越界写入', () => {
  assert.ok(isSubPath(path.join(cfg.dataDir, 'Runs', 'a.par'), cfg.dataDir));
  assert.ok(!isSubPath(path.join(cfg.dataDir, '..', 'other'), cfg.dataDir));
  assert.ok(isSubPath(cfg.dataDir, cfg.dataDir));
  assert.equal(assertInside(path.join(cfg.dataDir, 'Runs'), cfg.dataDir), path.join(cfg.dataDir, 'Runs'));
  assert.throws(() => assertInside('C:\\Windows\\system32', cfg.dataDir), ARG_INVALID);
  // 穿越与网络路径必须拒
  for (const bad of ['assets\\..\\..\\x', 'C:\\Windows\\system32', '\\\\server\\share\\x', path.join(cfg.dataDir, '..')]) {
    assert.ok(!isSubPath(bad, cfg.dataDir), `应拒绝 ${bad}`);
    assert.throws(() => assertInside(bad, cfg.dataDir), ARG_INVALID, `assertInside 应拒绝 ${bad}`);
  }
});

test('中文路径下 atomicWriteFile / readUtf8 / tailLines / tailFile 正常', async () => {
  const dir = await fsp.mkdtemp(path.join(cfg.artifactsDir, 'test-paths-中文-'));
  try {
    const file = path.join(dir, '子目录', 'test.txt');
    await atomicWriteFile(file, '第一行\n第二行\n第三行\n');
    assert.equal(await readUtf8(file), '第一行\n第二行\n第三行\n');
    assert.ok(await exists(file));
    assert.ok(!(await exists(path.join(dir, 'missing.txt'))));
    assert.deepEqual(tailLines(await readUtf8(file), 2), ['第二行', '第三行']);
    // tailFile 按字节截断，取足够大的窗口才能拿到完整末行
    assert.match(await tailFile(file, 64), /第三行\n$/u);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('isPidAlive 对当前进程为真、对明显无效 pid 为假', () => {
  assert.equal(isPidAlive(process.pid), true);
  assert.equal(isPidAlive(0), false);
  assert.equal(isPidAlive(-1), false);
  assert.equal(isPidAlive(999999), false);
});

test('os.tmpdir 与含中文的项目 artifacts 目录都能 mkdtemp 并清理', async () => {
  const a = await fsp.mkdtemp(path.join(os.tmpdir(), 'carsim-mcp-'));
  const b = await fsp.mkdtemp(path.join(cfg.artifactsDir, '含中文-'));
  try {
    assert.ok(a.length > 0 && b.length > 0);
    assert.match(b, /含中文/u);
  } finally {
    await fsp.rm(a, { recursive: true, force: true });
    await fsp.rm(b, { recursive: true, force: true });
  }
});
