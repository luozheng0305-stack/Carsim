/**
 * library.mjs — 把 MCP 派生 run 的 override「发布」为 CarSim 库内新数据集（GUI 可见可改）。
 *
 * 背景：CarSim 的 Run Control / 数据集以 <DATADIR>\<Library>\<stem>.par 组织，行级引用靠
 * `PARSFILE <相对 DATADIR 的路径>` + 紧随的 `#BlueLink<N> <显示名>`<DataSet>`<Category>` , <ShortLib>`<FileID>``。
 * MCP 的 deriveRun 把 override 副本放在 `cfg.workDir\runs\<base>\overrides\`（纯 ASCII 目录），
 * Run Control 里以绝对路径指向它们，CarSim 界面因此看不到派生后的数据集。
 *
 * 本模块把 override 复制回 DATADIR 原目录、换新 uuid id、改 DataSet 名称，并同步父文件
 * （Run Control 及更上层 override）里的 PARSFILE 相对路径与 BlueLink 的 DataSet/FileID；
 * 于是 CarSim GUI 的 Run Control 浏览器/库浏览器里出现一个独立的 Agent 数据集。
 *
 * 约束（均为实测结论）：
 * - par 文件是 cp936(GBK)。全程按 latin1 读写 Buffer，只做 ASCII 文本行替换，绝不 decode→reencode。
 * - DATADIR 既有文件只读（原数据集、原 override 一个字节都不改）；不碰 simfile.sim / Runs\animator.par。
 * - 发布幂等：清单 `cfg.workDir\runs\<runId>\published.json` 按 name 记录；同名且文件仍在 → 直接返回旧结果。
 * - 发布互斥：同一 runId 的发布在 `cfg.workDir\runs\<runId>\publish.lock`（`open(..., 'wx')`）上串行化；
 *   拿锁后重新读清单再判幂等；锁内容 {pid, startedAt, host, token}，持有者已死或超过 staleMs 的残留锁可回收，
 *   等锁超时抛 CARSIM_BUSY（语义对齐 src/mcp/locks.mjs）。
 * - 失败回滚：写阶段全程记录本次新建的文件；任一步失败（含清单写失败）删除本次已写出的新文件，
 *   避免库内留下无清单的孤儿数据集；等锁/幂等命中路径不写库文件。
 *
 * 只使用 node: 标准库。
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { assertRunId, atomicWriteFile, exists, isPidAlive, isSubPath, readJson, runParPath, stripTrailingSep, writeJson } from './paths.mjs';

export const RUN_LIBRARY = 'CarSim Run Control';
export const AGENT_CATEGORY = 'Agent';
export const MAX_PUBLISH_DEPTH = 6;

/** 定位原数据集时跳过的顶层目录（Results 下数百个 run 目录、Runs 是 Run Control 自身） */
const SKIP_TOP_DIRS = new Set(['results', 'runs', 'configuration']);
/** `PARSFILE <value>`（仅绝对路径会被改写） */
const PARSFILE_RE = /^([ \t]*PARSFILE[ \t]+)(.*\S)[ \t]*$/;
const BLUELINK_RE = /^#BlueLink\d+[ \t]/i;
/** 可打印 ASCII（0x20–0x7E），由调用方另查反引号 */
const NAME_RE = /^[\x20-\x7E]+$/;

// ---------------------------------------------------------------------------
// 行/字节工具（latin1 字符串与 Buffer 字节 1:1 对应）
// ---------------------------------------------------------------------------

function contentOf(line) {
  return line.replace(/\r?\n$/u, '');
}
function eolOf(line) {
  const m = line.match(/(\r?\n)$/u);
  return m ? m[1] : '';
}
/** 按 \n 切分并保留每行行尾（\r\n 或 \n），join('') 后与原文逐字节相等 */
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** 本地时区 `MM-dd-yyyy HH:mm:ss`（零填充） */
function formatModified(now) {
  let d;
  if (now === undefined || now === null) d = new Date();
  else if (now instanceof Date) d = now;
  else if (typeof now === 'number' || typeof now === 'string') d = new Date(now);
  else throw fail(CODES.ARG_INVALID, `now 非法：${String(now)}`, '传入 Date 或可解析的时间字符串');
  if (Number.isNaN(d.getTime())) throw fail(CODES.ARG_INVALID, `now 非法：${String(now)}`, '传入合法 Date');
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getFullYear(), 4)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** name 校验：非空、ASCII 可打印、不含反引号（反引号是 FullDataName / BlueLink 的分隔符） */
function validateName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 160) {
    throw fail(CODES.ARG_INVALID, `name 非法：${String(name)}`, '传 ASCII 可打印字符串（≤160 字符），不含反引号与换行', { name });
  }
  if (!NAME_RE.test(name) || name.includes('`') || /[\r\n]/u.test(name) || name.trim() === '') {
    throw fail(CODES.ARG_INVALID, `name 必须是 ASCII 可打印字符（非全空白）且不含反引号与换行：${JSON.stringify(name)}`, '例如 "Agent Run_xxx"；中文/反引号/控制字符不允许', { name });
  }
  return name;
}

