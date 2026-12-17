/**
 * 一条命令自检：`matlab -batch "run('<proj>\\matlab\\cosim_selftest.m')"`。
 *
 * 自检脚本本身会把 8 项检查打到 stdout（CARSIM_SELFTEST_CHECK ... PASS/FAIL），
 * 最后一行是 `CARSIM_SELFTEST=PASS 8/8` 或 `=FAIL n/8`，并以非 0 退出码结束。
 */

import path from 'node:path';

import { PROJECT_ROOT } from '../config.mjs';
import { runMatlabBatch } from '../core/matlab.mjs';

/**
 * 解析自检输出（纯函数，便于单测）。
 * @param {string} stdout
 */
export function parseSelftestOutput(stdout) {
  const text = String(stdout ?? '');
  const checks = [];
  for (const line of text.split(/\r?\n/u)) {
    const m = /CARSIM_SELFTEST_CHECK\s+(\S+)\s+(PASS|FAIL)\s*(.*)$/u.exec(line);
    if (m) checks.push({ name: m[1], status: m[2], detail: m[3].trim() });
  }
  const verdict = /CARSIM_SELFTEST=(PASS|FAIL)\s+(\d+)\/(\d+)/u.exec(text);
  const samplesLine = /CARSIM_SELFTEST_SAMPLES\s+(.*)$/mu.exec(text);
  const jsonLine = /CARSIM_SELFTEST_JSON=(.+)$/mu.exec(text);
  const samples = {};
  if (samplesLine) {
    for (const tok of samplesLine[1].trim().split(/\s+/u)) {
      const kv = /^([\w.#]+)=(-?[\d.eE+-]+)$/u.exec(tok);
      if (kv) samples[kv[1]] = Number(kv[2]);
    }
  }
  const passed = checks.filter((c) => c.status === 'PASS').length;
  return {
    ok: Boolean(verdict && verdict[1] === 'PASS' && checks.length > 0 && passed === checks.length),
    verdict: verdict ? verdict[1] : 'UNKNOWN',
    passed,
    total: verdict ? Number(verdict[3]) : checks.length,
    checks,
    samples,
    reportPath: jsonLine ? jsonLine[1].trim() : '',
  };
}

/**
 * 跑一次统一自检。
 * @param {object} cfg
 * @param {{timeoutMs?: number, signal?: AbortSignal}} [opts]
 */
export async function runCosimSelftest(cfg, opts = {}) {
  const script = path.join(PROJECT_ROOT, 'matlab', 'cosim_selftest.m');
  const r = await runMatlabBatch(cfg, {
    scriptPath: script,
    cwd: PROJECT_ROOT,
    jobId: `cosim_selftest_${Date.now()}`,
    timeoutMs: Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 600_000,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const parsed = parseSelftestOutput(`${r.stdout}\n${r.stderr}`);
  return {
    ...parsed,
    ok: Boolean(parsed.ok && !r.timedOut),
    exitCode: r.exitCode,
    timedOut: r.timedOut,
    durationMs: r.durationMs,
    logPath: r.logPath,
    warnings: r.timedOut ? ['自检超时，子进程已被结束'] : [],
  };
}

export default { parseSelftestOutput, runCosimSelftest };
