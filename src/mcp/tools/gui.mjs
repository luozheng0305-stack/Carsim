/**
 * GUI 工具族（TOOL_SPEC §12–§16）：
 *   carsim_open_gui / carsim_animate / carsim_watch_results / carsim_export_animation / carsim_gui_status
 *
 * 全部走 src/gui 动态加载；模块缺失 → CARSIM_NOT_READY，绝不拖垮服务器启动。
 * GUI 类工具启动即返回 pid，不等窗口；只有 watch/export 才等结果。
 */
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CODES, CarSimError, argInvalid } from '../errors.mjs';
import { loadCore, loadGui } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import { watchExplained } from '../watch-explain.mjs';
import { defineTool, intTuple, publishNameSchema, resolveInputPath, resultArtifacts, runIdSchema } from './common.mjs';

function assertDatadirExists(datadir) {
  if (datadir && !existsSync(datadir)) {
    throw new CarSimError(
      CODES.NOT_FOUND,
      `datadir 不存在：${datadir}`,
      '检查路径或省略 datadir 走 CARSIM_DATA_DIR 默认值。',
      { datadir },
    );
  }
}

export const openGuiTool = defineTool({
  name: 'carsim_open_gui',
  title: '打开 CarSim 界面',
  description:
    '打开或复用 VS Browser（幂等）：同 DATADIR 已在跑则返回同一个 pid；启动后台进程，不等待窗口。' +
    '给 showRunId 时先把该 run 发布进数据集库并写好 gui.state（下次启动直接显示它，需 CarSim 未在运行，否则 CARSIM_BUSY）。' +
    '什么时候用：要用界面看数据集/做实验，或需要许可浏览器在线。写入：无（只起进程，不占运行槽）；showRunId 模式会写数据集库与 gui.state。',
  inputSchema: {
    datadir: z.string().nullish(),
    minimized: z.boolean().nullish(),
    noLicensePopup: z.boolean().nullish(),
    waitForWindowMs: z.number().int().min(0).max(60000).nullish(),
    focus: z.boolean().nullish(),
    showRunId: runIdSchema.nullish(),
    showName: publishNameSchema,
  },
  gui: true,
  locks: false,
  writes: true,
  timeoutMs: 30000,
  async handler(args, ctx) {
    assertDatadirExists(args.datadir);
    // t26 / F1：显式 datadir 必须真正生效。cfg 字段名是 dataDir，GUI 路径（发布/gui.state/启动）
    // 若只读 cfg.dataDir，就会把入参指定的库静默忽略。
    const cfg = args.datadir ? { ...ctx.cfg, dataDir: args.datadir, datadir: args.datadir } : ctx.cfg;
    const showRunId = args.showRunId ?? null;
    if (showRunId) assertRunId(showRunId, 'showRunId');
    if (!showRunId && args.showName !== undefined && args.showName !== null) {
      throw argInvalid('showName 需要与 showRunId 一起使用', '只传 showRunId（默认名 "Agent <runId>"），或同时传 showRunId + showName。');
    }

    const browser = await loadGui('browser');
    let published = null;
    let prepared = null;
    if (showRunId) {
      // 先判 GUI 是否在跑：CarSim 运行期间改 gui.state 无效（退出时会被覆盖），且此时不该先发布。
      const running = await browser.isBrowserRunning({ ...cfg, datadir: cfg.dataDir });
      if (running) {
        const pid = typeof running === 'object' ? running.pid ?? null : null;
        throw new CarSimError(
          CODES.BUSY,
          `CarSim 正在运行${pid ? `（pid ${pid}）` : ''}：运行期间修改 gui.state 无效（退出时会被覆盖）`,
          '请先关闭 CarSim 窗口再重试',
          { pid, showRunId, datadir: cfg.dataDir },
        );
      }
      const library = await loadCore(
        'library',
        '发布模块（core/library.mjs）尚未就绪；先完成 core-dev 的发布任务（t21）。',
      );
      const pubOpts = args.showName !== undefined && args.showName !== null ? { name: args.showName } : {};
      published = await library.publishRunToLibrary(cfg, showRunId, pubOpts);
      const state = await loadGui('state');
      prepared = await state.prepareGuiForDataset(cfg, { runDatasetId: published.runDataset.id });
    }

    const res = await browser.launchBrowser(cfg, {
      minimized: args.minimized === true,
      noLicensePopup: args.noLicensePopup !== false,
      waitForWindowMs: args.waitForWindowMs ?? 0,
      focus: args.focus === true,
      signal: ctx.signal,
    });
    const base = {
      ok: true,
      pid: res?.pid ?? null,
      reused: Boolean(res?.reused),
      args: res?.args || [],
      datadir: args.datadir ?? null,
      effectiveDatadir: cfg.dataDir,
      windowSeen: Boolean(res?.windowSeen),
      startedAt: res?.startedAt ?? null,
    };
    if (!showRunId) return base;
    return {
      ...base,
      showRunId,
      published: {
        runDataset: published.runDataset,
        datasets: Array.isArray(published.datasets) ? published.datasets : [],
        warnings: Array.isArray(published.warnings) ? published.warnings : [],
      },
      indexRebuildExpected: true,
      warnings: [...(published.warnings || []), ...(prepared?.warnings || [])],
    };
  },
});

