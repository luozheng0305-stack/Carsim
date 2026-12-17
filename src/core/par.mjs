/**
 * CarSim par / simfile 解析、修改、序列化。DESIGN §12.4。
 *
 * 设计要点：
 * - 每个 ParLine 保存 raw 原文，serialize(parse(x)) 逐字节还原（golden invariant）。
 * - setParam 只替换「值」区间，保留键名、间距、`; unit ! doc` 后缀与行序。
 * - `#` `*` `!` `;` 开头视为注释/指令，不参与参数匹配。
 * - PARSFILE 首行为文件头（directive），带值的 PARSFILE 为 include。
 */
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { memoizeFile } from './cache.mjs';
import { atomicWriteFile, readUtf8 } from './paths.mjs';

/**
 * @typedef {'entry'|'include'|'macro'|'directive'|'comment'|'blank'} ParKind
 * @typedef {object} ParLine
 * @property {string} raw        不含换行的原文
 * @property {number} lineNo     1-based
 * @property {ParKind} kind
 * @property {string} keyword    首 token（entry/include/directive）；macro 为 SET_MACRO
 * @property {string} value      值（entry/include/macro）
 * @property {string} suffix     值之后的原文（含 `; unit ! doc`）
 * @property {string} keyRaw     键名到值之间的原文（含空白）
 * @property {string} [macroName] SET_MACRO 的 `$(NAME)$`
 * @property {string} [includeRel] PARSFILE 的相对路径
 * @property {string} [upper]     keyword 大写缓存
 */

/**
 * @typedef {object} ParDoc
 * @property {'par'|'simfile'} format
 * @property {string} name
 * @property {ParLine[]} lines
 * @property {'\r\n'|'\n'} eol
 * @property {boolean} hasBom
 * @property {number} lineCount
 */

const COMMENT_RE = /^\s*[#*!;]/u;
const STRUCTURAL_KEYS = new Set(['PARSFILE', 'MODEL_LAYOUT', 'PRODUCT_NAME', 'SIMFILE', 'END']);
const DIRECTIVE_KEYS = new Set(['SIMFILE', 'END']);

/** @param {string} text */
export function detectFormat(text) {
  const s = String(text ?? '').replace(/^\uFEFF/u, '');
  for (const line of s.split(/\r?\n/u)) {
    const t = line.trim();
    if (t === '') continue;
    if (t.toUpperCase() === 'SIMFILE') return 'simfile';
    if (t.toUpperCase() === 'SET_MACRO') return 'simfile';
    return 'par';
  }
  return 'par';
}

/** 找 `;` / `!` 注释起点（前面必须是空白或行首） */
function findCommentStart(body) {
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (c !== ';' && c !== '!') continue;
    if (i === 0 || /\s/u.test(body[i - 1])) return i;
  }
  return -1;
}

/**
 * 拆分「键后 rest」为 value/suffix。
 * @param {string} raw
 * @param {number} afterKeyIdx
 */
function splitValue(raw, afterKeyIdx) {
  const rest = raw.slice(afterKeyIdx);
  const lead = /^\s*/u.exec(rest)[0];
  const bodyStart = afterKeyIdx + lead.length;
  const body = raw.slice(bodyStart);
  if (body === '') return { keyRaw: raw, value: '', suffix: '' };
  const c = findCommentStart(body);
  let end = c >= 0 ? c : body.length;
  while (end > 0 && /\s/u.test(body[end - 1])) end -= 1;
  return { keyRaw: raw.slice(0, bodyStart), value: body.slice(0, end), suffix: raw.slice(bodyStart + end) };
}

/**
 * @param {string} raw
 * @param {number} lineNo
 * @returns {ParLine}
 */
