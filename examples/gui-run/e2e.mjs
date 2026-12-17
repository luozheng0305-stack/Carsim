#!/usr/bin/env node
/**
 * GUI 链路端到端验收（真实 MCP 客户端 → 真实 CarSim 界面 + CLI 求解器）。
 *
 * 它回答的不是「函数能不能调」，而是「Agent 拿着 MCP 工具，能不能把有界面这条链路走完」：
 *   1. carsim_open_gui        —— 复用已在跑的 VS Browser（幂等，不弹第二个窗口）
 *   2. carsim_set_params      —— 派生一个改了 procedure tstep 的 run 副本
 *   3. carsim_run             —— mode:"browser-license"，借界面进程的许可跑 CLI 求解器
 *   4. carsim_watch_results   —— 与 run **并发**发起，等新结果目录稳定（模拟「人点 Run、Agent 回收」）
 *   5. carsim_read_results    —— 行数对比，证明 tstep 改动真的生效
 *   6. carsim_animate         —— 起可视化器；测「是否阻塞调用方」与「是否真的渲染」
 *   7. carsim_gui_status      —— 报 Browser / Visualizer 的 pid 与存活
 *
 * 用法：
 *   node examples/gui-run/e2e.mjs                 # 默认参数，真机跑一遍（约 60~120 s）
 *   node examples/gui-run/e2e.mjs --base Run_xxx  # 换基础 run（必须是界面跑出来的，带 LastRun.vsb）
 *   node examples/gui-run/e2e.mjs --no-animate    # 只验运行链路，不起可视化器
 *   node examples/gui-run/e2e.mjs --report out.json
 *
 * 退出码：0 = 全部检查通过；1 = 有检查失败（报告里写明哪一条）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SERVER = path.join(ROOT, 'bin', 'carsim-mcp.mjs');
const DATADIR = process.env.CARSIM_DATA_DIR || 'C:\\Users\\luozh\\Desktop\\carsim_data';
const ARTIFACTS = path.join(ROOT, 'artifacts');
const OUTDIR = path.join(ARTIFACTS, 'gui-verify');

/** 界面跑出来的样例 run（Quick Start: Export to CSV，88 通道 / 254 行 / 6.3 s / 带 .vsb 与 road .ani）。 */
const DEFAULT_BASE = 'Run_mcp_e2e_t1';
/** 动画样例：必须由界面跑出来（带 LastRun.vsb + road .ani），CLI 产物没有 .vsb。 */
const DEFAULT_ANIM = 'Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const BASE_RUN = arg('--base', process.env.GUI_E2E_BASE || DEFAULT_BASE);
const ANIM_RUN = arg('--anim', process.env.GUI_E2E_ANIM || DEFAULT_ANIM);
const NO_ANIMATE = process.argv.includes('--no-animate');
const REPORT = arg('--report', path.join(OUTDIR, 'gui-run-e2e-report.json'));
const SHOT = arg('--shot', path.join(OUTDIR, '04-gui-run-e2e-animate.png'));
const NEW_RUN = `Run_gui_e2e_${Date.now().toString(36)}`;

const steps = [];
const calls = [];
const checks = [];
const t0 = Date.now();

function log(msg) {
  process.stdout.write(`${msg}\n`);
}

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  log(`${ok ? '  [PASS]' : '  [FAIL]'} ${name}${detail ? ` — ${detail}` : ''}`);
  return Boolean(ok);
}

async function step(name, fn) {
  const started = Date.now();
  log(`\n▶ ${name}`);
  try {
    const value = await fn();
    steps.push({ name, ms: Date.now() - started, ok: true });
    return value;
  } catch (err) {
    steps.push({ name, ms: Date.now() - started, ok: false, error: String(err?.message || err) });
    throw err;
  }
}

// ---------------------------------------------------------------- MCP client
const client = new Client({ name: 'carsim-gui-e2e', version: '0.1.0' }, { capabilities: {} });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [SERVER],
  env: { ...process.env, CARSIM_DATA_DIR: DATADIR, CARSIM_MCP_ARTIFACTS: ARTIFACTS },
  stderr: 'inherit',
});

