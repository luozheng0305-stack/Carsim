/**
 * src/gui/procs.mjs — 进程探测 / 窗口聚焦 / PowerShell 一次性查询
 *
 * 设计要点（docs/DESIGN.md §9.5、§10.5）：
 *  - 全部查询走一次 PowerShell（pwsh 优先，回退 powershell），UTF-8 JSON 输出；
 *  - 所有失败返回带 code 的 GuiError（CARSIM_GUI_FAILED / CARSIM_NOT_FOUND /
 *    CARSIM_NOT_READY / CARSIM_IO / CARSIM_ARG_INVALID），不抛裸栈；
 *  - 不依赖 src/core（gui 模块可独立加载；MCP 层再做错误映射）；
 *  - 中文路径：spawn(exe, [args])，绝不用 shell:true。
 *
 * 导出（供 browser/animator/watch 与 mcp 层复用）：
 *   GuiError, normalizeDatadir, samePath, extractDatadirFromCmd, extractParFromCmd,
 *   resolveProgDir, resolveDatadir, resolveArtifactsDir, resolveBrowserExe,
 *   resolveVisualizerExe, resolveSolverExe, psAvailable, runPowerShell,
 *   listProcesses, queryDesktop, findWindows, waitForWindow, focusWindow, killTree,
 *   getGuiStatus, writeFileAtomic, sleep, mergeCfgOpts
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PROG_DIR = 'C:\\Program Files (x86)\\CarSim2022.1_Prog';
export const DEFAULT_DATADIR = 'C:\\Users\\luozh\\Desktop\\carsim_data';
export const BROWSER_EXE_NAME = 'CarSim_64.exe';
export const BROWSER_EXE_ALT = 'CarSim.exe';
export const VISUALIZER_EXE_NAME = 'VsVisualizer.exe';
export const SOLVER_EXE_NAME = 'VS_SolverWrapper_CLI_64.exe';

export const GUI_CODES = Object.freeze({
  ARG_INVALID: 'CARSIM_ARG_INVALID',
  NOT_FOUND: 'CARSIM_NOT_FOUND',
  NOT_READY: 'CARSIM_NOT_READY',
  PARSE_ERROR: 'CARSIM_PARSE_ERROR',
  TIMEOUT: 'CARSIM_TIMEOUT',
  CANCELLED: 'CARSIM_CANCELLED',
  IO: 'CARSIM_IO',
  GUI_FAILED: 'CARSIM_GUI_FAILED',
  /** GUI 正在运行：此时改 gui.state 无效（退出时被覆盖），必须先关窗 */
  BUSY: 'CARSIM_BUSY',
  /** 运行数据不完备（缺 LastRun.vsb / road .ani 等），起界面之前拦下，避免 CarSim 弹窗延迟十几秒 */
  PRECONDITION: 'CARSIM_PRECONDITION',
  INTERNAL: 'CARSIM_INTERNAL',
});

export class GuiError extends Error {
  /**
   * @param {string} code    CARSIM_* 错误码
   * @param {string} message 人类可读消息（中文）
   * @param {object} [detail] 结构化细节
   * @param {string} [hint]   修复建议
   */
  constructor(code, message, detail = {}, hint = undefined) {
    super(message);
    this.name = 'GuiError';
    this.code = code;
    this.detail = detail;
    if (hint) this.hint = hint;
  }

  toJSON() {
    return {
      ok: false,
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.detail && Object.keys(this.detail).length ? { detail: this.detail } : {}),
    };
  }
}

export function isGuiError(err) {
  return Boolean(err && typeof err === 'object' && typeof err.code === 'string' && err.name === 'GuiError');
}

export function asGuiError(err, code = GUI_CODES.INTERNAL, message = 'GUI 模块内部错误') {
  if (isGuiError(err)) return err;
  return new GuiError(code, `${message}: ${err && err.message ? err.message : String(err)}`, {
    causeName: err && err.name,
    stack: err && err.stack ? String(err.stack).split('\n').slice(0, 6).join('\n') : undefined,
  });
}

