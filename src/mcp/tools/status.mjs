/**
 * `carsim_status` —— 环境体检（TOOL_SPEC §1）。
 *
 * 依赖探测失败**不抛错**：写进 warnings 并给 false/null；只有 progDir / dataDir 缺失才 CARSIM_NOT_FOUND。
 * 不占 DATADIR 运行槽。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CODES, CarSimError } from '../errors.mjs';
import { guiModulesPresent, loadCore, loadGui, moduleExists, moduleRoot } from '../modules.mjs';
import { listOccupants } from '../locks.mjs';
import { TOOL_COUNT } from './expected.mjs';
import { defineTool } from './common.mjs';

export const PRODUCT_VERSION = '2022.1';

/** 进程（服务器）启动时刻：模块在服务器启动时加载。用于发现「源码改了但服务器还是旧代码」。 */
const PROCESS_STARTED_AT = Date.now();

/** 扫描 moduleRoot/src 下 .mjs 的最新 mtime，判断运行中的服务器代码是否过期。 */
function newestSourceInfo() {
  let newestMs = 0;
  let newestFile = null;
  try {
    const root = path.join(moduleRoot(), 'src');
    const entries = readdirSync(root, { recursive: true, withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !/\.mjs$/i.test(ent.name)) continue;
      const dir = ent.parentPath ?? ent.path ?? root;
      const file = path.join(dir, ent.name);
      try {
        const st = statSync(file);
        if (st.mtimeMs > newestMs) {
          newestMs = st.mtimeMs;
          newestFile = file;
        }
      } catch {
        /* 忽略单文件竞态 */
      }
    }
  } catch {
    /* 扫描失败不阻断体检 */
  }
  return { newestMs: Math.round(newestMs), newestFile };
}

/** 动态探测 HKCR\CarSim.Application 是否已注册（不写注册表）。 */
function detectComRegistered() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync('reg', ['query', 'HKCR\\CarSim.Application'], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /CLSID/i.test(out);
  } catch {
    return false;
  }
}

function safeStat(p) {
  try {
    const st = statSync(p);
    return { sizeBytes: st.size, mtimeMs: Math.round(st.mtimeMs) };
  } catch {
    return { sizeBytes: null, mtimeMs: null };
  }
}

function detectVersion(progDir) {
  const m = /CarSim[\\/]+CarSim(\d{4}\.\d+)|CarSim(\d{4}\.\d+)/i.exec(String(progDir));
  if (m) return m[1] || m[2];
  const m2 = /(\d{4}\.\d+)/.exec(String(progDir));
  return m2 ? m2[1] : PRODUCT_VERSION;
}

