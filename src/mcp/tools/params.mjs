/**
 * `carsim_get_params` / `carsim_set_params` —— 参数读取与派生修改（TOOL_SPEC §4/§5）。
 *
 * get：run/end/simfile 三种源，统一 `{params,total,truncated}`（参数行只回一份，字段名 params）。
 * set：一律走 core/derive 派生副本，不污染 base run；结构键默认拒绝。
 */
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { CODES, CarSimError, argInvalid } from '../errors.mjs';
import { isRunIdLocked } from '../locks.mjs';
import { loadCore } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import { buildParamIndex, describeParam, enrichNotFound, findIncludeChain } from '../parammap.mjs';
import {
  assertFileExists,
  defineTool,
  recordSchema,
  requireExactlyOne,
  resolveInputPath,
  resultArtifacts,
  runParPath,
} from './common.mjs';
import { normalizeEntries } from './par.mjs';

const STRUCTURAL_KEYS = new Set(['PARSFILE', 'MODEL_LAYOUT', 'PRODUCT_NAME', 'SIMFILE', 'END']);

/** `0.0005 ; s ! Time step` → {value:'0.0005', unit:'s', doc:'Time step'} */
export function splitValue(raw) {
  const text = String(raw ?? '');
  const bang = text.indexOf('!');
  const head = bang >= 0 ? text.slice(0, bang) : text;
  const doc = bang >= 0 ? text.slice(bang + 1).trim() : undefined;
  const semi = head.indexOf(';');
  const value = (semi >= 0 ? head.slice(0, semi) : head).trim();
  const unit = semi >= 0 ? head.slice(semi + 1).trim() : undefined;
  return { value, unit: unit || undefined, doc: doc || undefined };
}

function numericOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value ?? '').trim();
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function wildcardToRegExp(pattern, ci) {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, ci ? 'i' : '');
}

function matchesName(name, patterns, mode, ci) {
  if (!patterns || patterns.length === 0) return true;
  const target = ci ? String(name).toLowerCase() : String(name);
  return patterns.some((pattern) => {
    const raw = String(pattern);
    if (mode === 'glob') return wildcardToRegExp(raw, ci).test(String(name));
    const needle = ci ? raw.toLowerCase() : raw;
    return mode === 'contains' ? target.includes(needle) : target === needle;
  });
}

function sourcePath(cfg, args, source) {
  if (args.path) return resolveInputPath(cfg, args.path);
  if (args.runId) {
    if (source === 'end') return resultArtifacts(cfg, args.runId).endPar;
    if (source === 'simfile') {
      const scoped = path.join(cfg.artifactsDir, 'sim', args.runId, 'simfile.sim');
      return existsSync(scoped) ? scoped : path.join(cfg.dataDir, 'simfile.sim');
    }
    return runParPath(cfg, args.runId);
  }
  throw argInvalid(
    'get_params 需要 runId 或 path 之一',
    'source:"end" 时 runId 指向 Results\\<runId>\\LastRun_end.par；source:"simfile" 时默认 <DATADIR>\\simfile.sim。',
  );
}