export const animateTool = defineTool({
  name: 'carsim_animate',
  title: '回放仿真动画',
  description:
    '为某次运行生成专用 animator par（不改进 DATADIR 模板），打开可视化器并返回其 pid。' +
    '什么时候用：结果需要做 3D 动画时。写入：artifacts\\anim\\<runId>\\animator.par。',
  inputSchema: {
    runId: z.string().nullish(),
    vsFile: z.string().nullish(),
    display: z.enum(['on', 'off']).nullish(),
    fullscreen: z.boolean().nullish(),
    windowSize: intTuple(1).nullish(),
    configName: z.string().nullish(),
    instanceName: z.string().nullish(),
    runSlot: z.number().int().min(0).max(100).nullish(),
    parPath: z.string().nullish(),
    skipPreconditions: z.boolean().nullish(),
  },
  gui: true,
  locks: false,
  writes: true,
  timeoutMs: 60000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    if (!args.runId && !args.vsFile) {
      throw argInvalid('需要 runId 或 vsFile 之一', 'runId 会取 Results\\<runId>\\LastRun.vs；vsFile 直接指定 ERD 文件。');
    }
    if (args.runId && args.vsFile) {
      throw argInvalid(
        'runId 与 vsFile 互斥',
        'runId 与 vsFile 互斥；想放某次具体结果请用 vsFile，想放某 run 的最新结果用 runId。',
      );
    }
    if (args.runId) assertRunId(args.runId);

    let vsFile = args.vsFile ? resolveInputPath(cfg, args.vsFile) : null;
    if (!vsFile && args.runId) vsFile = resultArtifacts(cfg, args.runId).vs;
    if (vsFile && !existsSync(vsFile)) {
      throw new CarSimError(
        CODES.NOT_FOUND,
        `动画数据不存在：${vsFile}`,
        '先跑一次 carsim_run 生成 LastRun.vs，或用 vsFile 指向已有 ERD。',
        { vsFile },
      );
    }

    const runId = args.runId || null;
    const outPar =
      args.parPath
        ? path.isAbsolute(args.parPath)
          ? args.parPath
          : path.resolve(cfg.artifactsDir, args.parPath)
        : path.join(cfg.artifactsDir, 'anim', runId || 'custom', 'animator.par');

    const animator = await loadGui('animator');
    // gui.buildAnimatorPar 对 runId 与 vsFile 是**互斥**的（同时给会 ARG_INVALID），
    // 所以这里只把用户显式给的那一个透传过去，另一个交给 gui 侧解析默认路径。
    const animatorArgs = {
      display: args.display ?? 'on',
      runSlot: args.runSlot ?? 0,
      outPar,
      configName: args.configName || undefined,
    };
    if (args.vsFile) animatorArgs.vsFile = vsFile;
    else animatorArgs.runId = runId;
    const built = await animator.buildAnimatorPar(cfg, animatorArgs);
    const played = await animator.playAnimation(cfg, {
      parPath: built?.parPath || outPar,
      configName: args.configName || undefined,
      fullscreen: args.fullscreen === true,
      windowSize: args.windowSize || undefined,
      instanceName: args.instanceName || undefined,
      skipPreconditions: args.skipPreconditions === true,
      signal: ctx.signal,
    });

    return {
      ok: true,
      runId,
      parPath: built?.parPath || outPar,
      vsFile: built?.vsFile || vsFile,
      pid: played?.pid ?? null,
      reused: Boolean(played?.reused),
      args: played?.args || [],
      edits: built?.edits || [],
      warnings: [...(built?.warnings || []), ...(played?.warnings || [])],
    };
  },
});