/** 调工具并解析 JSON 载荷；工具报错时抛结构化错误（带 code/detail）。 */
async function call(name, args = {}, { timeout = 60000 } = {}) {
  const started = Date.now();
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout });
  const text = res?.content?.[0]?.text ?? '';
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { raw: text };
  }
  const ms = Date.now() - started;
  calls.push({ name, ms, isError: res?.isError === true, payload: summarize(payload) });
  if (res?.isError) {
    const err = new Error(`${name} 失败：${payload?.code || '?'} ${payload?.message || text.slice(0, 300)}`);
    err.code = payload?.code;
    err.detail = payload?.detail;
    err.payload = payload;
    err.ms = ms;
    throw err;
  }
  return { payload, ms, started, returnedAt: Date.now() };
}

function summarize(p) {
  if (!p || typeof p !== 'object') return p;
  const keep = [
    'ok', 'runId', 'mode', 'driver', 'durationMs', 'exitCode', 'status', 'reused', 'pid',
    'waitedMs', 'scanned', 'totalRows', 'rows', 'parPath', 'vsFile', 'edits', 'changes',
    'browser', 'visualizer', 'warnings', 'licenseSuspected',
  ];
  const out = {};
  for (const k of keep) if (k in p) out[k] = p[k];
  if (Array.isArray(p.runs)) out.runs = p.runs.map((r) => ({ runId: r.runId, status: r.status, artifacts: r.artifacts }));
  return out;
}

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

/**
 * 截 VS Visualizer 窗口 → PNG。
 * 走 PowerShell + user32/System.Drawing：不依赖 agent-desktop 会话，且 -EncodedCommand
 * 传 UTF-16LE，中文路径不会像 -Command 那样被 ANSI 编码毁掉。
 */
/**
 * 跑一段 PowerShell（-EncodedCommand 传 UTF-16LE，中文路径不会被 ANSI 编码毁掉）。
 * 返回 {code,out}；out 已过滤 CLIXML 进度噪声。
 */
async function runPs(script, { timeoutMs = 60000 } = {}) {
  const b64 = Buffer.from(script, 'utf16le').toString('base64');
  return await new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64], {
      windowsHide: true,
    });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { out += d.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const clean = out.split(/\r?\n/).map((s) => s.trim())
        .filter((s) => s && !s.startsWith('<Objs') && !s.startsWith('#< CLIXML'));
      resolve({ code, out: clean.slice(-3).join(' | ') });
    });
  });
}

/**
 * 抓 VS Visualizer 主窗口。
 *
 * 经验（真机踩过）：**不要在动画结束后 MoveWindow / 最小化还原**——OpenGL 画布会变成
 * 一片白且不再重绘，截出来是空窗口。正确做法是启动时就用 `-res` 定好尺寸
 * （playAnimation 的 windowSize 走的就是这条路），截图只做 ShowWindow(9) + 置前。
 * resize 参数仅在窗口本来就是复用的小窗时才用。
 */
async function captureVisualizer(outFile, { resize = null } = {}) {
  const resizePs = Array.isArray(resize) && resize.length >= 2
    ? `[void][W]::MoveWindow($h, 80, 60, ${Number(resize[0])}, ${Number(resize[1])}, $true); Start-Sleep -Milliseconds 600`
    : '';
  const ps = `
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool repaint);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
$p = Get-Process VsVisualizer -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { Write-Output "NOWINDOW"; exit 2 }
$h = $p.MainWindowHandle
# SetForegroundWindow 在 Windows 10+ 常被前台锁静默拒绝（截出来是背后 CarSim 的画面），
# 用 VisualBasic 的 AppActivate 才能真正把窗口提到最前。
Add-Type -AssemblyName Microsoft.VisualBasic
[void][Microsoft.VisualBasic.Interaction]::AppActivate($p.Id)
[void][W]::ShowWindow($h, 9)
${resizePs}
[void][W]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 1200
$r = New-Object W+RECT
[void][W]::GetWindowRect($h, [ref]$r)
$w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top
if ($w -le 0 -or $ht -le 0) { Write-Output "BADRECT $w $ht"; exit 3 }
$bmp = New-Object System.Drawing.Bitmap $w, $ht
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size $w, $ht))
New-Item -ItemType Directory -Force (Split-Path ${psQuote(outFile)}) | Out-Null
$bmp.Save(${psQuote(outFile)}, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "OK $w x $ht"
`;
  return runPs(ps, { timeoutMs: 45000 });
}

// ---------------------------------------------------------------- main
const report = {
  startedAt: new Date().toISOString(),
  host: { node: process.version, platform: `${os.platform()} ${os.release()}`, datadir: DATADIR },
  baseRun: BASE_RUN,
  newRunId: NEW_RUN,
  steps,
  checks,
  findings: [],
};

