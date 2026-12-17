/**
 * 参数归属解析：沿 PARSFILE include 图走查，回答「这个参数到底定义在哪个数据集里」。
 *
 * 背景：CarSim 的参数经常不在 run/procedure/vehicle 这三个 CarSim「数据集」里，而在二级嵌套子数据集
 * （如 M_SU/AREA_AERO 分别在 Vehicles\Sprung_Mass\SprMass_*.par、Aerodynamics\Aero_Main\Aero_*.par）。
 * 静态归属表必然写错，这里改成从目标 par 出发的真实图走查，结果可解释（relPath + depth + docKind）。
 *
 * 约束：
 *   - 循环安全：A→B→A 用 visited 集合截断；
 *   - 跳过 Results\ / Runs\ 下的 par（那是运行产物，不是数据集）；
 *   - 只索引 `^[A-Za-z_]\w*` 形态的参数行（include/macro/comment/blank/directive 全部忽略）；
 *   - 深度与文件数双上限，命中上限时 truncated:true，不静默截断。
 */
import path from 'node:path';

import { CODES } from './errors.mjs';
import { loadCore } from './modules.mjs';

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_LIMIT = 300;
const SKIP_DIRS = new Set(['results', 'runs']);
const DOC_KIND = {
  aerodynamics: 'aerodynamics',
  animator: 'animator',
  brakes: 'brakes',
  control: 'control',
  engine_mounts: 'engine_mounts',
  powertrain: 'powertrain',
  procedures: 'procedure',
  roads: 'road',
  runs: 'run',
  steering: 'steering',
  suspensions: 'suspension',
  tires: 'tire',
  vehicles: 'vehicle',
};

/** DATADIR 相对路径（统一反斜杠，CarSim 风格）。 */
export function toRel(cfg, absPath) {
  const rel = path.relative(cfg.dataDir, absPath);
  return rel.split(path.sep).join('\\');
}

function relSegments(rel) {
  return rel.split(/[\\/]+/u).filter(Boolean);
}

function docKindOf(rel) {
  const seg = relSegments(rel);
  if (seg.length === 0) return 'unknown';
  return DOC_KIND[seg[0].toLowerCase()] || seg[0].toLowerCase();
}

/** 参数值拆成 value / unit / doc（`NAME VALUE ; unit ! 说明`）。 */
function splitValue(raw) {
  let rest = String(raw ?? '');
  let doc = null;
  const bang = rest.indexOf('!');
  if (bang >= 0) {
    doc = rest.slice(bang + 1).trim() || null;
    rest = rest.slice(0, bang);
  }
  let unit = null;
  const semi = rest.indexOf(';');
  if (semi >= 0) {
    unit = rest.slice(semi + 1).trim() || null;
    rest = rest.slice(0, semi);
  }
  const value = rest.trim();
  const num = Number(value);
  return { value, unit, doc, numericValue: value !== '' && Number.isFinite(num) ? num : null };
}

function resolveRoot(cfg, ref) {
  const raw = String(ref || '').trim();
  if (!raw) throw new Error('buildParamIndex 需要 rootParPath 或 runId');
  if (/[\\/]/u.test(raw) || /\.par$/iu.test(raw)) {
    const abs = path.isAbsolute(raw) ? raw : path.join(cfg.dataDir, raw);
    return { absPath: abs, relPath: toRel(cfg, abs) };
  }
  const abs = path.join(cfg.dataDir, 'Runs', `${raw}.par`);
  return { absPath: abs, relPath: toRel(cfg, abs) };
}

function resolveInclude(cfg, fromAbs, rel) {
  const clean = String(rel || '').trim().replace(/^"|"$/gu, '');
  if (!clean) return null;
  if (path.isAbsolute(clean)) return path.normalize(clean);
  // CarSim 的 PARSFILE 相对路径以 DATADIR 为基准（与 core/derive 一致）。
  return path.normalize(path.join(cfg.dataDir, clean));
}

function shouldSkip(rel) {
  const seg = relSegments(rel);
  return seg.length > 0 && SKIP_DIRS.has(seg[0].toLowerCase());
}

/**
 * 从 root 出发建参数索引。
 * @returns {Promise<{root:{relPath:string,absPath:string},files:Array,params:Array,index:Map<string,Array>,
 *   count:number,truncated:boolean,maxDepth:number,limit:number,skipped:Array,warnings:Array}>}
 */
