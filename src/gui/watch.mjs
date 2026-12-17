/**
 * src/gui/watch.mjs — 监视 <DATADIR>\Results\，捡起「人在界面里点的 Run」
 *
 * 完成判定（全部满足才算完成，docs/DESIGN.md §10.3）：
 *   A. LastRun_log.txt 存在且命中 /Run stopped at t =|Stop time reached|Computational time ratio/i
 *   B. requireCsv 时 LastRun.csv 存在且 size > 0
 *   C. LastRun.csv 的 size 在 stableMs 内不再变化（稳定性检测，避免读半截文件）
 *   D. 目录创建时间满足 sinceMs / includeExisting 条件
 *
 * 超时 → CARSIM_TIMEOUT，detail.candidates 列出已出现但未完成的目录与缺失条件。
 * 本模块只读，不写任何文件、不占运行槽。
 *
 * 导出：watchResults / parseRunLog / isLogComplete / listRunDirs
 */

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import {
  GUI_CODES,
  GuiError,
  mergeCfgOpts,
  readTextSafe,
  resolveDatadir,
  sleep,
} from './procs.mjs';

export const LOG_COMPLETE_RE = /Run stopped at t\s*=|Stop time reached|Computational time ratio/i;
const STOP_TIME_RE = /Run stopped at t\s*=\s*([0-9.]+(?:[eE][+-]?\d+)?)/i;
const RTIME_RE = /RTIME\s*=\s*([0-9.]+(?:[eE][+-]?\d+)?)/i;
const READ_TIME_RE = /Time to read input\s*=\s*([0-9.]+(?:[eE][+-]?\d+)?)/i;
const STOP_REASON_RE = /Run stopped at t\s*=\s*[0-9.]+(?:[eE][+-]?\d+)?\.?\s*([^\r\n]*)/i;

export function isLogComplete(text) {
  return Boolean(text) && LOG_COMPLETE_RE.test(text);
}

/** 解析 LastRun_log.txt 的关键运行状态。 */
export function parseRunLog(text) {
  if (!text) {
    return { finished: false, stopTime: null, stopReason: null, rtime: null, readTime: null };
  }
  const stop = text.match(STOP_TIME_RE);
  const reason = text.match(STOP_REASON_RE);
  const rtime = text.match(RTIME_RE);
  const readTime = text.match(READ_TIME_RE);
  let stopReason = reason ? reason[1].trim().replace(/\.\s*$/, '') : null;
  if (!stopReason && /Stop time reached/i.test(text)) stopReason = 'Stop time reached';
  return {
    finished: LOG_COMPLETE_RE.test(text),
    stopTime: stop ? Number(stop[1]) : null,
    stopReason,
    rtime: rtime ? Number(rtime[1]) : null,
    readTime: readTime ? Number(readTime[1]) : null,
  };
}

function createdAtOf(st) {
  return st.birthtimeMs || st.ctimeMs || st.mtimeMs || 0;
}

/** 列出 Results 下所有 Run_* 目录（按名称），带创建时间。 */
export async function listRunDirs(resultsDir) {
  let entries;
  try {
    entries = await readdir(resultsDir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new GuiError(GUI_CODES.NOT_FOUND, `Results 目录不存在: ${resultsDir}`, { resultsDir }, '检查 DATADIR 或先运行一次');
    }
    throw new GuiError(GUI_CODES.IO, `读取 Results 目录失败: ${err && err.message}`, { resultsDir, errno: err && err.code });
  }
  const dirs = [];
  for (const e of entries) {
    if (!e.isDirectory() || !/^Run_/.test(e.name)) continue;
    const dir = path.join(resultsDir, e.name);
    let st;
    try {
      st = await stat(dir);
    } catch {
      continue;
    }
    dirs.push({ runId: e.name, dir, createdAtMs: createdAtOf(st) });
  }
  dirs.sort((a, b) => a.createdAtMs - b.createdAtMs || a.runId.localeCompare(b.runId));
  return dirs;
}