export function parseLine(raw, lineNo) {
  const base = { raw, lineNo, keyword: '', value: '', suffix: '', keyRaw: raw };
  if (raw.trim() === '') return { ...base, kind: 'blank' };
  if (COMMENT_RE.test(raw)) {
    const m = /^\s*(\S+)/u.exec(raw);
    return { ...base, kind: 'comment', keyword: m ? m[1] : '' };
  }
  const m = /^(\s*)(\S+)([\s\S]*)$/u.exec(raw);
  if (!m) return { ...base, kind: 'comment' };
  const [, , keyword, rest] = m;
  const afterKeyIdx = raw.length - rest.length;
  const upper = keyword.toUpperCase();
  const upperField = { upper };

  if (upper === 'SET_MACRO') {
    const trimmed = rest.trim();
    const parts = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed);
    const macroName = parts ? parts[1] : '';
    const value = parts && parts[2] !== undefined ? parts[2].trim() : '';
    const valueIdx = macroName ? raw.indexOf(macroName) + macroName.length : raw.length;
    const { keyRaw, suffix } = splitValue(raw, valueIdx);
    return { ...base, kind: 'macro', keyword, ...upperField, macroName, value, keyRaw, suffix };
  }

  if (upper === 'PARSFILE') {
    const trimmed = rest.trim();
    if (trimmed === '') return { ...base, kind: 'directive', keyword, ...upperField, value: '' };
    const v = splitValue(raw, afterKeyIdx);
    return { ...base, kind: 'include', keyword, ...upperField, value: v.value, keyRaw: v.keyRaw, suffix: v.suffix, includeRel: v.value };
  }

  if (DIRECTIVE_KEYS.has(upper)) {
    const v = splitValue(raw, afterKeyIdx);
    return { ...base, kind: 'directive', keyword, ...upperField, value: v.value, keyRaw: v.keyRaw, suffix: v.suffix };
  }

  const v = splitValue(raw, afterKeyIdx);
  return { ...base, kind: 'entry', keyword, ...upperField, value: v.value, keyRaw: v.keyRaw, suffix: v.suffix };
}

/**
 * @param {string} text
 * @param {{name?: string}} [opts]
 * @returns {ParDoc}
 */
export function parsePar(text, opts = {}) {
  const src = String(text ?? '');
  const hasBom = src.charCodeAt(0) === 0xfeff;
  const body = hasBom ? src.slice(1) : src;
  const eol = body.includes('\r\n') ? '\r\n' : '\n';
  const rawLines = body.split(/\r\n|\n/u);
  const lines = rawLines.map((raw, i) => parseLine(raw, i + 1));
  const endsWithEol = rawLines.length > 1 && rawLines[rawLines.length - 1] === '';
  const lineCount = endsWithEol ? rawLines.length - 1 : rawLines.length;
  return {
    format: detectFormat(body),
    name: opts.name ? path.basename(opts.name) : '',
    lines,
    eol,
    hasBom,
    lineCount,
  };
}

/**
 * 只负责 parse；includes 的存在性由 MCP 层 stat（队长裁决）。
 *
 * 带进程内缓存：返回的 doc 视为**只读**（get_params / parammap 只读；
 * 要改写请用 parsePar(text) 自己拿新对象），key 绑定 size+mtime。
 * @param {string} filePath
 * @returns {Promise<ParDoc>}
 */
export async function readParFile(filePath) {
  return memoizeFile('parDoc', filePath, async () => {
    const text = await readUtf8(filePath);
    return parsePar(text, { name: filePath });
  }, { maxEntries: 64 });
}

/** @param {ParDoc} doc */
export function serializePar(doc) {
  return `${doc.hasBom ? '\uFEFF' : ''}${doc.lines.map((l) => l.raw).join(doc.eol)}`;
}

/**
 * @param {string} filePath
 * @param {ParDoc} doc
 */
export async function writeParFile(filePath, doc) {
  await atomicWriteFile(filePath, serializePar(doc));
}

/** @param {ParDoc} doc */
export function cloneDoc(doc) {
  return { ...doc, lines: doc.lines.map((l) => ({ ...l })) };
}

/** 重新编号（插入/删除后） */
function renumber(doc) {
  doc.lines.forEach((l, i) => {
    l.lineNo = i + 1;
  });
  const endsWithEol = doc.lines.length > 0 && doc.lines[doc.lines.length - 1].raw === '';
  doc.lineCount = endsWithEol ? doc.lines.length - 1 : doc.lines.length;
  return doc;
}

const MACRO_NAME_RE = /^\$\(([^)]+)\)\$$/u;

/** `$(OUTPUT_PATH)$` → `OUTPUT_PATH` */
export function normalizeMacroName(name) {
  const s = String(name ?? '').trim();
  const m = MACRO_NAME_RE.exec(s);
  return m ? m[1] : s;
}

