/**
 * 派生 run：在副本上改参数，不动 base。DESIGN §12.7、TOOL_SPEC §5。
 *
 * 布局：
 *   <DATADIR>\Runs\<newRunId>.par                       新 run control（include 改写为绝对路径）
 *   <artifacts>\runs\<newRunId>\overrides\<name>.par    被改的目标数据集副本
 *   <artifacts>\runs\<newRunId>\provenance.json         来源、改动、时间
 */
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import {
  artifactPath,
  assertRunId,
  atomicWriteFile,
  exists,
  makeRunId,
  readUtf8,
  runParPath,
  writeJson,
} from './paths.mjs';
import { getEntries, listIncludes, parsePar, serializePar, setParam } from './par.mjs';

const TARGET_DIRS = { procedure: 'Procedures', vehicle: 'Vehicles' };

/** 数据集相对引用 → 绝对（CarSim 的 PARSFILE 相对 DATADIR 根） */
export function resolveDatasetRef(cfg, ref) {
  const s = String(ref ?? '').trim();
  if (!s) throw fail(CODES.ARG_INVALID, '空的 PARSFILE 路径', '检查 par 文件是否被截断');
  return path.isAbsolute(s) ? path.normalize(s) : path.resolve(cfg.dataDir, s);
}

/** 数据集归属判定：只认 TARGET_DIRS 映射与 CarSim 自述的 #FullDataName，不猜文件名。 */
function datasetMatches(cfg, absPath, target) {
  const dir = TARGET_DIRS[target];
  if (!dir) return false;
  const want = dir.toLowerCase();
  const parts = path.resolve(absPath).split(/[\\/]+/u).filter(Boolean);
  if (parts.some((p) => p.toLowerCase() === want)) return true;

  // 派生 run 的 override 副本：目录名是 overrides，归属记录在该 run 的 provenance.json
  const parent = path.dirname(absPath);
  if (path.basename(parent).toLowerCase() === 'overrides') {
    const runId = path.basename(path.dirname(parent));
    const candidates = [
      path.join(cfg.workDir || cfg.artifactsDir, 'runs', runId, 'provenance.json'),
      path.join(artifactPath(cfg, 'runs', runId), 'provenance.json'),
    ];
    for (const p of candidates) {
      try {
        const prov = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (prov && prov.target === target) return true;
      } catch {
        /* 继续试下一个位置或回落到数据集自述 */
      }
    }
  }

  // CarSim 数据集头部自述：`#FullDataName Procedures`名称`分类`（首段即数据集目录）
  try {
    const fd = fs.openSync(absPath, 'r');
    try {
      const buf = Buffer.alloc(4096);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const head = buf.subarray(0, n).toString('utf8');
      const m = /^#FullDataName\s+([^`\r\n]+)/imu.exec(head);
      if (m && m[1].trim().toLowerCase() === want) return true;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    /* 文件不存在时只能靠目录/provenance 判定 */
  }
  return false;
}

/** 在 doc 里定位目标 include（procedure/vehicle/file） */
function findInclude(doc, target, cfg, parPath) {
  const includes = listIncludes(doc);
  if (target === 'file') {
    const want = path.resolve(String(parPath));
    return includes.find((inc) => path.resolve(resolveDatasetRef(cfg, inc.rel)).toLowerCase() === want.toLowerCase()) || null;
  }
  const dir = TARGET_DIRS[target];
  const needle = `${dir}\\`.toLowerCase();
  const alt = `${dir}/`.toLowerCase();
  return (
    includes.find((inc) => {
      const lower = String(inc.rel).toLowerCase();
      // 形态 1：DATADIR 相对形式 `PARSFILE Procedures\...`
      if (lower.startsWith(needle) || lower.startsWith(alt) || lower.includes(`\\${needle}`) || lower.includes(`/${alt}`)) return true;
      // 形态 2：派生 run 的绝对 include（override 副本 / DATADIR 绝对路径）
      return datasetMatches(cfg, resolveDatasetRef(cfg, inc.rel), target);
    }) || null
  );
}

/** 记入 par 的来源注释：相对形式保留原样，绝对形式还原为语义数据集名 */
function derivedFromLabel(target, inc, targetAbs) {
  const rel = String(inc.rel ?? '');
  if (!path.isAbsolute(rel)) return rel.trim();
  return `${TARGET_DIRS[target]}\\${path.basename(targetAbs)}`;
}

/** 同名但带索引的键（CarSim 的 “当前索引” 语义）：唯一命中才替换 */
export function resolveParamKey(doc, key) {
  const exact = getEntries(doc, key, { all: false });
  if (exact.entries.length > 0) return key;
  const upper = String(key).toUpperCase();
  if (upper.includes('(')) return key;
  const candidates = doc.lines.filter(
    (l) => l.kind === 'entry' && String(l.keyword).toUpperCase().startsWith(`${upper}(`),
  );
  const uniq = [...new Set(candidates.map((l) => l.keyword))];
  if (uniq.length === 1) return uniq[0];
  if (uniq.length > 1) {
    throw fail(CODES.ARG_INVALID, `参数名有歧义：${key}`, `请用带索引的全名之一：${uniq.slice(0, 8).join(', ')}`, { key, candidates: uniq });
  }
  return key;
}

/** 找第一个可用的 newRunId */
async function pickNewRunId(cfg, baseId, suffix) {
  const baseClean = String(baseId).replace(/^Run_/u, '');
  if (suffix) {
    const safe = String(suffix).replace(/[^A-Za-z0-9_.-]/gu, '_').slice(0, 40);
    return assertRunId(`Run_${baseClean}_${safe}`);
  }
  for (let n = 1; n <= 999; n += 1) {
    const id = makeRunId(baseClean, n);
    if (await exists(runParPath(cfg, id))) continue;
    if (await exists(artifactPath(cfg, 'runs', id))) continue;
    return id;
  }
  throw fail(CODES.BUSY, `无法为 ${baseId} 分配新的 runId`, '清理 artifacts/runs 或显式传 newRunId');
}

/** 应用 edits；返回新 doc、changes、diff 行 */
function applyEdits(doc, edits, { target, allowStructural, createMissing }) {
  let cur = doc;
  /** @type {Array<{target:string,name:string,from:string|null,to:string,lineNo:number}>} */
  const changes = [];
  const diff = [];
  for (const [rawKey, rawValue] of Object.entries(edits || {})) {
    const key = resolveParamKey(cur, rawKey);
    const before = getEntries(cur, key, { all: true }).entries;
    const beforeRaw = before[0] ? before[0].raw : null;
    const r = setParam(cur, key, rawValue, { allowStructural, createIfMissing: createMissing, ci: true });
    cur = r.doc;
    for (const ch of r.changes) {
      changes.push({ target, name: ch.name, from: ch.from, to: ch.to, lineNo: ch.lineNo });
      diff.push(`-${key} ${ch.from ?? ''}`.trimEnd());
      diff.push(`+${key} ${ch.to}`.trimEnd());
    }
    if (beforeRaw === null) diff.push(`# added ${key}=${rawValue}`);
  }
  return { doc: cur, changes, diff };
}

/** 更新 symbol_push <<id_run>>（若存在），让 run 元数据与实际 runId 一致 */
function retargetIdRun(doc, runId) {
  const lines = doc.lines.map((l) => {
    if (l.kind !== 'entry' || !/<<id_run>>/iu.test(l.raw)) return l;
    const m = /^(.*?<<id_run>>\s+)(\S+)(.*)$/iu.exec(l.raw);
    if (!m) return l;
    return { ...l, raw: `${m[1]}${runId}${m[3]}`, value: runId };
  });
  return { ...doc, lines };
}

/** 在 include 行后插入来源注释（comment 不进 entries，回读校验不受影响） */
function insertDerivedFrom(doc, lineNo, text) {
  const idx = doc.lines.findIndex((l) => l.lineNo === lineNo);
  const at = idx >= 0 ? idx + 1 : doc.lines.length;
  const line = {
    raw: text,
    lineNo: 0,
    keyword: '# derived-from',
    value: '',
    suffix: '',
    keyRaw: text,
    kind: 'comment',
    upper: null,
  };
  const lines = [...doc.lines.slice(0, at), line, ...doc.lines.slice(at)].map((l, i) => ({ ...l, lineNo: i + 1 }));
  return { ...doc, lines };
}

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {{baseRunId?: string, baseParPath?: string, newRunId?: string, suffix?: string,
 *   target?: 'run'|'procedure'|'vehicle'|'file', parPath?: string, edits?: Record<string, string|number>,
 *   allowStructural?: boolean, dryRun?: boolean, createMissing?: boolean, signal?: AbortSignal}} opts
 */
export async function deriveRun(cfg, opts) {
  if (opts.signal?.aborted) throw fail(CODES.CANCELLED, '派生已取消', '', {});
  const target = opts.target || 'run';
  if (!['run', 'procedure', 'vehicle', 'file'].includes(target)) {
    throw fail(CODES.ARG_INVALID, `target 非法：${target}`, '可选 run | procedure | vehicle | file');
  }
  if (!opts.baseRunId && !opts.baseParPath) {
    throw fail(CODES.ARG_INVALID, '需要 baseRunId 或 baseParPath', '例如 baseRunId:"Run_moose_fwd50_50"');
  }
  if (target === 'file' && !opts.parPath) {
    throw fail(CODES.ARG_INVALID, 'target:"file" 需要同时给 parPath', 'parPath 必须是 run par 里已有 PARSFILE 的绝对路径');
  }

  const srcParPath = opts.baseParPath ? path.resolve(opts.baseParPath) : runParPath(cfg, opts.baseRunId);
  if (!(await exists(srcParPath))) {
    throw fail(CODES.NOT_FOUND, `base run par 不存在：${srcParPath}`, '先用 carsim_list_datasets 确认 runId', { srcParPath });
  }
  const baseId = opts.baseRunId || path.basename(srcParPath, '.par');
  const newRunId = opts.newRunId ? assertRunId(opts.newRunId) : await pickNewRunId(cfg, baseId, opts.suffix);
  if (newRunId === baseId) {
    throw fail(CODES.ARG_INVALID, `newRunId 不能与 base 相同：${newRunId}`, '派生必须产生新 runId，避免覆盖原始数据');
  }

  const baseDoc = parsePar(await readUtf8(srcParPath), { name: srcParPath });
  const allowStructural = opts.allowStructural === true;
  const createMissing = opts.createMissing === true;
  const edits = opts.edits && typeof opts.edits === 'object' ? { ...opts.edits } : {};

  /** @type {string[]} */
  const overrides = [];
  /** @type {Array<{target:string,name:string,from:string|null,to:string,lineNo:number}>} */
  let changes = [];
  /** @type {string[]} */
  const diff = [];
  let runDoc = baseDoc;

  if (target === 'run') {
    const r = applyEdits(runDoc, edits, { target, allowStructural, createMissing });
    runDoc = r.doc;
    changes = r.changes;
    diff.push(...r.diff);
  } else {
    const inc = findInclude(baseDoc, target, cfg, opts.parPath);
    if (!inc) {
      const hint = target === 'file'
        ? 'parPath 必须是 run par 里已有 PARSFILE 的目标文件'
        : `base run par 里没有 PARSFILE ${TARGET_DIRS[target]}\\... 行`;
      throw fail(CODES.NOT_FOUND, `找不到 target=${target} 的 PARSFILE include`, hint, { target, parPath: opts.parPath });
    }
    const targetAbs = resolveDatasetRef(cfg, inc.rel);
    if (!(await exists(targetAbs))) {
      throw fail(CODES.NOT_FOUND, `目标数据集不存在：${targetAbs}`, '检查 PARSFILE 相对路径是否相对 DATADIR 根', { targetAbs, rel: inc.rel });
    }
    const targetDoc = parsePar(await readUtf8(targetAbs), { name: targetAbs });
    const r = applyEdits(targetDoc, edits, { target, allowStructural, createMissing });
    // override 副本必须放在纯 ASCII 目录：CarSim 按 ANSI(GBK) 打开 par，
    // 项目路径含中文会把 include 读成乱码 → "problem opening PARSFILE"。
    const overrideDir = path.join(cfg.workDir || cfg.artifactsDir, 'runs', newRunId, 'overrides');
    const copyPath = path.join(overrideDir, path.basename(targetAbs));
    if (!opts.dryRun) overrides.push(copyPath);

    // include 改写为副本绝对路径
    runDoc = {
      ...runDoc,
      lines: runDoc.lines.map((l) =>
        l === inc || (l.kind === 'include' && l.lineNo === inc.lineNo)
          ? { ...l, value: copyPath, includeRel: copyPath, raw: `${l.keyRaw}${copyPath}${l.suffix}` }
          : { ...l },
      ),
    };
    changes = r.changes.map((c) => ({ ...c, target }));
    diff.push(...r.diff);
    // 来源可追溯：链式派生时能看出这一层来源于哪个数据集（comment 行不参与 entries）
    runDoc = insertDerivedFrom(runDoc, inc.lineNo, `# derived-from ${derivedFromLabel(target, inc, targetAbs)} (base ${baseId})`);

    if (!opts.dryRun) {
      await fsp.mkdir(path.dirname(copyPath), { recursive: true });
      await atomicWriteFile(copyPath, serializePar(r.doc));
    }
  }

  runDoc = retargetIdRun(runDoc, newRunId);
  const parPath = runParPath(cfg, newRunId);
  const provenancePath = path.join(artifactPath(cfg, 'runs', newRunId), 'provenance.json');
  if (!opts.dryRun) {
    await atomicWriteFile(parPath, serializePar(runDoc));
    await writeJson(provenancePath, {
      baseRunId: baseId,
      baseParPath: srcParPath,
      newRunId,
      target,
      edits,
      changes,
      overrides,
      createdAt: new Date().toISOString(),
    });
  }

  return {
    runId: newRunId,
    parPath,
    overrides: opts.dryRun ? [] : overrides,
    provenancePath: opts.dryRun ? null : provenancePath,
    edits: changes.map((c) => ({ file: c.target, key: c.name, from: c.from, to: c.to })),
    changes,
    diff: diff.length > 0 ? `${[...new Set(diff)].join('\n')}\n` : '',
    written: !opts.dryRun,
    dryRun: Boolean(opts.dryRun),
  };
}

export default { deriveRun, resolveDatasetRef, resolveParamKey };