export const getParamsTool = defineTool({
  name: 'carsim_get_params',
  title: '读取参数',
  description:
    '按名/模式取参数；source:"end" 是参数名发现索引（含单位与说明）。' +
    '什么时候用：改参数前先查真实键名与当前值。写入：无（只读）。',
  inputSchema: {
    runId: z.string().nullish(),
    path: z.string().nullish(),
    source: z.enum(['run', 'end', 'simfile']).nullish(),
    names: z.array(z.string()).nullish(),
    name: z.string().nullish(),
    match: z.enum(['exact', 'contains', 'glob']).nullish(),
    ci: z.boolean().nullish(),
    includeDoc: z.boolean().nullish(),
    limit: z.number().int().min(1).max(2000).nullish(),
    searchIncludes: z.boolean().nullish(),
  },
  gui: false,
  locks: false,
  writes: false,
  timeoutMs: 30000,
  async handler(args, ctx) {
    if (args.runId) assertRunId(args.runId);
    const source = args.source ?? 'run';
    const filePath = sourcePath(ctx.cfg, args, source);
    assertFileExists(filePath, `${source} 参数文件`, '先跑一次仿真（end 源），或检查 runId/path。');

    const core = await loadCore('par');
    const doc = await core.readParFile(filePath);
    const all = normalizeEntries(doc, core).filter((e) => e.kind === 'entry' || e.kind === 'macro');
    const mode = args.match ?? 'exact';
    const ci = args.ci !== false;
    const limit = args.limit ?? 200;
    const names = [...(args.names || []), ...(args.name ? [args.name] : [])];

    const matched = all.filter((entry) => matchesName(entry.name, names, mode, ci));
    const firstLine = new Map();
    const entries = [];
    for (const entry of matched) {
      const key = ci ? String(entry.name).toLowerCase() : String(entry.name);
      const parsed = splitValue(entry.value);
      const unit = entry.unit ?? parsed.unit;
      const docText = args.includeDoc === false ? undefined : entry.doc ?? parsed.doc;
      const row = {
        name: entry.name,
        value: entry.value === undefined || entry.value === null ? '' : entry.value,
        numericValue: numericOf(parsed.value),
        unit,
        doc: docText,
        lineNo: entry.lineNo,
        duplicateOf: firstLine.has(key) ? firstLine.get(key) : undefined,
      };
      if (!firstLine.has(key)) firstLine.set(key, entry.lineNo);
      entries.push(row);
    }

    const params = entries.slice(0, limit);

    // 当前文档里没有这个参数：沿 include 图找它到底住在哪个数据集（M_SU/AREA_AERO 这类二级子数据集）。
    if (matched.length === 0 && names.length > 0) {
      if (args.searchIncludes === false) {
        throw new CarSimError(
          CODES.NOT_FOUND,
          `参数不存在：${names.join(', ')}`,
          '当前只在目标文件里查（searchIncludes:false）；去掉该开关可沿 include 图找参数归属。',
          { names, path: filePath, source },
        );
      }
      const rootRef = args.runId ? args.runId : filePath;
      const index = await buildParamIndex(ctx.cfg, rootRef);
      const graph = {
        root: index.root.relPath,
        fileCount: index.fileCount,
        maxDepth: index.maxDepth,
        truncated: index.truncated,
      };
      const descs = names
        .filter((n) => mode === 'exact')
        .map((n) => describeParam(index, n))
        .filter(Boolean);
      if (descs.length === 0) {
        throw new CarSimError(
          CODES.NOT_FOUND,
          `参数不存在：${names.join(', ')}`,
          `已沿 include 图查过 ${index.fileCount} 个 par（root=${index.root.relPath}），仍无该参数；用 carsim_read_par 或 carsim_get_params({source:'end'}) 确认键名。`,
          { names, path: filePath, source, graph },
        );
      }
      const first = descs[0];
      return {
        ok: true,
        source,
        path: filePath,
        count: 0,
        total: 0,
        truncated: false,
        params: [],
        searchIncludes: true,
        foundElsewhere: true,
        foundIn: first.foundIn,
        suggest: first.suggest,
        values: descs.flatMap((d) => d.values),
        hint: descs.map((d) => d.hint).join(' '),
        graph,
      };
    }

    return {
      ok: true,
      source,
      path: filePath,
      count: params.length,
      total: entries.length,
      truncated: entries.length > params.length,
      params,
      searchIncludes: args.searchIncludes !== false,
    };
  },
});