export const statusTool = defineTool({
  name: 'carsim_status',
  title: 'CarSim 环境体检',
  description:
    '体检：一次回答 CarSim MCP 现在能不能用——程序目录、数据目录、求解器、许可、GUI、联合仿真能力。' +
    '什么时候用：任何工具报错前先跑它，定位到底缺什么。写入：无（只读探测，不占 DATADIR 运行槽）。',
  inputSchema: {
    verbose: z.boolean().default(false),
  },
  gui: false,
  writes: false,
  locks: false,
  timeoutMs: 30000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    const warnings = [];
    const exists = (p) => {
      try {
        return Boolean(p) && existsSync(p);
      } catch {
        return false;
      }
    };
    const bin = (p) => ({
      path: p,
      exists: exists(p),
      ...(args.verbose ? safeStat(p) : {}),
    });

    if (!exists(cfg.progDir)) {
      throw new CarSimError(
        CODES.NOT_FOUND,
        `CarSim 程序目录不存在：${cfg.progDir}`,
        '设置环境变量 CARSIM_PROG_DIR 指向 CarSim 2022.1 安装目录（默认 C:\\Program Files (x86)\\CarSim2022.1_Prog）。',
        { path: cfg.progDir },
      );
    }
    if (!exists(cfg.dataDir)) {
      throw new CarSimError(
        CODES.NOT_FOUND,
        `CarSim 数据目录不存在：${cfg.dataDir}`,
        '设置环境变量 CARSIM_DATA_DIR 指向可写数据库目录（本机默认 C:\\Users\\luozh\\Desktop\\carsim_data）。',
        { path: cfg.dataDir },
      );
    }

    const bins = {
      solver: bin(cfg.solverExe),
      browser: bin(cfg.browserExe),
      visualizer: bin(cfg.visualizerExe),
      licenseManager: bin(cfg.licenseMgrExe),
      matlab: bin(cfg.matlabExe),
    };
    for (const [name, info] of Object.entries(bins)) {
      if (!info.exists) warnings.push(`${name} 不存在：${info.path}`);
    }

    // GUI / 许可状态：GUI 模块未就绪时降级，不影响体检本身。
    let processes = [];
    let windows = [];
    const guiReady = guiModulesPresent() && String(process.env.CARSIM_MCP_DISABLE_GUI || '') !== '1';
    if (guiReady) {
      try {
        const procs = await loadGui('procs');
        processes = (await procs.listProcesses({ names: ['CarSim_64.exe', 'VsVisualizer.exe', 'cslm.exe'] })) || [];
        windows = (await procs.findWindows({ titles: ['CarSim', 'VS Visualizer'] })) || [];
      } catch (err) {
        warnings.push(`GUI 进程探测失败：${err?.message || err}`);
      }
    } else {
      warnings.push('src/gui 未就绪或 CARSIM_MCP_DISABLE_GUI=1：GUI 族工具当前不可用');
    }

    const browserPids = processes.filter((p) => /CarSim_64\.exe$/i.test(p.name || '')).map((p) => p.pid);
    const licenseManagerRunning = processes.some((p) => /cslm\.exe$/i.test(p.name || ''));
    const browserRunning = browserPids.length > 0;

    // 联合仿真能力：优先问 cosim 模块，缺模块时用文件存在性判断。
    const cosimWarnings = [];
    let matlabAvailable = exists(cfg.matlabExe);
    const sfuncDir = cfg.sfuncDir || path.join(cfg.progDir, 'Programs', 'solvers', 'Matlab');
    let solverSfExists = exists(path.join(sfuncDir, 'Solver_SF.slx'));
    let mexExists = exists(path.join(sfuncDir, 'vs_sf.mexw64'));
    if (moduleExists('src/core/matlab.mjs')) {
      try {
        const matlab = await loadCore('matlab');
        const info = await matlab.matlabAvailable(cfg);
        matlabAvailable = Boolean(info?.available);
        if (info?.exe) bins.matlab = { path: info.exe, exists: exists(info.exe) };
      } catch (err) {
        cosimWarnings.push(`matlabAvailable 探测失败：${err?.message || err}`);
      }
    }

    const comRegistered = detectComRegistered();
    const src = newestSourceInfo();
    const codeStale = src.newestMs > PROCESS_STARTED_AT;
    if (codeStale) {
      warnings.push(
        `源码在 MCP 服务器进程启动（${new Date(PROCESS_STARTED_AT).toISOString()}）后被修改（最新：${src.newestFile}），` +
          '当前进程仍加载旧代码；修改 src/ 或 assets/ 后需重启 DSH / 重连 MCP 服务器才会生效。',
      );
    }

    const occupants = listOccupants(cfg, cfg.dataDir);

    return {
      ok: true,
      product: {
        id: 'CarSim',
        version: detectVersion(cfg.progDir),
        progDir: cfg.progDir,
        dataDir: cfg.dataDir,
        dataDirExists: true,
      },
      bins,
      license: {
        browserRunning,
        browserPids,
        licenseManagerRunning,
        advice:
          'headless 可直接跑；若日志出现 license 字样，用 mode:"browser-license" 或运行 PROG\\Programs\\cslm.exe -min。',
      },
      gui: {
        srcGuiAvailable: guiReady,
        visualizerAvailable: bins.visualizer.exists,
        windows: windows.map((w) => ({ pid: w.pid, title: w.title })),
      },
      cosim: {
        matlabAvailable,
        matlabExe: cfg.matlabExe,
        sfuncDir,
        solverSfExists,
        mexExists,
      },
      com: {
        registered: comRegistered,
        note: comRegistered
          ? 'HKCR\\CarSim.Application 已注册：可用 CarSim.Application COM（GoHome → Gotolibrary → Run → StartAnimator）驱动 GUI 展开并运行数据集；参考 skill carsim-mcp。'
          : 'HKCR\\CarSim.Application 未注册；如需 COM 自动化，运行 "C:\\Program Files (x86)\\CarSim2022.1_Prog\\CarSim.exe" /RegServer 后重试。',
      },
      server: {
        pid: process.pid,
        startedAt: new Date(PROCESS_STARTED_AT).toISOString(),
        uptimeMs: Math.round(process.uptime() * 1000),
        sourceNewestMtimeMs: src.newestMs,
        sourceNewestFile: src.newestFile,
        codeStale,
        note: codeStale
          ? '当前 MCP 进程加载的代码早于 src/ 最新修改；请重启 DSH / 重连 MCP 服务器。'
          : '当前 MCP 进程加载的代码不旧于 src/ 最新修改。',
      },
      tools: TOOL_COUNT,
      locks: {
        datadir: cfg.dataDir,
        slots: occupants.length,
        occupants,
      },
      modules: {
        configSource: cfg.source || 'config.mjs',
        gui: guiReady,
        core: {
          par: moduleExists('src/core/par.mjs'),
          datasets: moduleExists('src/core/datasets.mjs'),
          simfile: moduleExists('src/core/simfile.mjs'),
          derive: moduleExists('src/core/derive.mjs'),
          solver: moduleExists('src/core/solver.mjs'),
          results: moduleExists('src/core/results.mjs'),
          sweep: moduleExists('src/core/sweep.mjs'),
        },
        cosim: moduleExists('src/cosim/build.mjs') && moduleExists('src/cosim/run.mjs'),
      },
      warnings: [...warnings, ...cosimWarnings],
    };
  },
});
