/**
 * 无 GUI 求解器封装：VS_SolverWrapper_CLI_64.exe。DESIGN §12.9。
 *
 * 实测（2026-12-13，CarSim 2022.1）：
 * - 求解器只读「<cwd>\simfile.sim」，传入的绝对路径会被忽略或当作提示；
 * - par 里的相对 `PARSFILE Animator\Cameras\...` 以 cwd 为基准解析，与 simfile 所在位置无关；
 * - 所以每次 run 都在 artifacts\runs\<runId>\root 里放一份 simfile.sim 并以其为 cwd，
 *   数据库目录用 junction 挂进去（见 sandbox.mjs），产物走 simfile 的绝对
 *   OUTPUT_FILE_PREFIX → Results\<runId>\LastRun.*，多 run 并行互不覆盖。
 * - 日志 `LastRun_log.txt`（位于 OUTPUT_FILE_PREFIX 目录）含
 *   Time to read input = 0.122422
 *   Run stopped at t = 10. Stop time reached.
 *   Computational time ratio: RTIME = 0.0504028 (real time)/(simulation time)
 *   但若 `<cwd>\Runs` 不可写，日志文件可能不落盘，此时退回 stdout（stdout 里同样有
 *   "Termination at simulation time = ..." 和 RTIME）。
 */
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { CODES, fail } from './errors.mjs';
import { artifactDir, atomicWriteFile, exists, resultsDir, resultsLogPath, tailLines } from './paths.mjs';
import { probeRunArtifacts } from './results.mjs';
import { cleanupSolverRoot, prepareSolverRoot, solverRootPath } from './sandbox.mjs';
/**
 * @typedef {object} SolverStatus
 * @property {number|null} stopTime
 * @property {string|null} stopReason
 * @property {number|null} rtime
 * @property {number|null} readTime
 * @property {string[]} errors
 * @property {boolean} licenseSuspected
 * @property {string[]} raw
 */

const STOP_RE = /(?:^|\s)(?:the\s+)?run stopped at\s+[tT]\s*=\s*([0-9.+\-eE]+)\s*[.,]?\s*(.*)$/iu;
const TERMINATION_RE = /termination at simulation time\s*=\s*([0-9.+\-eE]+)\s*s/iu;
const STOP_TIME_REACHED_RE = /stop time reached/iu;
const RTIME_RE = /RTIME\s*=\s*([0-9.+\-eE]+)/iu;
const READ_RE = /Time to read input\s*=\s*([0-9.+\-eE]+)/iu;
const ERROR_RE = /(^|\s)(error|fatal|exception|failed to|unable to|cannot|could not|problem opening|not found|no such file)(\s|:|\.|")/iu;
const LICENSE_RE = /(license (?:server|checkout|error|not found|expired)|licence (?:server|error)|cslm|sentinel|dongle|no license)/iu;
const BENIGN_RE = /(0 errors?|no errors?|error tolerance|error message|error checking|error state)/iu;

/**
 * 解析求解器日志文本。
 * @param {string} text
 * @returns {SolverStatus}
 */
export function parseSolverLog(text) {
  const lines = String(text ?? '').split(/\r?\n/u);
  /** @type {SolverStatus} */
  const out = { stopTime: null, stopReason: null, rtime: null, readTime: null, errors: [], licenseSuspected: false, raw: [] };
  for (const line of lines) {
    const stop = STOP_RE.exec(line);
    if (stop) {
      out.stopTime = Number(stop[1]);
      out.stopReason = stop[2].trim().replace(/[.\s]+$/u, '') || null;
      out.raw.push(line.trim());
      continue;
    }
    if (out.rtime === null) {
      const rt = RTIME_RE.exec(line);
      if (rt) {
        out.rtime = Number(rt[1]);
        out.raw.push(line.trim());
        continue;
      }
    }
    if (out.readTime === null) {
      const rd = READ_RE.exec(line);
      if (rd) {
        out.readTime = Number(rd[1]);
        out.raw.push(line.trim());
        continue;
      }
    }
    if (ERROR_RE.test(line) && !BENIGN_RE.test(line)) {
      out.errors.push(line.trim().slice(0, 500));
      out.raw.push(line.trim());
    }
    if (LICENSE_RE.test(line)) out.licenseSuspected = true;
  }
  if (!out.stopReason && STOP_TIME_REACHED_RE.test(text)) out.stopReason = 'Stop time reached';
  if (out.stopTime === null) {
    // stdout 模式（日志未落盘）时，"Termination at simulation time = 10 s." 就是停时
    const term = TERMINATION_RE.exec(text);
    if (term) {
      out.stopTime = Number(term[1]);
      out.raw.push(term[0].trim());
      if (!out.stopReason) out.stopReason = 'Stop time reached';
    }
  }
  if (out.stopTime !== null && !Number.isFinite(out.stopTime)) out.stopTime = null;
  if (out.stopTime === 0 && out.stopReason) {
    // 正常收尾不会在 t=0 停；带原因即失败
    out.errors.push(`run stopped at t=0: ${out.stopReason}`.slice(0, 500));
  }
  if (out.raw.length > 50) out.raw = out.raw.slice(0, 50);
  return out;
}

/** 杀掉整棵进程树（Windows 用 taskkill /T） */
export function killTree(pid, { force = true } = {}) {
  if (!pid) return Promise.resolve();
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      try {
        process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM');
      } catch {
        try {
          process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          /* empty */
        }
      }
      resolve();
      return;
    }
    const args = ['/pid', String(pid), '/T', ...(force ? ['/F'] : [])];
    const p = spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => resolve());
    p.on('exit', () => resolve());
  });
}