async function resolveTargetFile(cfg, core, args) {
  const target = args.target ?? 'run';
  const baseParPath = args.runId ? runParPath(cfg, args.runId) : resolveInputPath(cfg, args.parPath);
  if (target === 'file') {
    if (!args.parPath) {
      throw argInvalid('target:"file" 必须给 parPath', 'target:"file" 表示直接改 parPath 指向的那个文件。');
    }
    requireExactlyOne(args, ['parPath'], 'target:"file" 时用 parPath 指定目标文件。');
    return { target, filePath: resolveInputPath(cfg, args.parPath), baseParPath: args.runId ? baseParPath : null };
  }
  assertFileExists(baseParPath, '基础 run 的 par', '用 carsim_list_datasets 找到 Run_*，或直接给 parPath。');
  if (target === 'run') return { target, filePath: baseParPath, baseParPath };

  const doc = await core.readParFile(baseParPath);
  const prefix = target === 'procedure' ? /^Procedures[\\/]/i : /^Vehicles[\\/]/i;
  const include = normalizeEntries(doc, core).find(
    (entry) => (entry.kind === 'include' || /^PARSFILE$/i.test(String(entry.name))) && prefix.test(String(entry.value)),
  );
  if (!include) {
    throw new CarSimError(
      CODES.ARG_INVALID,
      `${path.basename(baseParPath)} 里没有 ${target === 'procedure' ? 'Procedures' : 'Vehicles'}\\ 的 PARSFILE 引用`,
      '改用 target:"run" 直接改 run par，或 target:"file"+parPath 指定目标数据集文件。',
      { parPath: baseParPath, target },
    );
  }
  const rel = String(include.value);
  return { target, filePath: path.isAbsolute(rel) ? rel : path.resolve(cfg.dataDir, rel), baseParPath };
}

/** 派生调用；参数不存在时沿 include 图补出「它在哪个数据集 + 建议 target」。 */
async function runDerive(derive, cfg, args, edits) {
  const params = {
    baseRunId: args.runId || undefined,
    baseParPath: args.runId ? undefined : resolveInputPath(cfg, args.parPath),
    newRunId: args.newRunId || undefined,
    suffix: args.suffix || undefined,
    target: args.target || 'run',
    parPath: args.target === 'file' ? resolveInputPath(cfg, args.parPath) : undefined,
    edits,
    allowStructural: args.allowStructural === true,
  };
  try {
    return await derive.deriveRun(cfg, params);
  } catch (err) {
    if (err?.code === CODES.NOT_FOUND) {
      const missing = String(err.message || '').replace(/^参数不存在：/u, '').split(/[,，]/u)[0].trim();
      const rootRef = args.runId || params.baseParPath || null;
      if (missing && rootRef) await enrichNotFound(cfg, rootRef, err, missing);
    }
    throw err;
  }
}

/** include 行的路径 → 绝对路径（相对形式以 DATADIR 为基准）。 */
function absOf(cfg, value) {
  const text = String(value ?? '').trim().replace(/^"|"$/gu, '');
  return path.isAbsolute(text) ? path.normalize(text) : path.normalize(path.join(cfg.dataDir, text));
}

/**
 * 二级及更深的 target:'file'：core.derive 只能改一级 include，这里沿 include 链逐层复制副本：
 *   run par --(core derive)--> overrides\<Vehicle>.par --(本函数)--> overrides\<SprMass>.par（改 M_SU）
 * 只写 artifacts\runs\<newRunId>\overrides\，不动原始数据集。
 */