/* ------------------------------------------------------------------ */
/* 路径与配置                                                          */
/* ------------------------------------------------------------------ */

export function mergeCfgOpts(cfgOrOpts, maybeOpts) {
  if (maybeOpts === undefined || maybeOpts === null) {
    return { ...(cfgOrOpts || {}) };
  }
  const cfg = cfgOrOpts && typeof cfgOrOpts === 'object' ? cfgOrOpts : {};
  return { ...cfg, ...(maybeOpts || {}) };
}

/** 规范化 DATADIR：绝对路径、去掉尾部分隔符、统一反斜杠。 */
export function normalizeDatadir(input) {
  if (!input || typeof input !== 'string') return '';
  let p = input.trim();
  if (!p) return '';
  if (p.length > 1 && (p.endsWith('\\') || p.endsWith('/'))) {
    p = p.replace(/[\\/]+$/, '');
  }
  return path.resolve(p);
}

/** Windows 路径相等比较（大小写不敏感、忽略尾部分隔符）。 */
export function samePath(a, b) {
  if (!a || !b) return false;
  const norm = (x) => path.resolve(String(x)).replace(/[\\/]+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/** 从 CarSim 命令行提取 `-p <datadir>`。 */
export function extractDatadirFromCmd(commandLine) {
  if (!commandLine || typeof commandLine !== 'string') return null;
  const m = commandLine.match(/(?:^|\s)-p(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"]+))/i);
  if (!m) return null;
  const raw = m[1] || m[2] || m[3];
  return raw ? normalizeDatadir(raw) : null;
}

/** 从命令行提取最后一个 `.par` 参数（可视化器的动画 parsfile）。 */
export function extractParFromCmd(commandLine) {
  if (!commandLine || typeof commandLine !== 'string') return null;
  const quoted = [...commandLine.matchAll(/"([^"]+\.par)"/gi)].map((m) => m[1]);
  if (quoted.length) return quoted[quoted.length - 1];
  const bare = commandLine.match(/(?:^|\s)(\S+\.par)(?=\s|$)/gi);
  if (bare && bare.length) {
    const last = bare[bare.length - 1].trim();
    return last.replace(/^["']|["']$/g, '');
  }
  return null;
}

export function projectRootDir() {
  return path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
}

export function resolveProgDir(opts = {}) {
  return normalizeDatadir(
    opts.progDir || process.env.CARSIM_PROG_DIR || process.env.CARSIM_PROG || DEFAULT_PROG_DIR,
  );
}

/**
 * 解析 DATADIR（唯一入口）：
 *   opts.datadir（工具入参）> opts.dataDir（cfg 字段）> CARSIM_DATA_DIR / CARSIM_DATADIR > DEFAULT_DATADIR
 *
 * ⚠ cfg 的字段名是 `dataDir`，工具入参才是 `datadir`。只认 `datadir` 会让
 * `launchBrowser(ctx.cfg)` 静默落回默认库（t25 F1）。
 */
export function resolveDatadir(opts = {}) {
  return normalizeDatadir(
    opts.datadir || opts.dataDir || process.env.CARSIM_DATA_DIR || process.env.CARSIM_DATADIR || DEFAULT_DATADIR,
  );
}

export function resolveArtifactsDir(opts = {}) {
  const raw = opts.artifactsDir || process.env.CARSIM_MCP_ARTIFACTS || path.join(projectRootDir(), 'artifacts');
  return normalizeDatadir(raw);
}

function firstExisting(candidates) {
  for (const c of candidates) {
    try {
      if (c && existsSync(c) && statSync(c).isFile()) return c;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** VS Browser 可执行文件；找不到返回 null（调用方转 CARSIM_NOT_READY）。 */
export function resolveBrowserExe(opts = {}) {
  const progDir = resolveProgDir(opts);
  if (opts.browserExe) return firstExisting([opts.browserExe]);
  return firstExisting([
    path.join(progDir, BROWSER_EXE_NAME),
    path.join(progDir, BROWSER_EXE_ALT),
  ]);
}

/**
 * VS Visualizer 可执行文件。
 * 实测本机：Programs\VsVisualizer\VsVisualizer64\VsVisualizer.exe（64 位），
 * 另有 Programs\VsVisualizer\VsVisualizer.exe（32 位）。任务书里的
 * "VsVisualizer64.exe" 在本机不存在，故按候选表探测。
 */
export function resolveVisualizerExe(opts = {}) {
  if (opts.visualizerExe) return firstExisting([opts.visualizerExe]);
  const progDir = resolveProgDir(opts);
  return firstExisting([
    path.join(progDir, 'Programs', 'VsVisualizer', 'VsVisualizer64', 'VsVisualizer.exe'),
    path.join(progDir, 'Programs', 'VsVisualizer', 'VsVisualizer64.exe'),
    path.join(progDir, 'Programs', 'VsVisualizer', 'VsVisualizer.exe'),
    path.join(progDir, 'VsVisualizer64.exe'),
    path.join(progDir, 'VsVisualizer.exe'),
  ]);
}

export function resolveSolverExe(opts = {}) {
  if (opts.solverExe) return firstExisting([opts.solverExe]);
  const progDir = resolveProgDir(opts);
  return firstExisting([
    path.join(progDir, 'Programs', SOLVER_EXE_NAME),
    path.join(progDir, SOLVER_EXE_NAME),
  ]);
}

export function writeFileAtomic(file, content, encoding = 'utf8') {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, encoding);
  try {
    renameSync(tmp, file);
  } catch (err) {
    // Windows: rename 不能覆盖已存在文件
    try {
      rmSync(file, { force: true });
      renameSync(tmp, file);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw new GuiError(GUI_CODES.IO, `写入文件失败: ${file}`, { file, errno: err && err.errno }, '检查目录权限与文件占用');
    }
  }
  return file;
}

export function readTextSafe(file, maxBytes = 256 * 1024) {
  try {
    const buf = readFileSync(file);
    if (buf.length <= maxBytes) return buf.toString('utf8');
    return buf.subarray(buf.length - maxBytes).toString('utf8');
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* PowerShell                                                          */
/* ------------------------------------------------------------------ */

const PS_PRELUDE = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$ProgressPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
  '$OutputEncoding=[System.Text.Encoding]::UTF8',
].join('; ');

let psCache = null; // { available, exe }

/** 同步探测 pwsh / powershell（结果缓存）。 */
export function psAvailableSync() {
  if (psCache) return psCache;
  for (const exe of ['pwsh', 'powershell']) {
    try {
      const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], {
        windowsHide: true,
        timeout: 8000,
      });
      if (r && r.status === 0) {
        psCache = { available: true, exe };
        return psCache;
      }
    } catch {
      /* try next */
    }
  }
  psCache = { available: false, exe: null };
  return psCache;
}

export async function psAvailable() {
  return psAvailableSync();
}

/** 测试钩子：清空探测缓存。 */
export function _resetPsCache() {
  psCache = null;
}

/**
 * 执行一次性 PowerShell 脚本（附 UTF-8 前导）。
 * @returns {Promise<{exitCode:number|null, stdout:string, stderr:string, exe:string, timedOut:boolean}>}
 */
export function runPowerShell(script, opts = {}) {
  const { timeoutMs = 30000, cwd } = opts;
  const ps = psAvailableSync();
  if (!ps.available) {
    return Promise.resolve({
      exitCode: null,
      stdout: '',
      stderr: 'PowerShell (pwsh/powershell) 不可用',
      exe: null,
      timedOut: false,
      unavailable: true,
    });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(
        ps.exe,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${PS_PRELUDE}; ${script}`],
        { windowsHide: true, cwd: cwd || undefined, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      resolve({ exitCode: null, stdout: '', stderr: String(err && err.message), exe: ps.exe, timedOut: false });
      return;
    }
    const out = [];
    const errOut = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
    }, Math.max(1000, timeoutMs));

    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => errOut.push(b));
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout: Buffer.concat(out).toString('utf8'), stderr: String(err && err.message), exe: ps.exe, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(errOut).toString('utf8'),
        exe: ps.exe,
        timedOut,
      });
    });
  });
}

function parseJsonLoose(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  try { return JSON.parse(s); } catch { /* fall through */ }
  const firstBrace = s.indexOf('{');
  const firstBracket = s.indexOf('[');
  const starts = [firstBrace, firstBracket].filter((i) => i >= 0);
  if (!starts.length) return null;
  const start = Math.min(...starts);
  const end = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

export async function runPowerShellJson(script, opts = {}) {
  const r = await runPowerShell(script, opts);
  if (r.unavailable) {
    throw new GuiError(GUI_CODES.GUI_FAILED, 'PowerShell 不可用，无法查询桌面进程', { stderr: r.stderr }, '安装 PowerShell 7（pwsh）或启用 Windows PowerShell');
  }
  if (r.timedOut) {
    throw new GuiError(GUI_CODES.TIMEOUT, 'PowerShell 查询超时', { timeoutMs: opts.timeoutMs || 30000 });
  }
  if (r.exitCode !== 0) {
    throw new GuiError(GUI_CODES.GUI_FAILED, 'PowerShell 查询失败', {
      exitCode: r.exitCode,
      stderr: r.stderr.slice(-4000),
    });
  }
  const data = parseJsonLoose(r.stdout);
  if (data === null) {
    throw new GuiError(GUI_CODES.GUI_FAILED, 'PowerShell 输出不是合法 JSON', {
      stdoutTail: r.stdout.slice(-2000),
      stderrTail: r.stderr.slice(-2000),
    });
  }
  return data;
}

const PROCESS_NAMES = [
  'CarSim_64.exe',
  'CarSim.exe',
  'VsVisualizer.exe',
  'VS_SolverWrapper_CLI_64.exe',
  'VS_SolverWrapper_CLI_32.exe',
  'cslm.exe',
];

function psArrayLiteral(values) {
  return '@(' + values.map((v) => `'${String(v).replace(/'/g, "''")}'`).join(',') + ')';
}

function escapedFilter(names) {
  return names.map((n) => `Name='${String(n).replace(/'/g, "''")}'`).join(' OR ');
}

/**
 * 一次 PowerShell 查询同时返回进程与主窗口。
 * @returns {Promise<{processes:Array, windows:Array}>}
 */
export async function queryDesktop(opts = {}) {
  const names = Array.isArray(opts.names) && opts.names.length ? opts.names : PROCESS_NAMES;
  const script = `
$wanted = ${psArrayLiteral(names)}
$items = @()
$procs = @(Get-CimInstance Win32_Process -Filter "${escapedFilter(names)}" -ErrorAction SilentlyContinue)
foreach ($p in $procs) {
  $title = ''
  $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if ($gp) { $title = [string]$gp.MainWindowTitle }
  $started = $null
  try { if ($p.CreationDate) { $started = [double]([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() } } catch {}
  $items += [pscustomobject]@{
    pid = [int]$p.ProcessId
    name = [string]$p.Name
    commandLine = [string]$p.CommandLine
    executablePath = [string]$p.ExecutablePath
    windowTitle = $title
    startedAt = $started
  }
}
$wins = @()
$gps = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle })
foreach ($g in $gps) {
  $wins += [pscustomobject]@{
    pid = [int]$g.Id
    title = [string]$g.MainWindowTitle
    hwnd = [long]$g.MainWindowHandle
    name = [string]$g.ProcessName
  }
}
[pscustomobject]@{ processes = $items; windows = $wins } | ConvertTo-Json -Depth 6 -Compress
`;
  const data = await runPowerShellJson(script, { timeoutMs: opts.timeoutMs || 20000 });
  const processes = normalizeArray(data && data.processes).map((p) => ({
    pid: Number(p.pid),
    name: String(p.name || ''),
    commandLine: String(p.commandLine || ''),
    executablePath: String(p.executablePath || ''),
    windowTitle: String(p.windowTitle || ''),
    startedAt: p.startedAt === null || p.startedAt === undefined ? null : Number(p.startedAt),
  }));
  const windows = normalizeArray(data && data.windows).map((w) => ({
    pid: Number(w.pid),
    title: String(w.title || ''),
    hwnd: Number(w.hwnd) || 0,
    name: String(w.name || ''),
  }));
  return { processes, windows };
}

function normalizeArray(v) {
  if (Array.isArray(v)) return v;
  if (v === null || v === undefined || v === '') return [];
  return [v];
}

/** 列出指定进程（默认 CarSim 相关全家桶）。 */
export async function listProcesses(opts = {}) {
  const { processes } = await queryDesktop({ names: opts.names, timeoutMs: opts.timeoutMs });
  return processes;
}

export async function findWindows(opts = {}) {
  const { windows } = await queryDesktop({ names: opts.names, timeoutMs: opts.timeoutMs });
  const titles = Array.isArray(opts.titles) ? opts.titles.filter(Boolean) : [];
  if (!titles.length) return windows;
  return windows.filter((w) => titles.some((t) => w.title.toLowerCase().includes(String(t).toLowerCase())));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/**
 * 等待某个进程出现非空主窗口标题。超时返回 null（不算错误）。
 * @returns {Promise<{pid:number,name:string,windowTitle:string}|null>}
 */
export async function waitForWindow(opts = {}) {
  const names = Array.isArray(opts.names) && opts.names.length ? opts.names : PROCESS_NAMES;
  const titles = Array.isArray(opts.titles) && opts.titles.length ? opts.titles : ['CarSim', 'Visualizer'];
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 15000;
  const pollMs = Number.isFinite(opts.pollMs) ? opts.pollMs : 400;
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let last = null;
  while (Date.now() <= deadline) {
    if (opts.signal && opts.signal.aborted) return null;
    try {
      const procs = await listProcesses({ names, timeoutMs: Math.min(8000, Math.max(3000, timeoutMs)) });
      const hit = procs.find(
        (p) => p.windowTitle && titles.some((t) => p.windowTitle.toLowerCase().includes(String(t).toLowerCase())),
      );
      if (hit) return hit;
      last = procs[0] || last;
    } catch {
      /* 查询偶发失败：继续等 */
    }
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  }
  return null;
}

/**
 * 前置窗口（恢复最小化 + SetForegroundWindow）。
 * 失败返回结构化 GuiError（GUI_FAILED），不抛裸栈。
 */
export async function focusWindow(opts = {}) {
  const pid = Number(opts.pid) || 0;
  const title = opts.title ? String(opts.title) : '';
  if (!pid && !title) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'focusWindow 需要 pid 或 title', {}, '传 pid 或窗口标题子串');
  }
  const script = `
$targetPid = ${pid}
$titleLike = '${title.replace(/'/g, "''")}'
$p = $null
if ($targetPid -gt 0) {
  $p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
} else {
  $p = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ('*' + $titleLike + '*') })[0]
}
if (-not $p) {
  [pscustomobject]@{ ok = $false; reason = 'process-not-found'; pid = $targetPid } | ConvertTo-Json -Compress
  exit 0
}
$h = [int64]$p.MainWindowHandle
if ($h -eq 0) {
  [pscustomobject]@{ ok = $false; reason = 'no-main-window'; pid = [int]$p.Id; title = [string]$p.MainWindowTitle } | ConvertTo-Json -Compress
  exit 0
}
Add-Type -Namespace CarsimMcp -Name Win32Focus -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
'@
if ([CarsimMcp.Win32Focus]::IsIconic([IntPtr]$h)) { [void][CarsimMcp.Win32Focus]::ShowWindow([IntPtr]$h, 9) }
$ok = [CarsimMcp.Win32Focus]::SetForegroundWindow([IntPtr]$h)
[pscustomobject]@{ ok = [bool]$ok; reason = $(if ($ok) { 'ok' } else { 'set-foreground-failed' }); pid = [int]$p.Id; title = [string]$p.MainWindowTitle; hwnd = $h } | ConvertTo-Json -Compress
`;
  let data;
  try {
    data = await runPowerShellJson(script, { timeoutMs: opts.timeoutMs || 15000 });
  } catch (err) {
    const e = asGuiError(err, GUI_CODES.GUI_FAILED, '窗口聚焦失败');
    e.detail = { ...(e.detail || {}), pid, title };
    throw e;
  }
  if (!data || data.ok !== true) {
    throw new GuiError(
      GUI_CODES.GUI_FAILED,
      `窗口聚焦失败: ${(data && data.reason) || 'unknown'}`,
      { pid: data && data.pid, title: data && data.title, reason: data && data.reason },
      '窗口可能被其他进程独占前台，或进程尚未显示主窗口',
    );
  }
  return { ok: true, pid: Number(data.pid), title: String(data.title || ''), hwnd: Number(data.hwnd) || 0, method: 'SetForegroundWindow' };
}

/**
 * 调整窗口大小（MoveWindow + 恢复显示）。
 *
 * 为什么需要：VS Visualizer 的 `-res w h` 只在**新起进程**时生效；当 playAnimation
 * 命中「同 par 已在播」的复用分支时，调用方传的 windowSize 会被静默忽略，
 * 截图/演示就得到一个默认 640×480 的小窗。复用后补一次 MoveWindow 才是所见即所得。
 *
 * 失败返回结构化 GuiError（GUI_FAILED），不抛裸栈。
 */
export async function resizeWindow(opts = {}) {
  const pid = Number(opts.pid) || 0;
  const rawW = Number(opts.width);
  const rawH = Number(opts.height);
  if (!pid) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'resizeWindow 需要 pid', {}, '传目标进程 pid');
  }
  if (!Number.isFinite(rawW) || !Number.isFinite(rawH) || rawW <= 0 || rawH <= 0) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'resizeWindow 需要 width/height（正整数）', { pid, width: opts.width, height: opts.height }, '传正整数宽高');
  }
  // 夹到合理范围：太小看不见动画，太大超出屏幕会让 CopyFromScreen 抓到黑边
  const width = Math.max(200, Math.min(6000, Math.round(rawW)));
  const height = Math.max(150, Math.min(4000, Math.round(rawH)));
  const x = Number.isFinite(Number(opts.x)) ? Math.round(Number(opts.x)) : 80;
  const y = Number.isFinite(Number(opts.y)) ? Math.round(Number(opts.y)) : 60;
  const script = `
$targetPid = ${pid}
$w = ${width}
$h = ${height}
$x = ${x}
$y = ${y}
$p = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
if (-not $p) {
  [pscustomobject]@{ ok = $false; reason = 'process-not-found'; pid = $targetPid } | ConvertTo-Json -Compress
  exit 0
}
$hwnd = [int64]$p.MainWindowHandle
if ($hwnd -eq 0) {
  [pscustomobject]@{ ok = $false; reason = 'no-main-window'; pid = [int]$p.Id } | ConvertTo-Json -Compress
  exit 0
}
Add-Type -Namespace CarsimMcp -Name Win32Size -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
'@
if ([CarsimMcp.Win32Size]::IsIconic([IntPtr]$hwnd)) { [void][CarsimMcp.Win32Size]::ShowWindow([IntPtr]$hwnd, 9) }
$ok = [CarsimMcp.Win32Size]::MoveWindow([IntPtr]$hwnd, $x, $y, $w, $h, $true)
$r = New-Object CarsimMcp.Win32Size+RECT
[void][CarsimMcp.Win32Size]::GetWindowRect([IntPtr]$hwnd, [ref]$r)
[pscustomobject]@{ ok = [bool]$ok; reason = $(if ($ok) { 'ok' } else { 'move-window-failed' }); pid = [int]$p.Id; title = [string]$p.MainWindowTitle; width = [int]($r.Right - $r.Left); height = [int]($r.Bottom - $r.Top) } | ConvertTo-Json -Compress
`;
  let data;
  try {
    data = await runPowerShellJson(script, { timeoutMs: opts.timeoutMs || 15000 });
  } catch (err) {
    const e = asGuiError(err, GUI_CODES.GUI_FAILED, '窗口调整大小失败');
    e.detail = { ...(e.detail || {}), pid, width, height };
    throw e;
  }
  if (!data || data.ok !== true) {
    throw new GuiError(
      GUI_CODES.GUI_FAILED,
      `窗口调整大小失败: ${(data && data.reason) || 'unknown'}`,
      { pid: data && data.pid, reason: data && data.reason },
      '窗口可能已关闭，或进程没有主窗口（例如刚启动仍在初始化）',
    );
  }
  return {
    ok: true,
    pid: Number(data.pid),
    title: String(data.title || ''),
    width: Number(data.width) || width,
    height: Number(data.height) || height,
    method: 'MoveWindow',
  };
}

/** 结束进程树（taskkill /T /F）。进程已不存在视为成功。 */export function killTree(pid, opts = {}) {
  const target = Number(pid);
  if (!Number.isInteger(target) || target <= 0) {
    return Promise.reject(new GuiError(GUI_CODES.ARG_INVALID, `非法 pid: ${pid}`));
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('taskkill', ['/PID', String(target), '/T', '/F'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      try { process.kill(target); } catch { /* ignore */ }
      resolve({ ok: true, pid: target, exitCode: null, forced: true });
      return;
    }
    const out = [];
    const errOut = [];
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, Math.max(2000, opts.timeoutMs || 10000));
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => errOut.push(b));
    child.on('error', () => {
      clearTimeout(timer);
      try { process.kill(target); } catch { /* ignore */ }
      resolve({ ok: true, pid: target, exitCode: null, forced: true });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        pid: target,
        exitCode: code,
        stdout: Buffer.concat(out).toString('utf8').trim(),
        stderr: Buffer.concat(errOut).toString('utf8').trim(),
      });
    });
  });
}