export const watchResultsTool = defineTool({
  name: 'carsim_watch_results',
  title: '等待并回收运行结果',
  description:
    '等待并发现 GUI 里点 Run 后新出现的完成结果（日志完成标记 + CSV 大小稳定即判定）。' +
    '缺 LastRun.csv 的 run 不静默过滤：默认口径列入 skipped + warnings + hint；' +
    'requireCsv:false 时命中并给出 csvMissing/availableArtifacts；同一 par 原地重写给 rewrittenInPlace。' +
    '什么时候用：人与 Agent 协作，人点界面、Agent 收结果。写入：无（只读扫描 Results\\）。',
  inputSchema: {
    datadir: z.string().nullish(),
    runId: z.string().nullish(),
    sinceMs: z.number().int().min(0).nullish(),
    includeExisting: z.boolean().nullish(),
    timeoutMs: z.number().int().min(1000).nullish(),
    stableMs: z.number().int().min(100).nullish(),
    pollMs: z.number().int().min(50).nullish(),
    requireCsv: z.boolean().nullish(),
    maxRuns: z.number().int().min(1).max(10).nullish(),
  },
  gui: true,
  locks: false,
  writes: false,
  timeoutMs: 300000,
  deadlineGraceMs: 8000,
  async handler(args, ctx) {
    assertDatadirExists(args.datadir);
    if (args.runId) assertRunId(args.runId);
    const watch = await loadGui('watch');
    return watchExplained(
      ctx.cfg,
      {
        runId: args.runId ?? null,
        sinceMs: args.sinceMs ?? 0,
        includeExisting: args.includeExisting === true,
        timeoutMs: args.timeoutMs ?? 300000,
        stableMs: args.stableMs ?? ctx.cfg.watchStableMs ?? 1500,
        pollMs: args.pollMs ?? 500,
        requireCsv: args.requireCsv !== false,
        maxRuns: args.maxRuns ?? 3,
      },
      { signal: ctx.signal, watchFn: watch.watchResults },
    );
  },
});

export const exportAnimationTool = defineTool({
  name: 'carsim_export_animation',
  title: '导出动画视频',
  description:
    '把一次运行的动画导出成 VSRAP 视频文件；可视化器分离进程完成（无界面），回收文件大小。' +
    '什么时候用：要把动画交付成文件时。写入：outFile 指向的 .vsrap 与 artifacts\\anim\\<runId>\\animator_export.par。',
  inputSchema: {
    runId: z.string().nullish(),
    outFile: z.string().min(1),
    overwrite: z.boolean().nullish(),
    timeoutMs: z.number().int().min(1000).nullish(),
    vsFile: z.string().nullish(),
    skipPreconditions: z.boolean().nullish(),
  },
  gui: true,
  locks: false,
  writes: true,
  timeoutMs: 300000,
  deadlineGraceMs: 8000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    if (!args.runId && !args.vsFile) {
      throw argInvalid('需要 runId 或 vsFile 之一', 'runId 会取 Results\\<runId>\\LastRun.vs。');
    }
    if (args.runId && args.vsFile) {
      throw argInvalid(
        'runId 与 vsFile 互斥',
        'runId 与 vsFile 互斥；想导出某次具体结果请用 vsFile，想导出某 run 的最新结果用 runId。',
      );
    }
    if (args.runId) assertRunId(args.runId);
    const outFile = path.isAbsolute(args.outFile)
      ? args.outFile
      : path.resolve(cfg.artifactsDir, args.outFile);
    if (existsSync(outFile) && args.overwrite !== true) {
      throw new CarSimError(
        CODES.IO,
        `目标文件已存在：${outFile}`,
        '换一个 outFile，或显式传 overwrite:true。',
        { outFile },
      );
    }

    const runId = args.runId || null;
    let vsFile = args.vsFile ? resolveInputPath(cfg, args.vsFile) : null;
    if (!vsFile && runId) vsFile = resultArtifacts(cfg, runId).vs;
    if (vsFile && !existsSync(vsFile)) {
      throw new CarSimError(CODES.NOT_FOUND, `动画数据不存在：${vsFile}`, '先跑一次 carsim_run 生成 LastRun.vs。', { vsFile });
    }

    const parPath = path.join(cfg.artifactsDir, 'anim', runId || 'custom', 'animator_export.par');
    const animator = await loadGui('animator');
    // 同 animate：gui 对 runId / vsFile 互斥，只透传用户显式给的那个。
    const exportAnimatorArgs = { display: 'off', outPar: parPath };
    if (args.vsFile) exportAnimatorArgs.vsFile = vsFile;
    else exportAnimatorArgs.runId = runId;
    const built = await animator.buildAnimatorPar(cfg, exportAnimatorArgs);
    const exported = await animator.exportVsrap(cfg, {
      parPath: built?.parPath || parPath,
      outFile,
      overwrite: args.overwrite === true,
      timeoutMs: args.timeoutMs ?? 300000,
      skipPreconditions: args.skipPreconditions === true,
      signal: ctx.signal,
    });

    let bytes = exported?.bytes ?? 0;
    if (!bytes && existsSync(outFile)) bytes = statSync(outFile).size;
    if (!existsSync(outFile) || bytes <= 0) {
      throw new CarSimError(
        CODES.GUI_FAILED,
        `导出未生成有效文件：${outFile}`,
        '看 VsVisualizer 的 stdout/退出码；确认导出参数与许可可用。',
        { outFile, exitCode: exported?.exitCode ?? null, parPath: built?.parPath || parPath },
      );
    }

    const warnings = [...(built?.warnings || []), ...(exported?.warnings || [])];
    if (path.extname(outFile).toLowerCase() !== '.vsrap') {
      warnings.push(`outFile 扩展名不是 .vsrap（${path.extname(outFile) || '无'}），请确认可视化器接受该格式。`);
    }
    return {
      ok: true,
      outFile,
      bytes,
      exitCode: exported?.exitCode ?? 0,
      parPath: built?.parPath || parPath,
      warnings,
    };
  },
});