async function deriveNestedFile(cfg, derive, par, args, edits) {
  const baseParPath = args.runId ? runParPath(cfg, args.runId) : resolveInputPath(cfg, args.parPath);
  const targetAbs = resolveInputPath(cfg, args.parPath);
  const chain = await findIncludeChain(cfg, baseParPath, targetAbs);
  if (!chain || chain.length < 3) return null; // 一级 include 交给 core，未找到交给 NOT_FOUND

  const top = await derive.deriveRun(cfg, {
    baseRunId: args.runId || undefined,
    baseParPath: args.runId ? undefined : baseParPath,
    newRunId: args.newRunId || undefined,
    suffix: args.suffix || undefined,
    target: 'file',
    parPath: chain[1].absPath,
    edits: {},
    allowStructural: args.allowStructural === true,
  });
  const topCopy = top.overrides?.[0];
  if (!topCopy) {
    throw new CarSimError(
      CODES.INTERNAL,
      '逐层派生失败：core 未返回顶层 override 副本',
      'core.derive 的 overrides 为空，无法继续改写二级 include。',
      { chain: chain.map((c) => c.relPath) },
    );
  }

  const overrideDir = path.dirname(topCopy);
  const copies = [topCopy];
  const changes = [];
  const diff = [];
  let parentCopy = topCopy;

  for (let i = 2; i < chain.length; i += 1) {
    const node = chain[i];
    let doc = await par.readParFile(node.absPath);
    const copyPath = path.join(overrideDir, path.basename(node.absPath));

    if (i === chain.length - 1) {
      for (const [key, value] of Object.entries(edits)) {
        const r = par.setParam(doc, key, value, { allowStructural: args.allowStructural === true, ci: true });
        doc = r.doc;
        for (const ch of r.changes || []) {
          changes.push({ target: 'file', name: ch.name, from: ch.from, to: ch.to, lineNo: ch.lineNo, file: copyPath });
          diff.push(`-${key} ${ch.from ?? ''}`.trimEnd(), `+${key} ${ch.to}`.trimEnd());
        }
      }
    }
    if (i < chain.length - 1) {
      const nextAbs = chain[i + 1].absPath.toLowerCase();
      const nextCopy = path.join(overrideDir, path.basename(chain[i + 1].absPath));
      doc = par.replaceInclude(doc, (raw, line) => absOf(cfg, line?.value ?? raw).toLowerCase() === nextAbs, nextCopy).doc;
    }
    await par.writeParFile(copyPath, doc);

    // 父副本里指向本节点的 include 改成本副本（逐层向下）
    const wantAbs = node.absPath.toLowerCase();
    const parentDoc = await par.readParFile(parentCopy);
    const patched = par.replaceInclude(
      parentDoc,
      (raw, line) => absOf(cfg, line?.value ?? raw).toLowerCase() === wantAbs,
      copyPath,
    ).doc;
    await par.writeParFile(parentCopy, patched);

    copies.push(copyPath);
    parentCopy = copyPath;
  }

  if (top.provenancePath) {
    try {
      const provenance = JSON.parse(await readFile(top.provenancePath, 'utf8'));
      provenance.nested = { chain: chain.map((c) => c.relPath), copies };
      provenance.edits = edits;
      provenance.changes = changes;
      provenance.overrides = copies;
      await writeFile(top.provenancePath, JSON.stringify(provenance, null, 2), 'utf8');
    } catch {
      /* provenance 只是审计信息，写失败不影响派生结果 */
    }
  }

  return {
    ...top,
    overrides: copies,
    changes,
    diff: diff.length > 0 ? `${[...new Set(diff)].join('\n')}\n` : '',
    nested: { chain: chain.map((c) => c.relPath), copies },
  };
}

