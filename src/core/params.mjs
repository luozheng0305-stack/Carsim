/**
 * LastRun_end.par 参数表解析（`NAME VALUE ; unit ! doc`）。DESIGN §12.4 组合关系。
 *
 * 真实夹具统计（Run_moose_fwd50_50）：3582 行、1462 条参数、其中 537 条无索引标量
 * （TOOL_SPEC `total: 537` 即此口径）、925 条带 `(1)` / `(1,1)` 索引。
 * 续行（行首空白）与 `!` 说明不产生新条目；`SET_UNITS NAME UNIT ;` 记为单位指令。
 */
import { CODES, fail } from './errors.mjs';
import { memoizeFile } from './cache.mjs';
import { parsePar } from './par.mjs';

/** 行锚定：名字 + 可选索引 + 至少一个空白 + 非空值 */
const ENTRY_RE = /^([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?[ \t]+(\S.*)$/u;
const COMMENT_RE = /^[!;*#]/u;

/**
 * 值 + `; unit ! doc` → 三段。
 * @param {string} rest
 */
function splitValueUnitDoc(rest) {
  let body = rest;
  let doc = '';
  let unit = '';
  const bang = indexOfDoc(body);
  if (bang >= 0) {
    doc = body.slice(bang + 1).trim();
    body = body.slice(0, bang);
  }
  const semi = body.indexOf(';');
  if (semi >= 0) {
    const after = body.slice(semi + 1);
    body = body.slice(0, semi);
    if (doc === '') {
      // 无 `!` 时，`;` 之后若含 `!` 已在上面切掉；这里剩下的全是单位
      unit = after.trim();
    } else {
      // `; unit ! doc`：单位在 `;` 与 `!` 之间；after 已不含 doc
      unit = after.trim().replace(/\s*!\s*$/u, '').trim();
    }
  }
  return { value: body.trim(), unit, doc };
}

/** 找 `!` 说明起点：行首或前一个字符是空白/分号 */
function indexOfDoc(s) {
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] !== '!') continue;
    if (i === 0 || /\s|;/u.test(s[i - 1])) return i;
  }
  return -1;
}