let exitCode = 0;
try {
  await step('connect (initialize + tools/list)', async () => {
    await client.connect(transport);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    report.tools = names;
    log(`  工具 ${names.length} 个：${names.join(', ')}`);
    if (names.length < 15) throw new Error(`工具数量异常：${names.length}`);
    return names;
  });

  const baseline = await step('carsim_gui_status（基线）', async () => (await call('carsim_gui_status')).payload);
  log(`  browser.running=${baseline.browser?.running} count=${baseline.browser?.count} visualizer=${baseline.visualizer?.running}`);
  report.baseline = summarize(baseline);

  const opened = await step('carsim_open_gui（幂等复用）', async () =>
    (await call('carsim_open_gui', { datadir: DATADIR, waitForWindowMs: 4000, focus: false }, { timeout: 60000 })).payload);
  log(`  pid=${opened.pid} reused=${opened.reused} windowSeen=${opened.windowSeen}`);

  // ---- 1) 改一个看得见的参数：run par 的 tstep 0.001 → 0.002（输出行数应减半）----
  // 注：procedure 级参数（如 SPEED_TARGET_CONSTANT）当前不能用 —— derive 只把 procedure 副本单独
  // 放进 artifacts，run par 只引用那一个文件，procedure 链断掉（实测 "symbol L_RELAX_X_TABLE was not
  // recognized"），属 core/derive 的问题，已写进 findings。
  const derived = await step('carsim_set_params（tstep 0.001 → 0.002）', async () =>
    (await call('carsim_set_params', {
      runId: BASE_RUN,
      target: 'run',
      newRunId: NEW_RUN,
      set: { tstep: 0.002 },
    })).payload);
  log(`  newRunId=${derived.runId} changes=${JSON.stringify(derived.changes || derived.edits || [])}`);
  report.derived = { runId: derived.runId, changes: derived.changes || derived.edits || [] };
  check('set_params 派生出了新 runId', derived.runId === NEW_RUN, derived.runId);

  // ---- 2) 并发：先挂 watch，再跑 —— 复现「人点 Run、Agent 等结果」的真实时序 ----
  const watchStartedAt = Date.now();
  const watchPromise = call(
    'carsim_watch_results',
    { datadir: DATADIR, sinceMs: watchStartedAt - 2000, timeoutMs: 180000, stableMs: 1500, pollMs: 500 },
    { timeout: 200000 },
  );
  watchPromise.catch(() => {}); // 失败由下面的 await 处理，别让它在后台炸掉进程

  let run = null;
  let runError = null;
  try {
    run = await step('carsim_run（browser-license，借界面许可）', async () =>
      (await call('carsim_run', { runId: NEW_RUN, mode: 'browser-license', licenseWaitMs: 8000, timeoutMs: 180000 }, { timeout: 240000 })).payload);
    log(`  runId=${run.runId} exitCode=${run.exitCode} durationMs=${run.durationMs} driver=${run.driver}`);
    report.run = summarize(run);
  } catch (err) {
    runError = { code: err.code, message: String(err.message || err), detail: err.detail || null };
    report.runError = runError;
    log(`  ✗ run 失败：${err.code} ${err.message}`);
  }

  let watched = null;
  if (run) {
    watched = await step('carsim_watch_results（回收新结果）', async () => {
      const { payload, returnedAt } = await watchPromise;
      const hit0 = (payload.runs || [])[0] || null;
      report.watch = {
        waitedMs: payload.waitedMs,
        scanned: payload.scanned,
        runId: hit0?.runId ?? null,
        status: hit0?.status ?? null,
        clientObservedMs: returnedAt - watchStartedAt,
        returnedAt: new Date(returnedAt).toISOString(),
      };
      log(`  waitedMs=${payload.waitedMs} runId=${hit0?.runId} scanned=${payload.scanned}`);
      return payload;
    });
  } else {
    // run 已经失败：不再干等 watch 的 90s 超时，留个记录就走
    const outcome = await Promise.race([
      watchPromise.then((v) => ({ kind: 'done', v })).catch((e) => ({ kind: 'error', e })),
      new Promise((r) => setTimeout(() => r({ kind: 'skipped' }), 15000)),
    ]);
    report.watch = { skipped: outcome.kind !== 'done', kind: outcome.kind };
    log(`  run 失败，跳过 watch 断言（${outcome.kind}）`);
    if (outcome.kind === 'done') watched = outcome.v.payload;
  }

  const hit = watched?.runs?.[0] || null;
  const runDir = path.join(DATADIR, 'Results', NEW_RUN);
  const dirStat = existsSync(runDir) ? statSync(runDir) : null;

  // ---- 检查 b) waitedMs 与结果目录时间戳是否自洽 ----
  if (watched) {
    check('watch 捡到的就是本次 run', hit?.runId === NEW_RUN, String(hit?.runId));
    check(
      'watch.waitedMs ≈ 客户端实测等待（差值 ≤ 3s）',
      Math.abs((report.watch.clientObservedMs || 0) - (watched.waitedMs || 0)) <= 3000,
      `waitedMs=${watched.waitedMs} clientObserved=${report.watch.clientObservedMs}`,
    );
    check(
      'watch 确实等到了运行结束（waitedMs ≥ 运行耗时的 50%）',
      (watched.waitedMs || 0) >= (run?.durationMs || 0) * 0.5,
      `waitedMs=${watched.waitedMs} run.durationMs=${run?.durationMs}`,
    );
    check(
      '结果目录 mtime 落在 watch 窗口内',
      Boolean(dirStat) && dirStat.mtimeMs >= watchStartedAt - 5000 && dirStat.mtimeMs <= Date.now() + 5000,
      dirStat ? `mtime=${new Date(dirStat.mtimeMs).toISOString()}` : '目录不存在',
    );
    report.watch.runDirMtime = dirStat ? new Date(dirStat.mtimeMs).toISOString() : null;
  }

  // ---- 检查 a) 借许可跑 CLI 时没有弹第二个 Browser ----
  const after = await step('carsim_gui_status（run 之后）', async () => (await call('carsim_gui_status')).payload);
  const baselinePids = (baseline.processes || []).filter((p) => /CarSim_64/.test(p.name)).map((p) => p.pid).sort();
  const afterPids = (after.processes || []).filter((p) => /CarSim_64/.test(p.name)).map((p) => p.pid).sort();
  report.browserPids = { before: baselinePids, after: afterPids };
  check('没有弹出第二个 VS Browser', afterPids.length === baselinePids.length, `before=${baselinePids} after=${afterPids}`);
  check('复用的还是同一个 Browser pid', String(afterPids) === String(baselinePids), `before=${baselinePids} after=${afterPids}`);
  if (run) {
    check(
      'run 的 warnings 明示许可浏览器被复用',
      (run.warnings || []).some((w) => /许可浏览器已就绪.*reused=true/.test(w)),
      JSON.stringify(run.warnings || []),
    );
  }

  // ---- 3) 参数真的生效：tstep 0.001 → 0.002，输出行数应减半 ----
  const baseRes = await step('carsim_read_results（base：Vx/Ay 统计）', async () =>
    (await call('carsim_read_results', { runId: BASE_RUN, channels: ['Vx', 'Ay'], maxRows: 5 })).payload);
  report.stats = { base: baseRes.stats };
  log(`  base totalRows=${baseRes.totalRows} Vx.max=${baseRes.stats?.Vx?.max ?? '?'}`);

  if (run) {
    const newRes = await step('carsim_read_results（派生 run：Vx/Ay 统计）', async () =>
      (await call('carsim_read_results', { runId: NEW_RUN, channels: ['Vx', 'Ay'], maxRows: 5 })).payload);
    report.rows = { base: baseRes.totalRows, derived: newRes.totalRows };
    log(`  rows: base=${baseRes.totalRows} derived=${newRes.totalRows}`);
    check(
      'tstep 加倍后输出行数减半（derived < base × 0.7）',
      newRes.totalRows > 0 && newRes.totalRows < baseRes.totalRows * 0.7,
      `base=${baseRes.totalRows} derived=${newRes.totalRows}`,
    );
  }

  // ---- 4) 动画：先看 CLI 产物能不能直接放，再放界面产出的 base run ----
  if (!NO_ANIMATE) {
    let cliAnimate = null;
    try {
      cliAnimate = await step('carsim_animate（CLI 产物 → 预期被前置校验拦下）', async () =>
        (await call('carsim_animate', { runId: NEW_RUN, display: 'on' }, { timeout: 90000 })).payload);
    } catch (err) {
      cliAnimate = { error: err.code, detail: err.detail };
      log(`  被拦下：${err.code} — ${err.message}`);
    }
    report.cliAnimate = cliAnimate;
    const blocked = Boolean(cliAnimate?.error);
    check(
      'CLI 产物缺 .vsb 时 animate 给出结构化错误而不是弹窗/挂死',
      blocked && /PRECONDITION/.test(String(cliAnimate.error)),
      `${cliAnimate?.error} ${JSON.stringify(cliAnimate?.detail?.missing || [])}`,
    );    if (blocked) {
      report.findings.push({
        id: 'cli-run-no-vsb',
        severity: 'high',
        problem:
          '无界面求解器只写 LastRun.vs，不写 LastRun.vsb；VS Visualizer 打开该 run 会报 ".vsb file is empty or does not exist"，' +
          '所以 headless / browser-license 跑出来的 run 不能直接 carsim_animate。',
        evidence: `animate(${NEW_RUN}) → ${cliAnimate.error}`,
        mitigation: '界面里跑（GUI 写 .vsb）或用界面跑出来的同款 run 做动画；已在 animator 前置校验里给出 CARSIM_PRECONDITION。',
      });
    }

    // 先把上一轮遗留的 VS Visualizer 关掉：`-res` 只对新进程生效，复用旧窗口会拿到
    // 默认尺寸（实测 320×240），而且 MoveWindow 后 GL 画布不重画会截到白屏。
    await step('清理遗留的 VS Visualizer', async () => {
      const r = await runPs('Get-Process VsVisualizer -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Milliseconds 600; "killed"');
      return r;
    });

    const animStart = Date.now();
    const anim = await step('carsim_animate（界面产出的 run）', async () =>
      (await call('carsim_animate', { runId: ANIM_RUN, display: 'on', windowSize: [1280, 800] }, { timeout: 90000 })).payload);
    const animMs = Date.now() - animStart;
    log(`  pid=${anim.pid} reused=${anim.reused} 调用耗时=${animMs} ms`);
    report.animate = { ...summarize(anim), callMs: animMs };

    // ---- 检查 c) 起窗口不阻塞调用方 ----
    check('animate 立即返回（< 20s，工具超时 90s）', animMs < 20000, `${animMs} ms`);
    check('animate 返回了可视化器 pid', Number.isInteger(anim.pid) && anim.pid > 0, String(anim.pid));

    // 给它几秒渲染再截图（动画只有 6.3 s，别等到播完：结束后画布可能已清空）
    await new Promise((r) => setTimeout(r, 2500));
    const shot = await step('截图 VS Visualizer 窗口', async () => captureVisualizer(SHOT));
    log(`  ${shot.out} (exit ${shot.code})`);
    report.screenshot = { file: SHOT, exitCode: shot.code, out: shot.out };
    check('截图落盘', shot.code === 0 && existsSync(SHOT) && statSync(SHOT).size > 5000, `${shot.out} → ${SHOT}`);

    // ---- 检查 d) gui_status 能报可视化器 pid 与存活 ----
    const status2 = await step('carsim_gui_status（animate 之后）', async () => (await call('carsim_gui_status')).payload);
    const vis = (status2.processes || []).filter((p) => /VsVisualizer/.test(p.name));
    report.visualizer = { running: status2.visualizer?.running, pids: vis.map((p) => p.pid) };
    let alive = false;
    try {
      process.kill(anim.pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    check('gui_status 报出可视化器在跑', Boolean(status2.visualizer?.running), JSON.stringify(report.visualizer));
    check('gui_status 的 pid 与 animate 返回一致且进程存活', alive && vis.some((p) => p.pid === anim.pid), `pid=${anim.pid}`);
  }
} catch (err) {
  exitCode = 1;
  report.error = { message: String(err?.message || err), code: err?.code || null, detail: err?.detail || null };
  log(`\n✗ 中断：${report.error.message}`);
} finally {
  try {
    await client.close();
  } catch {
    /* 忽略 */
  }
  report.finishedAt = new Date().toISOString();
  report.elapsedMs = Date.now() - t0;
  report.calls = calls;
  report.ok = exitCode === 0 && checks.every((c) => c.ok);
  if (!report.ok) exitCode = 1;
  mkdirSync(path.dirname(REPORT), { recursive: true });
  writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  const passed = checks.filter((c) => c.ok).length;
  log(`\n===== 汇总：${passed}/${checks.length} 检查通过，总耗时 ${(report.elapsedMs / 1000).toFixed(1)} s =====`);
  log(`报告：${REPORT}`);
  for (const c of checks) if (!c.ok) log(`  FAILED: ${c.name} — ${c.detail || ''}`);
  log(`步骤耗时：${steps.map((s) => `${s.name.split('（')[0]}=${s.ms}ms`).join(' ')}`);
  process.exitCode = exitCode;
}