export const setParamsTool = defineTool({  name: 'carsim_set_params',
  title: '修改参数（派生新 run）',
  description:
    '改参数并派生一个新 run（不动 base）；修改落在 artifacts 副本，run par 引用改写成派生副本。' +
    '什么时候用：要改车速/质量/路面 μ 等再跑仿真时。写入：artifacts\\runs\\<newRunId>\\overrides\\ 与 provenance.json、DATADIR\\Runs\\<newRunId>.par。',
  inputSchema: {
    runId: z.string().nullish(),
    parPath: z.string().nullish(),
    target: z.enum(['run', 'procedure', 'vehicle', 'file']).nullish(),
    set: recordSchema.nullish(),
    newRunId: z.string().nullish(),
    suffix: z.string().nullish(),
    allowStructural: z.boolean().nullish(),
    dryRun: z.boolean().nullish(),
  },
  gui: false,
  locks: false,
  writes: true,
  timeoutMs: 30000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    const edits = args.set || {};
    const keys = Object.keys(edits);
    if (keys.length === 0) throw argInvalid('set 不能为空', '例如 set:{"SPEED_TARGET_CONSTANT":30}。');
    const upper = keys.map((k) => k.trim().toUpperCase());
    const structural = upper.filter((k) => STRUCTURAL_KEYS.has(k));
    if (structural.length && args.allowStructural !== true) {
      throw new CarSimError(
        CODES.ARG_INVALID,
        `拒绝修改结构键：${structural.join(', ')}`,
        '结构键用 core 的 derive/simfile 工具维护；确需强改传 allowStructural:true。',
        { keys: structural },
      );
    }
    if (args.runId) assertRunId(args.runId);
    if (args.parPath && args.runId && (args.target ?? 'run') !== 'file') {
      throw argInvalid(
        'runId 与 parPath 互斥',
        '只给一个：runId 指向 DATADIR\\Runs\\<runId>.par，parPath 指向任意 par；' +
          'target:"file" 例外——runId 是派生来源、parPath 是要改的子数据集文件。',
      );
    }
    if (args.newRunId) assertRunId(args.newRunId);
    if (args.newRunId && isRunIdLocked(cfg, cfg.dataDir, args.newRunId)) {
      throw new CarSimError(
        CODES.BUSY,
        `目标 runId 正被占用：${args.newRunId}`,
        '换一个 newRunId/suffix，或等占用者结束。',
        { runId: args.newRunId },
      );
    }
    if (args.suffix && !/^[A-Za-z0-9_.-]{1,32}$/.test(args.suffix)) {
      throw argInvalid('suffix 只允许 [A-Za-z0-9_.-]{1,32}', '例如 suffix:"fwd50_30"。');
    }

    const core = await loadCore('par');

    if (args.dryRun === true) {
      const { filePath, target } = await resolveTargetFile(cfg, core, args);
      const doc = await core.readParFile(filePath);
      const entries = normalizeEntries(doc, core);
      const changes = keys.map((key) => {
        const hit = entries.find((e) => String(e.name).toUpperCase() === key.toUpperCase());
        const from = hit ? splitValue(hit.value).value : null;
        return { target, name: key, from, to: String(edits[key]), lineNo: hit?.lineNo ?? null, file: filePath };
      });
      return {
        ok: true,
        dryRun: true,
        target,
        baseParPath: args.runId ? runParPath(cfg, args.runId) : resolveInputPath(cfg, args.parPath),
        changes,
        diff: changes.map((c) => `${c.name}: ${c.from ?? '(不存在)'} -> ${c.to}`).join('\n'),
        overrides: [],
      };
    }

    const derive = await loadCore('derive');
    const parCore = await loadCore('par');
    const nested = args.target === 'file' && args.parPath
      ? await deriveNestedFile(cfg, derive, parCore, args, edits)
      : null;
    const result = nested || (await runDerive(derive, cfg, args, edits));

    const changes = result?.changes?.length
      ? result.changes
      : (result?.edits || []).map((edit) => ({
          target: args.target || 'run',
          name: edit.key ?? edit.name,
          from: edit.from,
          to: edit.to,
          lineNo: edit.lineNo ?? null,
          file: edit.file,
        }));
    const diff =
      result?.diff ||
      changes.map((c) => `${c.name}: ${c.from ?? '(不存在)'} -> ${c.to}`).join('\n');
    return {
      ok: true,
      runId: result?.runId,
      parPath: result?.parPath,
      overrides: result?.overrides || [],
      changes,
      provenancePath: result?.provenancePath ?? null,
      nested: result?.nested ?? null,
      diff,
      dryRun: false,
    };
  },
});

export const paramTools = [getParamsTool, setParamsTool];
