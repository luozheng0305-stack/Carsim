/**
 * tools/call 调度：参数校验 → 配置 → 互斥锁 → 超时/取消 → 落盘 → 统一信封。
 *
 * 所有异常都在这里被转成 `isError:true` 的结构化结果，**绝不**冒泡到进程级。
 */
import { MAX_INLINE_BYTES, spillPayload } from './artifacts.mjs';
import { loadConfig } from './config.mjs';
import { CODES, CarSimError, fromZodError, notReady } from './errors.mjs';
import { acquireDatadirLock } from './locks.mjs';
import { log } from './log.mjs';
import { withDeadline } from './deadline.mjs';
import { toToolError, toToolResult } from './result.mjs';
import { stripNulls } from './tools/common.mjs';
import { TOOLS, TOOLS_BY_NAME, TOOL_COUNT } from './tools/index.mjs';
import { z } from 'zod';

export function guiDisabled() {
  return String(process.env.CARSIM_MCP_DISABLE_GUI || '') === '1';
}

/**
 * ZodRawShape → JSON Schema（tools/list 用）。
 * 带兜底：zod 版本不支持 toJSONSchema 时退回最小可用 schema，不让 list 失败。
 */
export function jsonSchemaOf(shape) {
  const object = shape && typeof shape.safeParse === 'function' ? shape : z.object(shape || {});
  if (typeof z.toJSONSchema === 'function') {
    try {
      const schema = z.toJSONSchema(object, { io: 'input', target: 'draft-2020-12' });
      if (schema && typeof schema === 'object') {
        delete schema.$schema;
        return schema;
      }
    } catch {
      /* 落到兜底 */
    }
  }
  return {
    type: 'object',
    properties: Object.fromEntries(
      Object.keys(shape || {}).map((key) => [key, { description: `${key}（详见 docs/TOOL_SPEC.md）` }]),
    ),
    additionalProperties: false,
  };
}

/** tools/list 载荷（name/title/description/inputSchema），顺序固定。 */
export function listTools() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: jsonSchemaOf(tool.schema),
  }));
}

export function toolInfo(name) {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) return null;
  return { name: tool.name, title: tool.title, description: tool.description, gui: tool.gui };
}

function assertArgsObject(rawArgs) {
  if (rawArgs === undefined || rawArgs === null) return {};
  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    throw fromZodError({
      issues: [
        {
          code: 'invalid_type',
          path: [],
          message: `arguments 必须是对象，收到 ${Array.isArray(rawArgs) ? 'array' : typeof rawArgs}`,
        },
      ],
    });
  }
  return rawArgs;
}

/**
 * 执行一个工具并返回**未封装**的 payload（已按需落盘）。
 * @param {string} name
 * @param {object} rawArgs
 * @param {{signal?:AbortSignal, timeoutMs?:number, maxBytes?:number}} [opts]
 */
export async function runTool(name, rawArgs, opts = {}) {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    throw new CarSimError(
      CODES.ARG_INVALID,
      `未知工具：${name}`,
      `可用工具（${TOOL_COUNT}）：${[...TOOLS_BY_NAME.keys()].sort().join(', ')}`,
      { name, available: [...TOOLS_BY_NAME.keys()].sort() },
    );
  }
  if (tool.gui && guiDisabled()) {
    throw notReady(
      `GUI 工具 ${name} 已被 CARSIM_MCP_DISABLE_GUI=1 禁用`,
      '去掉该环境变量并重启服务器；headless 工具不受影响。',
    );
  }

  const input = assertArgsObject(rawArgs);
  const parsed = tool.schema.safeParse(input);
  if (!parsed.success) throw fromZodError(parsed.error, { tool: name });
  const args = stripNulls(parsed.data);

  // 测试可以用 opts.datadir/artifactsDir/lockDir 把一次调用整体搬到临时镜像（见
  // test/core/helpers.mjs makeTempDataDir），这样写入既不落用户 DATADIR，也不污染仓库 artifacts。
  const cfgOverrides = {};
  const dataDirOverride = args.datadir || opts.datadir;
  if (dataDirOverride) cfgOverrides.dataDir = dataDirOverride;
  if (opts.artifactsDir) cfgOverrides.artifactsDir = opts.artifactsDir;
  if (opts.lockDir) cfgOverrides.lockDir = opts.lockDir;
  if (opts.workDir) cfgOverrides.workDir = opts.workDir;
  const cfg = await loadConfig(cfgOverrides);
  const lockNeeded = typeof tool.locks === 'function' ? Boolean(tool.locks(args)) : Boolean(tool.locks);
  const lock = lockNeeded
    ? await acquireDatadirLock(cfg, { tool: name, runId: args.runId || args.newRunId || args.baseRunId || null })
    : null;

  const started = Date.now();
  const logger = log.tool(name);
  try {
    const innerTimeoutMs =
      opts.timeoutMs ??
      (typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined) ??
      tool.timeoutMs;
    // 外层比内层多给 grace：内层（core solver / watch / export）自带超时并抛带 detail 的 TIMEOUT，
    // 先让它落地；外层只在工具真的卡死时兜底，边界上不会互相抢答。
    const graceMs = Number(opts.deadlineGraceMs ?? tool.deadlineGraceMs ?? 0) || 0;
    const deadlineMs = innerTimeoutMs + Math.max(0, graceMs);
    const payload = await withDeadline(
      (signal) => tool.handler(args, { cfg, tool, signal, log: logger, datadir: cfg.dataDir }),
      {
        timeoutMs: deadlineMs,
        signal: opts.signal,
        tool: name,
      },
    );
    if (payload === null || typeof payload !== 'object') {
      throw new CarSimError(
        CODES.INTERNAL,
        `工具 ${name} 没有返回对象（收到 ${payload === null ? 'null' : typeof payload}）`,
        '这是适配层缺陷；请报告工具名与入参。',
        { tool: name },
      );
    }
    const out = await spillPayload(cfg, { ok: true, ...payload }, {
      name,
      maxBytes: opts.maxBytes ?? MAX_INLINE_BYTES,
    });
    logger.info(`ok=${out?.ok !== false} ms=${Date.now() - started}${out?.truncated ? ` artifact=${out.artifactPath}` : ''}`);
    return out;
  } catch (err) {
    logger.error(`failed code=${err?.code || 'CARSIM_INTERNAL'} ms=${Date.now() - started}`, err?.message || String(err));
    throw err;
  } finally {
    if (lock) {
      // 让被 kill 的进程树真正退干净再放槽：core 里 taskkill 是异步的（void killTree），
      // 立刻释放会让下一个调用在旧进程还活着时抢到槽。
      const settleMs = Number(tool.lockSettleMs ?? 250) || 0;
      if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
      try {
        await lock.release();
      } catch (err) {
        log.warn(`释放 DATADIR 运行槽失败：${err?.message || err}`);
      }
    }
  }
}

/** MCP 层入口：永不抛错，始终返回 CallToolResult。 */
export async function callTool(name, rawArgs, opts = {}) {
  try {
    const payload = await runTool(name, rawArgs, opts);
    const maxBytes = opts.maxBytes ?? MAX_INLINE_BYTES;
    // 业务失败（payload.ok === false）也要 isError:true，避免客户端当成成功。
    if (payload && payload.ok === false) {
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: true,
      };
    }
    return toToolResult(payload, { maxBytes });
  } catch (err) {
    return toToolError(err, { tool: name, maxBytes: opts.maxBytes ?? MAX_INLINE_BYTES });
  }
}
