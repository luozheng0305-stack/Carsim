/**
 * 联合仿真结果回收：MATLAB 侧 result.json + CarSim 的 LastRun.csv。
 *
 * CSV 解析**复用** src/core/results.mjs 的 readResults（单一实现，避免第二份
 * CSV 解析器），本模块只负责把"跑完没有"这件事判对：
 *
 *   判定规则（重要）
 *   - 成功 = CSV 行数 > 0 且通道数 > 0（CarSim 真的写了结果）。
 *   - MATLAB 子进程退出码 **不是**判据：vs_sf 在 S-Function teardown 阶段会把
 *     宿主进程带崩（0xC0000374，按 int32 显示即 -1073740940），而结果早已落盘。
 *     这种情形会给出一条 warnings，并把 verdict 标为 success。
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { readResults } from '../core/results.mjs';
import { tailFile } from '../core/paths.mjs';
import { sanitizeRunId } from './paths.mjs';

/** 默认抽样通道（都存在于 moose 工况的 LastRun.csv 表头里）。 */
export const DEFAULT_SAMPLE_CHANNELS = ['Vx', 'Vy', 'AVz', 'Ay', 'Beta', 'Steer_SW'];

/** CarSim 子进程 teardown 崩溃码（int32 表示的 0xC0000374）。 */
export const TEARDOWN_CRASH_CODE = -1073740940;

