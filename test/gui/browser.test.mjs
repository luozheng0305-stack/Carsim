import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  MAX_WAIT_FOR_WINDOW_MS,
  buildBrowserArgs,
  clampWaitForWindowMs,
  filterBrowsersByDatadir,
  focusBrowser,
  isBrowserRunning,
  launchBrowser,
  resolveDatadirFilter,
  stopBrowser,
} from '../../src/gui/browser.mjs';
import {
  extractDatadirFromCmd,
  normalizeDatadir,
  resolveBrowserExe,
  resolveDatadir,
  samePath,
} from '../../src/gui/procs.mjs';
import { makeGuiFixture } from './fixture.mjs';

test('buildBrowserArgs: 默认 -nolicensepopup 在前，-p DATADIR 最后', () => {
  const datadir = 'C:\\Users\\luozh\\Desktop\\carsim_data\\';
  assert.deepEqual(buildBrowserArgs({ datadir }), ['-nolicensepopup', '-p', path.resolve(datadir)]);
});

test('buildBrowserArgs: minimized + noLicensePopup:false', () => {
  const args = buildBrowserArgs({
    datadir: 'C:\\data', minimized: true, noLicensePopup: false,
  });
  assert.deepEqual(args, ['-min', '-p', path.resolve('C:\\data')]);
});

test('buildBrowserArgs: -p 必须是最后一个参数（2022.1 会吞掉后面的 argv）', () => {
  const args = buildBrowserArgs({ datadir: 'C:\\data', minimized: true, noLicensePopup: true });
  const i = args.indexOf('-p');
  assert.equal(i, args.length - 2, `-p 后只能跟路径: ${JSON.stringify(args)}`);
});

test('buildBrowserArgs: argv 数组钉死（完整顺序断言，防回归）', () => {
  const datadir = 'C:\\Users\\luozh\\Desktop\\carsim_data';
  // 实测反例：-p "...\\carsim_data" -nolicensepopup
  //   → Error: Path specified on commandline does not exist: ...\carsim_data -nolicensepopup
  assert.deepEqual(
    buildBrowserArgs({ datadir, minimized: true, noLicensePopup: true }),
    ['-min', '-nolicensepopup', '-p', path.resolve(datadir)],
  );
  assert.deepEqual(
    buildBrowserArgs({ datadir, minimized: false, noLicensePopup: true }),
    ['-nolicensepopup', '-p', path.resolve(datadir)],
  );
  // 任何情况下 -p 都必须是倒数第二个元素，最后一个元素是路径
  for (const args of [
    buildBrowserArgs({ datadir }),
    buildBrowserArgs({ datadir, minimized: true }),
    buildBrowserArgs({ datadir, noLicensePopup: false }),
  ]) {
    assert.equal(args.at(-2), '-p');
    assert.equal(args.at(-1), path.resolve(datadir));
  }
});

test('buildBrowserArgs: 缺 datadir → CARSIM_ARG_INVALID', () => {
  assert.throws(() => buildBrowserArgs({}), (e) => e.code === 'CARSIM_ARG_INVALID');
});

test('extractDatadirFromCmd: 引号/无引号/尾部分隔符', () => {
  const a = extractDatadirFromCmd(
    '"C:\\Program Files (x86)\\CarSim2022.1_Prog\\CarSim_64.exe" -p "C:\\Users\\luozh\\Desktop\\carsim_data" -min',
  );
  assert.equal(samePath(a, 'C:\\Users\\luozh\\Desktop\\carsim_data'), true);

  const b = extractDatadirFromCmd('CarSim_64.exe -p C:\\Users\\luozh\\Desktop\\carsim_data\\ -nolicensepopup');
  assert.equal(samePath(b, 'C:\\Users\\luozh\\Desktop\\carsim_data'), true);

  assert.equal(extractDatadirFromCmd('CarSim_64.exe -min'), null);
  assert.equal(extractDatadirFromCmd(''), null);
});

test('normalizeDatadir / samePath：大小写与尾斜杠', () => {
  const n = normalizeDatadir('C:\\Users\\luozh\\Desktop\\carsim_data\\\\');
  assert.equal(n.endsWith('\\'), false);
  assert.equal(samePath('C:\\Users\\X\\Data', 'c:\\users\\x\\data\\'), true);
  assert.equal(samePath('C:\\a', 'C:\\b'), false);
});