/** @param {ParLine} line */
function lineNames(line) {
  const names = new Set();
  if (line.keyword) names.add(line.keyword.toUpperCase());
  if (line.macroName) {
    names.add(line.macroName.toUpperCase());
    names.add(normalizeMacroName(line.macroName).toUpperCase());
  }
  return names;
}

/**
 * @param {ParDoc} doc
 * @param {string} [name] 省略/空串 = 全部非注释行
 * @param {{ci?: boolean, all?: boolean, limit?: number}} [opts]
 * @returns {{entries: ParLine[], total: number, truncated: boolean}}
 */
export function getEntries(doc, name, opts = {}) {
  const { ci = true, all = true, limit = Number.POSITIVE_INFINITY } = opts;
  const want = name === undefined || name === null ? '' : String(name).trim();
  const wantKey = ci ? want.toUpperCase() : want;
  const matched = doc.lines.filter((l) => {
    if (l.kind === 'comment' || l.kind === 'blank') return false;
    if (want === '') return true;
    const names = lineNames(l);
    if (ci) {
      for (const n of names) if (n === wantKey) return true;
      return false;
    }
    if (l.keyword === want) return true;
    if (l.macroName && (l.macroName === want || normalizeMacroName(l.macroName) === want)) return true;
    return false;
  });
  if (!all) return { entries: matched.slice(0, 1), total: matched.length, truncated: false };
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : matched.length;
  const entries = matched.slice(0, max);
  return { entries, total: matched.length, truncated: matched.length > entries.length };
}

/**
 * @param {ParDoc} doc
 * @param {string} name
 * @param {{ci?: boolean}} [opts]
 * @returns {ParLine|undefined}
 */
export function getParam(doc, name, opts = {}) {
  return getEntries(doc, name, { ...opts, all: false }).entries[0];
}

/** 设置某个 line 的值，保留 keyRaw/suffix */
function applyValue(line, value) {
  const from = line.value;
  line.value = String(value);
  if (line.kind === 'macro') {
    line.raw = `${line.keyRaw}${line.value}${line.suffix}`;
  } else {
    line.raw = `${line.keyRaw}${line.value}${line.suffix}`;
  }
  return { name: line.macroName || line.keyword, from, to: line.value, lineNo: line.lineNo };
}

/**
 * Upsert 参数。返回新 doc（不修改入参）。
 * @param {ParDoc} doc
 * @param {string} name
 * @param {string|number} value
 * @param {{createIfMissing?: boolean, allowStructural?: boolean, ci?: boolean}} [opts]
 * @returns {{doc: ParDoc, change: {name:string,from:string|null,to:string,lineNo:number}, changes: Array<any>}}
 */
export function setParam(doc, name, value, opts = {}) {
  const { createIfMissing = true, allowStructural = false, ci = true } = opts;
  const key = String(name ?? '').trim();
  if (!key) throw fail(CODES.ARG_INVALID, '参数名不能为空', '例如 TSTEP / SPEED_TARGET_CONSTANT');
  if (value === undefined || value === null || String(value).includes('\n') || String(value).includes('\r')) {
    throw fail(CODES.ARG_INVALID, `参数值非法：${String(value)}`, '值必须是单行字符串或数字');
  }
  const upper = key.toUpperCase();
  const structural = STRUCTURAL_KEYS.has(upper);
  if (structural && !allowStructural) {
    throw fail(CODES.ARG_INVALID, `结构键不允许修改：${key}`, '如确需修改，传 allowStructural:true');
  }

  const out = cloneDoc(doc);
  const wantKey = ci ? upper : key;
  const macroKey = ci ? upper : key;
  const matches = out.lines.filter((l) => {
    if (l.kind === 'comment' || l.kind === 'blank') return false;
    if (l.kind === 'macro') {
      const n1 = ci ? l.macroName.toUpperCase() : l.macroName;
      const n2 = ci ? normalizeMacroName(l.macroName).toUpperCase() : normalizeMacroName(l.macroName);
      return n1 === macroKey || n2 === macroKey || (ci ? l.keyword.toUpperCase() : l.keyword) === wantKey;
    }
    const kw = ci ? l.keyword.toUpperCase() : l.keyword;
    return kw === wantKey;
  });

  const changes = matches.map((l) => applyValue(l, value));
  if (changes.length > 0) {
    return { doc: out, change: changes[0], changes };
  }
  if (!createIfMissing) {
    throw fail(CODES.NOT_FOUND, `参数不存在：${key}`, '先 get_params(source:"end") 确认键名，或允许 createIfMissing');
  }

  const raw = `${key} ${String(value)}`;
  const newLine = parseLine(raw, 1);
  let insertAt = out.lines.findIndex((l) => l.kind === 'directive' && l.keyword.toUpperCase() === 'END');
  if (insertAt < 0) {
    insertAt = out.lines.length;
    if (insertAt > 0 && out.lines[insertAt - 1].raw === '') insertAt -= 1;
  }
  out.lines.splice(insertAt, 0, newLine);
  renumber(out);
  const change = { name: key, from: null, to: String(value), lineNo: insertAt + 1 };
  return { doc: out, change, changes: [change] };
}

