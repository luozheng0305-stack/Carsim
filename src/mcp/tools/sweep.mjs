/**
 * `carsim_run_sweep` —— 参数扫描（TOOL_SPEC §9）。
 *
 * points 支持两种写法并归一：
 *   1) 扁平：{"SPEED_TARGET_CONSTANT":40}            → {target:'run', set:{...}}
 *   2) 结构化：{target:'procedure', set:{...}, parPath?}（target 可 run/procedure/vehicle/file；
 *      target:'file' 必须给 parPath，且 parPath 必须是 base run par 里已有的 PARSFILE 绝对/相对路径）
 * 同一项里既给 set 又给顶层参数键 → CARSIM_ARG_INVALID（不做“猜意图”）。
 *
 * core.runSweep 一次只吃一个 target，因此按 (target, parPath) 分组调用：
 *   - run/procedure/vehicle：每组一次 runSweep，组内并发受 maxParallelRuns 约束；
 *   - file：core.runSweep 不支持逐点 parPath，这里按组顺序执行 deriveRun → buildSimfile → runSolver。
 * 逐点 samples 仍由 MCP 调 results.readResults 组装（队长契约第 2 条）。
 */
import { z } from 'zod';
import { CODES, argInvalid } from '../errors.mjs';
import { loadCore } from '../modules.mjs';
import { RUN_ID_RE, assertRunId } from '../paths.mjs';
import { enrichNotFound } from '../parammap.mjs';
import { defineTool, resolveInputPath, runParPath } from './common.mjs';

const TARGETS = ['run', 'procedure', 'vehicle', 'file'];
const STRUCT_KEYS = new Set(['target', 'set', 'parPath']);

/**
 * 跨文档参数归属：只有一级 include、target 现成可用的参数才配静态条目；
 * 二级嵌套子数据集（M_SU/AREA_AERO/IXX_SU 等）一律交给 include 图解析（parammap），不再硬编码。
 */
const PARAM_TARGETS = {
  TSTOP: 'procedure',
  TSTEP: 'run',
  SPEED_TARGET_CONSTANT: 'procedure',
};
const TARGET_LABEL = {
  run: 'Run Control（run par）',
  procedure: 'Procedure 数据集',
  vehicle: 'Vehicle 数据集',
  file: '指定 par 文件',
};

function asEditValue(value, where) {
  if (typeof value === 'string' || typeof value === 'number') return value;
  throw argInvalid(
    `${where} 的值必须是字符串或数字（收到 ${value === null ? 'null' : typeof value}）`,
    '例如 {"SPEED_TARGET_CONSTANT":40} 或 {"TSTOP":"15"}。',
  );
}

/**
 * 归一化 points：返回 [{ index, target, set, parPath }]，index 是原始下标（0 起）。
 * 混写（同时出现 set 与顶层参数键）直接拒绝。
 */
export function normalizeSweepPoints(rawPoints) {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    throw argInvalid('points 必须是非空数组', '至少给一个点，例如 [{"SPEED_TARGET_CONSTANT":40}]。');
  }
  return rawPoints.map((point, index) => {
    if (!point || typeof point !== 'object' || Array.isArray(point)) {
      throw argInvalid(`points[${index}] 不是对象`, '每点写成 {"A":1} 或 {"target":"procedure","set":{"A":1}}。');
    }
    const keys = Object.keys(point);
    const hasSet = Object.hasOwn(point, 'set');
    const paramKeys = keys.filter((k) => !STRUCT_KEYS.has(k));

    if (hasSet && paramKeys.length > 0) {
      throw argInvalid(
        `points[${index}] 混用了两种写法：既有 set 又有顶层参数 ${paramKeys.join(', ')}`,
        '二选一：扁平写 {"A":1}，或结构化写 {"target":"procedure","set":{"A":1}}；不要在同一个点里混用。',
      );
    }
    if (!hasSet && (Object.hasOwn(point, 'target') || Object.hasOwn(point, 'parPath'))) {
      throw argInvalid(
        `points[${index}] 给了 target/parPath 却没有 set`,
        '结构化写法必须把参数放进 set：{"target":"procedure","set":{"A":1}}；扁平写法不要写 target/parPath。',
      );
    }

    if (!hasSet) {
      // 扁平：整点都是参数，等价 target:'run'
      const set = {};
      for (const [key, value] of Object.entries(point)) set[key] = asEditValue(value, `points[${index}].${key}`);
      if (Object.keys(set).length === 0) {
        throw argInvalid(`points[${index}] 是空参数集`, '每点至少要有一个参数改动。');
      }
      return { index, target: 'run', set, parPath: null };
    }

    const target = point.target == null ? (point.parPath == null ? 'run' : 'file') : String(point.target);
    if (!TARGETS.includes(target)) {
      throw argInvalid(`points[${index}].target=${target} 不支持`, `可用值：${TARGETS.join(' / ')}。`);
    }
    if (!point.set || typeof point.set !== 'object' || Array.isArray(point.set)) {
      throw argInvalid(`points[${index}].set 必须是对象`, '例如 {"SPEED_TARGET_CONSTANT":40}。');
    }
    const set = {};
    for (const [key, value] of Object.entries(point.set)) set[key] = asEditValue(value, `points[${index}].set.${key}`);
    if (Object.keys(set).length === 0) {
      throw argInvalid(`points[${index}].set 是空参数集`, '每点至少要有一个参数改动。');
    }
    const parPath = point.parPath == null ? null : String(point.parPath);
    if (target === 'file' && !parPath) {
      throw argInvalid(`points[${index}] target="file" 需要 parPath`, 'parPath 是 run par 里已有 PARSFILE 指向的文件。');
    }
    if (target !== 'file' && parPath) {
      throw argInvalid(
        `points[${index}] 只有 target="file" 才能给 parPath（当前 target=${target}）`,
        'procedure/vehicle 由数据集归属自动定位，不需要 parPath。',
      );
    }
    return { index, target, set, parPath };
  });
}