async function fileExists(p) {
  if (!p) return false;
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(p) {
  try {
    return JSON.parse(await fs.readFile(p, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * 去掉 CSV 末尾的半行。
 *
 * CarSim 在 S-Function teardown 崩溃时可能只写出最后一行的前几个 cell
 * （例如 `2` 而表头有 674 列）。这类半行不是数据，回收前连同换行一起截掉，
 * 文件按完整行重建，保证下游解析器不会读到脏行。
 *
 * @param {string} csvPath
 * @param {string[]} warnings
 * @returns {Promise<{repaired: boolean, droppedCells?: number, headerCells?: number}>}
 */
export async function repairCsvTail(csvPath, warnings = []) {
  let raw;
  try {
    raw = await fs.readFile(csvPath, 'utf8');
  } catch {
    return { repaired: false };
  }
  const lines = raw.split(/\r?\n/u);
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  if (lines.length < 2) return { repaired: false };

  const headerCells = lines[0].split(',').length;
  const lastCells = lines[lines.length - 1].split(',').length;
  if (lastCells >= headerCells) return { repaired: false, headerCells, lastCells };

  const kept = lines.slice(0, -1);
  const tmp = `${csvPath}.repair.tmp`;
  await fs.writeFile(tmp, `${kept.join('\r\n')}\r\n`, 'utf8');
  await fs.rename(tmp, csvPath);
  warnings.push(
    `CSV 末行不完整（${lastCells}/${headerCells} 列，CarSim 在 teardown 阶段被中断），已丢弃该半行并按完整行重建文件`,
  );
  return { repaired: true, droppedCells: lastCells, headerCells, keptRows: kept.length - 1 };
}

/**
 * @param {object} cfg
 * @param {{jobDir: string, runId?: string, csvPath?: string, resultPath?: string,
 *   samples?: string[], maxRows?: number}} opts
 */
export async function collectCosimResults(cfg, opts) {
  const jobDir = path.resolve(String(opts.jobDir || ''));
  if (!jobDir) throw new Error('collectCosimResults 需要 jobDir');
  const warnings = [];

  const metaPath = opts.resultPath ? path.resolve(opts.resultPath) : path.join(jobDir, 'result.json');
  const meta = (await readJsonSafe(metaPath)) || {};
  const runId = sanitizeRunId(opts.runId || meta.runId || path.basename(jobDir));

  // 路径候选顺序：显式参数 > 本地 Results（stage 模式下这里是复制回来的副本）> result.json 里记录的原始路径。
  const localCsv = path.join(jobDir, 'Results', 'LastRun.csv');
  const localLog = path.join(jobDir, 'Results', 'LastRun_log.txt');
  const csvCandidates = opts.csvPath
    ? [path.resolve(opts.csvPath)]
    : [localCsv, meta.csvPath].filter(Boolean).map((p) => path.resolve(p));
  let csvPath = csvCandidates[0];
  for (const c of csvCandidates) {
    if (await fileExists(c)) {
      csvPath = c;
      break;
    }
  }
  let logPath = localLog;
  for (const c of [localLog, meta.logPath].filter(Boolean)) {
    if (await fileExists(c)) {
      logPath = c;
      break;
    }
  }
  const samples = Array.isArray(opts.samples) && opts.samples.length > 0 ? opts.samples : DEFAULT_SAMPLE_CHANNELS;

  const out = {
    ok: false,
    runId,
    jobId: runId,
    jobDir,
    status: meta.status || (await fileExists(metaPath) ? 'unknown' : 'missing_result'),
    csvPath,
    logPath,
    rows: 0,
    totalRows: 0,
    channels: 0,
    channelNames: [],
    t0: Number.NaN,
    t1: Number.NaN,
    sampleValues: {},
    stats: {},
    csvRepaired: false,
    rtime: Number.isFinite(meta.rtime) ? meta.rtime : Number.NaN,
    stoppedAtText: meta.stoppedAtText || '',
    modelPath: meta.modelPath || '',
    blockPath: meta.blockPath || '',
    sfunctionPath: meta.sfunctionPath || '',
    simfilePath: meta.simfilePath || '',
    matlabExitCode: Number.isFinite(meta.matlabExitCode) ? meta.matlabExitCode : Number.NaN,
    verdict: 'no_results',
    warnings,
  };

  if (!(await fileExists(csvPath))) {
    warnings.push(`CarSim CSV 不存在：${csvPath}（仿真可能没有跑到写结果的阶段）`);
    if (await fileExists(logPath)) {
      const tail = await tailFile(logPath, 2048).catch(() => '');
      const last = tail.split(/\r?\n/u).filter(Boolean).slice(-3).join(' | ');
      if (last) warnings.push(`LastRun_log.txt 末尾：${last}`);
    }
    return out;
  }

  const repair = await repairCsvTail(csvPath, warnings);

  const res = await readResults(cfg, {
    runId,
    csvPath,
    channels: ['Time', ...samples],
    includeColumns: true,
    stats: true,
    ...(Number.isFinite(opts.maxRows) ? { maxRows: opts.maxRows } : {}),
  });

  const sampleValues = {};
  for (const [col, arr] of Object.entries(res.data || {})) {
    if (Array.isArray(arr) && arr.length > 0) sampleValues[col] = arr[arr.length - 1];
  }
  const times = Array.isArray(res.time) ? res.time : [];
  // readResults 把 Time 列单独放在 `time` 里（不进 data），这里补回抽样表，
  // 让调用方能直接拿到 `sampleValues.Time = 末时刻`。
  if (times.length > 0) sampleValues.Time = times[times.length - 1];
  const totalRows = Number.isFinite(res.totalRows) ? res.totalRows : res.rows;
  const columnCount = Number.isFinite(res.columnCount) ? res.columnCount : (res.channels || []).length;

  out.rows = totalRows;
  out.totalRows = totalRows;
  out.channels = columnCount;
  out.channelNames = res.columns || res.channels || [];
  out.t0 = times.length > 0 ? times[0] : Number.NaN;
  out.t1 = times.length > 0 ? times[times.length - 1] : Number.NaN;
  out.sampleValues = sampleValues;
  out.stats = res.stats || {};
  out.csvRepaired = Boolean(repair.repaired);
  out.ok = totalRows > 0 && columnCount > 0;
  out.verdict = out.ok ? 'success' : 'no_results';
  warnings.push(...(res.warnings || []));

  // MATLAB 侧 result.json 可能缺失/停留在 running（子进程 teardown 崩溃时来不及写最终版），
  // 这时从 CarSim 自己的日志里补 RTIME 与终止时刻，保证返回值仍然完整。
  const logCandidates = [out.logPath, path.join(jobDir, 'Results', 'LastRun_log.txt')];
  let logText = '';
  for (const p of logCandidates) {
    if (!p) continue;
    if (!(await fileExists(p))) continue;
    logText = await tailFile(p, 16384).catch(() => '');
    if (logText) {
      out.logPath = p;
      break;
    }
  }
  if (logText) {
    const rt = /RTIME\s*=\s*([-+0-9.eE]+)/u.exec(logText);
    if (rt && !Number.isFinite(out.rtime)) out.rtime = Number(rt[1]);
    const st = /Run stopped at t\s*=\s*([-+0-9.eE]+)/u.exec(logText);
    if (st && !out.stoppedAtText) out.stoppedAtText = st[0];
  }
  if (!Number.isFinite(out.rtime)) {
    warnings.push('CarSim 日志被 teardown 中断，RTIME 不可用；rows/t0/t1 仍以 LastRun.csv 为准');
  }

  if (Number.isFinite(out.matlabExitCode) && out.matlabExitCode === TEARDOWN_CRASH_CODE) {
    warnings.push(
      '已知可容错路径：MATLAB 子进程在 CarSim S-Function teardown 阶段异常退出（0xC0000374 / int32 -1073740940），' +
        '结果已从磁盘回收，退出码不作为成功判据（CSV 行数>0 且通道数>0 即为成功）。',
    );
  }
  if (meta.simError) warnings.push(`MATLAB 侧记录：${meta.simError}`);
  return out;
}

export default { collectCosimResults, DEFAULT_SAMPLE_CHANNELS, TEARDOWN_CRASH_CODE };
