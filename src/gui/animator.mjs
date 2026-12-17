/**
 * src/gui/animator.mjs — VS Visualizer 动画回放 / VSRAP 导出
 *
 * 模板（33 行，只读，禁止修改）：
 *   ① 仓库内 vendored `assets/animator.template.par`（默认，含 ${DATADIR}/${PROGDIR}/${RUN_ID} 占位）
 *   ② 仅当 vendored 缺失才回落 <DATADIR>\Runs\animator.par
 *   ⚠ DATADIR\Runs\animator.par 是**可被 CarSim 覆盖**的共享文件：VS Browser 每跑一次
 *     就把它重写成指向自己 Results 的短 par（实测只剩 9–10 行、没有 DATASET 行）。
 *     所以不能把它当唯一模板，否则一次无关的界面运行就能把动画能力打挂（2026-12-14 事故）。
 * 关键行：
 *   set_run_slot 0
 *   DATASET <DATADIR>\Results\<runId>\LastRun.vs
 *   PARSFILE <DATADIR>\Results\<runId>\LastRun_all.par
 *     ← 必须指向 CarSim 生成的「展开版」LastRun_all.par（含 ADD_REFERENCE_FRAME / SET_X_NAME
 *       X_L1 等车轮参考帧动态通道）。指向原始 Runs\<runId>.par 时车身正常但车轮
 *       停在车底不动（2026-12-15 实测，GUI 生成的 Runs\animator.par 同样指向 LastRun_all.par）。
 *   DISPLAY OFF          ← 批处理用；界面可见必须 DISPLAY ON
 *
 * 可视化器命令行（Help\Manuals\VsVisualizer.pdf p.98）：
 *   VsVisualizer.exe [-c "配置名"] [-fs 0|1] [-i 实例名] [-pos x y] [-res w h]
 *                    [-tb 0|1] ["input parsfile"]
 *   VsVisualizer.exe -vsrap "<outFile>" [-vsrapoverwrite] "<parsfile>"
 *
 * 导出：buildAnimatorPar / buildVisualizerArgs / playAnimation / exportVsrap
 *
 * 实测（2026-12-13，VS Visualizer 2022.1.50278）：
 *  1. 交互播放接受含中文的 par 路径（CreateProcess 传 UTF-16，动画正常渲染）。
 *  2. `-vsrap` 导出模式的命令行解析会把非 ASCII 字符抹成 `_`：
 *     `C:\Users\luozh\Desktop\01-车辆仿真与工程\...` → `01-_______\...`，随后
 *     `(Error): Unable to open parsfile file: ...` + `VSRAP Creation Failed`。
 *     因此 exportVsrap 在检测到路径含非 ASCII 时，自动把 par 复制到 ASCII 暂存目录、
 *     在那里导出，再把 .vsrap 拷回目标路径。
 *  3. 导出进程正常结束时退出码仍是 -1（不是 0），判成功只能看产物 + <outFile>.log。
 *     par 文件**内容**里的中文路径（DATADIR 在桌面中文目录下）不影响导出。
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  asGuiError,
  focusWindow,
  GUI_CODES,
  GuiError,
  killTree,
  listProcesses,
  mergeCfgOpts,
  normalizeDatadir,
  resizeWindow,
  resolveArtifactsDir,
  resolveDatadir,
  resolveProgDir,
  resolveVisualizerExe,
  samePath,
  sleep,
  waitForWindow,
  writeFileAtomic,
} from './procs.mjs';
import { clampWaitForWindowMs } from './browser.mjs';

const DISPLAY_RE = /^(\s*)DISPLAY\s+(ON|OFF)\s*$/i;
const DATASET_RE = /^(\s*)DATASET\s+(.+?)\s*$/i;
const RUN_PARSFILE_RE = /^(\s*)PARSFILE\s+(.+?)\s*$/i;
const RUN_SLOT_RE = /^(\s*)set_run_slot\s+(\S+)\s*$/i;
const SEARCH_PATH_RE = /^(\s*)search_path_append\s+(.+?)\s*$/i;
const COMPLETION_RE = /Run stopped at t\s*=|Stop time reached|Computational time ratio/i;

/** 仓库内 vendored 模板（相对项目根）：不依赖可被 CarSim 覆盖的 DATADIR\Runs\animator.par。 */
export const VENDORED_TEMPLATE_REL = path.join('assets', 'animator.template.par');
const PLACEHOLDER_RE = /\$\{(DATADIR|PROGDIR|RUN_ID)\}/g;

export const DEFAULT_DISPLAY = 'on';

/** 契约：runId 统一正则（队长 2026-12-13 裁决，替代 DESIGN:301 的 {1,80}）。 */
export const RUN_ID_RE = /^Run_[A-Za-z0-9_.-]{1,76}$/;

function safeDirName(name) {
  const s = String(name || 'run')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  return s || 'run';
}

function splitLines(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return { lines, eol };
}

