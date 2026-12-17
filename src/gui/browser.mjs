/**
 * src/gui/browser.mjs — VS Browser（CarSim GUI）的进程级控制
 *
 * 实测命令行（Help\Manuals\VehicleSim_Browser.pdf "Command Line Operation" 写的是
 *   CarSim_64.exe [-p <database_directory>] [-min] [-nolicensepopup]
 * 但 2022.1 实测的解析器会把 `-p` 之后的**所有** argv 拼成一个路径串，所以必须把
 * 可选开关放在前面、`-p <DATADIR>` 放在最后：
 *   CarSim_64.exe -min -nolicensepopup -p "C:\Users\luozh\Desktop\carsim_data"
 * 反例（会弹 Error 且不加载数据库）：
 *   CarSim_64.exe -p "C:\Users\luozh\Desktop\carsim_data" -nolicensepopup
 *   → Error: Path specified on commandline does not exist:
 *     C:\Users\luozh\Desktop\carsim_data -nolicensepopup
 * 见 artifacts/gui-verify/REPORT.md「命令行参数实测」。
 *
 * 语义：
 *  - 幂等：同 DATADIR 已有 CarSim_64.exe/CarSim.exe 在跑 → reused:true，不重复起进程；
 *  - 默认立即返回（detached + unref）；waitForWindowMs > 0 时等待主窗口出现，超时不报错；
 *  - 不占 DATADIR 运行槽（见 docs/DESIGN.md §9.1）；
 *  - GUI 在跑时同时充当外部 CLI solver 的许可宿主（§10.1）。
 *
 * 导出：buildBrowserArgs / isBrowserRunning / launchBrowser /
 *       ensureBrowserForLicense / focusBrowser / stopBrowser
 */

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';

import {
  BROWSER_EXE_NAME,
  GUI_CODES,
  GuiError,
  extractDatadirFromCmd,
  focusWindow,
  killTree,
  listProcesses,
  mergeCfgOpts,
  normalizeDatadir,
  resolveBrowserExe,
  resolveDatadir,
  resolveProgDir,
  samePath,
  sleep,
  waitForWindow,
} from './procs.mjs';

export const BROWSER_PROCESS_NAMES = [BROWSER_EXE_NAME, 'CarSim.exe'];

/**
 * `waitForWindowMs` 的硬上限（60 s）。
 *
 * 为什么是 60 s：VS Browser 冷启动 + 许可校验实测 4–8 s，60 s 已给足 7 倍余量；
 * 再长的等待只会让 MCP 调用方（工具默认超时 90 s）卡在窗口探测上，拿不到有用信息。
 * 超限**夹紧并回 warning**，不静默截断——调用方必须能看出「我传 300000 实际只等了 60 s」。
 */
export const MAX_WAIT_FOR_WINDOW_MS = 60000;

/**
 * 纯函数：把调用方要的等待时长夹到 [0, MAX_WAIT_FOR_WINDOW_MS]。
 * @returns {{requested:number, waitMs:number, clamped:boolean, warnings:string[]}}
 */
export function clampWaitForWindowMs(input) {
  const raw = Number(input);
  const requested = Number.isFinite(raw) ? Math.round(raw) : 0;
  if (requested < 0) {
    return { requested, waitMs: 0, clamped: true, warnings: [`waitForWindowMs=${requested} 非法（负数），按 0 处理（不等待窗口）`] };
  }
  if (requested > MAX_WAIT_FOR_WINDOW_MS) {
    return {
      requested,
      waitMs: MAX_WAIT_FOR_WINDOW_MS,
      clamped: true,
      warnings: [`waitForWindowMs=${requested} 超过上限，已夹到 ${MAX_WAIT_FOR_WINDOW_MS} ms`],
    };
  }
  return { requested, waitMs: requested, clamped: false, warnings: [] };
}

/** 纯函数：构造 VS Browser 命令行参数（便于单测）。 */
export function buildBrowserArgs(opts = {}) {
  const datadir = normalizeDatadir(opts.datadir);
  if (!datadir) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'buildBrowserArgs 需要 datadir', {}, '传 datadir 或设置 CARSIM_DATA_DIR');
  }
  const args = [];
  if (opts.minimized) args.push('-min');
  if (opts.noLicensePopup !== false) args.push('-nolicensepopup');
  // 注意顺序：-p 必须最后，且路径后面不能再跟开关（实测见文件头注释）
  args.push('-p', datadir);
  return args;
}

async function listBrowsers() {
  return listProcesses({ names: BROWSER_PROCESS_NAMES });
}

