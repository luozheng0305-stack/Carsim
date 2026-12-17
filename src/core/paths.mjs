/**
 * 路径、runId 校验与文件工具。DESIGN §12.3。
 * 只使用 node: 标准库；全链路支持中文路径。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { randomBytes } from 'node:crypto';
import { CODES, fail } from './errors.mjs';

/** runId 唯一正则（队长裁决 2026-12-13：{1,76}） */
export const RUN_ID_RE = /^Run_[A-Za-z0-9_.-]{1,76}$/;
/** CarSim 数据集名（允许空格，例如 GUI 生成的 "Run_EV Moose fwd50_50" 只用于读/扫描） */
export const DATASET_NAME_RE = /^[^\\/:*?"<>|\r\n]{1,200}$/;

/** 去尾部分隔符，保留根 */
export function stripTrailingSep(p) {
  const resolved = path.resolve(String(p));
  const s = resolved.replace(/[\\/]+$/u, '');
  return s === '' ? resolved : s;
}

/** 比较键：Windows 大小写不敏感 */
export function pathKey(p) {
  return stripTrailingSep(p).toLowerCase();
}

/**
 * 规范 DATADIR：绝对、去尾斜杠。只在需要比较时忽略大小写。
 * @param {string} p
 */
export function normalizeDatadir(p) {
  if (typeof p !== 'string' || p.trim() === '') {
    throw fail(CODES.ARG_INVALID, 'datadir 不能为空', '传入绝对路径，例如 C:\\Users\\luozh\\Desktop\\carsim_data');
  }
  return stripTrailingSep(p);
}

/** @param {string} runId */
export function assertRunId(runId) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId) || runId.includes('..')) {
    throw fail(
      CODES.ARG_INVALID,
      `runId 非法：${String(runId)}`,
      '必须匹配 ^Run_[A-Za-z0-9_.-]{1,76}$，且不含 .. 与路径分隔符',
    );
  }
  return runId;
}

/**
 * Run_<base>_mcp001（base 已带 Run_ 前缀时自动去重）
 * @param {string} base
 * @param {number} [n]
 */
export function makeRunId(base, n = 1) {
  const raw = String(base ?? '').trim();
  if (!raw) throw fail(CODES.ARG_INVALID, 'makeRunId 需要非空 base', '例如 Run_moose_fwd50_50');
  const clean = raw.replace(/^Run_/u, '').replace(/[^A-Za-z0-9_.-]/gu, '_');
  const suffix = `_mcp${String(Math.max(1, Number(n) || 1)).padStart(3, '0')}`;
  const id = `Run_${clean}${suffix}`;
  return assertRunId(id);
}

/** @param {import('../config.mjs').Config} cfg @param {string} runId */
export function resultsDir(cfg, runId) {
  return path.join(cfg.dataDir, 'Results', assertRunId(runId));
}

/** @param {import('../config.mjs').Config} cfg @param {string} runId */
export function runParPath(cfg, runId) {
  return path.join(cfg.dataDir, 'Runs', `${assertRunId(runId)}.par`);
}

/** @param {import('../config.mjs').Config} cfg @param {string} runId */
export function resultsCsvPath(cfg, runId) {
  return path.join(resultsDir(cfg, runId), 'LastRun.csv');
}

/** @param {import('../config.mjs').Config} cfg @param {string} runId */
export function resultsLogPath(cfg, runId) {
  return path.join(resultsDir(cfg, runId), 'LastRun_log.txt');
}

/** 组件名安全化（artifact 子目录） */
function safeSegment(seg, what) {
  const s = String(seg ?? '');
  if (!s || s.includes('..') || /[\\/]/u.test(s) || /[\r\n]/u.test(s)) {
    throw fail(CODES.ARG_INVALID, `${what} 非法：${s}`, '只允许单层目录名，不含路径分隔符或 ..');
  }
  return s;
}

/**
 * artifacts/<kind>/<id>，自动建目录。
 * @param {import('../config.mjs').Config} cfg
 * @param {string} kind
 * @param {string} id
 * @returns {Promise<string>}
 */