/** 累积输出，超过上限保留尾部 */
function makeSink(maxBytes) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      if (buf.length > maxBytes * 2) buf = buf.slice(-maxBytes);
    },
    get() {
      return buf.length > maxBytes ? buf.slice(-maxBytes) : buf;
    },
  };
}

/**
 * 跑一次无 GUI 仿真。
 * @param {import('../config.mjs').Config} cfg
 * @param {{simfilePath: string, runId: string, timeoutMs?: number, signal?: AbortSignal,
 *   extraArgs?: string[], captureTailBytes?: number, logPath?: string, resultsRunId?: string,
 *   sandbox?: boolean, cleanupRoot?: boolean}} opts
 */
export async function runSolver(cfg, opts) {
  const simfilePath = path.resolve(String(opts.simfilePath));
  if (!(await exists(simfilePath))) {
    throw fail(CODES.NOT_FOUND, `simfile 不存在：${simfilePath}`, '先调用 carsim_build_simfile 生成', { simfilePath });
  }
  if (!(await exists(cfg.solverExe))) {
    throw fail(CODES.NOT_READY, `求解器不存在：${cfg.solverExe}`, '检查 CarSim 安装目录或设置 CARSIM_PROG_DIR', { solverExe: cfg.solverExe });
  }
  if (opts.signal?.aborted) throw fail(CODES.CANCELLED, '已取消', '调用方 aborted');

  const runId = opts.runId;
  const tailBytes = Number.isFinite(opts.captureTailBytes) ? Math.max(1024, Math.floor(opts.captureTailBytes)) : 65536;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(1, Math.floor(opts.timeoutMs)) : cfg.runTimeoutMs;
  const dir = await artifactDir(cfg, 'runs', runId);
  const outLog = path.join(dir, 'solver.out.log');
  const errLog = path.join(dir, 'solver.err.log');
  const stdoutSink = makeSink(tailBytes);
  const stderrSink = makeSink(tailBytes);
  const startedAt = Date.now();

  // CarSim 在启动时打开 LastRun_log.txt：结果目录若不存在，日志会被静默跳过
  // （CSV 是后来才建的）。所以先建目录。实测 2026-12-13。
  const resultsRunId = opts.resultsRunId || runId;
  await fsp.mkdir(resultsDir(cfg, resultsRunId), { recursive: true });

  // 求解器只认 <cwd>\simfile.sim，且相对 PARSFILE 以 cwd 为基准：
  //  - sandbox（默认）：cwd = artifacts/workDir 下的 ASCII 沙箱根，DATADIR 用 junction 挂入。
  //    不碰共享 DATADIR\ 根 simfile.sim，可并行。
  //  - sandbox:false：cwd = simfile 所在目录（调用方自备 ASCII 目录），仍不碰根 simfile。
  // 曾存在的 stageRoot 模式（备份并顶替 DATADIR\simfile.sim）已删除：它写用户共享配置，
  // 一旦进程被 Ctrl-C/超时打断就留下残 file（2026-12-14 实害），且 MCP 层无任何调用方。
  const sandbox = opts.sandbox !== false;
  const simfileText = await fsp.readFile(simfilePath, 'utf8');
  let cwd = path.dirname(simfilePath);
  if (sandbox) {
    const prepared = await prepareSolverRoot(cfg, { runId, simfileText });
    cwd = prepared.root;
  }

  const spawnOnce = () => spawn(cfg.solverExe, ['simfile.sim', ...(opts.extraArgs || []).map(String)], {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  /** @type {import('node:child_process').ChildProcess} */
  let child;
  /** @type {{code: number|null, signal: string|null}} */
  let exit;
  const raceRun = async () => {
    child = spawnOnce();
    let timedOutLocal = false;
    let abortedLocal = false;
    /** @type {NodeJS.Timeout|undefined} */
    const timer = setTimeout(() => {
      timedOutLocal = true;
      void killTree(child.pid);
    }, timeoutMs);
    timer.unref?.();
    const onAbort = () => {
      abortedLocal = true;
      void killTree(child.pid);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (c) => stdoutSink.push(String(c)));
    child.stderr?.on('data', (c) => stderrSink.push(String(c)));

    const result = await new Promise((resolve) => {
      child.on('close', (code, signal) => resolve({ code, signal }));
      child.on('error', (e) => {
        stderrSink.push(`spawn error: ${e.message}\n`);
        resolve({ code: null, signal: null });
      });
    });
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    timedOut = timedOutLocal;
    aborted = abortedLocal;
    return result;
  };

  let timedOut = false;
  let aborted = false;
  exit = await raceRun();

  const durationMs = Date.now() - startedAt;
  const stdout = stdoutSink.get();
  const stderr = stderrSink.get();
  await atomicWriteFile(outLog, stdout);
  await atomicWriteFile(errLog, stderr);

  // 日志优先取 Results\<resultsRunId>\LastRun_log.txt（simfile 的 OUTPUT_FILE_PREFIX 决定）
  const candidateLog = opts.logPath ? path.resolve(opts.logPath) : resultsLogPath(cfg, resultsRunId);
  let logText = '';
  let logPath = candidateLog;
  if (await exists(candidateLog)) {
    logText = await fsp.readFile(candidateLog, 'utf8').catch(() => '');
  } else {
    logPath = outLog;
    logText = stdout;
  }
  const parsed = parseSolverLog(logText);

  if (opts.cleanupRoot) await cleanupSolverRoot(cfg, runId).catch(() => {});

  if (aborted) {
    throw fail(CODES.CANCELLED, '仿真已被调用方取消', '如非预期，检查 AbortSignal', { runId, durationMs });
  }

  return {
    exitCode: exit.code,
    timedOut,
    durationMs,
    stdoutTail: stdout,
    stderrTail: stderr,
    outLog,
    errLog,
    logPath,
    sandboxRoot: sandbox ? solverRootPath(cfg, runId) : null,
    parsed,
  };
}

/**
 * 轮询等待一次 run 的产物齐全并稳定。
 * @param {import('../config.mjs').Config} cfg
 * @param {{runId: string, since?: number, timeoutMs?: number, pollMs?: number, stableMs?: number,
 *   requireCsv?: boolean, signal?: AbortSignal}} opts
 */
export async function waitForResults(cfg, opts) {
  const runId = opts.runId;
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(1, Math.floor(opts.timeoutMs)) : cfg.watchTimeoutMs;
  const pollMs = Number.isFinite(opts.pollMs) ? Math.max(50, Math.floor(opts.pollMs)) : 500;
  const stableMs = Number.isFinite(opts.stableMs) ? Math.max(0, Math.floor(opts.stableMs)) : cfg.watchStableMs;
  const requireCsv = opts.requireCsv !== false;
  const startedAt = Date.now();
  const dir = resultsDir(cfg, runId);

  /** @type {{size: number, at: number}|null} */
  let lastCsv = null;
  let lastProbe = await probeRunArtifacts(cfg, runId);
  /** @type {Record<string, string>} */
  let missing = {};

  const evaluate = async () => {
    lastProbe = await probeRunArtifacts(cfg, runId);
    missing = {};
    if (!lastProbe.artifacts.log) missing.log = 'LastRun_log.txt 缺失';
    else {
      const text = await fsp.readFile(lastProbe.artifacts.log, 'utf8').catch(() => '');
      const parsed = parseSolverLog(text);
      const doneMarker = parsed.stopTime !== null || parsed.rtime !== null || /Stop time reached|Run stopped/u.test(text);
      if (!doneMarker) missing.log = '日志尚无完成标记';
      lastProbe.status = parsed;
    }
    if (requireCsv) {
      if (!lastProbe.artifacts.csv) missing.csv = 'LastRun.csv 缺失';
      else if (lastProbe.sizes.csv === 0) missing.csv = 'LastRun.csv 为空';
      else {
        const now = Date.now();
        if (!lastCsv || lastCsv.size !== lastProbe.sizes.csv) lastCsv = { size: lastProbe.sizes.csv, at: now };
        else if (now - lastCsv.at < stableMs) missing.csv = 'LastRun.csv 尚未稳定';
      }
    }
    const notBefore = opts.since;
    if (typeof notBefore === 'number') {
      const freshLog = (lastProbe.mtimes?.log || 0) >= notBefore - 2000;
      const freshCsv = (lastProbe.mtimes?.csv || 0) >= notBefore - 2000;
      if (lastProbe.artifacts.log && !freshLog) missing.since = '日志早于 since（可能是上一次 run 的残留）';
      else if (lastProbe.artifacts.csv && !freshCsv) missing.since = 'CSV 早于 since（可能是上一次 run 的残留）';
    }
    return Object.keys(missing).length === 0;
  };

  while (Date.now() - startedAt <= timeoutMs) {
    if (opts.signal?.aborted) throw fail(CODES.CANCELLED, '等待结果已取消', '', { runId });
    if (await evaluate()) {
      return {
        runId,
        createdAt: lastProbe.createdAt,
        artifacts: lastProbe.artifacts,
        sizes: lastProbe.sizes,
        status: lastProbe.status || parseSolverLog(''),
        waitedMs: Date.now() - startedAt,
      };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }

  throw fail(
    CODES.TIMEOUT,
    `等待结果超时（${timeoutMs} ms）：${runId}`,
    '确认这次 run 是否真的写入了该 runId；mode:"interactive" 可改用 carsim_watch_results',
    { runId, runDir: dir, candidates: [{ runId, missing, createdAt: lastProbe.createdAt }], waitedMs: Date.now() - startedAt },
  );
}

/** 日志尾部（MCP 层 logTail 用） */
export async function solverLogTail(cfg, runId, n = 20) {
  const p = resultsLogPath(cfg, runId);
  if (!(await exists(p))) return [];
  const text = await fsp.readFile(p, 'utf8').catch(() => '');
  return tailLines(text, n, 400);
}

export default { parseSolverLog, runSolver, waitForResults, killTree, solverLogTail };