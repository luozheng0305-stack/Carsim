/**
 * src/mcp/watch-explain.mjs — carsim_watch_results 的解释层（不许静默过滤）
 *
 * 背景：CarSim 界面里点 Run 默认不勾 "Write all outputs"，产出的 run 目录只有
 * LastRun.vs/.vsb/_all/_echo/_end/_log，**没有 LastRun.csv**。旧实现 requireCsv
 * 默认 true 时把这类 run 直接过滤掉，用户只看到「没等到」。本模块补三件事：
 *
 *   1. 缺 CSV 的候选必须显式回报：skipped[{runId, reason:'no-csv'}] + warnings + hint；
 *   2. requireCsv:false 命中时给 csvMissing:true 与该目录真实的 availableArtifacts；
 *   3. includeExisting:false 时识别「目录已存在、监视期间被原地重写」的 run
 *      （mtime 与 LastRun_log.txt 首行 "Run made by CarSim ... at HH:MM on ..." 交叉验证），
 *      给出 rewrittenInPlace + 首尾 mtime，并把它当作本次新结果回收。
 *
 * 只读：不写任何文件、不占运行槽。不修改 src/gui/watch.mjs（gui-dev 的范围）。
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { CarSimError, CODES, isCarSimError } from './errors.mjs';

const RUN_DIR_RE = /^Run_[A-Za-z0-9_.-]{1,76}$/;
const LOG_COMPLETE_RE = /Run stopped at t\s*=|Stop time reached|Computational time ratio/i;
const MADE_RE =
  /Run made by CarSim\s+[\d.]+\s+at\s+(\d{1,2}):(\d{2})\s+on\s+([A-Za-z]{3,9})\s+(\d{1,2}),\s*(\d{4})/;

const MONTHS = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

export const NO_CSV_HINT =
  '该 run 无 `LastRun.csv`（run par 的 OPT_VS_FILETYPE 是 2/1：VS 二进制，只写 .vs/.vsb；4 才写 CSV）；' +
  '要接这种 run 请传 `requireCsv:false`，然后从 `LastRun.vs/_end.par` 取数据；要 CSV 用 carsim_set_params 设 OPT_VS_FILETYPE:4 派生副本再跑。';

export const REWRITTEN_HINT =
  'CarSim 用 par 名做 Results 目录名，同一 par 重复点 Run 会**原地重写**同一目录；' +
  '此时 includeExisting:false 会把它当成旧目录。两条出路：① 传 `includeExisting:true` 并在开始时记下 `sinceMs`；' +
  '② 先让开旧路径（换 par 名或删旧目录）再点 Run。';

/** 解析 LastRun_log.txt 首行 `Run made by CarSim 2022.1 at 04:05 on December 14, 2026.` */
export function parseLogMadeAt(text) {
  if (!text) return null;
  const m = MADE_RE.exec(text);
  if (!m) return null;
  const monthIdx = MONTHS[m[3].toLowerCase()];
  if (monthIdx === undefined) return null;
  const d = new Date(Number(m[5]), monthIdx, Number(m[4]), Number(m[1]), Number(m[2]), 0, 0);
  const ms = d.getTime();
  return Number.isFinite(ms) ? ms : null;
}

