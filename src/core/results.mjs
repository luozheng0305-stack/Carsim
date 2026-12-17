/**
 * LastRun.csv 流式读取、通道子集、等间隔降采样与统计。DESIGN §12.10、TOOL_SPEC §8。
 *
 * 真实夹具：Results\Run_moose_fwd50_50\LastRun.csv 2.9 MB / 674 列 / 401 数据行，
 * 首列 Time，表头形如 `Time, AAx, AVy, ...`（逗号后有空格，需 trim）。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import readline from 'node:readline';
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { memoizeFile } from './cache.mjs';
import { exists, resultsCsvPath, resultsDir } from './paths.mjs';

/**
 * CSV 缺失时的更具体提示：兄弟文件 LastRun.vs 存在 → run 跑过但输出格式不是 CSV。
 * 真因是 run par 的 OPT_VS_FILETYPE（system_parameters.pdf p24）：2 = 32 位 VS，只写 .vs/.vsb；
 * 4 = CSV（只写 .csv/.vs，没有 .vsb）；1 = 64 位 VS。
 * 2026-12-16 实测：把展开版的 OPT_VS_FILETYPE 2→4 交给无界面求解器，产出 LastRun.csv 365,212 B / 98 列。
 */
function csvMissingHint(csvPath, runId) {
  try {
    if (fs.existsSync(path.join(path.dirname(csvPath), 'LastRun.vs'))) {
      const id = runId ?? '<runId>';
      return (
        '该 run 跑过（结果目录有 LastRun.vs）但没写 CSV：该 run 的 OPT_VS_FILETYPE 不是 4（2 = 32 位 VS，只写 .vs/.vsb）。' +
        `要 CSV 把它设为 4 派生副本：carsim_set_params({ runId: "${id}", set: { OPT_VS_FILETYPE: 4 } }) → 再 carsim_run({ runId: <新 runId>, mode: "interactive", interactiveDriver: "com" })；` +
        `filetype 4 的副本不再出 .vsb，动画仍用原 run：carsim_animate({ runId: "${id}" })。`
      );
    }
  } catch {
    /* 探测失败就退回通用提示 */
  }
  return null;
}

/** 单行 CSV → 字段数组（支持双引号与 "" 转义） */
export function splitCsvLine(line) {
  /** @type {string[]} */
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQuotes = false;
      } else cur += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * 通道匹配：exact | contains | glob，大小写不敏感。
 * @param {string} column
 * @param {string} query
 * @param {'exact'|'contains'|'glob'} match
 */
function channelMatches(column, query, match) {
  const c = column.toUpperCase();
  const q = String(query).toUpperCase();
  if (match === 'contains') return c.includes(q);
  if (match === 'glob') {
    const escaped = q.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*').replace(/\?/gu, '.');
    return new RegExp(`^${escaped}$`, 'u').test(c);
  }
  return c === q;
}

/**
 * 读表头（第一行）。带进程内缓存：同一 CSV（size+mtime 未变）只解析一次。
 * @param {string} csvPath
 * @returns {Promise<string[]>}
 */
export async function readCsvHeader(csvPath) {
  // 值在 cache 内已深度冻结，命中直接返回同一数组（调用方只读；要改先 [...header]）
  return memoizeFile('csvHeader', csvPath, () => readCsvHeaderUncached(csvPath), { maxEntries: 64 });
}

/**
 * @param {string} csvPath
 * @returns {Promise<string[]>}
 */
async function readCsvHeaderUncached(csvPath) {
  let stream;
  try {
    stream = fs.createReadStream(csvPath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      rl.close();
      return splitCsvLine(line).map((s) => s.trim());
    }
    return [];
  } catch (e) {
    const err = /** @type {NodeJS.ErrnoException} */ (e);
    if (err.code === 'ENOENT') {
      throw fail(CODES.NOT_FOUND, `CSV 不存在：${csvPath}`, csvMissingHint(csvPath) || '先跑一次 carsim_run，或检查 runId', { path: csvPath });
    }
    throw fail(CODES.IO, `读取 CSV 失败：${csvPath}`, err.code || '', { path: csvPath });
  } finally {
    stream?.destroy();
  }
}

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {{runId?: string, csvPath?: string, limit?: number}} opts
 * @returns {Promise<{channels: string[], count: number, csvPath: string}>}
 */