/**
 * 调用方是否显式指定了库：`datadir`（工具入参）或 `dataDir`（cfg 字段名）。
 * 两者都没有 → 返回 null，表示“不按库过滤”（任意在跑的 VS Browser 即可）。
 *
 * ⚠ 只认 `datadir` 会让 `isBrowserRunning(ctx.cfg)` 失去按库过滤能力（t25 F1）。
 */
export function resolveDatadirFilter(cfgOrOpts = {}) {
  const opts = mergeCfgOpts(cfgOrOpts);
  if (!opts.datadir && !opts.dataDir) return null;
  return resolveDatadir(opts);
}

/**
 * 纯函数：按 `-p <DATADIR>` 过滤浏览器进程表。
 * @param {Array<{pid:number,commandLine?:string}>} procs
 * @param {string|null} wanted  已规范化的 DATADIR；null = 不过滤
 * @returns {object|null} 命中的进程（附 datadir 字段）
 */
export function filterBrowsersByDatadir(procs, wanted) {
  const decorated = (procs || []).map((p) => ({ ...p, datadir: extractDatadirFromCmd(p.commandLine) }));
  if (!wanted) return decorated[0] || null;
  return decorated.find((p) => p.datadir && samePath(p.datadir, wanted)) || null;
}

/**
 * 查找正在运行的 VS Browser。
 * @param {object} [cfgOrOpts]  cfg（dataDir）/ 工具入参（datadir）；给了任一字段就按库过滤
 * @returns {Promise<null|{pid:number,name:string,commandLine:string,datadir:string|null,windowTitle:string,startedAt:number|null}>}
 */
export async function isBrowserRunning(cfgOrOpts = {}) {
  const opts = mergeCfgOpts(cfgOrOpts);
  const wanted = resolveDatadirFilter(opts);
  // 单测注入：opts.listBrowsers 可替换进程表来源，避免真的跑 PowerShell
  const lister = typeof opts.listBrowsers === 'function' ? opts.listBrowsers : listBrowsers;
  const procs = await lister();
  return filterBrowsersByDatadir(procs, wanted);
}

function validateDatadir(datadir) {
  let st;
  try {
    st = statSync(datadir);
  } catch {
    throw new GuiError(GUI_CODES.NOT_FOUND, `DATADIR 不存在: ${datadir}`, { datadir }, '检查 -p 路径或设置 CARSIM_DATA_DIR');
  }
  if (!st.isDirectory()) {
    throw new GuiError(GUI_CODES.ARG_INVALID, `DATADIR 不是目录: ${datadir}`, { datadir });
  }
}

function spawnDetached(exe, args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(exe, args, {
        cwd: cwd || path.dirname(exe),
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
    } catch (err) {
      reject(new GuiError(GUI_CODES.GUI_FAILED, `无法启动 ${path.basename(exe)}: ${err && err.message}`, {
        exe, args: args || [], error: err && err.message,
      }, '检查可执行文件权限/杀软拦截'));
      return;
    }
    let settled = false;
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      try { child.unref(); } catch { /* ignore */ }
      resolve(child);
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new GuiError(GUI_CODES.GUI_FAILED, `启动 ${path.basename(exe)} 失败: ${err && err.message}`, {
        exe, args, code: err && err.code,
      }, '检查可执行文件是否存在、是否有执行权限'));
    });
  });
}

/**
 * 打开（或复用）VS Browser。
 *
 * 兼容两种调用：
 *   launchBrowser({ datadir, minimized, noLicensePopup, waitForWindowMs, focus })
 *   launchBrowser(cfg, { minimized, ... })
 *
 * @returns {Promise<{ok:true,pid:number|null,reused:boolean,args:string[],datadir:string,
 *   windowSeen:boolean,startedAt:number,exe:string|null,windowTitle:string|null}>}
 */
