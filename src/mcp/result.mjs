/**
 * 结果封装：统一 MCP `CallToolResult` 形状。
 *
 * 成功：{ content:[{type:'text',text:JSON.stringify(payload)}], isError:false }
 * 失败：{ content:[{type:'text',text:JSON.stringify({ok:false,code,message,hint,detail?})}], isError:true }
 *
 * >48KB 时 success 载荷已经在 dispatch 里落盘（spillPayload），这里只做最后一道兜底：
 * 万一带宽内联仍然超标，就只回摘要 + preview，绝不让协议层吃满。
 */
import { MAX_INLINE_BYTES, jsonBytes, previewOf, summaryOf } from './artifacts.mjs';
import { fromZodError, toErrorPayload } from './errors.mjs';

function textOf(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch (err) {
    return JSON.stringify({
      ok: false,
      code: 'CARSIM_INTERNAL',
      message: `结果无法序列化：${err?.message || err}`,
      hint: '这是服务器缺陷；请把该工具名与入参报告给维护者。',
    });
  }
}

export function toToolResult(payload, { maxBytes = MAX_INLINE_BYTES } = {}) {
  let value = payload;
  const bytes = jsonBytes(value);
  if (bytes > maxBytes) {
    value = {
      ok: payload?.ok !== false,
      truncated: true,
      note: '结果超过内联上限且未能落盘，仅返回摘要与预览；请缩小查询范围。',
      bytes,
      summary: summaryOf(payload),
      preview: previewOf(payload),
    };
  }
  return { content: [{ type: 'text', text: textOf(value) }], isError: false };
}

export function toToolError(err, { maxBytes = MAX_INLINE_BYTES, tool = null } = {}) {
  let body;
  // zod 原生失败（理论上 dispatch 已转成 CARSIM_ARG_INVALID，这里兜底）
  if (err && Array.isArray(err.issues) && err.name === 'ZodError') {
    body = toErrorPayload(fromZodError(err));
  } else {
    body = toErrorPayload(err);
  }
  if (tool) body.tool = tool;
  let text = textOf(body);
  if (Buffer.byteLength(text, 'utf8') > maxBytes) text = textOf({ ...body, detail: undefined, message: String(body.message || '').slice(0, 400) });
  return { content: [{ type: 'text', text }], isError: true };
}

/** 测试辅助：把 CallToolResult 的 text 解回对象。 */
export function parseToolResult(result) {
  const text = result?.content?.[0]?.text ?? '';
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}
