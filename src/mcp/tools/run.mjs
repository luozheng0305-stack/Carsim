/**
 * `carsim_run` —— 三种模式的仿真执行（TOOL_SPEC §7）。
 *
 * headless         : core/solver CLI 直接跑（占 DATADIR 运行槽）
 * browser-license  : 先确保 VS Browser 起来供许可，再跑 CLI（占槽）
 * interactive      : 打开界面，等人在界面里点 Run，工具只做 watch（不占槽）
 *
 * 返回值严格按 docs/DESIGN.md §6.3，另加 interactive 的 requestedPar / detectedRunId。
 */
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { CODES, CarSimError, argInvalid } from '../errors.mjs';
import { loadCore, loadGui } from '../modules.mjs';
import { assertRunId } from '../paths.mjs';
import {
  assertFileExists,
  defineTool,
  existingResultArtifacts,
  isRunId,
  recordSchema,
  resolveInputPath,
  resultArtifacts,
  runIdFromParPath,
  runParPath,
  runResultsDir,
  tailLines,
} from './common.mjs';

/** 检测 CarSim 库存的「未展开」原始 run par：含 symbol_push、缺 MODEL_LAYOUT / PRODUCT_NAME。 */
function isUnexpandedRunPar(parPath) {
  try {
    if (!parPath || !/\.par$/i.test(parPath) || !existsSync(parPath)) return false;
    const buf = readFileSync(parPath);
    const text = buf.subarray(0, Math.min(buf.length, 32768)).toString('latin1');
    const lines = text.split(/\r?\n/);
    const hasModelLayout = lines.some((l) => /^MODEL_LAYOUT\b/.test(l.trim()));
    const hasProduct = lines.some((l) => /^PRODUCT_NAME\b/.test(l.trim()));
    const hasSymbol = lines.some((l) => /^symbol_(?:push|add)\b/i.test(l.trim()));
    const isRunControl = /^#FullDataName[^\r\n]*CarSim Run Control/m.test(text) || /^#VEHICLECODE\b/m.test(text);
    return hasSymbol && !hasModelLayout && !hasProduct && isRunControl;
  } catch {
    return false;
  }
}

function readTextTail(file, count = 20) {
  try {
    if (!existsSync(file)) return [];
    const size = statSync(file).size;
    const fd = readFileSync(file);
    const slice = size > 256 * 1024 ? fd.subarray(size - 256 * 1024) : fd;
    return tailLines(slice.toString('utf8'), count);
  } catch {
    return [];
  }
}

async function rootSimfileInfo(cfg) {
  const file = path.join(cfg.dataDir, 'simfile.sim');
  if (!existsSync(file)) return null;
  const core = await loadCore('par');
  const doc = await core.readParFile(file);
  const lines = (doc?.lines || []).map((line, index) => ({
    name: line.keyword ?? line.name ?? '',
    value: line.value ?? '',
    kind: line.kind ?? 'entry',
    lineNo: line.lineNo ?? index + 1,
  }));
  const root = lines.find((l) => /ROOT_FILE_NAME/.test(String(l.name)));
  const input = lines.find((l) => /^INPUT$/i.test(String(l.name)));
  return {
    file,
    runId: root ? String(root.value).trim() : null,
    inputPar: input ? String(input.value).trim() : null,
  };
}

/** 从 run par 路径（Runs\Run_x.par 或 Results\Run_x\Run_all.par）推断 runId。 */
function sourceRunIdFromPath(parPath) {
  const base = path.basename(String(parPath || '')).replace(/\.par$/i, '');
  if (isRunId(base)) return base;
  const parent = path.basename(path.dirname(String(parPath || '')));
  return isRunId(parent) ? parent : null;
}

/**
 * COM 驱动的 interactive 模式：轮询 Results\<publishedRunId>\LastRun_log.txt 直到完成。
 * （不走 watchResults：StarAnimator 返回时结果目录可能已存在，includeExisting:false 会把它当 baseline 排除。）
 */