export async function artifactDir(cfg, kind, id) {
  const dir = path.join(cfg.artifactsDir, safeSegment(kind, 'kind'), safeSegment(id, 'id'));
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

/** artifacts/kind/id 不建目录 */
export function artifactPath(cfg, kind, id) {
  return path.join(cfg.artifactsDir, safeSegment(kind, 'kind'), safeSegment(id, 'id'));
}

/** 子路径判断（Windows 大小写不敏感） */
export function isSubPath(child, parent) {
  const c = path.resolve(String(child));
  const p = path.resolve(String(parent));
  const rel = path.relative(p, c);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return !rel.startsWith('..');
}

/** 防越界写 */
export function assertInside(child, parent, what = 'path') {
  if (!isSubPath(child, parent)) {
    throw fail(CODES.ARG_INVALID, `${what} 越界：${child}`, `必须位于 ${parent} 之下`);
  }
  return path.resolve(String(child));
}

/** @returns {Promise<boolean>} */
export async function exists(p) {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/** @returns {boolean} */
export function existsSync(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** 读 UTF-8 文本；不存在 → CARSIM_NOT_FOUND */
export async function readUtf8(filePath) {
  const shown = String(filePath).length > 260 ? `${String(filePath).slice(0, 260)}…` : filePath;
  try {
    return await fsp.readFile(filePath, 'utf8');
  } catch (e) {
    const err = /** @type {NodeJS.ErrnoException} */ (e);
    if (err.code === 'ENOENT') {
      throw fail(CODES.NOT_FOUND, `文件不存在：${shown}`, '先用 carsim_list_datasets 找可用数据集', { path: shown });
    }
    throw fail(CODES.IO, `读取失败：${shown}`, err.code || '', { path: shown, errno: err.code });
  }
}

/**
 * 原子写：同目录临时文件 + rename。UTF-8，无 BOM（由调用方决定文本内容）。
 * @param {string} filePath
 * @param {string|Uint8Array} data
 */
export async function atomicWriteFile(filePath, data) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  try {
    await fsp.writeFile(tmp, data, typeof data === 'string' ? 'utf8' : undefined);
    await fsp.rename(tmp, filePath);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    const err = /** @type {NodeJS.ErrnoException} */ (e);
    throw fail(CODES.IO, `写入失败：${filePath}`, err.code || '', { path: filePath, errno: err.code });
  }
}

/** 读文件末尾 N 字节（UTF-8 解码） */
export async function tailFile(filePath, maxBytes = 4096) {
  let fh;
  try {
    fh = await fsp.open(filePath, 'r');
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(Math.min(maxBytes, size));
    await fh.read(buf, 0, buf.length, start);
    return buf.toString('utf8');
  } catch {
    return '';
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** tail：保留最后 n 行，每行截断 maxLen */
export function tailLines(text, n = 20, maxLen = 400) {
  if (!text) return [];
  const lines = String(text).split(/\r?\n/u).filter((l, i, arr) => !(i === arr.length - 1 && l === ''));
  return lines.slice(-n).map((l) => (l.length > maxLen ? `${l.slice(0, maxLen)}…` : l));
}

/** @returns {Promise<any|null>} */
export async function readJson(filePath) {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export async function writeJson(filePath, value) {
  await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/** 进程是否存活 */
export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return /** @type {NodeJS.ErrnoException} */ (e).code === 'EPERM';
  }
}

/** 临时目录（系统 temp，前缀固定） */
export async function makeTempDir(prefix = 'carsim-mcp-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeDir(p) {
  await fsp.rm(p, { recursive: true, force: true }).catch(() => {});
}

export default {
  RUN_ID_RE,
  normalizeDatadir,
  assertRunId,
  makeRunId,
  resultsDir,
  runParPath,
  artifactDir,
  artifactPath,
  isSubPath,
  assertInside,
  exists,
  readUtf8,
  atomicWriteFile,
  tailFile,
  tailLines,
  isPidAlive,
  makeTempDir,
};