async function fileStat(file) {
  try {
    const st = await stat(file);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function artifactsOf(dir) {
  return {
    csv: path.join(dir, 'LastRun.csv'),
    vs: path.join(dir, 'LastRun.vs'),
    log: path.join(dir, 'LastRun_log.txt'),
    endPar: path.join(dir, 'LastRun_end.par'),
  };
}

async function evaluateRun(run, state, opts) {
  const paths = artifactsOf(run.dir);
  const log = readTextSafe(paths.log, 256 * 1024);
  const status = parseRunLog(log);
  const csvStat = await fileStat(paths.csv);
  const now = Date.now();

  const missing = [];
  if (log === null) missing.push('log-missing');
  else if (!status.finished) missing.push('log-not-finished');

  let csvStable = false;
  if (opts.requireCsv) {
    if (!csvStat) {
      missing.push('csv-missing');
      state.lastCsvSize = -1;
      state.stableSince = null;
    } else if (csvStat.size <= 0) {
      missing.push('csv-empty');
      state.lastCsvSize = 0;
      state.stableSince = null;
    } else if (state.lastCsvSize !== csvStat.size) {
      state.lastCsvSize = csvStat.size;
      state.stableSince = now;
      missing.push('csv-growing');
    } else if (state.stableSince === null) {
      state.stableSince = now;
      missing.push('csv-growing');
    } else if (now - state.stableSince < opts.stableMs) {
      missing.push('csv-unstable');
    } else {
      csvStable = true;
    }
  } else {
    csvStable = true;
  }

  const complete = status.finished && csvStable;
  return {
    runId: run.runId,
    createdAt: run.createdAtMs,
    dir: run.dir,
    status: {
      finished: status.finished,
      stopTime: status.stopTime,
      stopReason: status.stopReason,
      rtime: status.rtime,
      readTime: status.readTime,
    },
    artifacts: paths,
    csvSize: csvStat ? csvStat.size : 0,
    missing,
    complete,
  };
}

function abortError() {
  return new GuiError(GUI_CODES.CANCELLED, 'watchResults 已取消（AbortSignal）');
}

function sleepAbortable(ms, signal) {
  if (!signal) return sleep(ms);
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(t);
      reject(abortError());
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 监视 Results 目录，等待完整 run。
 *
 * 兼容：
 *   watchResults({ datadir, sinceMs, timeoutMs, ... })
 *   watchResults(cfg, { timeoutMs, ... })
 *
 * @returns {Promise<{ok:true,scanned:number,waitedMs:number,runs:Array}>}
 */
export async function watchResults(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const datadir = resolveDatadir(opts);
  const resultsDir = opts.resultsDir ? path.resolve(String(opts.resultsDir)) : path.join(datadir, 'Results');

  const timeoutMs = numOr(opts.timeoutMs, 300000, 0);
  const stableMs = numOr(opts.stableMs, 1500, 0);
  const pollMs = numOr(opts.pollMs, 500, 10);
  const sinceMs = numOr(opts.sinceMs, 0, 0);
  const maxRuns = Math.max(1, Math.floor(numOr(opts.maxRuns, 3, 1)));
  const requireCsv = opts.requireCsv !== false;
  const includeExisting = opts.includeExisting === true;
  const returnOnFirst = opts.returnOnFirst !== false;
  const signal = opts.signal;

  const startedAt = Date.now();
  const baseline = new Set((await listRunDirs(resultsDir)).map((d) => d.runId));
  const states = new Map();
  let scanned = baseline.size;
  let lastCandidates = [];

  const inWindow = (run) => {
    if (includeExisting) return sinceMs === 0 || startedAt - run.createdAtMs <= sinceMs;
    if (baseline.has(run.runId)) return false;
    return sinceMs === 0 || startedAt - run.createdAtMs <= sinceMs;
  };

  while (true) {
    if (signal && signal.aborted) throw abortError();
    const dirs = await listRunDirs(resultsDir);
    scanned = Math.max(scanned, dirs.length);
    const candidates = dirs.filter(inWindow);

    const complete = [];
    lastCandidates = [];
    for (const run of candidates) {
      let state = states.get(run.runId);
      if (!state) {
        state = { lastCsvSize: -1, stableSince: null };
        states.set(run.runId, state);
      }
      const ev = await evaluateRun(run, state, { requireCsv, stableMs });
      if (ev.complete) {
        complete.push(ev);
      } else {
        lastCandidates.push({
          runId: ev.runId,
          createdAt: ev.createdAt,
          missing: ev.missing,
          csvSize: ev.csvSize,
          status: ev.status,
        });
      }
    }

    complete.sort((a, b) => a.createdAt - b.createdAt || a.runId.localeCompare(b.runId));
    if (complete.length && (returnOnFirst || complete.length >= maxRuns)) {
      return {
        ok: true,
        scanned,
        waitedMs: Date.now() - startedAt,
        resultsDir,
        runs: complete.slice(0, maxRuns).map((r) => ({
          runId: r.runId,
          createdAt: r.createdAt,
          status: r.status,
          artifacts: r.artifacts,
          csvSize: r.csvSize,
        })),
      };
    }

    const now = Date.now();
    if (now - startedAt >= timeoutMs) {
      throw new GuiError(
        GUI_CODES.TIMEOUT,
        `等待 GUI 运行超时（${timeoutMs}ms）：未发现完整的新 Run`,
        {
          resultsDir,
          scanned,
          waitedMs: now - startedAt,
          candidates: lastCandidates,
          baseline: [...baseline].slice(-20),
        },
        '确认在 VS Browser 里点了 Run；或增大 timeoutMs / 置 includeExisting:true 查看已有结果',
      );
    }
    await sleepAbortable(Math.min(pollMs, Math.max(0, startedAt + timeoutMs - now)), signal);
  }
}

function numOr(v, fallback, min) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, n);
}