async function pollComRunResult(cfg, runId, { timeoutMs, signal, watchMod }) {
  const resultsDir = runResultsDir(cfg, runId);
  const logPath = path.join(resultsDir, 'LastRun_log.txt');
  const deadline = Date.now() + Math.max(1000, timeoutMs);
  let lastLog = '';
  let lastStatus = { finished: false };
  while (Date.now() < deadline) {
    if (signal?.aborted) {
      throw new CarSimError(CODES.CANCELLED, '等待 COM 驱动的 CarSim 结果被取消', '重试即可。', { runId });
    }
    try {
      lastLog = readFileSync(logPath, 'utf8');
      lastStatus = watchMod.parseRunLog(lastLog) || { finished: false };
      if (lastStatus.finished || watchMod.isLogComplete(lastLog)) {
        return {
          finished: true,
          status: {
            finished: true,
            stopTime: lastStatus.stopTime,
            stopReason: lastStatus.stopReason,
            rtime: lastStatus.rtime,
            readTime: lastStatus.readTime,
          },
          logTail: tailLines(lastLog, 20),
        };
      }
    } catch {
      /* 结果目录 / 日志还没落盘 */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { finished: false, status: lastStatus, logTail: tailLines(lastLog, 20) };
}

function buildEnvelope({
  cfg,
  runId,
  mode,
  driver,
  parPath,
  simfilePath,
  exitCode,
  timedOut,
  durationMs,
  status,
  licenseSuspected,
  logTail,
  warnings,
  extra = {},
}) {
  const artifacts = existingResultArtifacts(cfg, runId);
  const allWarnings = [...(warnings || [])];
  // 只报实际存在的产物；CSV 缺失时给出可执行指引（真因：run par 的 OPT_VS_FILETYPE=2 只写 .vs/.vsb，4 才写 CSV）。
  if (!artifacts.csv && !(status && status.error)) {
    allWarnings.push(
      `本次 run 没有生成 LastRun.csv：该 run 的 OPT_VS_FILETYPE 不是 4（CarSim 2 = 32 位 VS，只写 .vs/.vsb；4 = CSV）。` +
        `要 CSV：carsim_set_params({ runId: "${runId}", set: { OPT_VS_FILETYPE: 4 } }) 派生副本，再用 carsim_run({ runId: <新 runId>, mode: "interactive", interactiveDriver: "com" }) 跑副本；` +
        `filetype 4 的副本没有 .vsb，动画用原 run 调 carsim_animate。`,
    );
  }
  return {
    ok: true,
    runId,
    runDir: runResultsDir(cfg, runId),
    mode,
    driver,
    parPath: parPath ?? null,
    simfilePath: simfilePath ?? null,
    exitCode: exitCode ?? null,
    timedOut: Boolean(timedOut),
    durationMs: Math.max(0, Math.round(durationMs)),
    status: status || {},
    artifacts,
    licenseSuspected: Boolean(licenseSuspected),
    logTail: logTail || [],
    warnings: allWarnings,
    ...extra,
  };
}

export const runTool = defineTool({
  name: 'carsim_run',
  title: '运行 CarSim 仿真',
  description:
    '跑一次仿真，支持 headless / browser-license / interactive 三种 mode；可先派生参数副本再跑。' +
    '什么时候用：真正执行整车仿真并回收 Results 产物与运行状态。写入：Results\\<runId>\\*、artifacts\\sim 与 artifacts\\runs 日志；headless/browser-license 占 DATADIR 运行槽（interactive 不占，它只开界面并等结果）。',
  inputSchema: {
    runId: z.string().nullish(),
    parPath: z.string().nullish(),
    mode: z.enum(['headless', 'browser-license', 'interactive']).nullish(),
    set: recordSchema.nullish(),
    target: z.enum(['run', 'procedure', 'vehicle']).nullish(),
    newRunId: z.string().nullish(),
    timeoutMs: z.number().int().min(1000).nullish(),
    licenseWaitMs: z.number().int().min(0).nullish(),
    interactiveDriver: z.enum(['watch', 'com']).nullish(),
    interactiveTimeoutMs: z.number().int().min(1000).nullish(),
    purgeOnSuccess: z.boolean().nullish(),
  },
  gui: false,
  // 只有真正驱动求解器时才占槽；interactive 只开界面 + 只读扫描。
  locks: (args) => (args.mode ?? 'headless') !== 'interactive',
  writes: true,
  timeoutMs: 600000,
  deadlineGraceMs: 8000,
  async handler(args, ctx) {
    const { cfg } = ctx;
    const mode = args.mode ?? 'headless';
    const warnings = [];
    const started = Date.now();

    if (args.interactiveDriver === 'com' && mode !== 'interactive') {
      throw argInvalid(
        'interactiveDriver:"com" 只在 mode:"interactive" 时有效',
        '用 mode:"interactive", interactiveDriver:"com" 让 CarSim 界面展开并运行为数据集；纯无界面请直接 mode:"headless" 或 browser-license。',
      );
    }
    if (args.runId) assertRunId(args.runId);
    if (args.set && Object.keys(args.set).length && args.target === undefined) {
      warnings.push('给了 set 但未给 target，默认改 run par 本身（procedure/vehicle 更常见）。');
    }
    if (args.newRunId) assertRunId(args.newRunId);

    const baseRunId = args.runId || null;
    let baseParPath = args.parPath ? resolveInputPath(cfg, args.parPath) : null;

    // ---- interactive：com 自动驱动 / watch 等人点 Run ----
    if (mode === 'interactive') {
      if (args.set && Object.keys(args.set).length) {
        throw argInvalid(
          'interactive 模式不支持 set',
          '先用 carsim_set_params 派生参数副本，再在界面里打开对应 run 运行；或改用 headless。',
        );
      }

      if ((args.interactiveDriver ?? 'watch') === 'com') {
        const sourceRunId = baseRunId || (baseParPath ? sourceRunIdFromPath(baseParPath) : null);
        if (!sourceRunId) {
          throw argInvalid(
            'interactiveDriver:"com" 需要 runId（或指向某个 run 的 parPath）',
            '给 runId:"Run_..."；parPath 指向 Runs\\Run_x.par 或 Results\\Run_x\\Run_all.par 时会自动推断。',
          );
        }
        const sourcePar = runParPath(cfg, sourceRunId);
        assertFileExists(sourcePar, `run ${sourceRunId} 的 par`, '用 carsim_list_datasets 确认该 run 存在。');

        const browserMod = await loadGui('browser');
        const runningList = await browserMod.isBrowserRunning(cfg);
        if (Array.isArray(runningList) && runningList.length) {
          const pids = runningList.map((p) => p?.pid ?? p?.processId ?? null);
          throw new CarSimError(
            CODES.BUSY,
            `CarSim 正在运行（pid=${pids.map((p) => p ?? '?').join(',')}），COM 自动化前先关闭它`,
            '关闭 CarSim 窗口后重试；COM 会自己拉起 CarSim，并让库重建索引（约 30–60 秒）。',
            { pids },
          );
        }

        const library = await loadCore('library');
        const pub = await library.publishRunToLibrary(cfg, sourceRunId);
        warnings.push(`已发布为 CarSim 数据集「${pub.runDataset.dataSet}」（${pub.runDataset.library} / ${pub.runDataset.category}）。`);

        const stateMod = await loadGui('state');
        const prepared = await stateMod.prepareGuiForDataset(cfg, { runDatasetId: pub.runDataset.id });
        for (const w of prepared.warnings || []) warnings.push(w);

        const comMod = await loadGui('com');
        const comRes = await comMod.runCarSimCom(cfg, {
          dataSet: pub.runDataset.dataSet,
          library: pub.runDataset.library,
          category: pub.runDataset.category,
          startAnimator: true,
          animatorDelayMs: 2500,
          timeoutMs: 120000,
        });
        if (!comRes.ok) {
          throw new CarSimError(
            CODES.GUI_FAILED,
            `COM 驱动 CarSim 失败：${comRes.errors.join(' | ') || comRes.error || `cscript 退出码 ${comRes.exitCode}`}`,
            '看 detail.scriptPath / stdout / stderr；确认已执行 CarSim.exe /RegServer，且没有模态弹窗挡住 CarSim。',
            comRes,
          );
        }

        const watchMod = await loadGui('watch');
        const waited = await pollComRunResult(cfg, pub.runDataset.id, {
          timeoutMs: args.interactiveTimeoutMs ?? 300000,
          signal: ctx.signal,
          watchMod,
        });
        if (!waited.finished) {
          throw new CarSimError(
            CODES.TIMEOUT,
            `COM 已下发 Run，但 ${args.interactiveTimeoutMs ?? 300000} ms 内没有等到 Results\\${pub.runDataset.id} 完成`,
            '看 com.scriptPath / stdout；确认 CarSim 窗口里没有模态弹窗；或稍后用 carsim_watch_results 再抓。',
            {
              published: { datasetId: pub.runDataset.id, name: pub.runDataset.dataSet },
              com: { scriptPath: comRes.scriptPath, stdoutTail: comRes.stdout.split(/\r?\n/).slice(-10) },
              status: waited.status,
            },
          );
        }

        // COM 的 StartAnimator 窗口属于 CarSim 进程，CarSim 退出后动画窗口也消失；
        // 这里用独立的 VS Visualizer 常驻回放一次（失败只告警，不推翻已完成的仿真）。
        let animation = null;
        try {
          const animatorMod = await loadGui('animator');
          if (typeof animatorMod.playAnimation === 'function') {
            const played = await animatorMod.playAnimation(cfg, {
              runId: pub.runDataset.id,
              display: 'on',
              waitForWindowMs: 3000,
            });
            animation = {
              ok: true,
              pid: played.pid ?? null,
              reused: Boolean(played.reused),
              windowSeen: played.windowSeen ?? null,
              windowTitle: played.windowTitle ?? null,
              parPath: played.parPath ?? null,
              launchParPath: played.launchParPath ?? null,
            };
            warnings.push(`已用独立 VS Visualizer 常驻回放动画（pid=${played.pid ?? '?'}）。`);
          }
        } catch (err) {
          animation = { ok: false, code: err?.code ?? CODES.GUI_FAILED, message: err?.message ?? String(err) };
          warnings.push(
            `自动回放动画失败：${err?.message || err}。可稍后手动 carsim_animate({ runId: "${pub.runDataset.id}" }) 重试。`,
          );
        }

        return buildEnvelope({
          cfg,
          runId: pub.runDataset.id,
          mode,
          driver: 'com',
          parPath: baseParPath || sourcePar,
          simfilePath: null,
          exitCode: null,
          timedOut: false,
          durationMs: Date.now() - started,
          status: waited.status,
          licenseSuspected: false,
          logTail: waited.logTail,
          warnings: [...warnings, `CarSim 已在界面中运行并触发动画（COM StartAnimator）；结果在 Results\\${pub.runDataset.id}（源 run ${sourceRunId}）。`],
          extra: {
            requestedPar: baseParPath,
            detectedRunId: pub.runDataset.id,
            sourceRunId,
            published: {
              name: pub.runDataset.dataSet,
              datasetId: pub.runDataset.id,
              relPath: pub.runDataset.relPath,
              library: pub.runDataset.library,
              category: pub.runDataset.category,
            },
            com: { scriptPath: comRes.scriptPath, stdoutTail: comRes.stdout.split(/\r?\n/).slice(-10) },
            animationTriggered: true,
            animation,
          },
        });
      }

      const browser = await loadGui('browser');
      const launched = await browser.launchBrowser(cfg, {
        minimized: false,
        noLicensePopup: true,
        waitForWindowMs: 2000,
        focus: true,
        signal: ctx.signal,
      });
      const watch = await loadGui('watch');
      const res = await watch.watchResults(cfg, {
        sinceMs: 0,
        includeExisting: false,
        timeoutMs: args.interactiveTimeoutMs ?? 300000,
        stableMs: cfg.watchStableMs ?? 1500,
        pollMs: 500,
        requireCsv: true,
        maxRuns: 1,
        signal: ctx.signal,
      });
      const hit = (res?.runs || [])[0];
      if (!hit) {
        throw new CarSimError(
          CODES.TIMEOUT,
          `interactive 模式在 ${args.interactiveTimeoutMs ?? 300000} ms 内没有等到新结果`,
          '在 CarSim 界面里确认已点 Run 并跑完；或改用 mode:"headless" 由工具直接跑。',
          { launched, scanned: res?.scanned ?? 0 },
        );
      }
      const artifacts = hit.artifacts || resultArtifacts(cfg, hit.runId);
      return buildEnvelope({
        cfg,
        runId: hit.runId,
        mode,
        driver: 'gui+watch',
        parPath: baseParPath,
        simfilePath: null,
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - started,
        status: hit.status || {},
        licenseSuspected: false,
        logTail: readTextTail(artifacts.log, 20),
        warnings: [`已打开 CarSim 界面（pid=${launched?.pid ?? '?'}，reused=${Boolean(launched?.reused)}）。`, ...warnings],
        extra: { requestedPar: baseParPath, detectedRunId: hit.runId },
      });
    }

    // ---- 参数派生（两种 solver 模式都支持） ----
    let runId = baseRunId;
    let parPath = baseParPath;
    let derived = null;
    if (args.set && Object.keys(args.set).length) {
      const derive = await loadCore('derive');
      derived = await derive.deriveRun(cfg, {
        baseRunId: baseRunId || undefined,
        baseParPath: baseRunId ? undefined : baseParPath || undefined,
        newRunId: args.newRunId || undefined,
        target: args.target || 'run',
        edits: args.set,
        allowStructural: false,
      });
      runId = derived.runId;
      parPath = derived.parPath;
      warnings.push(`已派生参数副本：runId=${runId}（base 未改动）。`);
    }

    if (!runId && parPath) {
      const guess = runIdFromParPath(parPath);
      if (isRunId(guess)) {
        runId = guess;
        warnings.push(`未给 runId，按 par 文件名推断为 ${runId}（输出目录同名）。`);
      } else {
        throw argInvalid(
          `无法从 par 文件名推断合法 runId：${path.basename(parPath)}`,
          '显式给 runId（^Run_[A-Za-z0-9_.-]{1,76}$），它只用于命名输出目录。',
        );
      }
    }
    if (runId && !parPath) {
      parPath = runParPath(cfg, runId);
      assertFileExists(parPath, `run ${runId} 的 par`, '用 carsim_list_datasets 确认该 run 存在；或先 carsim_set_params 派生。');
    }

    // ---- 两者都缺：落到 DATADIR 根 simfile.sim ----
    let simfilePath;
    let rootInfo = null;
    if (!runId && !parPath) {
      rootInfo = await rootSimfileInfo(cfg);
      if (!rootInfo) {
        throw new CarSimError(
          CODES.ARG_INVALID,
          '没有给 runId/parPath，且 DATADIR 根目录没有 simfile.sim',
          '给 runId（推荐）或 parPath；并确认 CARSIM_DATA_DIR 指向正确的数据库目录。',
          { dataDir: cfg.dataDir },
        );
      }
      runId = rootInfo.runId && isRunId(rootInfo.runId) ? rootInfo.runId : 'Run_root_simfile';
      parPath = rootInfo.inputPar ? resolveInputPath(cfg, rootInfo.inputPar) : null;
      simfilePath = rootInfo.file;
      warnings.push(`未给 runId/parPath，使用 DATADIR 根 simfile.sim（runId=${runId}）。`);
    }

    // ---- 前置检查：未展开的原始 run par 在 CLI 下必然 T=0 失败，提前给可行路径 ----
    if (parPath && isUnexpandedRunPar(parPath)) {
      const expandedCandidate = runId ? path.join(runResultsDir(cfg, runId), 'Run_all.par') : null;
      const hasExpanded = expandedCandidate ? existsSync(expandedCandidate) : false;
      throw new CarSimError(
        CODES.PRECONDITION,
        `不能直接用无界面求解器跑未展开的 CarSim 原始 run par：${parPath}`,
        '该 par 只含 symbol_push 宏与 include，缺 MODEL_LAYOUT/PRODUCT_NAME；CLI 直接跑会在 T=0 报 vs_set_units（如 L_RELAX_X_TABLE 未识别）或 OPT_SPEED_OBJ 错误。' +
          (hasExpanded
            ? `已发现展开版 ${expandedCandidate}，可改用 carsim_run({ parPath: "${expandedCandidate}", mode: "headless" })；或 `
            : '先在 CarSim 界面里 Run 一次（carsim_publish_run → carsim_open_gui(showRunId) → 点 Run，或 COM 脚本 GoHome/Gotolibrary/Run/StartAnimator）让 CarSim 展开，') +
          '再从 Results\\<runId>\\Run_all.par 取展开版交给 carsim_run。',
        {
          parPath,
          runId: runId ?? null,
          unexpanded: true,
          expandedParAvailable: hasExpanded,
          expandedParPath: hasExpanded ? expandedCandidate : null,
        },
      );
    }

    // ---- browser-license：先确保浏览器在跑 ----
    let licenseInfo = null;
    if (mode === 'browser-license') {
      try {
        const browser = await loadGui('browser');
        licenseInfo = await browser.ensureBrowserForLicense(cfg, {
          waitMs: args.licenseWaitMs ?? 8000,
          signal: ctx.signal,
        });
        warnings.push(`许可浏览器已就绪（pid=${licenseInfo?.pid ?? '?'}，reused=${Boolean(licenseInfo?.reused)}）。`);
      } catch (err) {
        if (err?.code === CODES.NOT_READY) throw err;
        throw new CarSimError(
          CODES.LICENSE,
          `browser-license 模式无法启动 VS Browser：${err?.message || err}`,
          '确认 CarSim 已安装且许可有效；也可改用 mode:"headless" 或手动运行 PROG\\CarSim_64.exe。',
          { cause: err?.detail || String(err) },
        );
      }
    }

    // ---- 生成 simfile（root 模式直接用现成的） ----
    if (!simfilePath) {
      const simfile = await loadCore('simfile');
      const built = await simfile.buildSimfile(cfg, { runId, parPath });
      simfilePath = built.simfilePath;
      if (built?.warnings?.length) warnings.push(...built.warnings);
    }

    // ---- 跑求解器 ----
    // core/solver 默认走 sandbox：把 simfile 与 junction 化的 DATADIR 摆到 artifacts\workDir 下的
    // ASCII 沙箱根再以 cwd=sandbox 启动，**不碰共享的 <DATADIR>\simfile.sim**（DESIGN 要求不污染根目录）。
    // 因此这里直接传 simfilePath，由 core 决定 cwd；MCP 不做任何 staging。
    const solver = await loadCore('solver');
    const timeoutMs = args.timeoutMs ?? cfg.runTimeoutMs ?? 600000;
    let res;
    try {
      res = await solver.runSolver(cfg, { simfilePath, runId, timeoutMs, signal: ctx.signal });
    } catch (err) {
      if (err?.code) throw err;
      throw new CarSimError(
        CODES.RUN_FAILED,
        `求解器调用失败：${err?.message || err}`,
        '先跑 carsim_status 确认 solverExe 存在；再检查 par/simfile 是否完整。',
        { runId, simfilePath, parPath },
      );
    }

    // 输出目录必须就是本次 runId：不再「猜最新目录」，避免把别人的结果当成本次产物
    // （也是 purgeOnSuccess 误删他人 Results 的根源）。
    const effectiveRunId = runId;
    const artifacts = resultArtifacts(cfg, effectiveRunId);
    if (!existsSync(runResultsDir(cfg, effectiveRunId))) {
      warnings.push(`求解器没有生成 Results\\${effectiveRunId}；请用 carsim_status 确认许可与 cwd 语义。`);
    }
    const parsed = res?.parsed || {};
    const logTail = (res?.stdoutTail && res.stdoutTail.length ? res.stdoutTail : readTextTail(artifacts.log, 20)).slice(-20);
    const licenseSuspected = Boolean(parsed.licenseSuspected);
    const durationMs = res?.durationMs ?? Date.now() - started;

    if (res?.timedOut) {
      throw new CarSimError(
        CODES.TIMEOUT,
        `仿真超时（${timeoutMs} ms）：${effectiveRunId}`,
        '调大 timeoutMs；或用 carsim_read_results 先看已落盘的部分结果。',
        { runId: effectiveRunId, artifacts, logTail, parPath, simfilePath },
      );
    }
    if (typeof res?.exitCode === 'number' && res.exitCode !== 0) {
      const code = licenseSuspected ? CODES.LICENSE : CODES.RUN_FAILED;
      throw new CarSimError(
        code,
        `CarSim 求解器退出码 ${res.exitCode}${licenseSuspected ? '（疑似许可问题）' : ''}：${effectiveRunId}`,
        licenseSuspected
          ? '用 mode:"browser-license" 重试，或先运行 PROG\\Programs\\cslm.exe -min。'
          : '看 logTail 与 artifacts.log；常见原因是 par 引用断链或参数越界。',
        { exitCode: res.exitCode, runId: effectiveRunId, artifacts, logTail, parPath, simfilePath },
      );
    }

    if (args.purgeOnSuccess === true && (args.set || args.newRunId)) {
      // 只允许删「本次派生出来的那个 runId」的目录，且必须能对上 provenance、
      // 且目录确实是本次调用期间生成的（mtime >= started - 2s），避免误删他人结果。
      const targetDir = runResultsDir(cfg, runId);
      const provenance = derived?.provenancePath || null;
      let mtimeMs = NaN;
      try {
        mtimeMs = statSync(targetDir).mtimeMs;
      } catch {
        mtimeMs = NaN;
      }
      const ownedByThisCall =
        path.basename(targetDir) === runId &&
        Number.isFinite(mtimeMs) &&
        mtimeMs >= started - 2000 &&
        (!derived || Boolean(provenance));
      if (!ownedByThisCall) {
        warnings.push(`purgeOnSuccess 跳过：Results\\${runId} 无法证明由本次调用创建。`);
      } else {
        try {
          rmSync(targetDir, { recursive: true, force: true });
          warnings.push(`purgeOnSuccess：已删除本次新建的 Results\\${runId}。`);
        } catch (err) {
          warnings.push(`purgeOnSuccess 失败：${err?.message || err}`);
        }
      }
    }

    return buildEnvelope({
      cfg,
      runId: effectiveRunId,
      mode,
      driver: mode === 'browser-license' ? 'browser+cli' : 'cli',
      parPath,
      simfilePath,
      exitCode: res?.exitCode ?? null,
      timedOut: Boolean(res?.timedOut),
      durationMs,
      status: parsed,
      licenseSuspected,
      logTail,
      warnings,
      extra: derived ? { derivedFrom: baseRunId || baseParPath, overrides: derived.overrides || [] } : {},
    });
  },
});