export async function listChannels(cfg, opts) {
  const csvPath = opts.csvPath ? path.resolve(opts.csvPath) : resultsCsvPath(cfg, opts.runId);
  if (!(await exists(csvPath))) {
    throw fail(CODES.NOT_FOUND, `CSV 不存在：${csvPath}`, csvMissingHint(csvPath, opts.runId) || '确认 runId 对应的 Results\\<runId>\\LastRun.csv 是否已生成', {
      runId: opts.runId,
      csvPath,
    });
  }
  const header = await readCsvHeader(csvPath);
  if (header.length === 0) throw fail(CODES.PARSE_ERROR, `CSV 表头为空：${csvPath}`, '文件可能被截断', { csvPath });
  const limit = Number.isFinite(opts.limit) ? Math.max(0, Math.floor(opts.limit)) : header.length;
  return { channels: header.slice(0, limit), count: header.length, csvPath };
}

/** 统计量（仅有限值） */
function makeAcc() {
  return { n: 0, sum: 0, sumSq: 0, min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY, last: null, bad: 0 };
}

/** @param {ReturnType<typeof makeAcc>} acc @param {number} x */
function pushAcc(acc, x) {
  if (!Number.isFinite(x)) {
    acc.bad += 1;
    return;
  }
  acc.n += 1;
  acc.sum += x;
  acc.sumSq += x * x;
  if (x < acc.min) acc.min = x;
  if (x > acc.max) acc.max = x;
  acc.last = x;
}

/** @param {ReturnType<typeof makeAcc>} acc */
function accToStats(acc) {
  if (acc.n === 0) return { min: null, max: null, mean: null, last: null, rms: null };
  const mean = acc.sum / acc.n;
  return {
    min: acc.min,
    max: acc.max,
    mean,
    last: acc.last,
    rms: Math.sqrt(acc.sumSq / acc.n),
  };
}

/** 等间隔采样下标：返回恰好 n 个互不相同的下标（n<=total） */
export function sampleIndices(total, n) {
  if (total <= 0 || n <= 0) return [];
  if (n >= total) return Array.from({ length: total }, (_, i) => i);
  if (n === 1) return [0];
  const out = new Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.round((i * (total - 1)) / (n - 1));
  return out;
}

/**
 * @typedef {object} ReadResultsOptions
 * @property {string} runId
 * @property {string} [csvPath]
 * @property {string[]} [channels]
 * @property {'exact'|'contains'|'glob'} [match]
 * @property {number} [maxRows]
 * @property {number} [stride]
 * @property {boolean} [stats]
 * @property {[number, number]} [timeRange]
 * @property {boolean} [includeColumns]
 */

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {ReadResultsOptions} opts
 */
export async function readResults(cfg, opts) {
  const csvPath = opts.csvPath ? path.resolve(opts.csvPath) : resultsCsvPath(cfg, opts.runId);
  // 同一 CSV + 同一读取参数 → 复用解析结果（只读；key 里含 size+mtime，run 重写后自动失效）
  const discriminator = JSON.stringify({
    channels: opts.channels ?? null,
    maxRows: opts.maxRows ?? null,
    stride: opts.stride ?? null,
    stats: opts.stats !== false,
    timeRange: opts.timeRange ?? null,
    match: opts.match ?? null,
  });
  // 命中时返回缓存内同一份深度冻结对象（不做深拷贝：单次结果可能 40 万点）。
  return memoizeFile('readResults', csvPath, () => readResultsUncached(cfg, opts), {
    maxEntries: 16,
    discriminator,
  });
}

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {ReadResultsOptions} opts
 */