/** 按 (target, parPath) 分组，保持首次出现顺序。 */
export function groupSweepPoints(points) {
  const groups = new Map();
  for (const point of points) {
    const key = `${point.target}|${point.parPath || ''}`;
    if (!groups.has(key)) {
      groups.set(key, { key, target: point.target, parPath: point.parPath, items: [] });
    }
    groups.get(key).items.push(point);
  }
  return [...groups.values()];
}

function safePrefix(prefix) {
  const p = String(prefix ?? 'p')
    .replace(/[^A-Za-z0-9_.-]/gu, '_')
    .slice(0, 24);
  return p || 'p';
}

function baseRunClean(baseRunId, baseParPath) {
  const raw = baseRunId || String(baseParPath || '').split(/[\\/]/u).pop() || 'base';
  return raw.replace(/\.par$/iu, '').replace(/^Run_/u, '');
}

/** 计划中的 runId（core 未回传 runId 时用它兜底，保证失败点也能对上号）。 */
function plannedRunId(baseClean, groupPrefix, kind, local) {
  return `Run_${baseClean}_${groupPrefix}_${kind}${local + 1}`;
}

/**
 * 参数不存在时补 hint/detail：把「TSTOP 属于 Procedure」这类跨文档归属直接告诉调用方，
 * 否则 Agent 会以为工具不支持改终止时间。
 */
