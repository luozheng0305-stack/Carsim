/**
 * src/gui/state.mjs — CarSim GUI 启动状态（`Configuration\gui.state`）与索引缓存（`Configuration\index.cache`）
 *
 * 背景（实测 2026-12-15，详见 artifacts/gui-verify/REPORT.md）：
 *  - `DATADIR\Configuration\gui.state` 是纯 ASCII 文本，每行形如
 *      LastDS <Library 名>`<dataset id>`      （库名可含空格，分隔符是反引号）
 *      LastScreen <Library 名>
 *    共 206 条 LastDS + 1 条 LastScreen + CRLF 行尾（17,595 B）。
 *  - CarSim 启动时按 `LastScreen` 决定打开哪一屏、按 `LastDS <屏>` 决定该屏默认数据集；
 *    界面运行期间改这个文件无效（退出时会被覆盖），所以只能在“确认没在运行”时改。
 *  - `Configuration\index.cache` 是数据库索引缓存：若它存在但缺新 dataset 条目，CarSim 会弹
 *    死循环模态框 `Warning Message: The folder specified for this library is read only.`；
 *    启动前把它移走即触发全库重建（实测 48.7 s，Log\log.txt 出现 `Indexed whole database in …`），
 *    之后按 gui.state 正确加载目标 dataset。
 *
 * 设计约束：
 *  - DATADIR 一律走 `procs.resolveDatadir`（兼容 cfg.dataDir 与 { datadir }，默认值只有一份）；
 *    备份根取 `cfg.workDir || cfg.artifactsDir`；
 *  - 备份只增不删（`backup\gui.state.bak-<ts>`、`backup\index.cache.stale-<ts>`）；
 *  - 写文件走 `writeFileAtomic`（tmp + rename），保留原行尾风格；
 *  - 所有失败抛 `GuiError`，不抛裸栈。
 */

import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { isBrowserRunning } from './browser.mjs';
import {
  GUI_CODES,
  GuiError,
  asGuiError,
  mergeCfgOpts,
  normalizeDatadir,
  projectRootDir,
  readTextSafe,
  resolveDatadir,
  writeFileAtomic,
} from './procs.mjs';

export const GUI_STATE_REL = path.join('Configuration', 'gui.state');
export const INDEX_CACHE_REL = path.join('Configuration', 'index.cache');
export const DEFAULT_SCREEN = 'CarSim Run Control';
export const INDEX_REBUILD_WARNING = '首次打开会重建数据库索引，约 30–60 秒';

const LAST_DS_PREFIX = 'LastDS ';
const LAST_SCREEN_PREFIX = 'LastScreen ';
const DATASET_ID_RE = /^[^`\r\n]{1,160}$/;

/* ------------------------------------------------------------------ */
/* 路径解析                                                            */
/* ------------------------------------------------------------------ */

/** DATADIR：直接复用 procs.resolveDatadir（唯一实现，含 cfg.dataDir 与默认值）。 */
export function resolveDataDir(cfgOrOpts = {}) {
  return resolveDatadir(mergeCfgOpts(cfgOrOpts));
}

/** 备份根目录：cfg.workDir > cfg.artifactsDir > CARSIM_MCP_ARTIFACTS > <repo>\artifacts */
export function resolveWorkDir(cfgOrOpts = {}) {
  const opts = mergeCfgOpts(cfgOrOpts);
  const raw = opts.workDir
    || opts.artifactsDir
    || process.env.CARSIM_MCP_ARTIFACTS
    || path.join(projectRootDir(), 'artifacts');
  return normalizeDatadir(raw);
}

export function guiStatePath(cfgOrOpts = {}) {
  return path.join(resolveDataDir(cfgOrOpts), GUI_STATE_REL);
}

export function indexCachePath(cfgOrOpts = {}) {
  return path.join(resolveDataDir(cfgOrOpts), INDEX_CACHE_REL);
}

/** 本地时间戳 `yyyyMMdd-HHmmss`（备份文件名用）。 */
export function backupStamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function uniquePath(file) {
  if (!existsSync(file)) return file;
  const dir = path.dirname(file);
  const base = path.basename(file);
  for (let i = 2; i < 1000; i += 1) {
    const candidate = path.join(dir, `${base}-${i}`);
    if (!existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}`);
}

function safeSize(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/* ------------------------------------------------------------------ */
/* 解析                                                                */
/* ------------------------------------------------------------------ */

/**
 * 解析 gui.state 文本（容错：未知行原样忽略，坏行不抛）。
 * @param {string} text
 * @returns {{lines:string[], lastScreen:string|null, lastDs:Array<{library:string,id:string}>}}
 */
export function parseGuiState(text) {
  const src = typeof text === 'string' ? text : '';
  const lines = src.length ? src.split(/\r?\n/) : [];
  const lastDs = [];
  let lastScreen = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith(LAST_DS_PREFIX)) {
      const rest = trimmed.slice(LAST_DS_PREFIX.length);
      const sep = rest.lastIndexOf('`');
      if (sep >= 0) lastDs.push({ library: rest.slice(0, sep), id: rest.slice(sep + 1) });
      else lastDs.push({ library: rest, id: '' });
    } else if (trimmed.startsWith(LAST_SCREEN_PREFIX)) {
      lastScreen = trimmed.slice(LAST_SCREEN_PREFIX.length).trim();
    }
  }
  return { lines, lastScreen, lastDs };
}