test('resolveBrowserExe: 缺失返回 null，存在则返回', () => {
  const fx = makeGuiFixture();
  const fakeProg = path.join(fx.root, 'FakeProg');
  mkdirSync(fakeProg, { recursive: true });
  assert.equal(resolveBrowserExe({ progDir: fakeProg }), null);
  const exe = path.join(fakeProg, 'CarSim_64.exe');
  writeFileSync(exe, 'fake');
  assert.equal(resolveBrowserExe({ progDir: fakeProg }), exe);
});

test('launchBrowser: DATADIR 不存在 → CARSIM_NOT_FOUND', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    launchBrowser({ datadir: path.join(fx.root, 'nope'), waitForWindowMs: 0 }),
    (err) => err.code === 'CARSIM_NOT_FOUND',
  );
});

test('launchBrowser: Browser 缺失 → CARSIM_NOT_READY', async () => {
  const fx = makeGuiFixture();
  const fakeProg = path.join(fx.root, 'EmptyProg');
  mkdirSync(fakeProg, { recursive: true });
  await assert.rejects(
    launchBrowser({ datadir: fx.datadir, progDir: fakeProg }),
    (err) => err.code === 'CARSIM_NOT_READY',
  );
});

test('stopBrowser: 未运行时返回空数组（需 PowerShell）', async () => {
  const fx = makeGuiFixture();
  const res = await stopBrowser({ datadir: fx.datadir });
  assert.equal(res.ok, true);
  assert.deepEqual(res.stopped, []);
});

test('isBrowserRunning: 无进程时返回 null', async () => {
  const res = await isBrowserRunning({ datadir: 'C:\\definitely-not-running-carsim' });
  assert.equal(res, null);
});

test('focusBrowser: Browser 缺失 → CARSIM_NOT_READY（不会静默成功）', async () => {
  const fx = makeGuiFixture();
  const fakeProg = path.join(fx.root, 'EmptyProg2');
  mkdirSync(fakeProg, { recursive: true });
  await assert.rejects(
    focusBrowser({ datadir: fx.datadir, progDir: fakeProg }),
    (err) => err.code === 'CARSIM_NOT_READY',
  );
});

// 真实界面验收（qa/人工）：CARSIM_GUI_E2E=1 node --test test/gui
test('E2E launchBrowser: 真实启动并复用', { skip: process.env.CARSIM_GUI_E2E !== '1' }, async () => {
  const datadir = process.env.CARSIM_DATA_DIR || 'C:\\Users\\luozh\\Desktop\\carsim_data';
  const first = await launchBrowser({ datadir, waitForWindowMs: 60000 });
  assert.equal(first.ok, true);
  assert.ok(first.pid > 0);
  assert.equal(first.windowSeen, true);
  assert.equal(first.waitForWindowMs, 60000);
  assert.deepEqual(first.warnings, []);
  const second = await launchBrowser({ datadir, waitForWindowMs: 5000 });
  assert.equal(second.reused, true);
  assert.equal(second.pid, first.pid);
  assert.equal(second.waitForWindowMs, 5000);
  await stopBrowser({ datadir });
});

test('clampWaitForWindowMs: 上限就是 60000，超限夹紧并给 warning', () => {
  assert.equal(MAX_WAIT_FOR_WINDOW_MS, 60000);

  const over = clampWaitForWindowMs(300000);
  assert.equal(over.requested, 300000);
  assert.equal(over.waitMs, 60000);
  assert.equal(over.clamped, true);
  assert.match(over.warnings[0], /300000.*60000/);

  const exact = clampWaitForWindowMs(60000);
  assert.equal(exact.waitMs, 60000);
  assert.equal(exact.clamped, false);
  assert.deepEqual(exact.warnings, []);

  const normal = clampWaitForWindowMs(8000);
  assert.equal(normal.waitMs, 8000);
  assert.equal(normal.clamped, false);

  const zero = clampWaitForWindowMs(undefined);
  assert.equal(zero.waitMs, 0);
  assert.equal(zero.clamped, false);

  const negative = clampWaitForWindowMs(-5);
  assert.equal(negative.waitMs, 0);
  assert.equal(negative.clamped, true);
  assert.match(negative.warnings[0], /负数/);
});

test('clampWaitForWindowMs: 非数字按 0 处理（不静默当成无穷等待）', () => {
  for (const bad of [null, NaN, 'abc', {}]) {
    const r = clampWaitForWindowMs(bad);
    assert.equal(r.waitMs, 0, `input=${String(bad)}`);
  }
});

/* ------------------------------------------------------------------ *
 * t26 / F1：cfg 的字段名是 dataDir，GUI 路径也必须认它
 * ------------------------------------------------------------------ */