async function statSafe(file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

async function readTextCapped(file, cap = 128 * 1024) {
  try {
    const buf = await readFile(file);
    return buf.subarray(0, cap).toString('utf8');
  } catch {
    return null;
  }
}

/** Results 目录快照：runId → {runId, dir, mtimeMs, birthtimeMs}。Results 不存在返回空 Map。 */
export async function snapshotResultsDir(resultsDir) {
  const out = new Map();
  let entries;
  try {
    entries = await readdir(resultsDir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return out;
    throw new CarSimError(CODES.IO, `读取 Results 目录失败：${err && err.message}`, {
      resultsDir,
      errno: err && err.code,
    });
  }
  for (const e of entries) {
    if (!e.isDirectory() || !RUN_DIR_RE.test(e.name)) continue;
    const dir = path.join(resultsDir, e.name);
    const st = await statSafe(dir);
    if (!st) continue;
    out.set(e.name, {
      runId: e.name,
      dir,
      mtimeMs: st.mtimeMs,
      birthtimeMs: st.birthtimeMs || st.ctimeMs || st.mtimeMs,
      logMtimeMs: null,
    });
  }
  // 目录 mtime 在 Windows 上「覆盖已有文件」时不变，必须同时记日志 mtime 才能识别原地重写。
  for (const info of out.values()) {
    const logStat = await statSafe(path.join(info.dir, 'LastRun_log.txt'));
    info.logMtimeMs = logStat ? logStat.mtimeMs : null;
  }
  return out;
}

/** 读一个 run 目录的实况：文件清单、CSV、日志完成标记与首行时间。 */
export async function inspectRunDir(dir) {
  let files = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    files = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
  } catch {
    files = [];
  }
  const dirStat = await statSafe(dir);
  const csvStat = await statSafe(path.join(dir, 'LastRun.csv'));
  const logStat = await statSafe(path.join(dir, 'LastRun_log.txt'));
  const logText = await readTextCapped(path.join(dir, 'LastRun_log.txt'));
  const finished = Boolean(logText) && LOG_COMPLETE_RE.test(logText);
  return {
    runId: path.basename(dir),
    dir,
    files,
    csv: { exists: Boolean(csvStat), size: csvStat ? csvStat.size : 0 },
    log: { exists: Boolean(logStat), mtimeMs: logStat ? logStat.mtimeMs : null, size: logStat ? logStat.size : 0 },
    finished,
    madeAtMs: parseLogMadeAt(logText),
    dirMtimeMs: dirStat ? dirStat.mtimeMs : null,
  };
}

function sameMinuteOrLater(madeAtMs, startedAt) {
  if (!madeAtMs) return false;
  return Math.floor(madeAtMs / 60000) >= Math.floor(startedAt / 60000) - 1;
}

/**
 * 扫描并分类。
 *
 * @param {object} cfg
 * @param {object} opts {baseline:Map, startedAt, includeExisting, sinceMs, requireCsv, onlyRunIds?:Set}
 * @returns {Promise<{scanned:number, runs:Array, skipped:Array, rewritten:Array, completeCsvCount:number}>}
 */
export async function explainResults(cfg, opts) {
  const resultsDir = path.join(cfg.dataDir, 'Results');
  const current = await snapshotResultsDir(resultsDir);
  const baseline = opts.baseline || new Map();
  const includeExisting = opts.includeExisting === true;
  const onlyMode = Boolean(opts.onlyRunIds);
  const maxRuns = Math.max(1, opts.maxRuns ?? 3);
  const maxList = Math.max(1, opts.maxList ?? 20);
  // 有界扫描：Results 下可能有数百个历史 run，不能每个轮询都 readdir+读日志。
  const maxInspect = Math.max(1, opts.maxInspect ?? (includeExisting && !onlyMode ? 40 : 400));

  const ordered = [...current.values()].sort(
    (a, b) => a.birthtimeMs - b.birthtimeMs || a.runId.localeCompare(b.runId),
  );

  const runs = [];
  const skipped = [];
  const rewritten = [];
  let completeCsvCount = 0;
  let inspected = 0;

  for (const info of ordered) {
    const runId = info.runId;
    if (opts.onlyRunIds && !opts.onlyRunIds.has(runId)) continue;
    const base = baseline.get(runId) || null;

    // 原地重写判定素材：目录 mtime 变化，或（Windows 覆盖写不改目录 mtime 时）日志 mtime 变化。
    let changed = false;
    if (base && !onlyMode) {
      if (info.mtimeMs > base.mtimeMs + 1000) {
        changed = true;
      } else if (!includeExisting) {
        const logStat = await statSafe(path.join(info.dir, 'LastRun_log.txt'));
        if (logStat && base.logMtimeMs && logStat.mtimeMs > base.logMtimeMs + 1000) changed = true;
      }
    }

    const potential = onlyMode || includeExisting ? true : !base || changed;

    if (!potential) continue;
    // includeExisting + sinceMs：先按创建时间窗口筛掉旧目录，避免有界扫描预算被历史 run 吃掉。
    if (includeExisting && opts.sinceMs > 0 && opts.startedAt - info.birthtimeMs > opts.sinceMs) continue;
    if (inspected >= maxInspect) break;
    inspected += 1;

    const det = await inspectRunDir(info.dir);
    const createdAt = info.birthtimeMs;

    const rewrittenInPlace = Boolean(
      base &&
        !onlyMode &&
        !includeExisting &&
        changed &&
        (info.mtimeMs >= opts.startedAt - 2000 ||
          (det.log.mtimeMs && det.log.mtimeMs >= opts.startedAt - 2000) ||
          sameMinuteOrLater(det.madeAtMs, opts.startedAt)),
    );

    const inWindow = onlyMode
      ? true
      : includeExisting
        ? opts.sinceMs === 0 || opts.startedAt - createdAt <= opts.sinceMs
        : !base || rewrittenInPlace;

    if (!inWindow) continue;

    if (rewrittenInPlace) {
      const lastMtimeMs = Math.max(info.mtimeMs, det.log.mtimeMs || 0);
      rewritten.push({
        runId,
        dir: info.dir,
        firstMtimeMs: base.mtimeMs,
        lastMtimeMs,
        logMadeAtMs: det.madeAtMs,
        finished: det.finished,
        csvMissing: !det.csv.exists || det.csv.size <= 0,
      });
    }

    if (!det.finished) continue;

    const csvOk = det.csv.exists && det.csv.size > 0;
    if (csvOk) completeCsvCount += 1;

    const createdAtMs = rewrittenInPlace ? rewritten[rewritten.length - 1].firstMtimeMs : createdAt;
    const row = {
      runId,
      createdAt: createdAtMs,
      status: { finished: true, stopTime: null, stopReason: null, rtime: null, readTime: null },
      artifacts: {
        csv: path.join(info.dir, 'LastRun.csv'),
        vs: path.join(info.dir, 'LastRun.vs'),
        log: path.join(info.dir, 'LastRun_log.txt'),
        endPar: path.join(info.dir, 'LastRun_end.par'),
      },
      csvSize: det.csv.size,
      availableArtifacts: det.files,
    };

    if (!csvOk && opts.requireCsv !== false) {
      skipped.push({
        runId,
        reason: 'no-csv',
        dir: info.dir,
        createdAt: createdAtMs,
        csvMissing: true,
        availableArtifacts: det.files,
        rewrittenInPlace,
      });
      continue;
    }

    if (!csvOk) row.csvMissing = true;
    if (rewrittenInPlace) {
      const rw = rewritten[rewritten.length - 1];
      row.rewrittenInPlace = true;
      row.firstMtimeMs = rw.firstMtimeMs;
      row.lastMtimeMs = rw.lastMtimeMs;
      row.logMadeAtMs = rw.logMadeAtMs;
    }
    runs.push(row);
  }

  runs.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.runId.localeCompare(b.runId));
  // skipped 是新字段，按“最新在前”排，方便先看到刚点出来的那条。
  skipped.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || a.runId.localeCompare(b.runId));

  return {
    scanned: current.size,
    runs: runs.slice(0, maxRuns),
    runsTotal: runs.length,
    skipped: skipped.slice(0, maxList),
    skippedTotal: skipped.length,
    rewritten: rewritten.slice(0, maxList),
    rewrittenTotal: rewritten.length,
    completeCsvCount,
  };
}

