/**
 * 全项目唯一错误码来源（DESIGN §6.2）。
 * 只使用 node: 标准库。
 */

/** @typedef {'CARSIM_ARG_INVALID'|'CARSIM_NOT_FOUND'|'CARSIM_NOT_READY'|'CARSIM_BUSY'|'CARSIM_PARSE_ERROR'|'CARSIM_LICENSE'|'CARSIM_RUN_FAILED'|'CARSIM_TIMEOUT'|'CARSIM_CANCELLED'|'CARSIM_IO'|'CARSIM_GUI_FAILED'|'CARSIM_MATLAB_FAILED'|'CARSIM_UNSUPPORTED'|'CARSIM_INTERNAL'} Code */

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
  INTERNAL: 'CARSIM_INTERNAL',
});

const CODE_SET = new Set(Object.values(CODES));

/**
 * 统一业务错误。所有 core 导出失败都抛它。
 */
export class CarSimError extends Error {
  /**
   * @param {Code|string} code
   * @param {string} message
   * @param {string} [hint]
   * @param {Record<string, unknown>} [detail]
   */
  constructor(code, message, hint = '', detail) {
    super(message);
    this.name = 'CarSimError';
    this.code = CODE_SET.has(code) ? code : CODES.INTERNAL;
    this.hint = hint || '';
    if (detail !== undefined) this.detail = detail;
  }

  toJSON() {
    const out = { ok: false, code: this.code, message: this.message, hint: this.hint };
    if (this.detail !== undefined) out.detail = this.detail;
    return out;
  }
}

/** @param {unknown} e */
export function isCarSimError(e) {
  return e instanceof CarSimError || Boolean(e && typeof e === 'object' && e.name === 'CarSimError' && CODE_SET.has(e.code));
}

/** 便捷构造 */
export function fail(code, message, hint = '', detail) {
  return new CarSimError(code, message, hint, detail);
}

/**
 * 任意异常 → MCP 失败信封；非 CarSimError 一律 CARSIM_INTERNAL。
 * @param {unknown} err
 * @param {{includeStack?: boolean}} [opts]
 */
export function toErrorPayload(err, { includeStack = false } = {}) {
  if (isCarSimError(err)) {
    const out = err.toJSON();
    if (includeStack && err.stack) out.stack = err.stack;
    return out;
  }
  const e = /** @type {any} */ (err);
  const out = {
    ok: false,
    code: CODES.INTERNAL,
    message: (e && e.message) || String(err),
    hint: '内部错误；请附 issue 信息与日志尾部',
  };
  if (includeStack && e && e.stack) out.stack = String(e.stack);
  else if (e && e.stack) out.detail = { stack: String(e.stack).split('\n').slice(0, 8).join('\n') };
  return out;
}

export default { CODES, CarSimError, isCarSimError, fail, toErrorPayload };