function replacePrefix(value, oldPrefix, newPrefix) {
  if (!value || !oldPrefix || !newPrefix) return { value, changed: false };
  const norm = (s) => String(s).replace(/[\\/]+$/, '').toLowerCase();
  const oldNorm = norm(oldPrefix);
  const valueNorm = norm(value);
  if (valueNorm === oldNorm) return { value: newPrefix + value.slice(oldPrefix.replace(/[\\/]+$/, '').length), changed: true };
  if (!valueNorm.startsWith(oldNorm)) return { value, changed: false };
  const nextChar = value.charAt(oldPrefix.replace(/[\\/]+$/, '').length);
  if (nextChar !== '\\' && nextChar !== '/') return { value, changed: false };
  return { value: newPrefix + value.slice(oldPrefix.replace(/[\\/]+$/, '').length), changed: true };
}

function inferTemplateDatadir(lines) {
  for (const line of lines) {
    const m = line.match(DATASET_RE);
    if (m) {
      const vs = m[2];
      const idx = vs.toLowerCase().lastIndexOf('\\results\\');
      if (idx > 0) return vs.slice(0, idx);
    }
  }
  return null;
}

function inferTemplateProgDir(lines) {
  for (const line of lines) {
    const m = line.match(SEARCH_PATH_RE);
    if (!m) continue;
    const v = m[2];
    if (/CarSim20\d\d/i.test(v) && /Prog/i.test(v)) {
      // 只取到 ...Prog 这一段：模板里的 `...\Prog\\Resources\` 不能把 Resources
      // 当作程序目录的一部分，否则后续 replacePrefix 会把 Resources 削掉，3D 资源
      // search_path 丢失导致动画白屏（2026-12-15 实测）。
      const pm = /^(.*?[\\/][^\\/]*Prog)(?=[\\/]|$)/i.exec(v);
      return (pm ? pm[1] : v).replace(/[\\/]+$/, '');
    }
  }
  return null;
}

/**
 * 仓库内 vendored 模板的绝对路径。
 *
 * 覆盖顺序：opts.vendoredTemplatePath → 环境变量 CARSIM_ANIMATOR_TEMPLATE → <repo>/assets/animator.template.par
 * （后两者供测试模拟「vendored 缺失」）。
 */
export function vendoredTemplatePath(opts = {}) {
  const override = opts.vendoredTemplatePath || process.env.CARSIM_ANIMATOR_TEMPLATE;
  if (override) return path.resolve(String(override));
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', VENDORED_TEMPLATE_REL);
}

/**
 * 纯函数：把模板里的 ${DATADIR}/${PROGDIR}/${RUN_ID} 占位替换成实际值。
 * 未提供 ctx 值时保留占位符原样（调用方随后会做结构校验）。
 */
export function expandTemplatePlaceholders(raw, ctx = {}) {
  const map = {
    DATADIR: ctx.datadir ? String(ctx.datadir) : null,
    PROGDIR: ctx.progDir ? String(ctx.progDir) : null,
    RUN_ID: ctx.runId ? String(ctx.runId) : null,
  };
  return String(raw).replace(PLACEHOLDER_RE, (whole, key) => (map[key] == null ? whole : map[key]));
}

/**
 * 纯函数：决定用哪份模板。
 *   ① 显式 opts.templatePath
 *   ② 仓库内 vendored 模板（默认）
 *   ③ 仅当 vendored 缺失才回落 DATADIR\Runs\animator.par
 * @returns {{path:string, source:'explicit'|'vendored'|'datadir'}}
 */
export function resolveAnimatorTemplate(opts = {}, { datadir } = {}) {
  if (opts.templatePath) {
    return { path: path.resolve(String(opts.templatePath)), source: 'explicit' };
  }
  const vendored = vendoredTemplatePath(opts);
  if (existsSync(vendored)) return { path: vendored, source: 'vendored' };
  return { path: path.join(String(datadir), 'Runs', 'animator.par'), source: 'datadir' };
}

/**
 * 生成 run 专属 animator par（绝不修改模板）。
 *
 * 兼容：
 *   buildAnimatorPar({ datadir, runId, vsFile, display:'on'|'off', displayOn:boolean, ... })
 *   buildAnimatorPar(cfg, { runId, ... })
 *
 * @returns {Promise<{ok:true,parPath:string,text:string,edits:Array<{line:number,from:string,to:string}>,
 *   runId:string,vsFile:string,runPar:string,display:'on'|'off',templatePath:string,
 *   templateUsed:'explicit'|'vendored'|'datadir',warnings:string[]}>}
 */