function buildWarnings(scan) {
  const warnings = [];
  if (scan.skipped.length > 0) {
    const more = (scan.skippedTotal || scan.skipped.length) > scan.skipped.length
      ? `（共 ${scan.skippedTotal} 个，仅列前 ${scan.skipped.length} 个）`
      : '';
    warnings.push(
      `有 ${scan.skippedTotal || scan.skipped.length} 个按时间窗命中的 run 缺 LastRun.csv，已列入 skipped${more}：` +
        scan.skipped.map((s) => s.runId).join(', '),
    );
  }
  for (const rw of scan.rewritten || []) {
    warnings.push(
      `run ${rw.runId} 在监视期间被原地重写（首 mtime ${new Date(rw.firstMtimeMs).toISOString()} → ` +
        `末 mtime ${new Date(rw.lastMtimeMs).toISOString()}${rw.logMadeAtMs ? `；日志首行 ${new Date(rw.logMadeAtMs).toISOString()}` : ''}）` +
        `，rewrittenInPlace:true。`,
    );
  }
  return warnings;
}

function buildPayload({ scan, args, res, timedOut, waitedMs }) {
  const merged = new Map(scan.runs.map((r) => [r.runId, r]));
  const runs = [];
  for (const r of res?.runs || []) {
    const own = merged.get(r.runId);
    if (own) {
      runs.push({ ...r, ...own, artifacts: r.artifacts || own.artifacts });
      merged.delete(r.runId);
    } else {
      runs.push(r);
    }
  }
  for (const r of merged.values()) runs.push(r);

  const maxRuns = Math.max(1, args.maxRuns ?? 3);
  runs.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.runId).localeCompare(String(b.runId)));
  const runsTotal = runs.length;
  const limitedRuns = runs.slice(0, maxRuns);

  const hintParts = [];
  if (scan.skipped.length > 0) hintParts.push(NO_CSV_HINT);
  if ((scan.rewritten || []).length > 0) hintParts.push(REWRITTEN_HINT);
  if (scan.skipped.length > 0 || limitedRuns.some((r) => r.csvMissing)) {
    hintParts.push('要只盯某一条 run（例如刚在界面点的那条），可再传 `runId`。');
  }

  return {
    ok: true,
    scanned: Math.max(res?.scanned ?? 0, scan.scanned),
    waitedMs,
    timedOut: Boolean(timedOut),
    requireCsv: args.requireCsv !== false,
    includeExisting: args.includeExisting === true,
    runs: limitedRuns,
    runsTotal: Math.max(runsTotal, res?.runs?.length || 0),
    matched: limitedRuns[0] || null,
    skipped: scan.skipped,
    skippedTotal: scan.skippedTotal ?? scan.skipped.length,
    rewritten: scan.rewritten || [],
    rewrittenTotal: scan.rewrittenTotal ?? (scan.rewritten || []).length,
    warnings: buildWarnings(scan),
    hint: hintParts.length ? hintParts.join(' ') : null,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function abortReason(signal) {
  return new CarSimError(CODES.CANCELLED, 'watch_results 已取消（AbortSignal）', undefined);
}

/**
 * 带解释层的 watch。
 *
 * @param {object} cfg
 * @param {object} args 工具入参（含 requireCsv/includeExisting/sinceMs/timeoutMs/pollMs/maxRuns/runId）
 * @param {object} deps {signal, watchFn}  watchFn=src/gui watch.watchResults
 */
export async function watchExplained(cfg, args, deps = {}) {
  const resultsDir = path.join(cfg.dataDir, 'Results');
  const startedAt = Date.now();
  const timeoutMs = Math.max(1000, Number(args.timeoutMs) || 300000);
  const pollMs = Math.max(50, Number(args.pollMs) || 500);
  const requireCsv = args.requireCsv !== false;
  const includeExisting = args.includeExisting === true;
  const sinceMs = Number.isFinite(args.sinceMs) ? Number(args.sinceMs) : 0;
  const onlyRunIds = args.runId ? new Set([args.runId]) : null;

  const baseline = await snapshotResultsDir(resultsDir);
  const scanOpts = {
    baseline,
    startedAt,
    includeExisting,
    sinceMs,
    requireCsv,
    onlyRunIds,
    maxRuns: args.maxRuns ?? 3,
  };

  const external = deps.signal;
  if (external && external.aborted) throw abortReason(external);
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (external) external.addEventListener('abort', onExternalAbort, { once: true });

  let stopped = false;

  // 只盯一条 run：自己轮询，不需要 gui watch（也不受 includeExisting 基线限制）。
  if (onlyRunIds) {
    try {
      while (true) {
        if (controller.signal.aborted) throw abortReason();
        const scan = await explainResults(cfg, { ...scanOpts, includeExisting: true, sinceMs: 0 });
        const waitedMs = Date.now() - startedAt;
        if (scan.runs.length > 0 || scan.skipped.length > 0) {
          return buildPayload({ scan, args, res: null, timedOut: false, waitedMs });
        }
        if (waitedMs >= timeoutMs) {
          throw new CarSimError(
            CODES.TIMEOUT,
            `等待 run ${args.runId} 超时（${timeoutMs}ms）：仍未看到完成标记`,
            { resultsDir, runId: args.runId, waitedMs, skipped: scan.skipped },
            NO_CSV_HINT,
          );
        }
        await sleep(Math.min(pollMs, timeoutMs - waitedMs));
      }
    } finally {
      if (external) external.removeEventListener('abort', onExternalAbort);
    }
  }

  let watchRes = null;
  let watchErr = null;
  const watchPromise = Promise.resolve()
    .then(() =>
      deps.watchFn(cfg, {
        sinceMs,
        includeExisting,
        timeoutMs,
        stableMs: args.stableMs ?? cfg.watchStableMs ?? 1500,
        pollMs,
        requireCsv,
        maxRuns: args.maxRuns ?? 3,
        signal: controller.signal,
      }),
    )
    .then(
      (r) => {
        watchRes = r;
        return { kind: 'watch' };
      },
      (e) => {
        watchErr = e;
        return { kind: 'watch' };
      },
    );

  let explainLoopSettled = false;
  const explainLoop = (async () => {
    while (!stopped) {
      const scan = await explainResults(cfg, scanOpts);
      const waitedMs = Date.now() - startedAt;
      const explainable =
        (scan.completeCsvCount === 0 &&
          (scan.skipped.length > 0 || scan.rewritten.some((r) => r.finished))) ||
        (!requireCsv && scan.runs.length > 0);
      if (explainable) return { scan, waitedMs, explainable: true };
      if (waitedMs >= timeoutMs) return { scan, waitedMs, explainable: false };
      await sleep(Math.min(pollMs, Math.max(10, timeoutMs - waitedMs)));
    }
    return null;
  })()
    .then((r) => {
      explainLoopSettled = true;
      return r;
    })
    .catch((e) => {
      explainLoopSettled = true;
      throw e;
    });

  const first = await Promise.race([watchPromise, explainLoop.then((r) => ({ kind: 'explain', r }))]);

  if (first.kind === 'explain' && first.r && first.r.explainable) {
    controller.abort();
    stopped = true;
    await watchPromise.catch(() => null);
    if (external) external.removeEventListener('abort', onExternalAbort);
    return buildPayload({ scan: first.r.scan, args, res: null, timedOut: false, waitedMs: first.r.waitedMs });
  }

  // watch 先返回（或解释层到点）：收尾解释层，做一次终态扫描。
  stopped = true;
  if (!explainLoopSettled) await explainLoop.catch(() => null);
  if (external) external.removeEventListener('abort', onExternalAbort);
  const waitedMs = Date.now() - startedAt;
  const finalScan = await explainResults(cfg, scanOpts);

  if (watchErr) {
    if (controller.signal.aborted || (isCarSimError(watchErr) && watchErr.code === CODES.CANCELLED)) {
      throw abortReason(external);
    }
    if (isCarSimError(watchErr) && watchErr.code === CODES.TIMEOUT) {
      if (finalScan.runs.length > 0) {
        return buildPayload({ scan: finalScan, args, res: null, timedOut: true, waitedMs });
      }
      watchErr.detail = {
        ...(watchErr.detail || {}),
        skipped: finalScan.skipped,
        rewritten: finalScan.rewritten,
        warnings: buildWarnings(finalScan),
        requireCsv,
      };
      const hints = [];
      if (finalScan.skipped.length > 0) hints.push(NO_CSV_HINT);
      if (finalScan.rewritten.length > 0) hints.push(REWRITTEN_HINT);
      if (hints.length > 0) watchErr.hint = [watchErr.hint, ...hints].filter(Boolean).join(' ');
      throw watchErr;
    }
    throw watchErr;
  }

  if (finalScan.runs.length > 0 && (finalScan.skipped.length > 0 || finalScan.rewritten.length > 0)) {
    return buildPayload({ scan: finalScan, args, res: watchRes, timedOut: false, waitedMs });
  }

  return buildPayload({
    scan: finalScan,
    args,
    res: watchRes,
    timedOut: false,
    waitedMs: watchRes?.waitedMs ?? waitedMs,
  });
}