export async function launchBrowser(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const datadir = resolveDatadir(opts);
  validateDatadir(datadir);

  const exe = resolveBrowserExe(opts);
  if (!exe) {
    throw new GuiError(
      GUI_CODES.NOT_READY,
      `找不到 VS Browser 可执行文件（${BROWSER_EXE_NAME}）`,
      { progDir: resolveProgDir(opts), candidates: BROWSER_PROCESS_NAMES },
      '检查 CarSim 2022.1 安装目录或设置 CARSIM_PROG_DIR',
    );
  }

  const existing = await isBrowserRunning({ ...opts, datadir });
  if (existing) {
    if (opts.focus) {
      try {
        await focusWindow({ pid: existing.pid, timeoutMs: opts.focusTimeoutMs || 8000 });
      } catch {
        /* 复用成功即可；聚焦失败不阻断 launchBrowser */
      }
    }
    return {
      ok: true,
      pid: existing.pid,
      reused: true,
      args: buildBrowserArgs({ ...opts, datadir }),
      datadir,
      windowSeen: Boolean(existing.windowTitle),
      startedAt: existing.startedAt || Date.now(),
      exe,
      windowTitle: existing.windowTitle || null,
      waitForWindowMs: clampWaitForWindowMs(opts.waitForWindowMs).waitMs,
      warnings: clampWaitForWindowMs(opts.waitForWindowMs).warnings,
    };
  }

  const args = buildBrowserArgs({ ...opts, datadir });
  const child = await spawnDetached(exe, args, { cwd: path.dirname(exe) });
  const startedAt = Date.now();
  let windowSeen = false;
  let windowTitle = null;

  const wait = clampWaitForWindowMs(opts.waitForWindowMs);
  const waitMs = wait.waitMs;
  if (waitMs > 0) {
    const win = await waitForWindow({
      names: BROWSER_PROCESS_NAMES,
      titles: ['CarSim'],
      timeoutMs: waitMs,
      pollMs: opts.pollMs || 500,
      signal: opts.signal,
    });
    windowSeen = Boolean(win);
    windowTitle = win ? win.windowTitle : null;
  }

  if (opts.focus && child.pid) {
    try {
      const f = await focusWindow({ pid: child.pid, timeoutMs: opts.focusTimeoutMs || 8000 });
      windowTitle = f.title || windowTitle;
      windowSeen = windowSeen || Boolean(f.title);
    } catch {
      /* 不阻断 */
    }
  }

  return {
    ok: true,
    pid: child.pid || null,
    reused: false,
    args,
    datadir,
    windowSeen,
    startedAt,
    exe,
    windowTitle,
    waitForWindowMs: waitMs,
    warnings: wait.warnings,
  };
}

/** car sim `mode:"browser-license"` 底层：确保最小化 Browser 在跑并等窗口/许可就绪。 */
export async function ensureBrowserForLicense(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const waitMs = Number.isFinite(opts.waitMs) ? opts.waitMs : 8000;
  const t0 = Date.now();
  const res = await launchBrowser({
    ...opts,
    minimized: opts.reusedVisible ? false : true,
    noLicensePopup: true,
    waitForWindowMs: waitMs,
  });
  return {
    pid: res.pid,
    reused: res.reused,
    waitedMs: Date.now() - t0,
    windowSeen: res.windowSeen,
    datadir: res.datadir,
  };
}

/** 前置已有 Browser（没有则按需拉起并聚焦）。 */
export async function focusBrowser(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const datadir = resolveDatadir(opts);
  const existing = await isBrowserRunning({ ...opts, datadir });
  if (!existing) {
    return launchBrowser({ ...opts, datadir, focus: true, waitForWindowMs: opts.waitForWindowMs ?? 0 });
  }
  const f = await focusWindow({ pid: existing.pid });
  return {
    ok: true,
    pid: existing.pid,
    reused: true,
    datadir,
    windowSeen: true,
    windowTitle: f.title,
    startedAt: existing.startedAt || Date.now(),
  };
}

/**
 * 关闭指定 DATADIR 的 VS Browser（可选，任务要求）。
 * @returns {Promise<{ok:boolean, datadir:string, stopped:Array<{pid:number,name:string}>}>}
 */
export async function stopBrowser(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const datadir = resolveDatadirFilter(opts);
  const procs = await listBrowsers();
  const targets = procs.filter((p) => {
    if (!datadir) return true;
    // 指定 DATADIR 时只动属于该 DATADIR 的 Browser：命令行没带 DATADIR 的进程
    // 可能用户在别处手开的，不能误杀（2026-12-16 测试事故：无 DATADIR 的真实 CarSim.exe 被测试 stopBrowser 杀掉）。
    const d = extractDatadirFromCmd(p.commandLine);
    return Boolean(d) && samePath(d, datadir);
  });
  if (!targets.length) {
    return { ok: true, datadir, stopped: [], note: 'VS Browser 未运行' };
  }
  const stopped = [];
  for (const p of targets) {
    try {
      const r = await killTree(p.pid);
      stopped.push({ pid: p.pid, name: p.name, killed: r.ok !== false });
    } catch (err) {
      stopped.push({ pid: p.pid, name: p.name, killed: false, error: err && err.message });
    }
  }
  // 给 Windows 一点时间回收句柄
  const waitMs = Number(opts.waitMs) || 2000;
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const live = (await listBrowsers()).filter((p) => targets.some((t) => t.pid === p.pid));
    if (!live.length) break;
    await sleep(250);
  }
  const remaining = (await listBrowsers()).filter((p) => targets.some((t) => t.pid === p.pid));
  return {
    ok: remaining.length === 0,
    datadir,
    stopped,
    remaining: remaining.map((p) => ({ pid: p.pid, name: p.name })),
  };
}