export async function buildAnimatorPar(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const datadir = resolveDatadir(opts);

  let display = opts.display;
  if (display === undefined || display === null) {
    display = opts.displayOn === false ? 'off' : DEFAULT_DISPLAY;
  }
  display = String(display).toLowerCase();
  if (display !== 'on' && display !== 'off') {
    throw new GuiError(GUI_CODES.ARG_INVALID, `display 只能是 "on" 或 "off"，收到: ${opts.display}`, {}, '用 display:"on" 让动画窗口可见');
  }

  let runId = opts.runId ? String(opts.runId) : null;
  let vsFile = opts.vsFile ? path.resolve(String(opts.vsFile)) : null;
  if (runId && vsFile) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'runId 与 vsFile 只能给一个', { runId, vsFile }, 'runId 走默认 Results\\<runId>\\LastRun.vs；vsFile 直接指定');
  }
  if (!runId && !vsFile) {
    throw new GuiError(GUI_CODES.ARG_INVALID, '必须提供 runId 或 vsFile', {}, '例如 {runId:"Run_xxx"}');
  }
  if (opts.runId && !RUN_ID_RE.test(runId)) {
    throw new GuiError(
      GUI_CODES.ARG_INVALID,
      `runId 不符合 ^Run_[A-Za-z0-9_.-]{1,76}$: ${runId}`,
      { runId },
      '界面里带空格的自定义命名请用 vsFile + parFile 直接指定路径',
    );
  }
  if (!vsFile) {
    vsFile = path.join(datadir, 'Results', runId, 'LastRun.vs');
  } else if (!runId) {
    runId = path.basename(path.dirname(vsFile));
  }

  const allowMissingVs = opts.allowMissingVs === true;
  if (!allowMissingVs && !existsSync(vsFile)) {
    throw new GuiError(GUI_CODES.NOT_FOUND, `动画数据文件不存在: ${vsFile}`, { vsFile }, '确认该 run 已完成并产出 LastRun.vs');
  }

  // 动画必须用 CarSim 展开版 LastRun_all.par（与 LastRun.vs 同目录）：
  // 原始 Runs\<runId>.par 只有 WRITE_ADD_REFERENCE_FRAME_OBJECT 等数据集级语句，
  // VS Visualizer 读不到车轮参考帧（SET_X_NAME X_L1 …）定义，车轮会停在车底不动
  // （2026-12-15 实测；CarSim GUI 生成的 Runs\animator.par 同样指向 LastRun_all.par）。
  const runPar = opts.parFile
    ? path.resolve(String(opts.parFile))
    : path.join(path.dirname(vsFile), 'LastRun_all.par');
  const allowMissingPar = opts.allowMissingRunPar === true || opts.allowMissingAllPar === true;
  if (!allowMissingPar && !existsSync(runPar)) {
    throw new GuiError(
      GUI_CODES.NOT_FOUND,
      `展开版 run par（LastRun_all.par）不存在: ${runPar}`,
      { runPar },
      '先完成一次运行（求解器会生成 LastRun_all.par，与 LastRun.vs 同目录），或传 parFile 显式指定；allowMissingRunPar/allowMissingAllPar 可绕过',
    );
  }

  const template = resolveAnimatorTemplate(opts, { datadir });
  const templatePath = template.path;
  if (!existsSync(templatePath)) {
    throw new GuiError(GUI_CODES.NOT_FOUND, `动画模板不存在: ${templatePath}`, {
      templatePath, source: template.source, vendored: vendoredTemplatePath(opts),
    }, '仓库内 assets/animator.template.par 应随包发布；或用 templatePath 显式指定');
  }

  const warnings = [];
  const placeholderCtx = { datadir, progDir: resolveProgDir(opts), runId };
  let used = template;
  let raw = expandTemplatePlaceholders(readFileSync(templatePath, 'utf8'), placeholderCtx);
  let { lines, eol } = splitLines(raw);

  if (!lines.some((l) => DATASET_RE.test(l))) {
    // 自愈：只要用的是「共享可变模板」（DATADIR\Runs\animator.par，被 CarSim 改写后只剩残片），
    // 且仓库内 vendored 模板可用，就直接重建，只给 warning，不阻断调用方。
    const sharedTemplate = path.join(datadir, 'Runs', 'animator.par');
    const fromSharedDatadir = used.source === 'datadir' || samePath(used.path, sharedTemplate);
    const vendored = vendoredTemplatePath(opts);
    if (fromSharedDatadir && existsSync(vendored)) {
      warnings.push(
        `DATADIR 模板结构不符（缺 DATASET 行，${lines.length} 行），已改用仓库内模板重建：${vendored}`,
      );
      used = { path: vendored, source: 'vendored' };
      raw = expandTemplatePlaceholders(readFileSync(vendored, 'utf8'), placeholderCtx);
      ({ lines, eol } = splitLines(raw));
    }
    if (!lines.some((l) => DATASET_RE.test(l))) {
      throw new GuiError(GUI_CODES.PARSE_ERROR, '动画模板结构不符：缺少 DATASET 行', {
        templatePath: used.path, source: used.source, lines: lines.length,
      }, 'vendored 模板应包含 DATASET ${DATADIR}\\Results\\${RUN_ID}\\LastRun.vs；检查 assets/animator.template.par');
    }
  }

  const templateDatadir = inferTemplateDatadir(lines);
  const templateProgDir = inferTemplateProgDir(lines);
  const progDir = opts.progDir ? normalizeDatadir(opts.progDir) : null;
  const runSlot = opts.runSlot === undefined || opts.runSlot === null ? 0 : Number(opts.runSlot);
  if (!Number.isInteger(runSlot) || runSlot < 0) {
    throw new GuiError(GUI_CODES.ARG_INVALID, `runSlot 必须是非负整数: ${opts.runSlot}`);
  }

  const edits = [];
  let sawDisplay = false;
  let sawRunSlot = false;
  const out = lines.map((line, idx) => {
    const lineNo = idx + 1;
    let next = line;

    const ds = line.match(DATASET_RE);
    if (ds) {
      next = `${ds[1]}DATASET ${vsFile}`;
    } else {
      const pf = line.match(RUN_PARSFILE_RE);
      if (pf) {
        next = `${pf[1]}PARSFILE ${runPar}`;
      }
    }

    const slot = line.match(RUN_SLOT_RE);
    if (slot) {
      sawRunSlot = true;
      next = `${slot[1]}set_run_slot ${runSlot}`;
    }

    const disp = line.match(DISPLAY_RE);
    if (disp) {
      sawDisplay = true;
      next = `${disp[1]}DISPLAY ${display.toUpperCase()}`;
    } else {
      const sp = line.match(SEARCH_PATH_RE);
      if (sp) {
        let value = sp[2];
        if (templateDatadir && !samePath(templateDatadir, datadir)) {
          const r = replacePrefix(value, templateDatadir, datadir);
          if (r.changed) value = r.value;
        }
        if (progDir && templateProgDir && !samePath(templateProgDir, progDir)) {
          const r = replacePrefix(value, templateProgDir, progDir);
          if (r.changed) value = r.value;
        }
        next = `${sp[1]}search_path_append ${value}`;
      }
    }

    if (next !== line) {
      edits.push({ line: lineNo, from: line, to: next });
      return next;
    }
    return line;
  });

  // 模板没有 DISPLAY 行时补一行（界面可见默认 ON；导出 OFF 也显式写）
  if (!sawDisplay) {
    const endIdx = out.findIndex((l) => /^\s*END\s*$/i.test(l));
    const insertAt = endIdx === -1 ? out.length : endIdx;
    out.splice(insertAt, 0, `DISPLAY ${display.toUpperCase()}`);
    edits.push({ line: insertAt + 1, from: null, to: `DISPLAY ${display.toUpperCase()}` });
  }
  if (!sawRunSlot) {
    const dsIdx = out.findIndex((l) => DATASET_RE.test(l));
    const insertAt = dsIdx === -1 ? out.length : dsIdx;
    out.splice(insertAt, 0, `set_run_slot ${runSlot}`);
    edits.push({ line: insertAt + 1, from: null, to: `set_run_slot ${runSlot}` });
  }

  const text = out.join(eol) + eol;
  const defaultPar = path.join(resolveArtifactsDir(opts), 'anim', safeDirName(runId), 'animator.par');
  const parPath = opts.outPar
    ? path.resolve(String(opts.outPar))
    : opts.parPath
      ? path.resolve(String(opts.parPath))
      : defaultPar;

  writeFileAtomic(parPath, text, 'utf8');
  return {
    ok: true,
    parPath,
    text,
    edits,
    runId,
    vsFile,
    runPar,
    display,
    templatePath: used.path,
    templateUsed: used.source,
    templateUntouched: true,
    warnings,
  };
}

