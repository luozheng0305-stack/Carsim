/**
 * `carsim_read_par` —— 把 .par / simfile.sim 读成结构化行（TOOL_SPEC §3）。
 *
 * 只读：不写任何文件、不占运行槽。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { argInvalid } from '../errors.mjs';
import { loadCore } from '../modules.mjs';
import {
  assertFileExists,
  defineTool,
  requireExactlyOne,
  resolveInputPath,
  runParPath,
} from './common.mjs';

/** core 若没导出 getEntries，就按 ParDoc.lines 自己归一化。 */
export function normalizeEntries(doc, core) {
  if (core && typeof core.getEntries === 'function') {
    try {
      const entries = core.getEntries(doc);
      if (Array.isArray(entries)) return entries;
    } catch {
      /* 回退到 lines */
    }
  }
  return (doc?.lines || []).map((line, index) => ({
    name: line.keyword ?? line.name ?? '',
    value: line.value ?? '',
    lineNo: line.lineNo ?? index + 1,
    kind: line.kind ?? 'entry',
    raw: line.raw ?? `${line.keyword ?? line.name ?? ''} ${line.value ?? ''}`.trim(),
  }));
}

function identityOf(doc, core) {
  if (core && typeof core.getDatasetIdentity === 'function') {
    try {
      return core.getDatasetIdentity(doc) || null;
    } catch {
      return null;
    }
  }
  return doc?.identity || null;
}

export const readParTool = defineTool({
  name: 'carsim_read_par',
  title: '读取 .par / simfile',
  description:
    '把 .par 或 simfile.sim 读成结构化行（含 include 存在性、宏、数据集身份），供诊断 PARSFILE 引用与宏。' +
    '什么时候用：需要看原始行号、确认 include 是否断链时。写入：无（只读）。',
  inputSchema: {
    runId: z.string().nullish(),
    path: z.string().nullish(),
    format: z.enum(['auto', 'par', 'simfile']).nullish(),
    includeIncludes: z.boolean().nullish(),
    limit: z.number().int().min(1).max(2000).nullish(),
  },
  gui: false,
  locks: false,
  writes: false,
  timeoutMs: 30000,
  async handler(args, ctx) {
    const which = requireExactlyOne(args, ['runId', 'path'], 'runId 与 path 互斥：既给 runId 又给 path 会被拒绝。');
    let filePath;
    if (which === 'runId') {
      filePath = runParPath(ctx.cfg, args.runId);
    } else {
      filePath = resolveInputPath(ctx.cfg, args.path);
    }
    assertFileExists(
      filePath,
      which === 'runId' ? `run 的 par 文件` : '指定的 par/sim 文件',
      which === 'runId'
        ? '用 carsim_list_datasets 查 Run_* 名字；或给 path 直接指向文件。'
        : '检查路径拼写；相对路径先按 DATADIR、再按项目根解析。',
    );

    const core = await loadCore('par');
    const doc = await core.readParFile(filePath);
    const format = doc?.format || (String(filePath).toLowerCase().endsWith('simfile.sim') ? 'simfile' : 'par');
    if (args.format && args.format !== 'auto' && args.format !== format) {
      throw argInvalid(
        `format 不匹配：文件实际是 ${format}，入参要求 ${args.format}`,
        '传 format:"auto" 让它自动判定，或按实际格式传。',
        { path: filePath, actual: format },
      );
    }

    const limit = args.limit ?? 500;
    const allEntries = normalizeEntries(doc, core).filter(
      (entry) => entry.kind !== 'comment' && entry.kind !== 'blank',
    );

    const macros = {};
    for (const entry of allEntries) {
      if (entry.kind === 'macro' || /^\$\(.+\)\$?$/.test(String(entry.name || ''))) {
        macros[String(entry.name).replace(/\$$/, '').replace(/^\$\(|\)\$$/g, '')] = entry.value;
      }
    }

    const rawLines = doc?.lines || [];
    const entries = allEntries.slice(0, limit);
    const includes =
      args.includeIncludes === false
        ? []
        : allEntries
            .filter((entry) => entry.kind === 'include' || /^PARSFILE$/i.test(String(entry.name || '')))
            .map((entry) => {
              const rel = String(entry.value || '');
              const abs = path.isAbsolute(rel) ? rel : path.resolve(ctx.cfg.dataDir, rel);
              return { rel, abs, exists: existsSync(abs), lineNo: entry.lineNo };
            });

    const lineCount = Number.isFinite(doc?.lineCount) ? doc.lineCount : rawLines.length;

    return {
      ok: true,
      path: filePath,
      format,
      lineCount: lineCount || 0,
      eol: doc?.eol || '\r\n',
      hasBom: Boolean(doc?.hasBom),
      entries,
      includes,
      macros,
      identity: identityOf(doc, core),
      truncated: allEntries.length > entries.length,
    };
  },
});

export const parTools = [readParTool];