async function enrichPointError(rawError, entry, baseRunId, cfg, baseParPath) {
  if (!rawError || rawError.code !== CODES.NOT_FOUND) return rawError;
  const m = /参数不存在[：:]\s*([A-Za-z0-9_#$.]+)/u.exec(String(rawError.message || ''));
  const name = m ? m[1] : null;
  if (!name) return rawError;
  const triedDoc =
    entry.parPath || (entry.target === 'run' && baseRunId ? runParPath(cfg, baseRunId) : null) || baseParPath || null;
  const suggestTarget = PARAM_TARGETS[name.toUpperCase()];

  if (suggestTarget) {
    const hint =
      suggestTarget === entry.target
        ? `"${name}" 属于 ${TARGET_LABEL[suggestTarget]}，但该文件里没有它；先用 carsim_get_params 确认键名/大小写，或换 target。`
        : `"${name}" 属于 ${TARGET_LABEL[suggestTarget]}，不在 ${TARGET_LABEL[entry.target] || entry.target} 里；把该点改为 ` +
          `{target:"${suggestTarget}", set:{"${name}":…}}${suggestTarget === 'file' ? ' 并给 parPath' : ''}。`;
    return {
      ...rawError,
      hint,
      detail: { ...(rawError.detail || {}), target: entry.target, triedDoc, suggestTarget },
    };
  }

  // 静态表没覆盖：沿 include 图找归属（二级子数据集只能靠这个）。
  const rootRef = entry.parPath || baseRunId || baseParPath || null;
  if (rootRef) {
    await enrichNotFound(cfg, rootRef, rawError, name);
    if (rawError.detail?.foundIn) {
      rawError.detail = { ...rawError.detail, target: entry.target, triedDoc };
    }
  }
  return rawError;
}


/** file 组：core.runSweep 不支持逐点 parPath，这里逐点 derive → simfile → solver。 */
async function runFileGroup(cfg, opts, group, runPrefix) {
  const derive = await loadCore('derive');
  const simfile = await loadCore('simfile');
  const solver = await loadCore('solver');
  const baseClean = baseRunClean(opts.baseRunId, opts.baseParPath);
  const out = [];
  for (const [local, item] of group.items.entries()) {
    const runId = assertRunId(plannedRunId(baseClean, runPrefix, 'f', local));
    const started = Date.now();
    try {
      const parPath = resolveInputPath(cfg, group.parPath);
      const derived = await derive.deriveRun(cfg, {
        baseRunId: opts.baseRunId,
        baseParPath: opts.baseParPath,
        newRunId: runId,
        target: 'file',
        parPath,
        edits: item.set,
        signal: opts.signal,
      });
      const sim = await simfile.buildSimfile(cfg, { runId, parPath: derived.parPath });
      const run = await solver.runSolver(cfg, {
        simfilePath: sim.simfilePath,
        runId,
        timeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
      let artifacts = null;
      if (typeof solver.waitForResults === 'function') {
        try {
          const watched = await solver.waitForResults(cfg, {
            runId,
            since: started - 2000,
            timeoutMs: Math.min(opts.timeoutMs ?? 30000, 60000),
            signal: opts.signal,
          });
          artifacts = watched?.artifacts ?? null;
        } catch {
          artifacts = null;
        }
      }
      out.push({
        localIndex: local,
        runId,
        ok: run.exitCode === 0,
        result: {
          exitCode: run.exitCode,
          timedOut: run.timedOut,
          durationMs: run.durationMs,
          stopTime: run.parsed?.stopTime ?? null,
          stopReason: run.parsed?.stopReason ?? null,
          parPath: derived.parPath,
          simfilePath: sim.simfilePath,
          artifacts,
        },
      });
    } catch (err) {
      out.push({
        localIndex: local,
        runId,
        ok: false,
        error: {
          code: err?.code || CODES.RUN_FAILED,
          message: err?.message || String(err),
          ...(err?.hint ? { hint: err.hint } : {}),
          ...(err?.detail ? { detail: err.detail } : {}),
        },
      });
    }
  }
  return out;
}

export const runSweepTool = defineTool({
  name: 'carsim_run_sweep',
  title: '批量扫描',
  description:
    '批量扫描：每个点派生一个 run 并跑完，再按通道汇总 samples 返回。points 支持扁平 {"A":1}（等价 target="run"）' +
    '或结构化 {target:"run"|"procedure"|"vehicle"|"file", set:{...}, parPath?}，两种写法不可混用。' +
    '什么时候用：对比不同参数（如车速/附着系数/procedure 参数）下的响应。写入：每点新建 Runs\\<runId>.par 与 Results\\<runId>\\；占 DATADIR 运行槽。',
  inputSchema: {
    baseRunId: z.string().nullish(),
    baseParPath: z.string().nullish(),
    target: z.enum(['run', 'procedure', 'vehicle']).nullish(),
    points: z.array(z.record(z.string(), z.any())).min(1).max(50),
    concurrency: z.number().int().min(1).max(4).nullish(),
    mode: z.enum(['headless', 'browser-license']).nullish(),
    timeoutMs: z.number().int().min(1000).nullish(),
    prefix: z.string().nullish(),
    readResults: z
      .union([
        z.object({
          channels: z.array(z.string().min(1)).min(1).nullish(),
          match: z.enum(['exact', 'contains', 'glob']).nullish(),
          maxRows: z.number().int().min(1).nullish(),
          stride: z.number().int().min(1).nullish(),
          stats: z.boolean().nullish(),
        }),
        z.literal(false),
      ])
      .nullish(),
  },
  gui: false,
  locks: true,
  writes: true,
  timeoutMs: 600000,
  deadlineGraceMs: 8000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    if (args.baseRunId && args.baseParPath) {
      throw argInvalid('baseRunId 与 baseParPath 互斥', '只给一个作为扫描起点。');
    }
    if (!args.baseRunId && !args.baseParPath) {
      throw argInvalid('需要 baseRunId 或 baseParPath', '例如 baseRunId:"Run_moose_fwd50_50"。');
    }
    if (args.baseRunId) assertRunId(args.baseRunId);

    // 顶层 target 是“未在点里声明 target 时的缺省值”，扁平点仍按契约归一为 run。
    const declaredTarget = args.target || null;
    const points = normalizeSweepPoints(args.points).map((p) => {
      if (!declaredTarget) return p;
      const structured = args.points[p.index];
      const explicit = structured && typeof structured === 'object' && Object.hasOwn(structured, 'set');
      return explicit ? p : { ...p, target: declaredTarget };
    });
    const groups = groupSweepPoints(points);

    const sweep = await loadCore('sweep');
    const basePrefix = safePrefix(args.prefix || 'p');
    const optsBase = {
      baseRunId: args.baseRunId || undefined,
      baseParPath: args.baseParPath ? resolveInputPath(cfg, args.baseParPath) : undefined,
      mode: args.mode || 'headless',
      timeoutMs: args.timeoutMs ?? cfg.runTimeoutMs ?? 600000,
      signal: ctx.signal,
    };
    const concurrency = args.concurrency ?? cfg.maxParallelRuns ?? cfg.maxParallel ?? 1;

    const startedAt = Date.now();
    const rawPoints = new Array(points.length);
    const warnings = [];
    let succeeded = 0;
    let failed = 0;

    for (const [gi, group] of groups.entries()) {
      const groupPrefix = groups.length > 1 ? `${basePrefix}_g${gi + 1}` : basePrefix;
      let groupResults;
      if (group.target === 'file') {
        warnings.push(`target="file" 的 ${group.items.length} 个点按顺序执行（core.runSweep 不支持逐点 parPath）。`);
        groupResults = await runFileGroup(cfg, optsBase, group, groupPrefix);
      } else {
        const res = await sweep.runSweep(cfg, {
          ...optsBase,
          target: group.target,
          points: group.items.map((item) => item.set),
          concurrency,
          prefix: groupPrefix,
        });
        groupResults = (res?.points || []).map((raw, local) => ({ ...raw, localIndex: local }));
        for (const w of res?.warnings || []) warnings.push(w);
      }

      for (const [local, item] of group.items.entries()) {
        const raw = groupResults.find((r) => r.localIndex === local) || groupResults[local] || {};
        const ok = Boolean(raw?.ok);
        if (ok) succeeded += 1;
        else failed += 1;
        rawPoints[item.index] = {
          raw,
          target: group.target,
          set: item.set,
          parPath: group.parPath,
          groupPrefix,
          groupOrdinal: gi,
          localIndex: local,
        };
      }
    }

    const wantSamples = args.readResults !== false;
    const rs = args.readResults && typeof args.readResults === 'object' ? args.readResults : {};
    let results = null;
    if (wantSamples) {
      try {
        results = await loadCore('results');
      } catch (err) {
        if (err?.code !== CODES.NOT_READY) throw err;
      }
    }

    const pointsOut = [];
    const baseClean = baseRunClean(args.baseRunId, optsBase.baseParPath);
    for (let index = 0; index < rawPoints.length; index += 1) {
      const entry = rawPoints[index] || {
        raw: {},
        target: 'run',
        set: {},
        parPath: null,
        groupPrefix: basePrefix,
        localIndex: index,
      };
      const { raw } = entry;
      const kind = entry.target === 'file' ? 'f' : 'p';
      const planned = plannedRunId(baseClean, entry.groupPrefix || basePrefix, kind, entry.localIndex ?? index);
      const runId = raw?.runId || planned;
      const error = await enrichPointError(raw?.error, entry, args.baseRunId, cfg, optsBase.baseParPath);
      let samples = null;
      if (raw?.ok && results && runId) {
        try {
          const read = await results.readResults(cfg, {
            runId,
            channels: rs.channels || ['AAx'],
            match: rs.match || undefined,
            maxRows: rs.maxRows ?? 100,
            stride: rs.stride || undefined,
            stats: rs.stats !== false,
          });
          samples = read?.stats || {};
        } catch (err) {
          samples = { error: err?.message || String(err) };
        }
      }
      pointsOut.push({
        index,
        runId,
        plannedRunId: planned,
        target: entry.target,
        params: entry.set,
        edits: Object.entries(entry.set).map(([name, value]) => ({ name, value })),
        parPath: entry.parPath,
        ok: Boolean(raw?.ok),
        durationMs: raw?.result?.durationMs ?? raw?.durationMs ?? null,
        status: raw?.result?.status ?? null,
        stopTime: raw?.result?.stopTime ?? null,
        samples,
        error: error
          ? {
              code: error.code,
              message: error.message,
              ...(error.hint ? { hint: error.hint } : {}),
              ...(error.detail ? { detail: error.detail } : {}),
            }
          : undefined,
      });
    }

    return {
      ok: true,
      total: pointsOut.length,
      succeeded,
      failed,
      durationMs: Date.now() - startedAt,
      groups: groups.map((g) => ({ target: g.target, parPath: g.parPath, points: g.items.map((i) => i.index) })),
      points: pointsOut,
      warnings,
    };
  },
});
