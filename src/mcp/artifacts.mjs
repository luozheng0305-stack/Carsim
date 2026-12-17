/**
 * 长结果落盘：单条返回序列化后 > 48 KB 时，写 artifacts/reports/ 只回路径 + 摘要。
 * 对应 TOOL_SPEC §0.1 与 DESIGN §6.1 的大结果策略。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_INLINE_BYTES = 48 * 1024;

export function jsonBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function sanitize(name) {
  return String(name || 'result')
    .replace(/[^A-Za-z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96) || 'result';
}

function timestamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/** 报告目录：<artifacts>/reports。 */
export function reportsDir(cfg) {
  return path.join(cfg.artifactsDir || path.join(process.cwd(), 'artifacts'), 'reports');
}

/**
 * 生成「前 5 行」预览（不同工具结果形态不同，这里按常见结构适配）。
 */
export function previewOf(payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.time) && payload.data && typeof payload.data === 'object') {
    const rows = [];
    for (let i = 0; i < Math.min(5, payload.time.length); i += 1) {
      const row = { Time: payload.time[i] };
      for (const [ch, values] of Object.entries(payload.data)) {
        if (Array.isArray(values)) row[ch] = values[i];
      }
      rows.push(row);
    }
    return rows;
  }
  if (Array.isArray(payload.points)) return payload.points.slice(0, 5);
  if (Array.isArray(payload.datasets)) return payload.datasets.slice(0, 5);
  if (Array.isArray(payload.entries)) return payload.entries.slice(0, 5);
  if (Array.isArray(payload.params)) return payload.params.slice(0, 5);
  if (Array.isArray(payload.runs)) return payload.runs.slice(0, 5);
  try {
    return JSON.stringify(payload, null, 2).split('\n').slice(0, 5);
  } catch {
    return [String(payload)];
  }
}

const SUMMARY_KEYS = [
  'runId',
  'parPath',
  'simfilePath',
  'runDir',
  'modelPath',
  'csvPath',
  'outFile',
  'jobId',
  'logPath',
  'rows',
  'totalRows',
  'stride',
  'count',
  'total',
  't0',
  't1',
  'durationMs',
  'exitCode',
  'truncated',
  'source',
  'format',
  'lineCount',
];

/** 摘要只保留标量与小数组，避免把大数组又内联回去。 */
export function summaryOf(payload) {
  if (!payload || typeof payload !== 'object') return {};
  const summary = {};
  for (const key of SUMMARY_KEYS) {
    if (payload[key] !== undefined) summary[key] = payload[key];
  }
  for (const key of ['channels', 'columns']) {
    if (Array.isArray(payload[key])) {
      summary[key] = payload[key].slice(0, 32);
      summary[`${key}Count`] = payload[key].length;
    }
  }
  if (payload.stats && typeof payload.stats === 'object') {
    summary.statChannels = Object.keys(payload.stats).slice(0, 32);
  }
  if (Array.isArray(payload.warnings)) summary.warnings = payload.warnings.slice(0, 20);
  return summary;
}

/**
 * 超过 maxBytes 时落盘并返回截断信封；未超限原样返回。
 * @param {object} cfg
 * @param {any} payload
 * @param {{name?:string, maxBytes?:number}} [opts]
 */
export async function spillPayload(cfg, payload, opts = {}) {
  const maxBytes = opts.maxBytes ?? MAX_INLINE_BYTES;
  const bytes = jsonBytes(payload);
  if (bytes <= maxBytes) return payload;

  const dir = reportsDir(cfg);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${sanitize(opts.name || payload?.runId || 'result')}_${timestamp()}.json`);
  const text = JSON.stringify(payload, null, 2);
  await writeFile(file, text, 'utf8');
  return {
    ok: payload?.ok !== false,
    truncated: true,
    artifactPath: file,
    bytes: Buffer.byteLength(text, 'utf8'),
    inlineBytes: bytes,
    summary: summaryOf(payload),
    preview: previewOf(payload),
    note: `结果超过 ${Math.round(maxBytes / 1024)} KB，已落盘；用 artifactPath 读取完整 JSON。`,
  };
}