/** 数值化：`On`/`Auto`/空 → null；纯数字或 `-1.2e3` → number */
export function numericValueOf(value) {
  const s = String(value ?? '').trim();
  if (s === '') return null;
  // 形如 "1 2 3" 的多值不数值化，避免误判
  if (/\s/u.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * @typedef {object} EndParam
 * @property {string} name        不含索引的名字（TSTEP / A_CAMBER）
 * @property {string} indexedName 原始名字（A_CAMBER(1,1)）
 * @property {string|null} index  括号内文本，无索引为 null
 * @property {string} value       值原文（去空白）
 * @property {number|null} numericValue
 * @property {string} unit        `;` 之后、`!` 之前的单位（可空）
 * @property {string} doc         `!` 之后的说明（可空）
 * @property {number} lineNo      1-based
 * @property {boolean} isSetUnits 是否为 `SET_UNITS ...` 单位指令
 * @property {number|null} duplicateOf 同 indexedName 首次出现的行号
 */

/**
 * 解析 end.par 全文。
 * @param {string} text
 * @returns {{rows: EndParam[], stats: {lines: number, total: number, scalar: number, indexed: number, setUnits: number}}}
 */
export function parseEndParams(text) {
  const doc = parsePar(text);
  /** @type {EndParam[]} */
  const rows = [];
  /** @type {Map<string, number>} */
  const firstLine = new Map();
  let setUnits = 0;

  for (const line of doc.lines) {
    if (line.raw.trim() === '' || COMMENT_RE.test(line.raw)) continue;

    // 续行（行首空白）：真实文里是 doc 的延续，如
    //   `                      ! set IPRINT = 0 for debug (TSTEP_WRITE = T_DT) [L]`
    // 不产生新条目，只把文本追加到上一条的 doc。
    if (/^\s/u.test(line.raw)) {
      const prev = rows[rows.length - 1];
      const text = line.raw.trim().replace(/^!\s*/u, '').trim();
      if (prev && text) prev.doc = prev.doc ? `${prev.doc} ${text}` : text;
      continue;
    }

    const m = ENTRY_RE.exec(line.raw);
    if (!m) continue;

    let name = `${m[1]}${m[2] || ''}`;
    let valuePart = m[3];
    let isSetUnits = false;

    if (name === 'SET_UNITS') {
      // SET_UNITS NAME(1) km/h ;
      const inner = /^([A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?)[ \t]+(\S.*)$/u.exec(valuePart);
      if (!inner) continue;
      isSetUnits = true;
      setUnits += 1;
      const split = /^([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?$/u.exec(inner[1]);
      if (!split) continue;
      name = split[1];
      valuePart = `${split[2] || ''} ${inner[2]}`.trim();
      // 单位指令的 "值" 实际是单位；统一走下面的解析
      const u = /^(\S+)/u.exec(inner[2]);
      const indexedName = `${name}${split[2] || ''}`;
      rows.push({
        name,
        indexedName,
        // SET_UNITS 行本身无索引（统计口径与 537 条标量一致），索引只体现在 indexedName
        index: null,
        value: '',
        numericValue: null,
        unit: u ? u[1] : '',
        doc: '',
        lineNo: line.lineNo,
        isSetUnits,
        duplicateOf: firstLine.get(indexedName) ?? null,
      });
      if (!firstLine.has(indexedName)) firstLine.set(indexedName, line.lineNo);
      continue;
    }

    const split = /^([A-Za-z_][A-Za-z0-9_]*)(\([^)]*\))?$/u.exec(name);
    const index = split && split[2] ? split[2].slice(1, -1) : null;
    const parsed = splitValueUnitDoc(valuePart);
    const indexedName = split ? `${split[1]}${split[2] || ''}` : name;
    const row = {
      name: split ? split[1] : name,
      indexedName,
      index,
      value: parsed.value,
      numericValue: numericValueOf(parsed.value),
      unit: parsed.unit,
      doc: parsed.doc,
      lineNo: line.lineNo,
      isSetUnits,
      duplicateOf: firstLine.get(indexedName) ?? null,
    };
    if (!firstLine.has(indexedName)) firstLine.set(indexedName, line.lineNo);
    rows.push(row);
  }

  const scalar = rows.filter((r) => r.index === null).length;
  return {
    rows,
    stats: { lines: doc.lineCount, total: rows.length, scalar, indexed: rows.length - scalar, setUnits },
  };
}

/**
 * 读取并解析 end.par 文件。带进程内缓存（size+mtime 变了才重解析）。
 * @param {string} filePath
 */
export async function readEndParams(filePath) {
  // 返回缓存内同一份深度冻结结构（rows 及其 entry 都不可就地改；要改先拷贝）
  return memoizeFile('endPar', filePath, async () => {
    const { readUtf8 } = await import('./paths.mjs');
    return parseEndParams(await readUtf8(filePath));
  }, { maxEntries: 32 });
}

/**
 * 按名匹配：exact（默认，去 `(idx)` 比较）/ contains / glob（`*` `?`）。
 * 索引形式 `A_CAMBER(1,1)` 只在 exact 时按 indexedName 精确匹配。
 * @param {EndParam[]} rows
 * @param {string[]} names 空数组/undefined = 全部
 * @param {{match?: 'exact'|'contains'|'glob', ci?: boolean}} [opts]
 */
export function findEndParams(rows, names, opts = {}) {
  const { match = 'exact', ci = true } = opts;
  const list = Array.isArray(names) ? names.filter((n) => String(n ?? '').trim() !== '') : [];
  if (list.length === 0) return rows.slice();
  const norm = (s) => (ci ? String(s).toUpperCase() : String(s));
  const patterns = list.map((n) => {
    const raw = norm(n).trim();
    if (match === 'glob') {
      const escaped = raw.replace(/[.+^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*').replace(/\?/gu, '.');
      return new RegExp(`^${escaped}$`, ci ? 'iu' : 'u');
    }
    return raw;
  });
  return rows.filter((row) => {
    const candidates = [norm(row.name), norm(row.indexedName)];
    return patterns.some((p) => {
      if (p instanceof RegExp) return candidates.some((c) => p.test(c));
      if (match === 'contains') return candidates.some((c) => c.includes(p));
      return candidates.some((c) => c === p);
    });
  });
}

/** 单个参数按名取（先 exact，再 contains 兜底） */
export function getEndParam(rows, name) {
  const exact = findEndParams(rows, [name], { match: 'exact' });
  if (exact.length > 0) return exact[0];
  return findEndParams(rows, [name], { match: 'contains' })[0];
}

/**
 * 校验参数名是否存在（set_params 前置检查用）。
 * @param {EndParam[]} rows
 * @param {string[]} names
 */
export function assertKnownParams(rows, names) {
  const unknown = [];
  for (const n of names || []) {
    if (findEndParams(rows, [n], { match: 'exact' }).length === 0) unknown.push(String(n));
  }
  if (unknown.length > 0) {
    throw fail(CODES.ARG_INVALID, `未知参数：${unknown.join(', ')}`, '先用 carsim_get_params(source:"end", match:"contains") 查真实参数名', {
      unknown,
    });
  }
  return true;
}

export default {
  parseEndParams,
  readEndParams,
  findEndParams,
  getEndParam,
  assertKnownParams,
  numericValueOf,
};
