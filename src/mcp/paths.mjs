/**
 * 路径工具（MCP 层最小实现）。
 *
 * 与 src/core/paths.mjs 的职责有交集，但本文件只处理「MCP 入参校验 + 锁 key 归一化」，
 * 不碰数据集解析逻辑，避免越界到 core-dev 的写范围。
 */
import path from 'node:path';
import { CODES, CarSimError } from './errors.mjs';

/** TOOL_SPEC §0.2 / DESIGN §4.2：统一 runId 正则。 */
export const RUN_ID_RE = /^Run_[A-Za-z0-9_.-]{1,76}$/;

export function normalizeDatadir(input) {
  const value = String(input || '').trim().replace(/\//g, '\\');
  const resolved = path.win32.resolve(value || '.');
  return resolved.replace(/[\\/]+$/, '');
}

export function assertRunId(runId, what = 'runId') {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId) || runId.includes('..')) {
    throw new CarSimError(
      CODES.ARG_INVALID,
      `${what} 非法：${JSON.stringify(runId)}`,
      'runId 必须匹配 ^Run_[A-Za-z0-9_.-]{1,76}$（以 Run_ 开头，禁止 .. 与路径分隔符）。',
      { runId },
    );
  }
  return runId;
}

export function isSubPath(child, parent) {
  const rel = path.resolve(parent).toLowerCase();
  const abs = path.resolve(child).toLowerCase();
  return abs === rel || abs.startsWith(rel.endsWith(path.sep) ? rel : rel + path.sep);
}
