/**
 * CarSim MCP 错误模型。
 *
 * 错误码表与 docs/DESIGN.md §6.2 完全一致；本文件**不依赖 src/core**，
 * 以保证 core 尚未交付时 MCP 服务器仍能返回结构化错误（CARSIM_NOT_READY / CARSIM_INTERNAL）。
 *
 * 约定：
 * - 所有业务失败统一 `{ok:false, code, message, hint, detail?}`；
 * - `code` 只允许 CODES 里的值，禁止新造。
 */

export const CODES = Object.freeze({
  ARG_INVALID: 'CARSIM_ARG_INVALID',
  NOT_FOUND: 'CARSIM_NOT_FOUND',
  NOT_READY: 'CARSIM_NOT_READY',
  BUSY: 'CARSIM_BUSY',
  PARSE_ERROR: 'CARSIM_PARSE_ERROR',
  LICENSE: 'CARSIM_LICENSE',
  RUN_FAILED: 'CARSIM_RUN_FAILED',
  TIMEOUT: 'CARSIM_TIMEOUT',
  CANCELLED: 'CARSIM_CANCELLED',
  IO: 'CARSIM_IO',
  GUI_FAILED: 'CARSIM_GUI_FAILED',
  MATLAB_FAILED: 'CARSIM_MATLAB_FAILED',
  UNSUPPORTED: 'CARSIM_UNSUPPORTED',
  PRECONDITION: 'CARSIM_PRECONDITION',
  INTERNAL: 'CARSIM_INTERNAL',
});

const HINTS = Object.freeze({
  [CODES.ARG_INVALID]: '按 docs/TOOL_SPEC.md 的输入表传参；布尔用 true/false，不要传字符串。',
  [CODES.NOT_FOUND]: '先用 carsim_list_datasets / carsim_status 确认路径与数据集名。',
  [CODES.NOT_READY]: '对应模块或外部程序尚未就绪；先完成相关开发任务或安装组件。',
  [CODES.BUSY]: '同一 DATADIR 允许一个求解任务；等占用者结束，或换一个 DATADIR。',
  [CODES.PARSE_ERROR]: '用 carsim_read_par 查看原始行，按行号定位。',
  [CODES.LICENSE]: '可改用 mode:"browser-license"，或运行 PROG\\Programs\\cslm.exe -min。',
  [CODES.RUN_FAILED]: '查看返回的 logTail 与 artifacts 里的 solver.err.log。',
  [CODES.TIMEOUT]: '加大 timeoutMs，或缩小仿真时长（TSTOP/stopTime）。',
  [CODES.CANCELLED]: '请求已被客户端取消，重试即可。',
  [CODES.IO]: '检查路径是否存在、是否有写权限、路径是否过长。',
  [CODES.GUI_FAILED]: '先跑 carsim_gui_status，确认 PowerShell 与进程状态。',
  [CODES.MATLAB_FAILED]: '查看 matlabLogTail / matlab.log；常见原因是 vs_sf mex 未 addpath 或许可证。',
  [CODES.UNSUPPORTED]: '该分支未实现；按 hint 改用受支持的值。',
  [CODES.PRECONDITION]:
    '动画数据不完整：看 detail.missing / detail.roadAni，先让该 run 重跑到完成（生成 LastRun.vsb），或换数据齐全的 run；确认无误可显式传 skipPreconditions:true。',
  [CODES.INTERNAL]: '附带 message 与 detail 反馈给 CarsimMCP 维护者。',
});

/** 业务错误：所有模块统一抛出它（core/errors.mjs 的同名类行为一致）。 */
export class CarSimError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {string} [hint]
   * @param {unknown} [detail]
   * @param {unknown} [cause]
   */
  constructor(code, message, hint, detail, cause) {
    super(message);
    this.name = 'CarSimError';
    this.code = code || CODES.INTERNAL;
    this.hint = hint || HINTS[this.code] || '';
    if (detail !== undefined) this.detail = detail;
    if (cause !== undefined) this.cause = cause;
  }
}

/** 鸭子类型判定：兼容 src/core/errors.mjs 抛出的 CarSimError（不同模块实例）。 */
export function isCarSimError(err) {
  return Boolean(
    err &&
      typeof err === 'object' &&
      typeof err.code === 'string' &&
      err.code.startsWith('CARSIM_'),
  );
}

function nodeErrnoToCode(err) {
  switch (err && err.code) {
    case 'ENOENT':
    case 'ENOTDIR':
      return CODES.NOT_FOUND;
    case 'EACCES':
    case 'EPERM':
    case 'EEXIST':
    case 'ENOSPC':
    case 'EMFILE':
    case 'ENAMETOOLONG':
      return CODES.IO;
    default:
      return CODES.INTERNAL;
  }
}

/** 把任意异常转成 `{ok:false,code,message,hint,detail?}`。 */
export function toErrorPayload(err, opts = {}) {
  const { includeStack = false } = opts;
  if (isCarSimError(err)) {
    const payload = {
      ok: false,
      code: err.code,
      message: String(err.message || err.code),
      hint: err.hint || HINTS[err.code] || '',
    };
    if (err.detail !== undefined) payload.detail = err.detail;
    if (includeStack && err.stack) payload.stack = String(err.stack);
    return payload;
  }
  const code = nodeErrnoToCode(err);
  const payload = {
    ok: false,
    code,
    message: err && err.message ? String(err.message) : String(err),
    hint: HINTS[code] || HINTS[CODES.INTERNAL],
  };
  if (err && (err.path || err.code || err.errno)) {
    payload.detail = { path: err.path, errno: err.code, syscall: err.syscall };
  }
  if (includeStack && err && err.stack) payload.stack = String(err.stack);
  return payload;
}

/**
 * ZodError → CARSIM_ARG_INVALID，未知键名写进 hint（TOOL_SPEC §0.2）。
 * 兼容 zod v4（error.issues）与 v3（同字段）。
 */
export function fromZodError(error, opts = {}) {
  const { tool = 'tool' } = opts;
  const issues = Array.isArray(error && error.issues) ? error.issues : [];
  const unknown = [];
  for (const issue of issues) {
    if (!issue) continue;
    if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) unknown.push(...issue.keys);
  }
  const shown = issues.slice(0, 4).map((issue) => {
    const path = Array.isArray(issue.path) && issue.path.length ? issue.path.join('.') : '(root)';
    return `${path}: ${issue.message}`;
  });
  const message = `参数校验失败（${tool}）：${shown.join('；') || '未知的输入格式'}`;
  let hint = HINTS[CODES.ARG_INVALID];
  if (unknown.length) {
    hint = `未知参数：${[...new Set(unknown)].join(', ')}；请按 docs/TOOL_SPEC.md 的输入表去掉这些键。`;
  }
  return new CarSimError(CODES.ARG_INVALID, message, hint, {
    tool,
    issues: issues.slice(0, 20).map((issue) => ({
      path: Array.isArray(issue.path) ? issue.path.join('.') : String(issue.path ?? ''),
      code: issue.code,
      message: issue.message,
    })),
  });
}

export function notReady(what, hint) {
  return new CarSimError(
    CODES.NOT_READY,
    `尚未就绪：${what}`,
    hint || HINTS[CODES.NOT_READY],
    { missing: what },
  );
}

export function argInvalid(message, hint, detail) {
  return new CarSimError(CODES.ARG_INVALID, message, hint, detail);
}
