/**
 * `carsim_list_datasets` —— 数据集枚举（TOOL_SPEC §2）。
 *
 * core.listDatasets 没有 `kind` 入参：kind 在 MCP 适配层映射成 DATADIR 目录 + 扩展名白名单。
 * core 可能返回数组，也可能返回 `{rows,total,truncated,root}`（当前实现），两者都兼容。
 * 只读，不占运行槽。
 *
 * 2026-12-16 加速沉淀：CarSim 的数据集文件名是 UUID，人/Agent 认的是 par 头里的
 * `#FullDataName`（`库\`数据集\`类别`）。这里给每行补 `fullName`，filter 同时匹配
 * 文件名与 fullName（大小写不敏感），免得 Agent 去写扫描脚本、或因为 filter 只匹配
 * 文件名而拿到 0 条结果。
 */
import { open } from 'node:fs/promises';
import { z } from 'zod';
import { loadCore } from '../modules.mjs';
import { defineTool } from './common.mjs';

const KIND_DIRS = {
  Run: 'Runs',
  Vehicle: 'Vehicles',
  Procedure: 'Procedures',
  Road: 'Roads',
};

const DIR_KIND = Object.fromEntries(Object.entries(KIND_DIRS).map(([kind, dir]) => [dir.toLowerCase(), kind]));

function kindOfRow(row, fallback) {
  if (row?.kind) return row.kind;
  const first = String(row?.rel ?? row?.dir ?? '')
    .split(/[\\/]/)
    .filter(Boolean)[0];
  if (first && DIR_KIND[first.toLowerCase()]) return DIR_KIND[first.toLowerCase()];
  return fallback ?? 'Other';
}

/** 读取 par 文件头部的 `#FullDataName`（`库\`数据集\`类别`）。失败返回 null。 */
async function readFullName(filePath) {
  if (!filePath || !/\.par$/i.test(String(filePath))) return null;
  let fh;
  try {
    fh = await open(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const text = buf.subarray(0, bytesRead).toString('latin1');
    const m = /^#FullDataName[ \t]+(.+?)[ \t]*$/m.exec(text);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        /* ignore */
      }
    }
  }
}

export const listDatasetsTool = defineTool({
  name: 'carsim_list_datasets',
  title: 'CarSim 数据集枚举',
  description:
    '枚举 CarSim 数据集（Run/Vehicle/Procedure/Road 等），给 Agent 找基线 run。' +
    'filter 同时匹配文件名与 par 头里的 #FullDataName（数据集显示名，如 "D-Class SUV"、"Double Lane Change"），结果行带 fullName。' +
    '什么时候用：不知道 Run_xxx 名字、要确认某个数据集是否存在时。写入：无（只读扫描，不扫 Results/）。',
  inputSchema: {
    root: z.string().nullish(),
    kind: z.enum(['Run', 'Vehicle', 'Procedure', 'Road', 'Other']).nullish(),
    filter: z.string().nullish(),
    recursive: z.boolean().nullish(),
    limit: z.number().int().min(1).max(2000).nullish(),
  },
  gui: false,
  locks: false,
  writes: false,
  timeoutMs: 30000,
  async handler(args, ctx) {
    const core = await loadCore('datasets');
    const limit = args.limit ?? 200;
    const opts = {
      recursive: args.recursive !== false,
      limit: 2000,
    };
    if (args.root) {
      opts.root = args.root;
    } else if (args.kind && KIND_DIRS[args.kind]) {
      opts.root = KIND_DIRS[args.kind];
      opts.ext = ['.par'];
    }

    const res = await core.listDatasets(ctx.cfg, opts);
    const rows = Array.isArray(res) ? res : Array.isArray(res?.rows) ? res.rows : [];
    const coreTotal = Array.isArray(res) ? rows.length : Number(res?.total ?? rows.length);

    const datasets = [];
    for (const row of rows) {
      const fullName = await readFullName(row?.path);
      datasets.push({
        ...row,
        kind: kindOfRow(row, args.kind ?? null),
        ...(fullName ? { fullName } : {}),
      });
    }

    let filtered = datasets;
    if (args.filter) {
      const needle = String(args.filter).toLowerCase();
      filtered = datasets.filter(
        (row) =>
          String(row.name || '').toLowerCase().includes(needle) ||
          String(row.rel || '').toLowerCase().includes(needle) ||
          String(row.fullName || '').toLowerCase().includes(needle),
      );
    }

    const sliced = filtered.slice(0, limit);
    return {
      ok: true,
      kind: args.kind ?? null,
      root: opts.root ?? '',
      count: sliced.length,
      total: Math.max(coreTotal, filtered.length),
      truncated: Boolean(res?.truncated) || filtered.length > sliced.length,
      datasets: sliced,
    };
  },
});
