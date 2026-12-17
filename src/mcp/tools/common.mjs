/**
 * 工具定义与入参公共件。
 *
 * 每个 ToolDef：
 *   { name, title, description, inputSchema(ZodRawShape), schema(ZodObject.strict),
 *     gui, writes, locks, timeoutMs, handler(args, ctx) }
 *
 * - `inputSchema` 用 raw shape 保存（TOOL_SPEC §17 会检查它是 object 且不含 signal）；
 * - `schema` 是 strict object（未知键 → CARSIM_ARG_INVALID），MCP 层用它做二次校验；
 * - `locks` 可以是 boolean 或 `(args)=>boolean`（`carsim_build_simfile` 只在写根 simfile 时占槽）。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { PROJECT_ROOT } from '../config.mjs';
import { CODES, CarSimError, argInvalid } from '../errors.mjs';
import { RUN_ID_RE } from '../paths.mjs';

export const runIdSchema = z
  .string()
  .regex(RUN_ID_RE, 'runId 必须匹配 ^Run_[A-Za-z0-9_.-]{1,76}$（以 Run_ 开头，禁止 .. 与路径分隔符）');

export const optionalRunId = runIdSchema.nullish();

/**
 * 发布名（carsim_publish_run.name / carsim_open_gui.showName）：
 * ASCII 可打印（0x20–0x7E）、1–160 字符、非全空白、不含反引号（` 是 CarSim FullDataName/BlueLink 的分隔符）。
 * 与 core/library.mjs 的 validateName 同一口径，在这里先拦一道，错误信息更贴近参数名。
 */
export const publishNameSchema = z
  .string()
  .min(1, 'name 不能为空')
  .max(160, 'name 不能超过 160 字符')
  .regex(/^[\x20-\x7E]+$/, 'name 必须是 ASCII 可打印字符（不允许中文、反引号、换行）')
  .refine((value) => value.trim().length > 0, 'name 不能为全空白')
  .refine((value) => !value.includes('`'), 'name 不能含反引号（`）')
  .nullish();
export const datadirSchema = z.string().min(1).nullish();
export const recordSchema = z.record(z.string().min(1), z.union([z.string(), z.number()]));
export const pathSchema = z.string().min(1).nullish();

export function defineTool(def) {
  // `datadir` 是所有工具都接受的可选公共参数（TOOL_SPEC §0）；工具自带的定义优先。
  const shape = { ...(def.inputSchema || {}) };
  if (!('datadir' in shape)) shape.datadir = datadirSchema;
  // 所有运行标识统一走同一条正则（TOOL_SPEC §17），避免各工具各写一份。
  // 工具显式传 required 的 runIdSchema（不接受 null/undefined）时保持「必填」，其余一律归一为 optionalRunId。
  for (const key of ['runId', 'newRunId', 'baseRunId']) {
    if (!(key in shape)) continue;
    const given = shape[key];
    const isRequiredRegex =
      given && typeof given.safeParse === 'function' && !given.safeParse(null).success && !given.safeParse(undefined).success;
    shape[key] = isRequiredRegex ? runIdSchema : optionalRunId;
  }
  return {
    name: def.name,
    title: def.title || def.name,
    description: def.description,
    inputSchema: shape,
    schema: z.object(shape).strict(),
    gui: Boolean(def.gui),
    writes: Boolean(def.writes),
    locks: def.locks ?? false,
    timeoutMs: def.timeoutMs ?? 30000,
    // 外层 deadline 的额外宽限：让工具自身的超时（core 抛 TIMEOUT 带 artifacts/logTail）
    // 先触发，外层只做最后兜底，避免同值竞速把诊断信息丢掉。
    deadlineGraceMs: def.deadlineGraceMs ?? 0,
    lockSettleMs: def.lockSettleMs ?? 250,
    handler: def.handler,
  };
}

/** `null` 视同「未提供」，统一剥掉，避免把 null 传给 core。 */
export function stripNulls(value) {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === null || v === undefined) continue;
    out[k] = stripNulls(v);
  }
  return out;
}

export function requireExactlyOne(args, keys, hint) {
  const present = keys.filter((k) => args[k] !== undefined && args[k] !== null && args[k] !== '');
  if (present.length !== 1) {
    throw argInvalid(
      `以下参数必须且只能给一个：${keys.join(' / ')}（当前给了 ${present.length} 个）`,
      hint || `互斥参数：${keys.join(' / ')}。`,
      { present },
    );
  }
  return present[0];
}

export function resolveInputPath(cfg, inputPath) {
  if (!inputPath) return null;
  const raw = String(inputPath);
  if (path.isAbsolute(raw)) return raw;
  const fromData = path.join(cfg.dataDir, raw);
  if (existsSync(fromData)) return fromData;
  const fromProject = path.join(PROJECT_ROOT, raw);
  if (existsSync(fromProject)) return fromProject;
  return fromData;
}

export function assertFileExists(filePath, what, hint) {
  if (!filePath || !existsSync(filePath)) {
    throw new CarSimError(
      CODES.NOT_FOUND,
      `${what}不存在：${filePath || '(空路径)'}`,
      hint || '用 carsim_list_datasets / carsim_status 确认路径；或先跑一次仿真生成产物。',
      { path: filePath },
    );
  }
  return filePath;
}

export function runParPath(cfg, runId) {
  return path.join(cfg.dataDir, 'Runs', `${runId}.par`);
}

export function runResultsDir(cfg, runId) {
  return path.join(cfg.dataDir, 'Results', runId);
}

export function resultArtifacts(cfg, runId) {
  const dir = runResultsDir(cfg, runId);
  return {
    csv: path.join(dir, 'LastRun.csv'),
    vs: path.join(dir, 'LastRun.vs'),
    log: path.join(dir, 'LastRun_log.txt'),
    endPar: path.join(dir, 'LastRun_end.par'),
  };
}

/**
 * 产物快照：只回实际存在的路径，不存在的给 null。
 *
 * `resultArtifacts` 是「按命名规则预测的路径」（给内部拼路径、给错误提示用）；
 * 但一次 run 是否真的产出 LastRun.csv 取决于 run par 的 OPT_VS_FILETYPE（4 = CSV；2 = 32 位 VS，只写 .vs/.vsb）。
 * 对外信封一律用本函数，避免把不存在的文件报成已产出（2026-12-16 修复）。
 */
export function existingResultArtifacts(cfg, runId) {
  const predicted = resultArtifacts(cfg, runId);
  const out = {};
  for (const [key, p] of Object.entries(predicted)) out[key] = existsSync(p) ? p : null;
  return out;
}

export function lineCountOf(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

export function tailLines(text, count = 20, maxLen = 400) {
  if (typeof text !== 'string' || !text) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.length > 0)
    .slice(-count)
    .map((line) => (line.length > maxLen ? `${line.slice(0, maxLen)}…` : line));
}

/** 从 run par 的文件名推 runId（`Run_xxx.par` → `Run_xxx`）。 */
export function runIdFromParPath(parPath) {
  const base = path.basename(String(parPath || ''));
  return base.replace(/\.par$/i, '');
}

export function isRunId(value) {
  return typeof value === 'string' && RUN_ID_RE.test(value) && !value.includes('..');
}

/** 整数元组 schema（端口 / 窗口尺寸）。 */
export function intTuple(min = 1) {
  return z.tuple([z.number().int().min(min), z.number().int().min(min)]);
}