/** 纯函数：构造 VsVisualizer 参数。 */
export function buildVisualizerArgs(opts = {}) {
  const parPath = opts.parPath ? path.resolve(String(opts.parPath)) : null;
  if (!parPath) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'buildVisualizerArgs 需要 parPath');
  }
  const args = [];
  if (opts.configName) args.push('-c', String(opts.configName));
  if (opts.fullscreen) args.push('-fs', '1');
  if (opts.instanceName) args.push('-i', String(opts.instanceName));
  if (opts.windowSize !== undefined && opts.windowSize !== null) {
    const ws = opts.windowSize;
    if (!Array.isArray(ws) || ws.length !== 2) {
      throw new GuiError(GUI_CODES.ARG_INVALID, `windowSize 必须是 [w,h]: ${JSON.stringify(ws)}`);
    }
    const [w, h] = ws.map((n) => Number(n));
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 320 || h < 240 || w > 10000 || h > 10000) {
      throw new GuiError(GUI_CODES.ARG_INVALID, `windowSize 非法: ${JSON.stringify(ws)}`, {}, '例如 [1280,720]');
    }
    args.push('-res', String(w), String(h));
  }
  if (opts.pos) {
    if (!Array.isArray(opts.pos) || opts.pos.length !== 2) {
      throw new GuiError(GUI_CODES.ARG_INVALID, `pos 必须是 [x,y]: ${JSON.stringify(opts.pos)}`);
    }
    args.push('-pos', String(Number(opts.pos[0])), String(Number(opts.pos[1])));
  }
  args.push(parPath);
  return args;
}

