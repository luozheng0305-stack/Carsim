/**
 * 配置解析（MCP 侧的薄适配层）。
 *
 * 优先级：src/config.mjs（core-dev 交付后） > 本文件的 fallbackResolveConfig。
 * 为什么要有 fallback：core 尚未交付时 `initialize/tools/list/carsim_status` 必须仍能跑通，
 * 否则会让其他成员与 MCP 客户端全部卡住（t3 硬要求）。
 */
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from './log.mjs';

export const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export const DEFAULTS = Object.freeze({
  progDir: 'C:\\Program Files (x86)\\CarSim2022.1_Prog',
  dataDir: 'C:\\Users\\luozh\\Desktop\\carsim_data',
  artifactsDir: path.join(PROJECT_ROOT, 'artifacts'),
  matlabExe: 'C:\\Program Files\\MATLAB\\R2023b\\bin\\matlab.exe',
  maxParallelRuns: 1,
  runTimeoutMs: 600000,
  watchStableMs: 1500,
  watchTimeoutMs: 300000,
  licenseWaitMs: 8000,
});

function envFirst(...names) {
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function toPosixSlashes(value) {
  return String(value).replace(/\//g, '\\');
}

/** 与 src/config.mjs 的 resolveConfig 同名的兜底实现（字段与 DESIGN §12.1 一致）。 */
export function fallbackResolveConfig(overrides = {}) {
  const progDir = toPosixSlashes(
    overrides.progDir || envFirst('CARSIM_PROG_DIR', 'CARSIM_PROG') || DEFAULTS.progDir,
  );
  const dataDir = toPosixSlashes(
    overrides.dataDir || envFirst('CARSIM_DATA_DIR', 'CARSIM_DATADIR') || DEFAULTS.dataDir,
  );
  const artifactsDir = toPosixSlashes(
    overrides.artifactsDir || envFirst('CARSIM_MCP_ARTIFACTS') || DEFAULTS.artifactsDir,
  );
  const maxParallelRaw = Number(
    overrides.maxParallelRuns ?? envFirst('CARSIM_MCP_MAX_PARALLEL') ?? DEFAULTS.maxParallelRuns,
  );
  const maxParallelRuns = Number.isFinite(maxParallelRaw)
    ? Math.min(4, Math.max(1, Math.trunc(maxParallelRaw)))
    : 1;
  const lockDir = toPosixSlashes(
    overrides.lockDir ||
      envFirst('CARSIM_MCP_LOCK_DIR') ||
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'CarsimMCP', 'locks'),
  );
  const sfuncDir = path.join(progDir, 'Programs', 'solvers', 'Matlab');
  return {
    progDir,
    dataDir,
    artifactsDir,
    solverExe: path.join(progDir, 'Programs', 'VS_SolverWrapper_CLI_64.exe'),
    browserExe: path.join(progDir, 'CarSim_64.exe'),
    visualizerExe: path.join(progDir, 'Programs', 'VsVisualizer', 'VsVisualizer64', 'VsVisualizer.exe'),
    licenseMgrExe: path.join(progDir, 'Programs', 'cslm.exe'),
    sfuncDir,
    matlabExe: toPosixSlashes(overrides.matlabExe || envFirst('CARSIM_MATLAB_EXE') || DEFAULTS.matlabExe),
    lockDir,
    maxParallelRuns,
    runTimeoutMs: Number(overrides.runTimeoutMs || DEFAULTS.runTimeoutMs),
    watchStableMs: Number(overrides.watchStableMs || DEFAULTS.watchStableMs),
    watchTimeoutMs: Number(overrides.watchTimeoutMs || DEFAULTS.watchTimeoutMs),
    animatorTemplate: path.join(dataDir, 'Runs', 'animator.par'),
    licenseWaitMs: Number(overrides.licenseWaitMs || DEFAULTS.licenseWaitMs),
    /** 本 MCP 侧字段：是否禁用 GUI 族（CARSIM_MCP_DISABLE_GUI=1）。 */
    guiDisabled: overrides.guiDisabled ?? envFirst('CARSIM_MCP_DISABLE_GUI') === '1',
    source: 'mcp-fallback',
  };
}

let configModuleCache;

async function loadCoreConfigModule() {
  if (configModuleCache !== undefined) return configModuleCache;
  const target = path.join(PROJECT_ROOT, 'src', 'config.mjs');
  if (!existsSync(target)) {
    configModuleCache = null;
    return null;
  }
  try {
    const mod = await import(new URL('src/config.mjs', `file://${PROJECT_ROOT.replace(/\\/g, '/')}/`).href);
    configModuleCache = typeof mod.resolveConfig === 'function' ? mod : null;
  } catch (err) {
    log.warn('src/config.mjs 存在但加载失败，退回 MCP fallback 配置', { message: err?.message });
    configModuleCache = null;
  }
  return configModuleCache;
}

/**
 * 解析配置。`overrides.dataDir` 来自工具的 `datadir` 参数（多数据库支持）。
 * @param {{dataDir?:string, datadir?:string, [k:string]:unknown}} [overrides]
 */
export async function loadConfig(overrides = {}) {
  const normalized = { ...overrides };
  if (normalized.datadir && !normalized.dataDir) normalized.dataDir = normalized.datadir;
  if (normalized.dataDir) normalized.dataDir = toPosixSlashes(normalized.dataDir);
  if (normalized.artifactsDir) normalized.artifactsDir = toPosixSlashes(normalized.artifactsDir);

  const mod = await loadCoreConfigModule();
  if (mod) {
    try {
      const cfg = mod.resolveConfig(normalized);
      if (cfg && cfg.dataDir) {
        cfg.guiDisabled =
          cfg.guiDisabled ?? String(process.env.CARSIM_MCP_DISABLE_GUI || '') === '1';
        return cfg;
      }
    } catch (err) {
      log.warn('resolveConfig 抛出异常，退回 MCP fallback 配置', { message: err?.message });
    }
  }
  return fallbackResolveConfig(normalized);
}

/** 供测试重置（切换 CARSIM_MCP_MODULE_ROOT 后需要重新探测 src/config.mjs）。 */
export function resetConfigCache() {
  configModuleCache = undefined;
}
