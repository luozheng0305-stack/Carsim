/**
 * 每工具超时 + AbortSignal 取消（TOOL_SPEC 通用约定）。
 *
 * - 超时 → CARSIM_TIMEOUT，取消 → CARSIM_CANCELLED；
 * - 超时/取消时 abort 传给 handler 的 signal，由 core 负责杀子进程；
 * - 迟到的 settle 一律吞掉，避免 unhandledRejection；
 * - timeoutMs<=0 表示不设超时（仅内部显式使用）。
 */
import { CODES, CarSimError } from './errors.mjs';

function cancelledError(tool, reason) {
  return new CarSimError(
    CODES.CANCELLED,
    `工具 ${tool} 已被取消${reason ? `：${reason}` : ''}`,
    '客户端主动取消了请求（notifications/cancelled 或 AbortSignal）；需要结果请重新调用。',
    { tool },
  );
}

export function withDeadline(fn, { timeoutMs, signal, tool = 'tool' } = {}) {
  const controller = new AbortController();
  let timer = null;
  let detach = null;
  let settled = false;

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (detach) {
      try {
        detach();
      } catch {
        /* ignore */
      }
      detach = null;
    }
  };

  const work = Promise.resolve().then(() => fn(controller.signal));
  // 无论 race 结果如何，都不要让迟到的 rejection 变成未处理异常。
  work.catch(() => {});

  const guard = new Promise((_, reject) => {
    const trip = (err) => {
      if (settled) return;
      settled = true;
      try {
        controller.abort(err);
      } catch {
        /* ignore */
      }
      reject(err);
    };

    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        trip(
          new CarSimError(
            CODES.TIMEOUT,
            `工具 ${tool} 超时（${timeoutMs} ms）`,
            '调大 timeoutMs、缩小范围（如 read_results 的 maxRows / sweep 的 points），或先跑 carsim_status 确认环境。',
            { tool, timeoutMs },
          ),
        );
      }, Math.max(1, Math.floor(timeoutMs)));
      timer.unref?.();
    }

    if (signal) {
      if (signal.aborted) {
        trip(cancelledError(tool, signal.reason?.message || signal.reason));
        return;
      }
      const onAbort = () => trip(cancelledError(tool, signal.reason?.message || signal.reason));
      signal.addEventListener('abort', onAbort, { once: true });
      detach = () => signal.removeEventListener('abort', onAbort);
    }
  });

  return Promise.race([work, guard])
    .then((value) => {
      settled = true;
      cleanup();
      return value;
    })
    .catch((err) => {
      settled = true;
      cleanup();
      throw err;
    });
}