function parMatchesCommandLine(commandLine, parPath) {
  if (!commandLine) return false;
  const norm = (s) => String(s).replace(/"/g, '').replace(/\//g, '\\').toLowerCase();
  return norm(commandLine).includes(norm(parPath));
}

/**
 * 从 animator par 文本里推导 runDir（DATASET 行指向 <runDir>\LastRun.vs）。
 * 用于只传 parPath 时仍能做数据前置校验。
 */
function runDirFromParText(parPath) {
  try {
    const text = readFileSync(parPath, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*DATASET\s+(.+?)\s*$/i.exec(line);
      if (!m) continue;
      const raw = m[1].replace(/^"|"$/g, '');
      return path.dirname(path.isAbsolute(raw) ? raw : path.resolve(path.dirname(parPath), raw));
    }
  } catch { /* 读不到就不校验 */ }
  return null;
}

/**
 * 起窗口前的前置校验（实测：CarSim 的错误弹窗可能延迟 >10s，静默等待会被误判成功）。
 *
 * 检查项：
 *  1. `<runDir>\LastRun.vs` 存在且非空；
 *  2. `<runDir>\LastRun.vsb` 存在且非空（只有 .vs 时实测报
 *     `.vsb file is empty or does not exist`，故默认强制要求；requireVsb:false 可放宽）；
 *  3. `LastRun_all.par` 里第一个 `ENTER_PARSFILE Roads\...\*.ani` 指向的文件存在
 *     （缺失实测报 `Unable to open parsfile "Roads\3D_Road\Road_xxx.ani"`）。
 *
 * 缺任一项 → CARSIM_PRECONDITION（结构化 detail 列出 missing），不启动任何窗口。
 *
 * @returns {{ok:true, datadir:string, runDir:string, vs:string, vsb:string|null,
 *            roadAni:Array<{raw:string,path:string,exists:boolean}>, allPar:string|null}}
 */
export function checkAnimationData(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  const requireVsb = opts.requireVsb !== false;
  const hasExplicitDatadir = Boolean(opts.datadir || opts.DATADIR || opts.database || opts.dataDir);
  let datadir = hasExplicitDatadir ? resolveDatadir(opts) : null;

  let runDir = null;
  if (opts.vsFile) runDir = path.dirname(path.resolve(String(opts.vsFile)));
  else if (opts.runId) runDir = path.join(datadir || resolveDatadir(opts), 'Results', String(opts.runId));
  else if (opts.parPath && existsSync(String(opts.parPath))) runDir = runDirFromParText(path.resolve(String(opts.parPath)));

  // 只给 parPath/vsFile 时从 <DATADIR>\Results\<runId> 反推 DATADIR，
  // 否则会错误地把 road .ani 找到默认数据库里（默认 DATADIR 与 run 无关）。
  if (!datadir) {
    const m = runDir ? /^(.*)[\\/]Results[\\/][^\\/]+$/i.exec(runDir) : null;
    datadir = m ? m[1] : resolveDatadir(opts);
  }

  if (!runDir) {
    throw new GuiError(
      GUI_CODES.ARG_INVALID,
      'checkAnimationData 需要 runId / vsFile / parPath 之一来定位 run 目录',
      { datadir },
      '例如 checkAnimationData({ datadir, runId: "Run_xxx" })',
    );
  }

  const vs = path.join(runDir, 'LastRun.vs');
  const vsb = path.join(runDir, 'LastRun.vsb');
  const allPar = path.join(runDir, 'LastRun_all.par');
  const missing = [];
  const checks = [];

  const probe = (file, label, required = true) => {
    let size = 0;
    try {
      size = existsSync(file) ? statSync(file).size : 0;
    } catch {
      size = 0;
    }
    const ok = size > 0;
    checks.push({ check: label, path: file, exists: existsSync(file), bytes: size, ok });
    if (required && !ok) missing.push({ check: label, path: file, reason: size ? 'empty' : 'missing' });
    return ok;
  };

  probe(vs, 'vs', true);
  probe(vsb, 'vsb', requireVsb);
  probe(allPar, 'all-par', true);

  const roadAni = [];
  if (existsSync(allPar)) {
    let text = '';
    try {
      text = readFileSync(allPar, 'utf8');
    } catch { /* 读不到就跳过 road 校验 */ }
    const seen = new Set();
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*ENTER_PARSFILE\s+(.+?)\s*$/i.exec(line);
      if (!m) continue;
      const raw = m[1].replace(/^"|"$/g, '');
      if (!/Roads[\\/].*\.ani$/i.test(raw)) continue;
      const abs = path.isAbsolute(raw) ? raw : path.join(datadir, raw);
      if (seen.has(abs.toLowerCase())) continue;
      seen.add(abs.toLowerCase());
      const exists = existsSync(abs);
      roadAni.push({ raw, path: abs, exists });
      if (!exists) missing.push({ check: 'road-ani', path: abs, reason: 'missing', raw });
    }
  }

  if (missing.length) {
    const parts = missing.map((m) => {
      if (m.check === 'vsb') return `缺 LastRun.vsb（只有 .vs 时 CarSim 报 ".vsb file is empty or does not exist"）: ${m.path}`;
      if (m.check === 'all-par') return `缺展开版 run par LastRun_all.par（动画车轮参考帧依赖其中的 ADD_REFERENCE_FRAME 定义）: ${m.path}`;
      if (m.check === 'road-ani') return `缺路面动画文件: ${m.path}`;
      return `缺 ${m.check}: ${m.path}`;
    });
    throw new GuiError(
      GUI_CODES.PRECONDITION,
      `运行数据不完备，已阻止启动动画窗口：${parts.join('；')}`,
      { runDir, datadir, missing, checks, roadAni, allPar: existsSync(allPar) ? allPar : null },
      '该 run 需重跑到完成（生成 LastRun.vsb）；road .ani 缺失时换数据齐全的 run；确认无误可显式传 skipPreconditions:true',
    );
  }

  return {
    ok: true,
    datadir,
    runDir,
    vs,
    vsb: existsSync(vsb) ? vsb : null,
    roadAni,
    allPar: existsSync(allPar) ? allPar : null,
    checks,
  };
}

/**
 * VSRAP 导出结果判定（纯函数，便于单测）。
 * 关键实测：`-vsrap` **正常结束也返回 -1**，所以退出码不能作为判据。
 * 判据 = 产物 > 0 字节 且 `<out>.vsrap.log` 里无失败字样。
 */