async function readResultsUncached(cfg, opts) {
  const runId = opts.runId;
  const csvPath = opts.csvPath ? path.resolve(opts.csvPath) : resultsCsvPath(cfg, runId);
  if (!(await exists(csvPath))) {
    throw fail(CODES.NOT_FOUND, `CSV 不存在：${csvPath}`, csvMissingHint(csvPath, runId) || '先跑一次 carsim_run，或核对 runId / csvPath', { runId, csvPath });
  }

  const warnings = [];
  /** @type {string[]} */
  const header = await readCsvHeader(csvPath);
  if (header.length === 0) throw fail(CODES.PARSE_ERROR, `CSV 表头为空：${csvPath}`, '文件可能被截断', { csvPath });
  if (header[0].toLowerCase() !== 'time') {
    warnings.push(`first column is "${header[0]}", expected Time`);
  }

  /** @type {Map<string, number>} */
  const colIndex = new Map();
  for (let i = 0; i < header.length; i += 1) {
    const key = header[i].toUpperCase();
    if (colIndex.has(key)) warnings.push(`duplicate column: ${header[i]} (line ignored)`);
    else colIndex.set(key, i);
  }

  const match = opts.match || 'exact';
  if (!['exact', 'contains', 'glob'].includes(match)) {
    throw fail(CODES.ARG_INVALID, `match 非法：${match}`, '可选 exact | contains | glob');
  }

  // R3：省略 channels 时不能只回 Time（主验收路径会静默丢通道）。
  // 默认取全部数值列；列太多时按 maxDefaultChannels（默认 32）截断并显式标记。
  const explicit = Array.isArray(opts.channels) && opts.channels.length > 0;
  const maxChannels = Number.isFinite(opts.maxChannels) ? Math.max(1, Math.floor(opts.maxChannels)) : 32;
  const availableChannels = header.length - 1;
  let requested;
  let channelsTruncated = false;
  if (explicit) {
    requested = opts.channels.map((c) => String(c));
  } else {
    requested = header.slice(1, 1 + maxChannels);
    if (availableChannels > requested.length) {
      channelsTruncated = true;
      warnings.push(
        `channels omitted: returned first ${requested.length} of ${availableChannels} numeric columns; pass channels to select`,
      );
    }
  }
  /** @type {Array<{query: string, column: string, index: number, isTime: boolean}>} */
  const selected = [];
  for (const query of requested) {
    if (query.toUpperCase() === 'TIME') {
      selected.push({ query, column: header[0], index: 0, isTime: true });
      continue;
    }
    const hit = header.findIndex((h, i) => i > 0 && channelMatches(h, query, match));
    if (hit < 0) {
      warnings.push(`unknown channel: ${query}`);
      continue;
    }
    if (selected.some((s) => s.index === hit)) continue;
    selected.push({ query, column: header[hit], index: hit, isTime: false });
  }
  const valueCols = selected.filter((s) => !s.isTime);
  if (selected.length === 0) {
    warnings.push('no channel matched; returning Time only');
    selected.push({ query: 'Time', column: header[0], index: 0, isTime: true });
  }

  const timeRange = Array.isArray(opts.timeRange) ? opts.timeRange.map(Number) : null;
  if (timeRange && (timeRange.length !== 2 || !timeRange.every(Number.isFinite) || timeRange[0] > timeRange[1])) {
    throw fail(CODES.ARG_INVALID, `timeRange 非法：${JSON.stringify(opts.timeRange)}`, '形如 [0, 10]，单位秒');
  }

  /** @type {number[]} */
  const times = [];
  /** @type {Map<string, number[]>} */
  const values = new Map(valueCols.map((s) => [s.column, []]));
  /** @type {Map<string, ReturnType<typeof makeAcc>>} */
  const accs = new Map(valueCols.map((s) => [s.column, makeAcc()]));

  const stream = fs.createReadStream(csvPath, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let lineNo = 0;
  let fileRows = 0;
  let badRows = 0;
  try {
    for await (const line of rl) {
      lineNo += 1;
      if (lineNo === 1) continue;
      if (line.trim() === '') continue;
      fileRows += 1;
      const fields = splitCsvLine(line);
      if (fields.length !== header.length) {
        badRows += 1;
        if (badRows <= 5) warnings.push(`row ${lineNo}: expected ${header.length} columns, got ${fields.length}`);
        if (badRows > 5) {
          // 列数不一致说明文件损坏，继续读也没意义
          break;
        }
        continue;
      }
      const t = Number(fields[0].trim());
      if (!Number.isFinite(t)) {
        badRows += 1;
        if (badRows <= 5) warnings.push(`row ${lineNo}: non-numeric Time`);
        continue;
      }
      if (timeRange && (t < timeRange[0] || t > timeRange[1])) continue;
      times.push(t);
      for (const s of selected) {
        if (s.isTime) continue;
        const raw = fields[s.index].trim();
        const x = raw === '' ? Number.NaN : Number(raw);
        values.get(s.column).push(x);
        pushAcc(accs.get(s.column), x);
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  if (badRows > 5) {
    throw fail(CODES.PARSE_ERROR, `CSV 行列数不一致（已跳过 ${badRows} 行）`, '检查 LastRun.csv 是否被截断', {
      csvPath,
      lineNo,
      badRows,
    });
  }

  const totalRows = times.length;
  const maxRowsOpt = Number.isFinite(opts.maxRows) ? Math.max(0, Math.floor(opts.maxRows)) : 500;
  const maxRows = maxRowsOpt === 0 ? Math.max(1, totalRows) : maxRowsOpt;
  let idx;
  let stride;
  if (Number.isFinite(opts.stride) && Math.floor(opts.stride) >= 1) {
    const step = Math.floor(opts.stride);
    idx = [];
    for (let i = 0; i < totalRows; i += step) idx.push(i);
    stride = step;
  } else if (totalRows <= maxRows) {
    idx = Array.from({ length: totalRows }, (_, i) => i);
    stride = 1;
  } else {
    idx = sampleIndices(totalRows, maxRows);
    stride = Math.max(1, Math.round((totalRows - 1) / Math.max(1, maxRows - 1)));
  }

  /** @type {Record<string, number[]>} */
  const data = {};
  for (const s of valueCols) {
    const arr = values.get(s.column) || [];
    data[s.column] = idx.map((i) => arr[i]);
  }

  const out = {
    runId,
    csvPath,
    rows: idx.length,
    totalRows,
    fileRows,
    stride,
    channels: ['Time', ...valueCols.map((s) => s.column)],
    time: idx.map((i) => times[i]),
    data,
    warnings,
    truncated: idx.length < totalRows,
    channelsTruncated,
    ...(opts.includeColumns ? { columns: header, columnCount: header.length } : {}),
  };
  if (opts.stats !== false) {
    /** @type {Record<string, any>} */
    const stats = {};
    for (const s of valueCols) stats[s.column] = accToStats(accs.get(s.column));
    out.stats = stats;
  }
  return out;
}

/**
 * 探测某 run 的产物路径与大小（solver.waitForResults / MCP 层共用）。
 * @param {import('../config.mjs').Config} cfg
 * @param {string} runId
 */
export async function probeRunArtifacts(cfg, runId) {
  const dir = resultsDir(cfg, runId);
  const names = { csv: 'LastRun.csv', vs: 'LastRun.vs', log: 'LastRun_log.txt', endPar: 'LastRun_end.par' };
  /** @type {Record<string, string|null>} */
  const artifacts = {};
  /** @type {Record<string, number>} */
  const sizes = {};
  /** @type {Record<string, number>} */
  const mtimes = {};
  for (const [key, file] of Object.entries(names)) {
    const p = path.join(dir, file);
    try {
      const st = await fsp.stat(p);
      artifacts[key] = st.isFile() ? p : null;
      sizes[key] = st.size;
      mtimes[key] = Math.round(st.mtimeMs);
    } catch {
      artifacts[key] = null;
      sizes[key] = 0;
      mtimes[key] = 0;
    }
  }
  const dirStat = await fsp.stat(dir).catch(() => null);
  return {
    runDir: dir,
    artifacts,
    sizes,
    mtimes,
    createdAt: dirStat ? Math.round(dirStat.birthtimeMs || dirStat.ctimeMs) : null,
  };
}

export default { listChannels, readResults, readCsvHeader, splitCsvLine, sampleIndices, probeRunArtifacts };
