/**
 * CarSim ↔ Simulink 联合仿真的路径规则。
 *
 * 为什么单独有一条路径规则：CarSim S-Function 的掩码参数 SIMFILE 拒绝非 ASCII
 * 字符（Simulink:Parameters:InvParamSetting），而本项目位于
 * `C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP`（含中文）。因此联合
 * 仿真的工作目录（含 simfile.sim、par 闭包、Results）必须落在纯 ASCII 根下，
 * 而 Node/MATLAB 日志可以继续放在项目的 artifacts 目录里。
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { PROJECT_ROOT, isAsciiPath } from '../config.mjs';
import { CODES, fail } from '../core/errors.mjs';

/** 联合仿真默认 ASCII 工作根（与 matlab/cosim_prepare.m 保持一致）。 */
export const COSIM_ARTIFACT_ROOT = 'C:\\carsim-mcp-artifacts';

/** 工作根是否可写（用于挑选回退目录）。 */
async function dirWritable(p) {
  try {
    await fs.mkdir(p, { recursive: true });
    const probe = path.join(p, `.wtest_${process.pid}_${Date.now()}`);
    await fs.writeFile(probe, 'ok');
    await fs.unlink(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * 选一个可写且纯 ASCII 的联合仿真工作根。
 *
 * 顺序：显式 artifactsRoot → 环境变量 CARSIM_COSIM_ARTIFACTS → 默认
 * `C:\carsim-mcp-artifacts` → 项目 artifacts（中文，会附带警告）。
 *
 * @param {object} cfg
 * @param {{artifactsRoot?: string}} [opts]
 * @returns {Promise<{root: string, ascii: boolean, warning?: string, candidates: string[]}>}
 */
export async function resolveCosimRoot(cfg = {}, opts = {}) {
  const candidates = [];
  const push = (p) => {
    if (p && !candidates.includes(path.resolve(String(p)))) candidates.push(path.resolve(String(p)));
  };
  push(opts.artifactsRoot);
  push(process.env.CARSIM_COSIM_ARTIFACTS);
  push(COSIM_ARTIFACT_ROOT);
  push(cfg.artifactsDir);
  push(path.join(PROJECT_ROOT, 'artifacts'));

  for (const candidate of candidates) {
    if (!isAsciiPath(candidate)) continue;
    if (await dirWritable(candidate)) {
      return { root: candidate, ascii: true, candidates };
    }
  }
  const fallback = path.join(PROJECT_ROOT, 'artifacts');
  await fs.mkdir(fallback, { recursive: true });
  return {
    root: fallback,
    ascii: isAsciiPath(fallback),
    warning:
      '未找到可写的 ASCII 工作根：联合仿真将落在含中文的项目 artifacts 目录，' +
      'CarSim S-Function 会拒绝这样的 SIMFILE（Simulink:Parameters:InvParamSetting）。',
    candidates,
  };
}

/** runId 只保留安全字符，避免路径穿越与非法文件名。 */
export function sanitizeRunId(raw, fallback = 'cosim') {
  const s = String(raw ?? '')
    .replace(/[^\w.-]+/gu, '_')
    .replace(/^[._]+/u, '')
    .slice(0, 64);
  return s || fallback;
}

/** 生成默认 runId：cosim_YYYYmmdd_HHMMSS。 */
export function newRunId(prefix = 'cosim', now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return sanitizeRunId(`${prefix}_${stamp}`);
}

/** 某个 runId 的工作目录。 */
export function cosimJobDir(root, runId) {
  return path.join(root, sanitizeRunId(runId));
}

/** SIMFILE 路径的 ASCII 断言——不满足就直接失败，不能静默降级。 */
export function assertAsciiPath(p, what = 'SIMFILE') {
  if (!isAsciiPath(String(p))) {
    throw fail(
      CODES.ARG_INVALID,
      `${what} 必须是纯 ASCII 路径：${p}`,
      'CarSim S-Function 掩码参数拒绝非 ASCII 字符（Simulink:Parameters:InvParamSetting），' +
        '请把联合仿真工作目录放到 C:\\carsim-mcp-artifacts 之类的位置',
      { path: String(p) },
    );
  }
  return String(p);
}

/**
 * 从生成的 simfile 里读端口定义（不依赖 MATLAB）。
 *
 * simfile 里没有 `PORTS_IMP/PORTS_EXP` 时会兜底到 CarSim 的默认 6/28，但这只是猜测，
 * 因此返回 `defaulted=true` + `warnings`，调用方必须把 warning 透传给使用者。
 */
export function portsFromSimfileText(text) {
  const src = String(text ?? '');
  const imp = /^PORTS_IMP\s+(\d+)\s*,\s*(\d+)\s*$/imu.exec(src);
  const exp = /^PORTS_EXP\s+(\d+)\s*,\s*(\d+)\s*$/imu.exec(src);
  const inPorts = imp ? [Number(imp[1]), Number(imp[2])] : [1, 6];
  const outPorts = exp ? [Number(exp[1]), Number(exp[2])] : [1, 28];
  const missing = [];
  if (!imp) missing.push('PORTS_IMP');
  if (!exp) missing.push('PORTS_EXP');
  const warnings = missing.length > 0
    ? [`ports defaulted to ${inPorts[1]}/${outPorts[1]} (no simfile ${missing.join('/')} found); 端口数来自 CarSim 默认值，未从 simfile 读到`]
    : [];
  return {
    inPorts,
    outPorts,
    countIn: inPorts[1],
    countOut: outPorts[1],
    defaulted: missing.length > 0,
    warnings,
  };
}

/** 从生成的 simfile 里读 EXT_MODEL_STEP。 */
export function extStepFromSimfileText(text) {
  const m = /^EXT_MODEL_STEP\s+([0-9.eE+-]+)\s*$/imu.exec(String(text ?? ''));
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : 0.001;
}

export default {
  COSIM_ARTIFACT_ROOT,
  resolveCosimRoot,
  sanitizeRunId,
  newRunId,
  cosimJobDir,
  assertAsciiPath,
  portsFromSimfileText,
  extStepFromSimfileText,
};
