import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_DATADIR,
  extractParFromCmd,
  getGuiStatus,
  listProcesses,
  normalizeDatadir,
  resizeWindow,
  resolveDatadir,
  resolveSolverExe,
  resolveVisualizerExe,
  samePath,
} from '../../src/gui/procs.mjs';
import { makeGuiFixture } from './fixture.mjs';

test('resolveVisualizerExe: 优先 64 位子目录', () => {
  const fx = makeGuiFixture();
  const prog = path.join(fx.root, 'FakeProg');
  const dir64 = path.join(prog, 'Programs', 'VsVisualizer', 'VsVisualizer64');
  mkdirSync(dir64, { recursive: true });
  const exe64 = path.join(dir64, 'VsVisualizer.exe');
  writeFileSync(exe64, 'fake');
  const exe32 = path.join(prog, 'Programs', 'VsVisualizer', 'VsVisualizer.exe');
  writeFileSync(exe32, 'fake');
  assert.equal(resolveVisualizerExe({ progDir: prog }), exe64);
});

test('resolveVisualizerExe: 缺省返回 null', () => {
  const fx = makeGuiFixture();
  assert.equal(resolveVisualizerExe({ progDir: path.join(fx.root, 'none') }), null);
});

test('resolveSolverExe: Programs\\VS_SolverWrapper_CLI_64.exe', () => {
  const fx = makeGuiFixture();
  const prog = path.join(fx.root, 'FakeProg3');
  mkdirSync(path.join(prog, 'Programs'), { recursive: true });
  const exe = path.join(prog, 'Programs', 'VS_SolverWrapper_CLI_64.exe');
  writeFileSync(exe, 'fake');
  assert.equal(resolveSolverExe({ progDir: prog }), exe);
});

test('extractParFromCmd: 取最后一个 .par 参数', () => {
  const cmd =
    '"C:\\Program Files (x86)\\CarSim2022.1_Prog\\Programs\\VsVisualizer\\VsVisualizer64\\VsVisualizer.exe" -res 1280 720 "C:\\Users\\luozh\\Desktop\\carsim_data\\artifacts\\anim\\Run_x\\animator.par"';
  const par = extractParFromCmd(cmd);
  assert.ok(par && par.endsWith('animator.par'));
});

test('normalizeDatadir: 空值/中文路径', () => {
  assert.equal(normalizeDatadir(''), '');
  const p = normalizeDatadir('C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\carsim_data\\');
  assert.equal(p.endsWith('\\'), false);
  assert.ok(p.includes('车辆仿真'));
});

test('listProcesses: 不存在的进程名返回空数组', async () => {
  const procs = await listProcesses({ names: ['__carsim_mcp_no_such_process__.exe'] });
  assert.ok(Array.isArray(procs));
  assert.equal(procs.length, 0);
});

test('getGuiStatus: 返回结构化状态（无进程也 ok）', async () => {
  const st = await getGuiStatus({});
  assert.equal(st.ok, true);
  assert.ok(Array.isArray(st.processes));
  assert.ok(Array.isArray(st.windows));
  assert.equal(typeof st.browser.running, 'boolean');
  assert.equal(typeof st.browser.count, 'number');
  assert.ok(Array.isArray(st.browser.datadirs));
  assert.equal(typeof st.visualizer.running, 'boolean');
  assert.equal(typeof st.licenseManager.running, 'boolean');
  assert.equal(typeof st.ps.available, 'boolean');
});

test('samePath: Windows 语义', () => {
  assert.equal(samePath('C:\\A\\b', 'c:\\a\\B\\'), true);
  assert.equal(samePath('C:\\A', 'C:\\A\\sub'), false);
});

test('resizeWindow: 缺 pid / 缺宽高 → ARG_INVALID（不起 PowerShell）', async () => {
  await assert.rejects(() => resizeWindow({ width: 800, height: 600 }), (err) => {
    assert.equal(err.code, 'CARSIM_ARG_INVALID');
    assert.match(err.message, /pid/);
    return true;
  });
  await assert.rejects(() => resizeWindow({ pid: 4, width: 0, height: 0 }), (err) => {
    assert.equal(err.code, 'CARSIM_ARG_INVALID');
    assert.match(err.message, /width\/height/);
    return true;
  });
});

test('resizeWindow: 进程不存在 → GUI_FAILED 且带 reason（结构化，不抛裸栈）', async () => {
  await assert.rejects(
    () => resizeWindow({ pid: 999999, width: 800, height: 600, timeoutMs: 20000 }),
    (err) => {
      assert.equal(err.code, 'CARSIM_GUI_FAILED');
      assert.equal(err.detail.reason, 'process-not-found');
      return true;
    },
  );
});

test('DEFAULT_DATADIR: 唯一默认库（规范形式、无尾分隔符）', () => {
  assert.equal(DEFAULT_DATADIR, normalizeDatadir('C:\\Users\\luozh\\Desktop\\carsim_data'));
  assert.ok(!DEFAULT_DATADIR.endsWith('\\') && !DEFAULT_DATADIR.endsWith('/'));
});

test('resolveDatadir: datadir > dataDir > env > DEFAULT_DATADIR（cfg.dataDir 生效，t25 F1）', () => {
  const saved = { a: process.env.CARSIM_DATA_DIR, b: process.env.CARSIM_DATADIR };
  try {
    delete process.env.CARSIM_DATA_DIR;
    delete process.env.CARSIM_DATADIR;
    assert.equal(resolveDatadir({}), DEFAULT_DATADIR);
    assert.equal(resolveDatadir({ dataDir: 'D:\\t26-cfg' }), normalizeDatadir('D:\\t26-cfg'));
    assert.equal(resolveDatadir({ datadir: 'D:\\t26-opt' }), normalizeDatadir('D:\\t26-opt'));
    // 入参 datadir 优先于 cfg 字段 dataDir
    assert.equal(
      resolveDatadir({ datadir: 'D:\\t26-opt', dataDir: 'D:\\t26-cfg' }),
      normalizeDatadir('D:\\t26-opt'),
    );
    process.env.CARSIM_DATA_DIR = 'D:\\t26-env';
    assert.equal(resolveDatadir({}), normalizeDatadir('D:\\t26-env'));
    assert.equal(resolveDatadir({ dataDir: 'D:\\t26-cfg' }), normalizeDatadir('D:\\t26-cfg'), 'cfg 覆盖 env');
  } finally {
    for (const [k, v] of [['CARSIM_DATA_DIR', saved.a], ['CARSIM_DATADIR', saved.b]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