/**
 * 读取 gui.state。
 * @returns {Promise<{file:string, exists:boolean, bytes:number, lastScreen:string|null,
 *   lastDs:Array<{library:string,id:string}>, datasetId:string|null, lineCount:number}>}
 */
export async function readGuiState(cfgOrOpts = {}) {
  const file = guiStatePath(cfgOrOpts);
  const exists = existsSync(file);
  const text = exists ? readTextSafe(file, 8 * 1024 * 1024) : null;
  if (exists && text === null) {
    throw new GuiError(GUI_CODES.IO, `无法读取 gui.state: ${file}`, { file }, '检查文件权限与占用');
  }
  const parsed = parseGuiState(text || '');
  const screen = parsed.lastScreen;
  const hit = screen ? parsed.lastDs.find((d) => d.library === screen) : null;
  return {
    file,
    exists,
    bytes: exists ? safeSize(file) : 0,
    lastScreen: screen,
    lastDs: parsed.lastDs,
    datasetId: hit ? hit.id : null,
    lineCount: parsed.lastDs.length,
  };
}

/* ------------------------------------------------------------------ */
/* 写入                                                                */
/* ------------------------------------------------------------------ */

/**
 * 把 `LastDS <screen>` 指向指定 run dataset，并确保 `LastScreen <screen>` 存在。
 *
 * 调用前必须确认 CarSim 没在运行（否则退出时会被覆盖）——用 `prepareGuiForDataset` 会自动挡。
 *
 * @param {object} cfgOrOpts  cfg（dataDir/workDir）或工具入参
 * @param {{runDatasetId:string, screen?:string}} [maybeOpts]
 * @returns {Promise<{file:string, backupPath:string|null, changed:boolean, previousId:string|null,
 *   screen:string, runDatasetId:string, eol:string, bytes:number}>}
 */
export async function setGuiLastDataset(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const runDatasetId = opts.runDatasetId ?? opts.datasetId;
  if (typeof runDatasetId !== 'string' || !runDatasetId.trim()) {
    throw new GuiError(GUI_CODES.ARG_INVALID, '需要 runDatasetId（例如 Run_a631f256-16f6-4786-822c-364716aa9dcc）', {
      got: runDatasetId === undefined ? null : String(runDatasetId).slice(0, 80),
    }, '传 Runs\\Run_xxx.par 去掉扩展名的 run id');
  }
  const id = runDatasetId.trim();
  if (!DATASET_ID_RE.test(id)) {
    throw new GuiError(GUI_CODES.ARG_INVALID, `runDatasetId 含非法字符（不允许反引号或换行）: ${id.slice(0, 80)}`, { runDatasetId: id.slice(0, 160) });
  }
  const screen = typeof opts.screen === 'string' && opts.screen.trim() ? opts.screen.trim() : DEFAULT_SCREEN;
  if (!DATASET_ID_RE.test(screen)) {
    throw new GuiError(GUI_CODES.ARG_INVALID, `screen 含非法字符（不允许反引号或换行）: ${screen.slice(0, 80)}`, { screen });
  }

  const file = guiStatePath(cfgOrOpts);
  const exists = existsSync(file);
  const oldText = exists ? readTextSafe(file, 8 * 1024 * 1024) : null;
  if (exists && oldText === null) {
    throw new GuiError(GUI_CODES.IO, `无法读取 gui.state: ${file}`, { file }, '检查文件权限与占用');
  }
  const base = oldText || '';
  // 行尾风格：已有 CRLF 就用 CRLF；纯 LF 保留 LF；新建文件按 Windows 惯例 CRLF。
  const eol = base.includes('\r\n') ? '\r\n' : (base.includes('\n') ? '\n' : '\r\n');

  // 备份（只增不删）
  let backupPath = null;
  if (exists) {
    const backupDir = path.join(resolveWorkDir(cfgOrOpts), 'backup');
    mkdirSync(backupDir, { recursive: true });
    backupPath = uniquePath(path.join(backupDir, `gui.state.bak-${backupStamp()}`));
    try {
      copyFileSync(file, backupPath);
    } catch (err) {
      throw new GuiError(GUI_CODES.IO, `备份 gui.state 失败: ${backupPath}`, {
        file, backupPath, err: err && err.message,
      }, '检查 backup 目录是否可写');
    }
  }

  const body = base.replace(/(?:\r\n|\n)+$/, '');
  const bodyLines = body.length ? body.split(/\r?\n/) : [];
  const dsPrefix = `${LAST_DS_PREFIX}${screen}` + '`';
  const kept = [];
  let previousId = null;
  let replaced = false;
  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (trimmed.startsWith(LAST_SCREEN_PREFIX)) continue; // 统一在末尾重写
    if (!replaced && trimmed.startsWith(dsPrefix)) {
      previousId = trimmed.slice(dsPrefix.length).trim();
      kept.push(`${dsPrefix}${id}`);
      replaced = true;
      continue;
    }
    kept.push(line);
  }
  if (!replaced) kept.push(`${dsPrefix}${id}`);
  kept.push(`${LAST_SCREEN_PREFIX}${screen}`);

  const newText = `${kept.join(eol)}${eol}`;
  if (newText !== base) {
    try {
      writeFileAtomic(file, newText, 'utf8');
    } catch (err) {
      throw asGuiError(err, GUI_CODES.IO, `写入 gui.state 失败: ${file}`);
    }
  }

  return {
    file,
    backupPath,
    changed: newText !== base,
    previousId,
    screen,
    runDatasetId: id,
    eol: eol === '\r\n' ? 'CRLF' : 'LF',
    bytes: exists && newText === base ? safeSize(file) : Buffer.byteLength(newText, 'utf8'),
  };
}