/**
 * carsim_gui_status 的底层：一次 PowerShell 查询聚合。
 */
export async function getGuiStatus(opts = {}) {
  const { processes, windows } = await queryDesktop({ timeoutMs: opts.timeoutMs });
  const browsers = processes.filter((p) => p.name === 'CarSim_64.exe' || p.name === 'CarSim.exe');
  const visualizers = processes.filter((p) => p.name === 'VsVisualizer.exe');
  const license = processes.filter((p) => p.name.toLowerCase() === 'cslm.exe');
  const ps = psAvailableSync();
  const datadirs = browsers.map((p) => extractDatadirFromCmd(p.commandLine)).filter(Boolean);
  return {
    ok: true,
    processes: opts.verbose ? processes : processes.map((p) => ({
      pid: p.pid,
      name: p.name,
      datadir: extractDatadirFromCmd(p.commandLine),
      windowTitle: p.windowTitle,
      startedAt: p.startedAt,
      ...(opts.verbose ? { commandLine: p.commandLine } : {}),
    })),
    windows: windows.map((w) => ({ pid: w.pid, title: w.title, hwnd: w.hwnd })),
    browser: { running: browsers.length > 0, count: browsers.length, datadirs },
    visualizer: {
      running: visualizers.length > 0,
      count: visualizers.length,
      pars: visualizers.map((p) => extractParFromCmd(p.commandLine)).filter(Boolean),
    },
    licenseManager: { running: license.length > 0 },
    ps: { available: ps.available, exe: ps.exe },
  };
}
