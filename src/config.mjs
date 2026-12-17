/**
 * 配置解析：环境变量 > 默认值，overrides 最高（测试用）。
 * 只使用 node: 标准库。DESIGN §12.1。
 */
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** 项目根（src/config.mjs 的上一级） */
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULT_PROG = 'C:\\Program Files (x86)\\CarSim2022.1_Prog';
const DEFAULT_DATA = 'C:\\Users\\luozh\\Desktop\\carsim_data';

/** @param {...string} names */
function firstEnv(...names) {
  for (const n of names) {
    const v = process.env[n];
    if (v !== undefined && String(v).trim() !== '') return String(v).trim();
  }
  return undefined;
}

/** 去尾部分隔符，保留根（C:\） */
export function stripTrailingSep(p) {
  const s = String(p);
  const resolved = path.resolve(s);
  const stripped = resolved.replace(/[\\/]+$/u, '');
  return stripped === '' ? resolved : stripped;
}

/** Windows 路径统一成反斜杠（CarSim 只认 Windows 风格） */
export function winPath(p) {
  return String(p).replace(/\//gu, '\\');
}

/**
 * CarSim 2022.1 的求解器按 ANSI(GBK) 读取 par/simfile：任何中文路径都会被解码成乱码
 * （实测 artifacts\<中文>\...\Proc.par → "problem opening PARSFILE"）。
 * 因此凡是 CarSim 要打开的文件（simfile、override par、沙箱根）都必须落在纯 ASCII 目录。
 * @param {string} p
 */
export function isAsciiPath(p) {
  return /^[\x20-\x7e]+$/u.test(String(p));
}

function toInt(v, fallback, min, max) {
  const n = Number.parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * @typedef {object} Config
 * @property {string} progDir
 * @property {string} dataDir
 * @property {string} artifactsDir
 * @property {string} workDir
 * @property {string} solverExe
 * @property {string} browserExe
 * @property {string} visualizerExe
 * @property {string} licenseMgrExe
 * @property {string} sfuncDir
 * @property {string} matlabExe
 * @property {string} lockDir
 * @property {number} maxParallelRuns
 * @property {number} runTimeoutMs
 * @property {number} watchStableMs
 * @property {number} watchTimeoutMs
 * @property {string} animatorTemplate
 * @property {number} licenseWaitMs
 * @property {boolean} guiDisabled
 */

/** @type {Partial<Config>} */
export const DEFAULTS = Object.freeze({
  progDir: DEFAULT_PROG,
  dataDir: DEFAULT_DATA,
  artifactsDir: path.join(PROJECT_ROOT, 'artifacts'),
  browserExe: undefined, // 由 progDir 派生
  solverExe: undefined,
  visualizerExe: undefined,
  licenseMgrExe: undefined,
  sfuncDir: undefined,
  matlabExe: 'C:\\Program Files\\MATLAB\\R2023b\\bin\\matlab.exe',
  maxParallelRuns: 1,
  runTimeoutMs: 600000,
  watchStableMs: 1500,
  watchTimeoutMs: 300000,
  licenseWaitMs: 8000,
  guiDisabled: false,
});

/**
 * @param {Partial<Config> & {datadir?: string, progdir?: string}} [overrides]
 * @returns {Config}
 */
export function resolveConfig(overrides = {}) {
  const o = overrides || {};
  const progDir = stripTrailingSep(o.progDir ?? o.progdir ?? firstEnv('CARSIM_PROG_DIR', 'CARSIM_PROG') ?? DEFAULT_PROG);
  const dataDir = stripTrailingSep(o.dataDir ?? o.datadir ?? firstEnv('CARSIM_DATA_DIR', 'CARSIM_DATADIR') ?? DEFAULT_DATA);
  const artifactsDir = stripTrailingSep(
    o.artifactsDir ?? firstEnv('CARSIM_MCP_ARTIFACTS') ?? DEFAULTS.artifactsDir ?? path.join(PROJECT_ROOT, 'artifacts'),
  );
  const matlabExe = path.resolve(o.matlabExe ?? firstEnv('CARSIM_MATLAB_EXE') ?? DEFAULTS.matlabExe);
  // CarSim 按 ANSI(GBK) 打开文件：中文路径必乱码。所有 CarSim 侧文件放纯 ASCII 工作目录。
  // 默认 %LOCALAPPDATA%\carsim-mcp（ASCII），环境变量 CARSIM_MCP_WORK_DIR 可覆盖。
  const workDir = stripTrailingSep(
    o.workDir ??
      firstEnv('CARSIM_MCP_WORK_DIR') ??
      path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'carsim-mcp'),
  );
  const lockDir = stripTrailingSep(
    o.lockDir ??
      firstEnv('CARSIM_MCP_LOCK_DIR') ??
      path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'CarsimMCP', 'locks'),
  );
  const maxParallelRuns = toInt(
    o.maxParallelRuns ?? firstEnv('CARSIM_MCP_MAX_PARALLEL') ?? DEFAULTS.maxParallelRuns,
    DEFAULTS.maxParallelRuns,
    1,
    4,
  );
  const guiDisabled = String(
    o.guiDisabled ?? firstEnv('CARSIM_MCP_DISABLE_GUI') ?? (DEFAULTS.guiDisabled ? '1' : '0'),
  ) === '1';

  /** @type {Config} */
  const cfg = {
    progDir,
    dataDir,
    artifactsDir,
    workDir,
    solverExe: path.resolve(o.solverExe ?? path.join(progDir, 'Programs', 'VS_SolverWrapper_CLI_64.exe')),
    browserExe: path.resolve(o.browserExe ?? path.join(progDir, 'CarSim_64.exe')),
    visualizerExe: path.resolve(
      o.visualizerExe ?? path.join(progDir, 'Programs', 'VsVisualizer', 'VsVisualizer64', 'VsVisualizer.exe'),
    ),
    licenseMgrExe: path.resolve(o.licenseMgrExe ?? path.join(progDir, 'Programs', 'cslm.exe')),
    sfuncDir: path.resolve(o.sfuncDir ?? path.join(progDir, 'Programs', 'solvers', 'Matlab')),
    matlabExe,
    lockDir,
    maxParallelRuns,
    runTimeoutMs: toInt(o.runTimeoutMs ?? DEFAULTS.runTimeoutMs, 600000, 1, 86400000),
    watchStableMs: toInt(o.watchStableMs ?? DEFAULTS.watchStableMs, 1500, 0, 600000),
    watchTimeoutMs: toInt(o.watchTimeoutMs ?? DEFAULTS.watchTimeoutMs, 300000, 1, 86400000),
    animatorTemplate: path.resolve(o.animatorTemplate ?? path.join(dataDir, 'Runs', 'animator.par')),
    licenseWaitMs: toInt(o.licenseWaitMs ?? DEFAULTS.licenseWaitMs, 8000, 0, 600000),
    guiDisabled,
  };
  return cfg;
}

export default { resolveConfig, DEFAULTS, PROJECT_ROOT };
