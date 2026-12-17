/**
 * 惰性模块加载器：src/core、src/cosim、src/gui 一律**动态 import**。
 *
 * 目的（t3 硬要求）：这些模块由其他成员并行开发，任何缺失都只能变成结构化
 * CARSIM_NOT_READY，绝不能在进程启动阶段崩掉（否则会卡住所有人）。
 *
 * 测试支持：`CARSIM_MCP_MODULE_ROOT` 可把模块根切到测试 fixture，用于在 core 尚未交付时
 * 验证适配层（见 test/mcp/fixtures）。
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CODES, CarSimError, notReady } from './errors.mjs';
import { PROJECT_ROOT } from './config.mjs';

const cache = new Map();

export function moduleRoot() {
  const override = process.env.CARSIM_MCP_MODULE_ROOT;
  return override ? path.resolve(override) : PROJECT_ROOT;
}

/** 模块相对路径 → 绝对路径（沙箱根外的路径一律拒绝，防止 env 注入到敏感目录）。 */
export function moduleAbs(rel) {
  const root = moduleRoot();
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(root)) {
    throw new CarSimError(CODES.INTERNAL, `模块路径越界：${rel}`, '检查 CARSIM_MCP_MODULE_ROOT');
  }
  return abs;
}

export function moduleExists(rel) {
  try {
    return existsSync(moduleAbs(rel));
  } catch {
    return false;
  }
}

/**
 * 动态加载模块。
 * @param {string} rel 相对模块根的路径，如 'src/core/par.mjs'
 * @param {{what?:string, hint?:string}} [opts]
 */
export async function loadModule(rel, opts = {}) {
  const cached = cache.get(rel);
  if (cached) return cached;
  const abs = moduleAbs(rel);
  if (!existsSync(abs)) {
    throw notReady(
      opts.what || rel,
      opts.hint ||
        `缺失模块 ${rel}；先完成对应开发任务（core-dev / cosim-dev / gui-dev），或设置 CARSIM_MCP_DISABLE_GUI=1 跳过 GUI 族。`,
    );
  }
  try {
    const mod = await import(pathToFileURL(abs).href + `?v=${Date.now()}`);
    cache.set(rel, mod);
    return mod;
  } catch (err) {
    if (err && (err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'MODULE_NOT_FOUND')) {
      throw new CarSimError(
        CODES.NOT_READY,
        `模块 ${rel} 的依赖缺失：${err.message}`,
        '对应模块尚未完成依赖安装或 import 路径有误；这属于实现方问题，不是调用参数问题。',
        { module: rel, cause: String(err.message) },
      );
    }
    throw new CarSimError(
      CODES.INTERNAL,
      `加载模块 ${rel} 失败：${err && err.message ? err.message : String(err)}`,
      '该模块自身抛出异常；查看 stderr 日志中的堆栈定位。',
      { module: rel },
      err,
    );
  }
}

export function loadCore(name, hint) {
  return loadModule(`src/core/${name}.mjs`, { what: `src/core/${name}.mjs`, hint });
}

export function loadCosim(name) {
  return loadModule(`src/cosim/${name}.mjs`, {
    what: `src/cosim/${name}.mjs`,
    hint: '联合仿真模块（cosim-dev）尚未交付；先完成该任务，或只用 headless 仿真工具。',
  });
}

export function loadGui(name) {
  if (String(process.env.CARSIM_MCP_DISABLE_GUI || '') === '1') {
    throw notReady(
      'GUI 族被 CARSIM_MCP_DISABLE_GUI=1 禁用',
      '去掉环境变量 CARSIM_MCP_DISABLE_GUI 后重启服务器即可使用 GUI 工具。',
    );
  }
  return loadModule(`src/gui/${name}.mjs`, {
    what: `src/gui/${name}.mjs`,
    hint: 'GUI 模块（gui-dev）尚未交付；先完成 gui-dev 任务，或设置 CARSIM_MCP_DISABLE_GUI=1 跳过 GUI 族。',
  });
}

/** 环境里是否存在 GUI 模块（carsim_status 诊断用，不抛错）。 */
export function guiModulesPresent() {
  return ['procs', 'browser', 'animator', 'watch'].every((n) => moduleExists(`src/gui/${n}.mjs`));
}

export function resetModuleCache() {
  cache.clear();
}