export const guiStatusTool = defineTool({
  name: 'carsim_gui_status',
  title: 'GUI 进程状态',
  description:
    '回答「界面还在不在」：CarSim / 可视化器 / 许可进程、窗口标题、每个进程的 DATADIR。' +
    '什么时候用：GUI 操作异常或回收进程前。写入：无（只读进程表）。',
  inputSchema: {
    verbose: z.boolean().nullish(),
  },
  gui: true,
  locks: false,
  writes: false,
  timeoutMs: 30000,
  async handler(args) {
    const procs = await loadGui('procs');
    const names = ['CarSim_64.exe', 'VsVisualizer.exe', 'cslm.exe'];
    const processes = (await procs.listProcesses({ names })) || [];
    const windows = (await procs.findWindows({ titles: ['CarSim', 'VS Visualizer'] })) || [];
    let ps = { available: true, exe: 'powershell.exe' };
    if (typeof procs.psAvailable === 'function') {
      try {
        ps = (await procs.psAvailable()) || ps;
      } catch {
        ps = { available: false, exe: null };
      }
    }

    const rows = processes.map((p) => {
      const cmd = String(p.commandLine || '');
      const match = /(?:^|\s)-p\s+"?([^"]+)"?/i.exec(cmd);
      const row = {
        name: p.name,
        pid: p.pid,
        datadir: p.datadir ?? (match ? match[1] : null),
        commandLine: args.verbose === true ? cmd : cmd.length > 512 ? `${cmd.slice(0, 512)}…` : cmd,
        windowTitle: p.windowTitle ?? null,
        startedAt: p.startedAt ?? null,
      };
      if (args.verbose === true) row.commandLineFull = cmd;
      return row;
    });

    const browsers = rows.filter((r) => /CarSim_64\.exe$/i.test(r.name));
    const visualizers = rows.filter((r) => /VsVisualizer\.exe$/i.test(r.name));
    return {
      ok: true,
      processes: rows,
      windows: windows.map((w) => ({ pid: w.pid, title: w.title })),
      browser: {
        running: browsers.length > 0,
        count: browsers.length,
        datadirs: [...new Set(browsers.map((b) => b.datadir).filter(Boolean))],
      },
      visualizer: { running: visualizers.length > 0, count: visualizers.length },
      licenseManager: { running: rows.some((r) => /cslm\.exe$/i.test(r.name)) },
      ps: { available: Boolean(ps?.available), exe: ps?.exe ?? null },
    };
  },
});

export const guiTools = [openGuiTool, animateTool, watchResultsTool, exportAnimationTool, guiStatusTool];