// ---------------------------------------------------------------------------
// 元数据解析 / 行改写
// ---------------------------------------------------------------------------

/**
 * 从数据集 par 解析 Library / DataSet / Category。
 * 优先 #Library/#DataSet/#Category 行，缺失则回退 #FullDataName <Lib>`<DataSet>`<Cat>`。
 * @param {string[]} lines
 * @returns {{library:string,dataSet:string,category:string}|null}
 */
function parseDatasetMeta(lines) {
  let library;
  let dataSet;
  let category;
  for (const raw of lines) {
    const b = contentOf(raw);
    let m;
    if (library === undefined && (m = b.match(/^#Library[ \t]*:[ \t]?(.*?)[ \t]*$/u))) library = m[1];
    else if (dataSet === undefined && (m = b.match(/^#DataSet[ \t]*:[ \t]?(.*?)[ \t]*$/u))) dataSet = m[1];
    else if (category === undefined && (m = b.match(/^#Category[ \t]*:[ \t]?(.*?)[ \t]*$/u))) category = m[1];
  }
  if (library === undefined || dataSet === undefined || category === undefined) {
    for (const raw of lines) {
      const b = contentOf(raw);
      const m = b.match(/^#FullDataName[ \t]+(.*)$/u);
      if (!m) continue;
      const parts = m[1].split('`');
      if (parts.length >= 3) {
        if (library === undefined) library = parts[0];
        if (dataSet === undefined) dataSet = parts[1];
        if (category === undefined) category = parts.slice(2).join('`');
        break;
      }
    }
  }
  if (library === undefined || dataSet === undefined || category === undefined) return null;
  return { library, dataSet, category };
}

/** 子数据集：改 DataSet / FullDataName / LOG_ENTRY / FileID / Modified，其余行原样保留 */
function rewriteDatasetLines(lines, { library, category, newDataSet, newStem, modified }) {
  return lines.map((raw) => {
    const body = contentOf(raw);
    const eol = eolOf(raw);
    let nb = body;
    if (/^#FullDataName[ \t]+/u.test(body)) nb = `#FullDataName ${library}\`${newDataSet}\`${category}`;
    else if (/^LOG_ENTRY[ \t]+Used Dataset:/u.test(body)) nb = `LOG_ENTRY Used Dataset: ${library}; { ${category} } ${newDataSet}`;
    else if (/^#DataSet[ \t]*:/u.test(body)) nb = `#DataSet : ${newDataSet}`;
    else if (/^#FileID[ \t]*:/u.test(body)) nb = `#FileID  : ${newStem}`;
    else if (/^#Modified[ \t]*:/u.test(body)) nb = `#Modified: ${modified}`;
    return nb === body ? raw : nb + eol;
  });
}

/** 新 Run Control：DataSet=name / Category=Agent / FullDataName / LOG_ENTRY / FileID / Modified 同步 */
function rewriteRunControlLines(lines, { name, newId, modified }) {
  return lines.map((raw) => {
    const body = contentOf(raw);
    const eol = eolOf(raw);
    let nb = body;
    if (/^#FullDataName[ \t]+/u.test(body)) nb = `#FullDataName ${RUN_LIBRARY}\`${name}\`${AGENT_CATEGORY}`;
    else if (/^LOG_ENTRY[ \t]+Used Dataset:/u.test(body)) nb = `LOG_ENTRY Used Dataset: ${RUN_LIBRARY}; { ${AGENT_CATEGORY} } ${name}`;
    else if (/^#Library[ \t]*:/u.test(body)) nb = `#Library : ${RUN_LIBRARY}`;
    else if (/^#DataSet[ \t]*:/u.test(body)) nb = `#DataSet : ${name}`;
    else if (/^#Category[ \t]*:/u.test(body)) nb = `#Category: ${AGENT_CATEGORY}`;
    else if (/^#FileID[ \t]*:/u.test(body)) nb = `#FileID  : ${newId}`;
    else if (/^#Modified[ \t]*:/u.test(body)) nb = `#Modified: ${modified}`;
    else if (/^symbol_push[ \t]+<<id_run>>/u.test(body)) nb = body.replace(/^symbol_push[ \t]+<<id_run>>[ \t]+.*$/u, `symbol_push <<id_run>> ${newId}`);
    else if (/^DATASET_TITLE[ \t]+/u.test(body)) nb = `DATASET_TITLE ${name}`;
    else if (/^CATEGORY[ \t]+/u.test(body)) nb = `CATEGORY ${AGENT_CATEGORY}`;
    else if (/^Title[ \t]+/u.test(body)) nb = `Title ${name} <${AGENT_CATEGORY}>`;
    return nb === body ? raw : nb + eol;
  });
}

/**
 * 改写父文件里紧随被换名子数据集的那行 `#BlueLink<N> ...`：
 *   `#BlueLink<N> <显示名>`<DataSet>` <Category>`` , <ShortLib>`<FileID>`
 * （真实文件行尾没有闭合反引号，FileID 一直写到行尾或下一个反引号）
 * 只替换 <DataSet> 文本与 <FileID>，显示名/类别/ShortLib 原样保留。
 * 结构不符合预期时退化为按旧值文本替换。
 */
function rewriteBlueLink(body, info) {
  const m = body.match(/^(#BlueLink\d+[ \t]+)(.*)$/iu);
  if (!m) return body;
  const head = m[1];
  const rest = m[2];
  const sep = rest.indexOf(' , ');
  if (sep >= 0) {
    const left = rest.slice(0, sep);
    const right = rest.slice(sep + 3);
    const b1 = left.indexOf('`');
    const b2 = left.indexOf('`', b1 + 1);
    const b3 = left.indexOf('`', b2 + 1);
    const r1 = right.indexOf('`');
    if (b1 >= 0 && b2 > b1 && b3 > b2 && r1 >= 0) {
      // 真实格式行尾没有闭合反引号：` , <ShortLib>`<FileID>`（FileID 到下一个反引号或行尾）
      const r2 = right.indexOf('`', r1 + 1);
      const rEnd = r2 === -1 ? right.length : r2;
      const nl = `${left.slice(0, b1 + 1)}${info.newDataSet}${left.slice(b2, b3 + 1)}`;
      const nr = `${right.slice(0, r1 + 1)}${info.newStem}${right.slice(rEnd)}`;
      return `${head}${nl} , ${nr}`;
    }
  }
  let out = rest;
  if (info.oldDataSet) out = out.split(info.oldDataSet).join(info.newDataSet);
  if (info.oldStem) out = out.split(info.oldStem).join(info.newStem);
  return `${head}${out}`;
}

// ---------------------------------------------------------------------------
// 清单
// ---------------------------------------------------------------------------

async function loadManifest(manifestPath) {
  const raw = await readJson(manifestPath);
  const entries = raw && typeof raw === 'object' && raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries) ? raw.entries : {};
  return { version: 1, runId: raw?.runId, entries };
}

/** 旧条目仍有效（runDataset 与全部 datasets 文件都还在）→ 返回可复用的结果 */
async function reuseEntry(entry, name) {
  if (!entry || typeof entry !== 'object') return null;
  const rd = entry.runDataset;
  if (!rd || typeof rd.path !== 'string' || !Array.isArray(entry.datasets)) return null;
  if (!(await exists(rd.path))) return null;
  for (const d of entry.datasets) {
    if (!d || typeof d.path !== 'string' || !(await exists(d.path))) return null;
  }
  return {
    ok: true,
    name,
    runDataset: rd,
    datasets: entry.datasets,
    warnings: Array.isArray(entry.warnings) ? entry.warnings : [],
  };
}

// ---------------------------------------------------------------------------
// 原数据集定位 / 新 id 分配
// ---------------------------------------------------------------------------

/**
 * 在 DATADIR 下按文件名精确搜索 <stem>.par（跳过顶层 Results / Runs / Configuration），
 * 必须恰好命中 1 个。
 */
async function locateOriginal(stem, dataDir) {
  const target = `${stem}.par`.toLowerCase();
  const hits = [];
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (depth === 0 && SKIP_TOP_DIRS.has(e.name.toLowerCase())) continue;
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        await walk(path.join(dir, e.name), depth + 1);
      } else if (e.isFile() && e.name.toLowerCase() === target) {
        hits.push(path.join(dir, e.name));
      }
    }
  }
  await walk(dataDir, 0);
  if (hits.length === 0) {
    throw fail(
      CODES.NOT_FOUND,
      `找不到 override 对应的原始数据集：${stem}.par（在 ${dataDir} 下按文件名精确搜索，已跳过 Results/Runs/Configuration）`,
      '确认该 override 来自当前 CarSim 数据库，或检查 override 文件名是否被改动',
      { stem, dataDir },
    );
  }
  if (hits.length > 1) {
    throw fail(
      CODES.ARG_INVALID,
      `原始数据集 ${stem}.par 不唯一，命中 ${hits.length} 个：${hits.join(' | ')}`,
      '同名数据集会让 BlueLink/PARSFILE 指向不明，请先清理重复文件再发布',
      { stem, hits },
    );
  }
  return hits[0];
}

/** `<prefix>_<uuid4>`，prefix = 原 stem 第一个 '_' 之前 */
function prefixOf(stem) {
  const i = stem.indexOf('_');
  const p = i > 0 ? stem.slice(0, i) : stem;
  return p || 'DataSet';
}

async function allocStem(prefix, dir, reserved) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const stem = `${prefix}_${crypto.randomUUID()}`;
    const abs = path.join(dir, `${stem}.par`);
    if (!reserved.has(abs.toLowerCase()) && !(await exists(abs))) {
      reserved.add(abs.toLowerCase());
      return stem;
    }
  }
  throw fail(CODES.INTERNAL, `无法为 ${prefix} 生成唯一的数据集 id`, '重试发布');
}

// ---------------------------------------------------------------------------
// 发布级互斥锁（同一 runId 的 publish 串行化）
// ---------------------------------------------------------------------------

export const PUBLISH_LOCK_FILE = 'publish.lock';
/** 锁文件刚创建（尚未写完 JSON / 内容损坏）的宽限期：10 s 内一律视为「持有者正在写」 */
export const LOCK_CREATE_GRACE_MS = 10_000;
/** 锁 hold 超过该时长即视为残留（与 src/mcp/locks.mjs DEFAULT_STALE_MS 对齐） */
export const DEFAULT_LOCK_STALE_MS = 6 * 60 * 60 * 1000;
/** 等锁上限：同一 runId 的发布通常 < 1 s；给足 30 s 再报 CARSIM_BUSY */
export const DEFAULT_LOCK_WAIT_MS = 30_000;
export const DEFAULT_LOCK_POLL_MS = 25;

async function readPublishLock(lockFile) {
  let stat;
  try {
    stat = await fsp.stat(lockFile);
  } catch {
    return { exists: false, info: null, raw: null, mtimeMs: Number.NaN };
  }
  let raw = null;
  try {
    raw = await fsp.readFile(lockFile, 'utf8');
  } catch {
    raw = null;
  }
  let info = null;
  if (raw !== null) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') info = parsed;
    } catch {
      info = null;
    }
  }
  return { exists: true, info, raw, mtimeMs: stat.mtimeMs };
}

/** 残留判定（对齐 src/mcp/locks.mjs isStale）：解析失败看 mtime 宽限；pid 已死或超时 → 残留 */
function isPublishLockStale(parsed, staleMs) {
  const info = parsed?.info;
  if (!info) {
    if (!Number.isFinite(parsed?.mtimeMs)) return true;
    return Date.now() - Number(parsed.mtimeMs) > LOCK_CREATE_GRACE_MS;
  }
  if (!isPidAlive(Number(info.pid))) return true;
  const startedAt = Number(info.startedAt);
  if (!Number.isFinite(startedAt)) return true;
  return Date.now() - startedAt > staleMs;
}

/** 原生 O_EXCL 建锁：先 open('wx') 再写完整 JSON；已存在返回 false */
async function tryCreatePublishLock(lockFile, payload) {
  let fh;
  try {
    fh = await fsp.open(lockFile, 'wx');
  } catch (err) {
    if (err?.code === 'EEXIST') return false;
    throw fail(CODES.IO, `发布锁创建失败：${lockFile}`, err?.code || '检查 workDir 的写权限', { path: lockFile, errno: err?.code });
  }
  try {
    await fh.writeFile(`${JSON.stringify(payload)}\n`, 'utf8');
    return true;
  } catch (err) {
    await fh.close().catch(() => {});
    fh = null;
    await fsp.rm(lockFile, { force: true }).catch(() => {});
    throw fail(CODES.IO, `发布锁写入失败：${lockFile}`, err?.code || '检查 workDir 的磁盘空间与权限', { path: lockFile, errno: err?.code });
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 回收残留锁：删除前再读一次确认内容/mtime 未变（防止误删别人刚抢到的锁） */
async function reclaimPublishLock(lockFile, staleMs) {
  const first = await readPublishLock(lockFile);
  if (!first.exists) return true;
  if (!isPublishLockStale(first, staleMs)) return false;
  try {
    const again = await readPublishLock(lockFile);
    if (!again.exists) return true;
    if (again.raw !== first.raw) return false;
    if (again.raw === null && again.mtimeMs !== first.mtimeMs) return false;
    await fsp.unlink(lockFile);
    return true;
  } catch (err) {
    return err?.code === 'ENOENT';
  }
}

/**
 * 获取发布锁：失败短暂重试并等待持有者释放；残留锁（pid 已死 / 超时 / 损坏且过宽限期）自动回收；
 * 等待超时抛 CARSIM_BUSY（detail 带 lockFile 与占用者信息）。
 * @returns {Promise<{path:string, token:string, release: () => Promise<void>}>}
 */
async function acquirePublishLock(lockFile, { runId, name, waitMs, staleMs, pollMs }) {
  await fsp.mkdir(path.dirname(lockFile), { recursive: true });
  const token = crypto.randomUUID();
  const payload = {
    purpose: 'publish',
    pid: process.pid,
    runId,
    name,
    startedAt: Date.now(),
    host: os.hostname(),
    token,
  };
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (await tryCreatePublishLock(lockFile, payload)) {
      let released = false;
      return {
        path: lockFile,
        token,
        release: async () => {
          if (released) return;
          released = true;
          try {
            const parsed = await readPublishLock(lockFile);
            if (!parsed.exists) return;
            // 只删自己的锁（token 匹配）；锁内容损坏时也按自己的清理（本进程刚创建）
            if (!parsed.info || parsed.info.token === token) await fsp.unlink(lockFile);
          } catch {
            /* 已被回收/删除 */
          }
        },
      };
    }
    const parsed = await readPublishLock(lockFile);
    if (!parsed.exists) continue; // 锁刚被释放：立即重试创建
    if (isPublishLockStale(parsed, staleMs) && (await reclaimPublishLock(lockFile, staleMs))) continue;
    const holder = parsed.info;
    if (Date.now() >= deadline) {
      const who = holder
        ? `pid=${holder.pid ?? '?'} runId=${holder.runId ?? '?'} name=${holder.name ?? '?'} startedAt=${holder.startedAt ?? '?'}`
        : `无法解析的锁内容（pid 未知，持有者可能正在写锁文件）`;
      throw fail(
        CODES.BUSY,
        `发布锁被占用：${lockFile}（${who}）`,
        '同一 runId 的发布正在进行：等占用者结束后重试；占用进程已死的残留锁会在下次调用时自动回收',
        {
          lockFile,
          holder: holder || null,
          waitMs,
          staleMs,
          ...(holder ? { pid: holder.pid ?? null, startedAt: holder.startedAt ?? null, holderRunId: holder.runId ?? null } : {}),
        },
      );
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

// ---------------------------------------------------------------------------
// 发布
// ---------------------------------------------------------------------------

/**
 * 递归处理一个文件里的 PARSFILE 行：
 * - 相对路径（相对 DATADIR）原样保留；
 * - 绝对路径且位于 cfg.workDir 之下 → 递归发布 override，改写为相对 DATADIR 的新路径，
 *   并同步紧随其后的 #BlueLink 行（DataSet 文本 + 行尾 FileID）；
 * - 绝对路径且位于 cfg.dataDir 之下 → 仅改写为相对 DATADIR 的路径（不换名）；
 * - 其余绝对路径 → 保留并记 warning。
 */
async function rewriteIncludes(lines, depth, state) {
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    const raw = out[i];
    const body = contentOf(raw);
    const m = body.match(PARSFILE_RE);
    if (!m) continue;
    const value = m[2].trim();
    if (!path.isAbsolute(value)) continue; // 相对 include 原样保留
    const abs = path.resolve(value);
    if (isSubPath(abs, state.workDir)) {
      const child = await prepareOverride(abs, depth + 1, state);
      out[i] = `${m[1]}${child.relPath}${eolOf(raw)}`;
      for (let j = i + 1; j < out.length; j++) {
        const bj = contentOf(out[j]);
        if (PARSFILE_RE.test(bj)) break;
        if (BLUELINK_RE.test(bj)) {
          const rewritten = rewriteBlueLink(bj, {
            newDataSet: child.dataSet,
            newStem: child.fileId,
            oldDataSet: child.originalDataSet,
            oldStem: child.originalStem,
          });
          if (rewritten !== bj) out[j] = rewritten + eolOf(out[j]);
          break;
        }
      }
      continue;
    }
    if (isSubPath(abs, state.dataDir) && abs.toLowerCase() !== path.resolve(state.dataDir).toLowerCase()) {
      out[i] = `${m[1]}${path.relative(state.dataDir, abs)}${eolOf(raw)}`;
      continue;
    }
    state.warnings.push(`PARSFILE 指向 CarSim 数据库外的绝对路径，未改写：${value}`);
  }
  return out;
}

/**
 * 读取一个 override、分配新 id、递归处理其 include、生成待写文件。
 * 先注册到 state.bySource 再递归，因此环形引用（A→B→A）不会无限展开。
 * @returns {Promise<Record<string, any>>} 内部记录
 */
async function prepareOverride(srcPath, depth, state) {
  const absSrc = path.resolve(srcPath);
  const key = absSrc.toLowerCase();
  const existing = state.bySource.get(key);
  if (existing) return existing;
  if (depth > MAX_PUBLISH_DEPTH) {
    throw fail(CODES.ARG_INVALID, `override 递归发布超过上限 ${MAX_PUBLISH_DEPTH} 层：${absSrc}`, '检查 override 的 PARSFILE 是否异常嵌套', {
      sourceOverride: absSrc,
      depth,
    });
  }

  let buf;
  try {
    buf = await fsp.readFile(absSrc);
  } catch (e) {
    const err = /** @type {NodeJS.ErrnoException} */ (e);
    if (err.code === 'ENOENT') {
      throw fail(CODES.NOT_FOUND, `override 文件不存在：${absSrc}`, 'Run Control 的 PARSFILE 指向了不存在的 override，请重新派生该 run', {
        sourceOverride: absSrc,
      });
    }
    throw fail(CODES.IO, `读取 override 失败：${absSrc}`, err.code || '', { sourceOverride: absSrc, errno: err.code });
  }
  const lines = splitLines(buf.toString('latin1'));
  const meta = parseDatasetMeta(lines);
  if (!meta) {
    throw fail(CODES.PARSE_ERROR, `无法从 override 解析数据集元数据（#Library/#DataSet/#Category 或 #FullDataName）：${absSrc}`, '确认文件是 CarSim par 格式', {
      sourceOverride: absSrc,
    });
  }

  const origStem = path.basename(absSrc, path.extname(absSrc));
  const originalPath = await locateOriginal(origStem, state.dataDir);
  const fileId = await allocStem(prefixOf(origStem), path.dirname(originalPath), state.reserved);
  const newPath = path.join(path.dirname(originalPath), `${fileId}.par`);
  const newDataSet = `${meta.dataSet} [${state.name}]`;

  const rec = {
    id: fileId,
    path: newPath,
    relPath: path.relative(state.dataDir, newPath),
    library: meta.library,
    category: meta.category,
    dataSet: newDataSet,
    fileId,
    sourceOverride: absSrc,
    original: originalPath,
    // 内部字段（不对外返回）
    originalDataSet: meta.dataSet,
    originalStem: origStem,
  };
  state.bySource.set(key, rec);
  state.datasets.push(rec);

  const withIncludes = await rewriteIncludes(lines, depth, state);
  const rewritten = rewriteDatasetLines(withIncludes, {
    library: meta.library,
    category: meta.category,
    newDataSet,
    newStem: fileId,
    modified: state.modified,
  });
  state.pending.push({ path: newPath, buffer: Buffer.from(rewritten.join(''), 'latin1') });
  return rec;
}

/** 公开字段视图（剥掉内部字段） */
function publicDataset(rec) {
  return {
    id: rec.id,
    path: rec.path,
    relPath: rec.relPath,
    library: rec.library,
    category: rec.category,
    dataSet: rec.dataSet,
    fileId: rec.fileId,
    sourceOverride: rec.sourceOverride,
    original: rec.original,
  };
}

/**
 * 把一次派生 run 发布为 CarSim 库内可见的新数据集：
 *  - 新 Run Control 数据集 `Runs\Run_<uuid>.par`（DataSet = name，Category = Agent）；
 *  - 源 Run Control 的绝对 include（位于 cfg.workDir 下的 override）递归发布为原目录下的
 *    `<prefix>_<uuid>.par`，并改写父文件 PARSFILE 为相对 DATADIR 路径、同步 BlueLink。
 *
 * @param {import('../config.mjs').Config} cfg
 * @param {string} runId 源 run（`cfg.dataDir\Runs\<runId>.par` 必须存在）
 * @param {{name?: string, now?: Date|string|number, lockWaitMs?: number, lockStaleMs?: number, lockPollMs?: number, __io?: any}} [opts]
 *   name 默认 `Agent ${runId}`（ASCII 可打印、不含反引号）；now 决定 `#Modified`（本地时区）。
 *   lockWaitMs/lockStaleMs/lockPollMs 可调锁等待/残留判定（默认 30 s / 6 h / 25 ms）；__io 仅测试注入写函数。
 * @returns {Promise<{
 *   ok: true, name: string,
 *   runDataset: {id:string,path:string,relPath:string,library:string,category:string,dataSet:string,fileId:string},
 *   datasets: Array<{id:string,path:string,relPath:string,library:string,category:string,dataSet:string,fileId:string,sourceOverride:string,original:string}>,
 *   warnings: string[]
 * }>}
 */
export async function publishRunToLibrary(cfg, runId, opts = {}) {
  if (!cfg || typeof cfg.dataDir !== 'string' || typeof cfg.workDir !== 'string') {
    throw fail(CODES.ARG_INVALID, 'publishRunToLibrary 需要 cfg.dataDir 与 cfg.workDir', '传入 resolveConfig() 的结果');
  }
  const id = assertRunId(runId);
  const o = opts && typeof opts === 'object' ? opts : {};
  const name = validateName(o.name === undefined ? `Agent ${id}` : o.name);
  const modified = formatModified(o.now);

  const dataDir = stripTrailingSep(cfg.dataDir);
  const workDir = stripTrailingSep(cfg.workDir);
  const runDir = path.join(workDir, 'runs', id);
  const manifestPath = path.join(runDir, 'published.json');
  const lockFile = path.join(runDir, PUBLISH_LOCK_FILE);

  // 幂等快路径：同名条目且文件仍在 → 直接返回旧结果（不建锁、不写任何文件）
  const preManifest = await loadManifest(manifestPath);
  const preReused = await reuseEntry(preManifest.entries[name], name);
  if (preReused) return preReused;

  // publish 级互斥：同一 runId 的发布串行化（拿锁 → 重读清单再判幂等 → 写文件/清单 → 释放锁）
  const lockWaitMs = Number.isFinite(o.lockWaitMs) ? Math.max(0, o.lockWaitMs) : DEFAULT_LOCK_WAIT_MS;
  const lockStaleMs = Number.isFinite(o.lockStaleMs) ? Math.max(0, o.lockStaleMs) : DEFAULT_LOCK_STALE_MS;
  const lockPollMs = Number.isFinite(o.lockPollMs) ? Math.max(1, o.lockPollMs) : DEFAULT_LOCK_POLL_MS;
  const lock = await acquirePublishLock(lockFile, { runId: id, name, waitMs: lockWaitMs, staleMs: lockStaleMs, pollMs: lockPollMs });
  try {
    return await publishUnderLock(cfg, { id, name, modified, dataDir, workDir, manifestPath, o });
  } finally {
    await lock.release();
  }
}

/**
 * 持锁执行发布：重读清单判幂等 → 构造并写库文件（失败回滚）→ 写清单。
 * @param {import('../config.mjs').Config} cfg
 * @param {{id:string, name:string, modified:string, dataDir:string, workDir:string, manifestPath:string, o:any}} ctx
 */
async function publishUnderLock(cfg, { id, name, modified, dataDir, workDir, manifestPath, o }) {
  // 拿到锁后重新读清单再走幂等判定（等锁期间别的调用可能已完成同名发布）
  const manifest = await loadManifest(manifestPath);
  const reused = await reuseEntry(manifest.entries[name], name);
  if (reused) return reused;

  // 仅测试注入：opts.__io 可替换 atomicWriteFile / writeJson（默认用 paths.mjs 的实现）
  const io = o.__io && typeof o.__io === 'object' ? o.__io : {};
  const doAtomicWrite = typeof io.atomicWriteFile === 'function' ? io.atomicWriteFile : atomicWriteFile;
  const doWriteJson = typeof io.writeJson === 'function' ? io.writeJson : writeJson;

  const runSrcPath = runParPath(cfg, id);
  let runBuf;
  try {
    runBuf = await fsp.readFile(runSrcPath);
  } catch (e) {
    const err = /** @type {NodeJS.ErrnoException} */ (e);
    if (err.code === 'ENOENT') {
      throw fail(CODES.NOT_FOUND, `Run Control 数据集不存在：${runSrcPath}`, '先完成一次 carsim_run 或确认 runId 正确', { runId: id, path: runSrcPath });
    }
    throw fail(CODES.IO, `读取 Run Control 失败：${runSrcPath}`, err.code || '', { runId: id, errno: err.code });
  }

  const state = {
    dataDir,
    workDir,
    name,
    modified,
    warnings: [],
    bySource: new Map(),
    datasets: [],
    pending: [],
    reserved: new Set(),
  };

  const runLines = splitLines(runBuf.toString('latin1'));
  const runIdNew = `Run_${crypto.randomUUID()}`;
  const runNewPath = path.join(dataDir, 'Runs', `${runIdNew}.par`);
  state.reserved.add(runNewPath.toLowerCase());
  const runWithIncludes = await rewriteIncludes(runLines, 0, state);
  const runRewritten = rewriteRunControlLines(runWithIncludes, { name, newId: runIdNew, modified });
  state.pending.push({ path: runNewPath, buffer: Buffer.from(runRewritten.join(''), 'latin1') });

  // 提交前校验：全部内容已在内存里算好；若目标已存在则拒绝覆盖（此时尚未写任何文件）
  for (const p of state.pending) {
    if (!isSubPath(p.path, dataDir)) {
      throw fail(CODES.INTERNAL, `待写文件越出 DATADIR：${p.path}`, '内部路径校验失败', { path: p.path });
    }
    if (await exists(p.path)) {
      throw fail(CODES.IO, `发布目标文件已存在，拒绝覆盖：${p.path}`, '重试发布（新 uuid 会重新分配）', { path: p.path });
    }
  }

  // 提交：写库文件 + 写清单；记录本次新建的文件，任一步失败（含清单写）都回滚删除
  const written = [];
  try {
    for (const p of state.pending) {
      await doAtomicWrite(p.path, p.buffer);
      written.push(p.path);
    }
    const runDataset = {
      id: runIdNew,
      path: runNewPath,
      relPath: path.relative(dataDir, runNewPath),
      library: RUN_LIBRARY,
      category: AGENT_CATEGORY,
      dataSet: name,
      fileId: runIdNew,
    };
    const datasets = state.datasets.map(publicDataset);
    const entry = { name, runDataset, datasets, warnings: state.warnings };
    manifest.entries[name] = entry;
    await doWriteJson(manifestPath, { version: 1, runId: id, updatedAt: new Date().toISOString(), entries: manifest.entries });

    return { ok: true, name, runDataset, datasets, warnings: state.warnings };
  } catch (err) {
    // 回滚：本次写出的都是新建 uuid 文件（清单尚未落盘），逐个删除，避免库内留下无清单的孤儿数据集
    const rollbackFailures = [];
    for (const p of written.reverse()) {
      try {
        await fsp.rm(p, { force: true });
      } catch (e) {
        rollbackFailures.push({ path: p, errno: e?.code || String(e) });
      }
    }
    if (rollbackFailures.length && err && typeof err === 'object') {
      try {
        err.rollbackFailures = rollbackFailures;
      } catch {
        /* 只读错误对象忽略 */
      }
    }
    throw err;
  }
}

export default { publishRunToLibrary, RUN_LIBRARY, AGENT_CATEGORY, MAX_PUBLISH_DEPTH, PUBLISH_LOCK_FILE };