export async function buildParamIndex(cfg, ref, opts = {}) {
  const maxDepth = Number.isInteger(opts.maxDepth) ? opts.maxDepth : DEFAULT_MAX_DEPTH;
  const limit = Number.isInteger(opts.limit) ? opts.limit : DEFAULT_LIMIT;
  const par = await loadCore('par');
  const root = resolveRoot(cfg, ref);
  const files = [];
  const params = [];
  const index = new Map();
  const skipped = [];
  const warnings = [];
  const visited = new Set();
  let truncated = false;

  const queue = [{ absPath: root.absPath, relPath: root.relPath, depth: 0 }];
  while (queue.length > 0) {
    if (files.length >= limit) {
      truncated = true;
      warnings.push(`文件数达到上限 ${limit}，剩余 include 未展开（可用 limit 调大）。`);
      break;
    }
    const job = queue.shift();
    const key = job.absPath.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);

    let doc;
    try {
      doc = await par.readParFile(job.absPath);
    } catch (err) {
      skipped.push({ relPath: job.relPath, reason: err?.code || 'CARSIM_IO', message: err?.message || String(err) });
      continue;
    }

    const entryCount = { entry: 0 };
    for (const line of doc?.lines || []) {
      if (line.kind !== 'entry') continue;
      const name = String(line.keyword || '');
      if (!/^[A-Za-z_]\w*/u.test(name)) continue;
      const parsed = splitValue(line.value);
      const hit = {
        name,
        ...parsed,
        lineNo: line.lineNo,
        relPath: job.relPath,
        absPath: job.absPath,
        depth: job.depth,
        docKind: docKindOf(job.relPath),
      };
      params.push(hit);
      const upper = name.toUpperCase();
      if (!index.has(upper)) index.set(upper, []);
      index.get(upper).push(hit);
      entryCount.entry += 1;
    }
    files.push({ relPath: job.relPath, depth: job.depth, entries: entryCount.entry, docKind: docKindOf(job.relPath) });

    if (job.depth >= maxDepth) {
      const hasInclude = (doc?.lines || []).some((l) => l.kind === 'include');
      if (hasInclude) {
        truncated = true;
        warnings.push(`深度达到上限 maxDepth=${maxDepth}，${job.relPath} 的子 include 未展开。`);
      }
      continue;
    }
    for (const inc of (typeof par.listIncludes === 'function' ? par.listIncludes(doc) : []) || []) {
      const absPath = resolveInclude(cfg, job.absPath, inc.rel);
      if (!absPath) continue;
      const relPath = toRel(cfg, absPath);
      if (shouldSkip(relPath)) {
        skipped.push({ relPath, reason: 'CARSIM_SKIPPED_PRODUCT_DIR' });
        continue;
      }
      queue.push({ absPath, relPath, depth: job.depth + 1 });
    }
  }

  return {
    root,
    files,
    params,
    index,
    count: params.length,
    fileCount: files.length,
    truncated,
    maxDepth,
    limit,
    skipped,
    warnings,
  };
}

/**
 * root → target 的 include 链（root 在 [0]）。core.derive 的 target:'file' 只能改一级 include，
 * 所以 MCP 层需要这条链来逐层复制副本（M_SU 在 run→Vehicle→SprMass 的第 3 层）。
 * 找不到返回 null；循环安全（visited）。
 */
export async function findIncludeChain(cfg, rootRef, targetRef) {
  const par = await loadCore('par');
  const root = resolveRoot(cfg, rootRef);
  const targetAbs = path.isAbsolute(String(targetRef))
    ? path.normalize(String(targetRef))
    : path.normalize(path.join(cfg.dataDir, String(targetRef)));
  const want = targetAbs.toLowerCase();
  const queue = [{ absPath: root.absPath, relPath: root.relPath, chain: [{ absPath: root.absPath, relPath: root.relPath }] }];
  const visited = new Set();
  while (queue.length > 0) {
    const job = queue.shift();
    const key = job.absPath.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);
    if (key === want) return job.chain;
    let doc;
    try {
      doc = await par.readParFile(job.absPath);
    } catch {
      continue;
    }
    for (const inc of par.listIncludes(doc) || []) {
      const absPath = resolveInclude(cfg, job.absPath, inc.rel);
      if (!absPath) continue;
      const relPath = toRel(cfg, absPath);
      if (shouldSkip(relPath)) continue;
      queue.push({ absPath, relPath, chain: [...job.chain, { absPath, relPath }] });
    }
  }
  return null;
}

/** 大小写不敏感查找（CarSim 参数名不区分大小写）。 */export function lookupParam(indexData, name, opts = {}) {
  if (!indexData || !name) return [];
  const key = String(name).toUpperCase();
  if (opts.exact !== false) return indexData.index.get(key) || [];
  const out = [];
  for (const [k, hits] of indexData.index) {
    if (k.includes(key)) out.push(...hits);
  }
  return out;
}

/** 找「参数到底在哪」：返回 foundIn/values/suggest/hint；找不到返回 null。 */
export function describeParam(indexData, name) {
  const hits = lookupParam(indexData, name);
  if (hits.length === 0) return null;
  const first = hits[0];
  const values = hits.map((h) => ({
    name: h.name,
    value: h.value,
    unit: h.unit,
    doc: h.doc,
    numericValue: h.numericValue,
    lineNo: h.lineNo,
    relPath: h.relPath,
    depth: h.depth,
    docKind: h.docKind,
  }));
  return {
    foundIn: { relPath: first.relPath, depth: first.depth, docKind: first.docKind },
    suggest: { target: 'file', parPath: first.relPath },
    values,
    hint:
      `该参数定义在 \`${first.relPath}\`（第 ${first.depth} 层 include，${first.docKind} 数据集），` +
      `用 {target:'file', parPath:'${first.relPath}'} 读写。`,
  };
}

/** get_params/set_params/run_sweep 共用：把 NOT_FOUND 补成「在图里的位置 + 建议 target」。 */
export async function enrichNotFound(cfg, ref, err, name) {
  if (!err || err.code !== CODES.NOT_FOUND) return err;
  let indexData;
  try {
    indexData = await buildParamIndex(cfg, ref);
  } catch {
    return err;
  }
  const desc = describeParam(indexData, name);
  if (!desc) return err;
  err.detail = { ...(err.detail || {}), foundIn: desc.foundIn, suggest: desc.suggest };
  err.hint = desc.hint;
  return err;
}

export default {
  buildParamIndex,
  lookupParam,
  describeParam,
  enrichNotFound,
  toRel,
};