/**
 * 把 `Configuration\index.cache` 移到 backup（保留为备份，不删），迫使 CarSim 下次启动重建索引。
 * @returns {Promise<{moved:boolean, from:string, backupPath:string|null, sizeBytes:number}>}
 */
export async function invalidateIndexCache(cfgOrOpts = {}) {
  const from = indexCachePath(cfgOrOpts);
  if (!existsSync(from)) {
    return { moved: false, from, backupPath: null, sizeBytes: 0 };
  }
  const sizeBytes = safeSize(from);
  const backupDir = path.join(resolveWorkDir(cfgOrOpts), 'backup');
  let backupPath;
  try {
    mkdirSync(backupDir, { recursive: true });
    backupPath = uniquePath(path.join(backupDir, `index.cache.stale-${backupStamp()}`));
    renameSync(from, backupPath);
  } catch (err) {
    // 同卷 rename 一般可行；跨卷/占用时退化为复制 + 删除
    try {
      if (!backupPath) backupPath = uniquePath(path.join(backupDir, `index.cache.stale-${backupStamp()}`));
      copyFileSync(from, backupPath);
      rmSync(from, { force: true });
    } catch (err2) {
      throw new GuiError(GUI_CODES.IO, `移走 index.cache 失败: ${from}`, {
        from, backupPath, err: (err2 && err2.message) || (err && err.message),
      }, '关闭 CarSim 后重试，或手动删除该文件');
    }
  }
  return { moved: true, from, backupPath, sizeBytes };
}

/**
 * 一步准备“下次启动 CarSim 直接打开指定 run dataset”。
 *
 * 流程：确认 GUI 未运行 → 写 gui.state（含备份）→ 移走 index.cache（含备份）。
 *
 * @param {object} cfgOrOpts
 * @param {{runDatasetId:string, screen?:string, isRunning?:(cfg:object)=>Promise<unknown>}} [maybeOpts]
 */
export async function prepareGuiForDataset(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const runDatasetId = opts.runDatasetId ?? opts.datasetId;
  if (typeof runDatasetId !== 'string' || !runDatasetId.trim()) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'prepareGuiForDataset 需要 runDatasetId', {}, '传 Runs\\Run_xxx.par 去掉扩展名的 run id');
  }
  const screen = typeof opts.screen === 'string' && opts.screen.trim() ? opts.screen.trim() : DEFAULT_SCREEN;
  const probe = typeof opts.isRunning === 'function' ? opts.isRunning : isBrowserRunning;

  let running = null;
  try {
    running = await probe(opts);
  } catch (err) {
    throw asGuiError(err, GUI_CODES.GUI_FAILED, '无法确认 CarSim 是否在运行，已中止改写 gui.state');
  }
  if (running) {
    const pid = typeof running === 'object' ? running.pid : undefined;
    throw new GuiError(
      GUI_CODES.BUSY,
      `CarSim 正在运行${pid ? `（pid ${pid}）` : ''}，运行期间改 gui.state 无效（退出时会被覆盖）`,
      { pid: pid ?? null, datadir: resolveDataDir(opts) },
      '先关闭 CarSim 窗口（carsim_gui_status 查 pid）再重试',
    );
  }

  const guiState = await setGuiLastDataset(opts, { runDatasetId, screen });
  const indexCache = await invalidateIndexCache(opts);

  return {
    ok: true,
    runDatasetId: guiState.runDatasetId,
    screen,
    guiState,
    indexCache,
    indexRebuildExpected: true,
    warnings: [INDEX_REBUILD_WARNING],
  };
}