export function judgeVsrapOutcome({ bytes = 0, logText = '', exitCode = null } = {}) {
  const text = String(logText || '');
  if (/VSRAP Creation Failed|Unable to open parsfile|Unable to load \.vs data/i.test(text)) {
    return {
      ok: false,
      reason: 'log-failed',
      exitCode,
      note: 'vsrap 日志出现失败字样（VSRAP Creation Failed / Unable to open parsfile / Unable to load .vs data）',
    };
  }
  if (!Number.isFinite(Number(bytes)) || Number(bytes) <= 0) {
    return { ok: false, reason: 'no-output', exitCode, note: '未产出 .vsrap 文件（0 字节或不存在）' };
  }
  return {
    ok: true,
    reason: 'output-with-clean-log',
    exitCode,
    note: '退出码无意义（正常导出也是 -1）；以产物 + 日志判定',
  };
}

/**
 * 把 par 暂存到 ASCII 目录供命令行启动（同名稳定路径，便于进程去重）。
 *
 * 实测（2026-12-14）：VS Visualizer **命令行**不认非 ASCII par 路径——窗口能起来但停在
 * `0.00000/60.0` 空白画面，日志只有 GL 初始化、没有 `Loading nested Parsfile`。
 * 把同一份 par 拷到 ASCII 路径再启动则正常（par 内容里的中文 DATADIR 不受影响）。
 *
 * @returns {{launchParPath:string, staged:boolean, stageDir:string|null, source:string}}
 */
export function stageParForLaunch(parPath) {
  const src = path.resolve(String(parPath));
  if (!needsAsciiStage(src)) {
    return { launchParPath: src, staged: false, stageDir: null, source: src };
  }
  const digest = createHash('sha1').update(src.toLowerCase()).digest('hex').slice(0, 12);
  const stageDir = path.join(asciiStageRoot(), `play-${digest}`);
  mkdirSync(stageDir, { recursive: true });
  const launchParPath = path.join(stageDir, 'animator.par');
  copyFileSync(src, launchParPath);
  return { launchParPath, staged: true, stageDir, source: src };
}

/**
 * 拉起 VS Visualizer 播放动画。
 *
 * 兼容：
 *   playAnimation({ datadir, runId, ... })        内部先 buildAnimatorPar
 *   playAnimation({ parPath, ... })
 *   playAnimation(cfg, { runId, ... })
 *
 * 起窗口前会跑 checkAnimationData（skipPreconditions:true 可跳过）。
 */
export async function playAnimation(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  let parPath = opts.parPath ? path.resolve(String(opts.parPath)) : null;

  if (!parPath) {
    const built = await buildAnimatorPar({ ...opts, display: opts.display || 'on' });
    parPath = built.parPath;
  }
  if (!existsSync(parPath)) {
    throw new GuiError(GUI_CODES.NOT_FOUND, `动画 par 不存在: ${parPath}`, { parPath }, '先用 buildAnimatorPar 生成');
  }

  const display = String(opts.display || 'on').toLowerCase();
  if (display === 'off') {
    throw new GuiError(GUI_CODES.ARG_INVALID, '界面播放要求 display:"on"（DISPLAY OFF 的是批处理导出）', { parPath }, 'playAnimation 用 display:"on"；导出请用 exportVsrap');
  }

  // 前置校验：数据不全就别开窗口（CarSim 的错误弹窗可能延迟十几秒）
  const preflight = opts.skipPreconditions === true
    ? null
    : checkAnimationData({ ...opts, parPath });

  const exe = resolveVisualizerExe(opts);
  if (!exe) {
    throw new GuiError(GUI_CODES.NOT_READY, '找不到 VS Visualizer 可执行文件', {
      progDir: opts.progDir || null,
    }, '检查 Programs\\VsVisualizer\\VsVisualizer64\\VsVisualizer.exe');
  }

  // 命令行非 ASCII 路径会被 VS Visualizer 静默忽略（窗口空白停在 0.00000/60.0），先暂存到 ASCII 目录
  const staging = stageParForLaunch(parPath);
  const launchParPath = staging.launchParPath;

  // 去重：同一 par 已有可视化器在跑 → 复用
  const existing = (await listProcesses({ names: ['VsVisualizer.exe'] }))
    .find((p) => parMatchesCommandLine(p.commandLine, parPath) || parMatchesCommandLine(p.commandLine, launchParPath));
  if (existing && !opts.forceNew) {
    // 复用分支：`-res` 只对新进程生效，所以按 windowSize 补一次 MoveWindow，
    // 否则调用方以为 1280×800，实际拿到的是窗口默认尺寸（实测 320×240 小窗）。
    let resized = null;
    if (Array.isArray(opts.windowSize) && opts.windowSize.length >= 2) {
      try {
        resized = await resizeWindow({
          pid: existing.pid,
          width: Number(opts.windowSize[0]),
          height: Number(opts.windowSize[1]),
          timeoutMs: opts.resizeTimeoutMs,
        });
      } catch (err) {
        resized = { ok: false, error: asGuiError(err, GUI_CODES.GUI_FAILED, '复用窗口调整大小失败').message };
      }
    }
    if (opts.focus !== false) {
      try {
        await focusWindow({ pid: existing.pid, timeoutMs: opts.focusTimeoutMs });
      } catch { /* 聚焦失败不影响播放 */ }
    }
    return {
      ok: true,
      pid: existing.pid,
      reused: true,
      args: buildVisualizerArgs({ ...opts, parPath: launchParPath }),
      parPath,
      launchParPath,
      staging,
      exe,
      windowSeen: Boolean(existing.windowTitle),
      display,
      resized,
      preflight,
    };
  }

  const args = buildVisualizerArgs({ ...opts, parPath: launchParPath });
  if (opts.dryRun) {
    // 单测钩子：不真正启动
    return {
      ok: true, pid: null, reused: false, args, parPath, launchParPath, staging,
      exe, windowSeen: false, display, dryRun: true, preflight,
    };
  }

  const child = await new Promise((resolve, reject) => {
    let c;
    try {
      c = spawn(exe, args, {
        cwd: path.dirname(exe), // 同目录 DLL/osgPlugins 依赖
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
    } catch (err) {
      reject(new GuiError(GUI_CODES.GUI_FAILED, `无法启动 VS Visualizer: ${err && err.message}`, { exe, args }, '检查可执行文件与 DLL'));
      return;
    }
    let settled = false;
    c.once('spawn', () => {
      if (settled) return;
      settled = true;
      try { c.unref(); } catch { /* ignore */ }
      resolve(c);
    });
    c.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(new GuiError(GUI_CODES.GUI_FAILED, `启动 VS Visualizer 失败: ${err && err.message}`, { exe, args, code: err && err.code }));
    });
  });

  let windowSeen = false;
  let windowTitle = null;
  const waitClamp = clampWaitForWindowMs(opts.waitForWindowMs);
  const waitMs = waitClamp.waitMs;
  if (waitMs > 0) {
    const win = await waitForWindow({
      names: ['VsVisualizer.exe'],
      titles: opts.instanceName ? [String(opts.instanceName), 'Visualizer'] : ['Visualizer'],
      timeoutMs: waitMs,
      pollMs: opts.pollMs || 500,
      signal: opts.signal,
    });
    windowSeen = Boolean(win);
    windowTitle = win ? win.windowTitle : null;
  }

  return {
    ok: true,
    pid: child.pid || null,
    reused: false,
    args,
    parPath,
    launchParPath,
    staging,
    exe,
    windowSeen,
    windowTitle,
    display,
    preflight,
    waitForWindowMs: waitMs,
    warnings: waitClamp.warnings,
  };
}