/**
 * include 行重写为绝对路径。
 * @param {ParDoc} doc
 * @param {string|RegExp|((raw:string, line:ParLine)=>boolean)} matcher
 * @param {string} newPath
 * @returns {{doc: ParDoc, change: {name:string,from:string,to:string,lineNo:number}|null}}
 */
export function replaceInclude(doc, matcher, newPath) {
  const out = cloneDoc(doc);
  let fn;
  if (typeof matcher === 'function') fn = matcher;
  else if (matcher instanceof RegExp) fn = (raw) => matcher.test(raw);
  else {
    const needle = String(matcher).toLowerCase();
    fn = (raw) => raw.toLowerCase().includes(needle);
  }
  for (const line of out.lines) {
    if (line.kind !== 'include') continue;
    if (!fn(line.raw, line)) continue;
    const from = line.value;
    line.value = String(newPath);
    line.includeRel = line.value;
    line.raw = `${line.keyRaw}${line.value}${line.suffix}`;
    return { doc: out, change: { name: 'PARSFILE', from, to: line.value, lineNo: line.lineNo } };
  }
  return { doc: out, change: null };
}

/**
 * @param {ParDoc} doc
 * @returns {{category?: string, title?: string, fullName?: string}}
 */
export function getDatasetIdentity(doc) {
  /** @type {{category?: string, title?: string, fullName?: string}} */
  const out = {};
  for (const line of doc.lines) {
    if (line.kind === 'entry') {
      const k = line.keyword.toUpperCase();
      if (k === 'CATEGORY' && out.category === undefined) out.category = line.value;
      if (k === 'DATASET_TITLE' && out.title === undefined) out.title = line.value;
    } else if (line.kind === 'comment') {
      const m = /^\s*#FullDataName\s+([\s\S]*)$/u.exec(line.raw);
      if (m && out.fullName === undefined) out.fullName = m[1].trim();
    }
  }
  return out;
}

/**
 * 所有宏：`$(NAME)$` → value。
 * @param {ParDoc} doc
 * @returns {Record<string,string>}
 */
export function getMacros(doc) {
  /** @type {Record<string,string>} */
  const out = {};
  for (const line of doc.lines) {
    if (line.kind === 'macro' && line.macroName) out[line.macroName] = line.value;
  }
  return out;
}

/**
 * 宏替换：`$(NAME)$`，keys 可带或不带 `$()`；支持递归一次。
 * @param {string} text
 * @param {Record<string,string>} values
 */
export function replaceMacros(text, values) {
  const map = new Map();
  for (const [k, v] of Object.entries(values || {})) {
    map.set(normalizeMacroName(k).toUpperCase(), String(v));
  }
  let out = String(text);
  for (let pass = 0; pass < 4; pass += 1) {
    const next = out.replace(/\$\(([^)]+)\)\$/gu, (whole, name) => {
      const v = map.get(String(name).toUpperCase());
      return v === undefined ? whole : v;
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * @param {ParDoc} doc
 * @returns {Array<{rel:string, lineNo:number, raw:string}>}
 */
export function listIncludes(doc) {
  return doc.lines
    .filter((l) => l.kind === 'include')
    .map((l) => ({ rel: l.value, lineNo: l.lineNo, raw: l.raw }));
}

export default {
  detectFormat,
  parsePar,
  parseLine,
  readParFile,
  serializePar,
  writeParFile,
  getEntries,
  getParam,
  setParam,
  replaceInclude,
  getDatasetIdentity,
  getMacros,
  replaceMacros,
  listIncludes,
  cloneDoc,
};