const PROC_DEFAULT = {
  pid: 1101,
  name: 'CarSim_64.exe',
  commandLine: '"C:\\Program Files (x86)\\CarSim2022.1_Prog\\CarSim_64.exe" -nolicensepopup -p "C:\\Users\\luozh\\Desktop\\carsim_data"',
  windowTitle: 'CarSim',
};
const PROC_OTHER = {
  pid: 2202,
  name: 'CarSim_64.exe',
  commandLine: '"C:\\Program Files (x86)\\CarSim2022.1_Prog\\CarSim_64.exe" -p "D:\\t26-other-db"',
  windowTitle: 'CarSim',
};

test('resolveDatadirFilter: 认 cfg.dataDir 与入参 datadir，双缺返回 null（=不过滤）', () => {
  assert.equal(resolveDatadirFilter(), null);
  assert.equal(resolveDatadirFilter({}), null);
  assert.equal(resolveDatadirFilter({ minimized: true }), null);

  assert.equal(resolveDatadirFilter({ dataDir: 'D:\\t26-cfg-db\\' }), normalizeDatadir('D:\\t26-cfg-db'));
  assert.equal(resolveDatadirFilter({ datadir: 'D:\\t26-opt-db' }), normalizeDatadir('D:\\t26-opt-db'));
  // 工具入参优先于 cfg
  assert.equal(
    resolveDatadirFilter({ datadir: 'D:\\t26-opt-db', dataDir: 'D:\\t26-cfg-db' }),
    normalizeDatadir('D:\\t26-opt-db'),
  );
});

test('filterBrowsersByDatadir: 两条不同 -p 的进程各自命中，未知库不误命中', () => {
  const procs = [PROC_DEFAULT, PROC_OTHER];

  assert.equal(filterBrowsersByDatadir(procs, null).pid, 1101, 'wanted=null 取第一个');
  assert.equal(filterBrowsersByDatadir(procs, normalizeDatadir('D:\\t26-other-db')).pid, 2202);
  assert.equal(filterBrowsersByDatadir(procs, normalizeDatadir('C:\\Users\\luozh\\Desktop\\carsim_data')).pid, 1101);
  assert.equal(filterBrowsersByDatadir(procs, normalizeDatadir('D:\\t26-missing-db')), null);
  assert.equal(filterBrowsersByDatadir([], normalizeDatadir('D:\\t26-other-db')), null);

  const hit = filterBrowsersByDatadir(procs, normalizeDatadir('D:\\t26-other-db'));
  assert.equal(hit.datadir, normalizeDatadir('D:\\t26-other-db'), '返回的 datadir 已规范化');
});

test('isBrowserRunning: cfg.dataDir 生效（不再落回默认库的任意进程）', async () => {
  const procs = [PROC_DEFAULT, PROC_OTHER];

  const seen = await isBrowserRunning({ dataDir: 'D:\\t26-other-db', listBrowsers: async () => procs });
  assert.equal(seen.pid, 2202);

  const miss = await isBrowserRunning({ dataDir: 'D:\\t26-missing-db', listBrowsers: async () => procs });
  assert.equal(miss, null, '按库过滤：库不匹配就是没在跑');

  // 不传库 → 不过滤（兼容旧行为），但不能因为过滤缺失而选错
  const any = await isBrowserRunning({ listBrowsers: async () => procs });
  assert.equal(any.pid, 1101);

  const empty = await isBrowserRunning({ dataDir: 'D:\\t26-other-db', listBrowsers: async () => [] });
  assert.equal(empty, null);
});

test('launchBrowser: cfg.dataDir 覆盖进 -p 校验（假库 → NOT_FOUND 且回显该路径）', async () => {
  const ghost = path.join('C:\\no-such-datadir-t26', 'db');
  await assert.rejects(
    launchBrowser({ dataDir: ghost, waitForWindowMs: 0 }),
    (err) => {
      assert.equal(err.code, 'CARSIM_NOT_FOUND');
      assert.equal(normalizeDatadir(err.detail.datadir), normalizeDatadir(ghost));
      return true;
    },
  );
});

test('buildBrowserArgs: 规范化后的 datadir 作为最后一个参数（-p 放在尾部）', () => {
  const args = buildBrowserArgs({ datadir: 'D:\\t26-cfg-db\\' });
  assert.deepEqual(args.slice(-2), ['-p', normalizeDatadir('D:\\t26-cfg-db')]);
  assert.equal(resolveDatadir({ dataDir: 'D:\\t26-cfg-db' }), normalizeDatadir('D:\\t26-cfg-db'));
});