/**
 * 路径里是否有非 ASCII 字符（VS Visualizer 的 -vsrap 命令行解析会破坏这类路径）。
 */
const NON_ASCII_RE = /[^\x20-\x7E]/;
export function needsAsciiStage(p) {
  return NON_ASCII_RE.test(String(p ?? ''));
}

/**
 * ASCII 暂存根目录：优先 %LOCALAPPDATA%\CarsimMCP\stage，退到 os.tmpdir()。
 * 两者通常都是 ASCII；若仍含非 ASCII 就继续退到系统盘根目录。
 */
export function asciiStageRoot() {
  const candidates = [
    process.env.CARSIM_VSRAP_STAGE,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'CarsimMCP', 'stage') : null,
    path.join(os.tmpdir(), 'CarsimMCP-stage'),
    'C:\\CarsimMCP-stage',
  ].filter(Boolean);
  for (const c of candidates) {
    if (!needsAsciiStage(c)) return path.resolve(c);
  }
  return path.resolve(os.tmpdir());
}

/** 读导出日志尾部（排障用；不存在返回空数组）。 */
function readLogTail(logFile, maxLines = 12) {
  try {
    if (!existsSync(logFile)) return [];
    const lines = readFileSync(logFile, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

/**
 * 导出 VSRAP（自包含动画包）。
 * 失败/超时都转结构化 GuiError。
 */
export async function exportVsrap(cfgOrOpts = {}, maybeOpts = undefined) {
  const opts = mergeCfgOpts(cfgOrOpts, maybeOpts);
  let parPath = opts.parPath ? path.resolve(String(opts.parPath)) : null;
  let built = null;

  if (!parPath) {
    const exportPar = opts.exportParPath
      ? path.resolve(String(opts.exportParPath))
      : path.join(resolveArtifactsDir(opts), 'anim', safeDirName(opts.runId || 'run'), 'animator_export.par');
    built = await buildAnimatorPar({ ...opts, display: 'off', outPar: exportPar });
    parPath = built.parPath;
  }
  if (!existsSync(parPath)) {
    throw new GuiError(GUI_CODES.NOT_FOUND, `导出用 par 不存在: ${parPath}`, { parPath });
  }
  if (!opts.outFile) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'exportVsrap 需要 outFile', {}, '例如 artifacts\\anim\\<runId>\\run.vsrap');
  }
  const outFile = path.resolve(String(opts.outFile));
  const overwrite = opts.overwrite === true;
  if (existsSync(outFile) && !overwrite) {
    throw new GuiError(GUI_CODES.IO, `输出文件已存在: ${outFile}`, { outFile }, '置 overwrite:true 覆盖');
  }
  mkdirSync(path.dirname(outFile), { recursive: true });

  // 前置校验：数据不全就不必让 CarSim 去报弹窗（错误弹窗可能延迟 >10s）
  const preflight = opts.skipPreconditions === true
    ? null
    : checkAnimationData({ ...opts, parPath });

  const exe = resolveVisualizerExe(opts);
  if (!exe) {
    throw new GuiError(GUI_CODES.NOT_READY, '找不到 VS Visualizer 可执行文件', {}, '检查 CarSim 安装目录或设置 CARSIM_PROG_DIR');
  }

  const warnings = [];
  if (!outFile.toLowerCase().endsWith('.vsrap')) {
    warnings.push(`outFile 扩展名不是 .vsrap: ${path.extname(outFile) || '(none)'}`);
  }

  // ---- ASCII 暂存 ----
  // VS Visualizer 的 -vsrap 模式按 ANSI 解析命令行，中文被抹成 `_`：
  //   C:\...\01-车辆仿真与工程\... → C:\...\01-_______\...  → "Unable to open parsfile"
  // 因此含非 ASCII 字符时先把 par 复制到纯 ASCII 暂存目录，导出成功后再拷回。
  let stageDir = null;
  let runPar = parPath;
  let runOut = outFile;
  if (needsAsciiStage(parPath) || needsAsciiStage(outFile) || needsAsciiStage(exe)) {
    const stageRoot = asciiStageRoot();
    mkdirSync(stageRoot, { recursive: true });
    stageDir = mkdtempSync(path.join(stageRoot, 'vsrap-'));
    runPar = path.join(stageDir, 'animator.par');
    copyFileSync(parPath, runPar);
    runOut = path.join(stageDir, `${safeDirName(opts.runId || 'run')}.vsrap`);
    warnings.push(
      `命令行路径含非 ASCII 字符，已暂存到 ${stageDir} 再导出（-vsrap 会把中文抹成 _ 导致 Unable to open parsfile）`,
    );
  }
  const runLog = `${runOut}.log`;

  const args = ['-vsrap', runOut];
  if (overwrite || stageDir) args.push('-vsrapoverwrite');
  args.push(runPar);

  const timeoutMs = Number(opts.timeoutMs) || 600000;
  const result = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(exe, args, {
        cwd: path.dirname(exe),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      resolve({ spawnError: err, exitCode: null, timedOut: false, stdout: '', stderr: '' });
      return;
    }
    const out = [];
    const errOut = [];
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(async () => {
      timedOut = true;
      try { await killTree(child.pid); } catch { /* ignore */ }
    }, timeoutMs);

    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => errOut.push(b));
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ spawnError: err, exitCode: null, timedOut, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(errOut).toString('utf8') });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ spawnError: null, exitCode: code, timedOut, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(errOut).toString('utf8') });
    });
  });

  if (result.spawnError) {
    throw new GuiError(GUI_CODES.GUI_FAILED, `启动 VSRAP 导出失败: ${result.spawnError.message}`, {
      exe, args, code: result.spawnError.code,
    });
  }
  if (result.timedOut) {
    throw new GuiError(GUI_CODES.TIMEOUT, `VSRAP 导出超时（${timeoutMs}ms）`, {
      parPath, outFile, stageDir, timeoutMs, stderr: result.stderr.slice(-2000), logTail: readLogTail(runLog),
    });
  }

  // 退出码不可信：正常导出也会返回 -1。判据 = 产物大小 + 日志里没有失败字样。
  let bytes = 0;
  try {
    bytes = existsSync(runOut) ? statSync(runOut).size : 0;
  } catch {
    bytes = 0;
  }
  const logTail = readLogTail(runLog);
  const logText = logTail.join('\n');
  const verdict = judgeVsrapOutcome({ bytes, logText, exitCode: result.exitCode });
  if (!verdict.ok) {
    const hint = verdict.reason === 'log-failed' && /Unable to open parsfile/i.test(logText)
      ? '命令行路径含非 ASCII 字符（-vsrap 会破坏此类路径）；改用 ASCII 路径或让 exportVsrap 自动暂存'
      : '检查 par 的 DATASET/PARSFILE 是否指向存在的 .vs / .vsb 文件';
    throw new GuiError(
      GUI_CODES.GUI_FAILED,
      verdict.reason === 'log-failed' ? 'VSRAP 导出失败（详见导出的 .vsrap.log）' : 'VSRAP 导出未产出文件',
      {
        parPath, outFile, stageDir, runPar, runOut, bytes, exitCode: result.exitCode,
        logFile: runLog, logTail, verdict,
        stderr: result.stderr.slice(-4000), stdout: result.stdout.slice(-2000), args,
      },
      hint,
    );
  }

  let copied = false;
  if (stageDir) {
    copyFileSync(runOut, outFile);
    try {
      copyFileSync(runLog, `${outFile}.log`);
    } catch { /* 日志拷不回去不影响导出结果 */ }
    copied = true;
  }

  return {
    ok: true,
    outFile,
    bytes,
    exitCode: result.exitCode,
    exitCodeNote: 'VS Visualizer -vsrap 正常结束也返回 -1，故以产物与日志判定成功',
    parPath,
    runPar,
    staged: Boolean(stageDir),
    stageDir,
    copiedBack: copied,
    logFile: stageDir ? `${outFile}.log` : runLog,
    logTail,
    verdict,
    preflight,
    display: 'off',
    warnings,
    ...(built ? { edits: built.edits } : {}),
    stdoutTail: result.stdout.slice(-1000),
    stderrTail: result.stderr.slice(-1000),
  };
}

export { COMPLETION_RE, safeDirName };
