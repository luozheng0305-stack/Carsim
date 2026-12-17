/**
 * simfile.sim 生成 / 解析。DESIGN §12.6、§11.4。
 *
 * 生成仍是 22 行固定模板（CRLF），OUTPUT_FILE_PREFIX 固定为
 * `$(WORK_DIR)$Results\<runId>\LastRun`；解析则必须**无损**：
 * CarSim GUI 会就地重写 DATADIR\simfile.sim（追加空行、GUI_REFRESH_V、ANIFILE 等），
 * 因此 parseSimfile 保留全部原始行与未知键（extras），renderSimfile 对解析结果按原字节回吐。
 */
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { assertRunId, atomicWriteFile, exists, runParPath } from './paths.mjs';
import { getEntries, getMacros, parsePar, replaceMacros, serializePar } from './par.mjs';

/** 模板行数（END 在内的 22 行） */
export const SIMFILE_LINE_COUNT = 22;

/** 模板认识的键；其余键（GUI_REFRESH_V、ANIFILE…）计入 extras 并原样回写 */
const KNOWN_KEYS = new Set([
  'SIMFILE',
  'SET_MACRO',
  'FILEBASE',
  'INPUT',
  'INPUTARCHIVE',
  'ECHO',
  'FINAL',
  'LOGFILE',
  'ERDFILE',
  'PROGDIR',
  'DATADIR',
  'RESOURCEDIR',
  'PRODUCT_ID',
  'PRODUCT_VER',
  'VEHICLE_CODE',
  'EXT_MODEL_STEP',
  'PORTS_IMP',
  'PORTS_EXP',
  'END',
]);

/** @param {string} p */
function withSlash(p) {
  const s = String(p);
  return s.endsWith('\\') || s.endsWith('/') ? s : `${s}\\`;
}

/** @param {string} p */
function noSlash(p) {
  return String(p).replace(/[\\/]+$/u, '');
}

/** 数字 → 8 位定点（与真实文件 `0.00100000` 一致） */
function fixed8(n) {
  return Number(n).toFixed(8);
}

/**
 * @typedef {object} SimfileSpec
 * @property {string} runId
 * @property {string} parPath
 * @property {string} datadir
 * @property {string} progDir
 * @property {string} [outDir]           默认 `<datadir>\Results`
 * @property {number} [extModelStep]     默认 0.001
 * @property {[number,number]} [portsIn] 默认 [1,6]
 * @property {[number,number]} [portsOut]默认 [1,28]
 * @property {string} [productId]
 * @property {string} [productVer]
 * @property {string} [vehicleCode]
 */

/**
 * 生成 22 行 simfile 文本（CRLF，结尾带换行）。
 * @param {SimfileSpec} spec
 * @returns {string}
 */
export function renderSimfile(specOrParsed) {
  // parse 结果 → 原字节回吐（含空行、未知键、双反斜杠等），保证 parse→render 无损
  if (specOrParsed && specOrParsed.parsedSimfile === true && specOrParsed.doc) {
    return serializePar(specOrParsed.doc);
  }
  const spec = specOrParsed || {};
  const runId = assertRunId(spec.runId);
  if (!spec.parPath || !String(spec.parPath).trim()) {
    throw fail(CODES.ARG_INVALID, 'renderSimfile 需要 parPath', '一般是 <DATADIR>\\Runs\\<runId>.par');
  }
  const datadir = noSlash(spec.datadir);
  const progDir = noSlash(spec.progDir);
  const outDir = noSlash(spec.outDir || path.join(datadir, 'Results'));
  const extStep = Number(spec.extModelStep ?? 0.001);
  if (!Number.isFinite(extStep) || extStep <= 0) {
    throw fail(CODES.ARG_INVALID, `extModelStep 非法：${spec.extModelStep}`, '必须为正数，例如 0.001');
  }
  const portsIn = spec.portsIn || [1, 6];
  const portsOut = spec.portsOut || [1, 28];
  for (const [ports, name] of [
    [portsIn, 'portsIn'],
    [portsOut, 'portsOut'],
  ]) {
    if (!Array.isArray(ports) || ports.length !== 2 || !ports.every((n) => Number.isInteger(n) && n > 0) || ports[0] !== 1 || ports[1] < 1) {
      throw fail(CODES.ARG_INVALID, `${name} 非法：${JSON.stringify(ports)}`, '必须形如 [1,N]，N>=1；CarSim 端口从 1 开始');
    }
  }
  const lines = [
    'SIMFILE',
    `SET_MACRO $(ROOT_FILE_NAME)$ ${runId}`,
    `SET_MACRO $(OUTPUT_PATH)$ ${outDir}`,
    `SET_MACRO $(WORK_DIR)$ ${withSlash(datadir)}`,
    `SET_MACRO $(OUTPUT_FILE_PREFIX)$ $(WORK_DIR)$Results\\${runId}\\LastRun`,
    'FILEBASE $(OUTPUT_FILE_PREFIX)$',
    `INPUT ${path.resolve(String(spec.parPath))}`,
    'INPUTARCHIVE $(OUTPUT_FILE_PREFIX)$_all.par',
    'ECHO $(OUTPUT_FILE_PREFIX)$_echo.par',
    'FINAL $(OUTPUT_FILE_PREFIX)$_end.par',
    'LOGFILE $(OUTPUT_FILE_PREFIX)$_log.txt',
    'ERDFILE $(OUTPUT_FILE_PREFIX)$.vs',
    `PROGDIR ${withSlash(progDir)}`,
    `DATADIR ${withSlash(datadir)}`,
    `RESOURCEDIR ${withSlash(path.join(progDir, 'Resources'))}`,
    `PRODUCT_ID ${spec.productId || 'CarSim'}`,
    `PRODUCT_VER ${spec.productVer || '2022.1'}`,
    `VEHICLE_CODE ${spec.vehicleCode || 'i_i'}`,
    `EXT_MODEL_STEP ${fixed8(extStep)}`,
    `PORTS_IMP ${portsIn.join(',')}`,
    `PORTS_EXP ${portsOut.join(',')}`,
    'END',
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * 解析 simfile 文本 → 结构化视图。
 * @param {string} text
 * @param {{name?: string}} [opts]
 */
export function parseSimfile(text, opts = {}) {
  const doc = parsePar(text, opts);
  const macros = getMacros(doc);
  const lookup = (key) => {
    const e = getEntries(doc, key, { all: false }).entries[0];
    return e ? e.value : undefined;
  };
  const resolved = replaceMacros;
  const prefixRaw = macros['$(OUTPUT_FILE_PREFIX)$'] || '';
  const prefix = resolved(prefixRaw, macros);
  const runIdFromPrefix = /[\\/]Results[\\/]([^\\/]+)[\\/]LastRun$/iu.exec(prefix)?.[1];
  const inputRaw = lookup('INPUT') || '';
  const extModelStep = Number(lookup('EXT_MODEL_STEP') ?? NaN);
  const defaultPorts = (raw, fallback) => {
    const arr = String(raw || '').split(',').map((s) => Number(s.trim()));
    const ok = arr.length === 2 && arr.every(Number.isInteger) && arr[0] >= 1 && arr[1] >= arr[0];
    return ok ? arr : fallback;
  };
  const out = {
    parsedSimfile: true,
    doc,
    format: doc.format,
    lineCount: doc.lineCount,
    // 空行/注释/未知键按原始顺序留存（GUI 会写 GUI_REFRESH_V、ANIFILE；renderSimfile 原样回写）
    extras: doc.lines
      .filter(
        (l) =>
          l.kind === 'blank' ||
          l.kind === 'comment' ||
          (l.kind === 'entry' && !KNOWN_KEYS.has(String(l.keyword || '').toUpperCase())),
      )
      .map((l) => ({ lineNo: l.lineNo, kind: l.kind, raw: l.raw })),
    macros,
    runId: (lookup('ROOT_FILE_NAME') || macros['$(ROOT_FILE_NAME)$'] || runIdFromPrefix || '').trim(),
    parPath: inputRaw ? path.resolve(resolved(inputRaw, macros)) : '',
    datadir: noSlash(lookup('DATADIR') || ''),
    progDir: noSlash(lookup('PROGDIR') || ''),
    outDir: lookup('OUTPUT_PATH') || macros['$(OUTPUT_PATH)$'] || '',
    prefix,
    extModelStep: Number.isFinite(extModelStep) ? extModelStep : 0.001,
    // 端口是 1-based 闭区间；残缺/非法值回落到 CarSim 默认 6 进 28 出
    portsIn: defaultPorts(lookup('PORTS_IMP'), [1, 6]),
    portsOut: defaultPorts(lookup('PORTS_EXP'), [1, 28]),
    productId: lookup('PRODUCT_ID') || '',
    productVer: lookup('PRODUCT_VER') || '',
    vehicleCode: lookup('VEHICLE_CODE') || '',
  };
  return out;
}

/**
 * 写 simfile。
 * @param {import('../config.mjs').Config} cfg
 * @param {SimfileSpec & {outputPath?: string, writeRootSimfile?: boolean, signal?: AbortSignal}} spec
 * @returns {Promise<{simfilePath: string, text: string, wroteRoot: boolean, rootPath?: string}>}
 */
export async function buildSimfile(cfg, spec) {
  if (spec.signal?.aborted) throw fail(CODES.CANCELLED, '已取消', '调用方 aborted');
  const runId = assertRunId(spec.runId);
  const parPath = spec.parPath ? path.resolve(spec.parPath) : runParPath(cfg, runId);
  if (!(await exists(parPath))) {
    throw fail(CODES.NOT_FOUND, `run par 不存在：${parPath}`, '先用 carsim_list_datasets 确认 runId，或先 deriveRun 生成 par', {
      runId,
      parPath,
    });
  }
  const text = renderSimfile({
    ...spec,
    runId,
    parPath,
    datadir: spec.datadir || cfg.dataDir,
    progDir: spec.progDir || cfg.progDir,
  });
  const simfilePath = spec.outputPath
    ? path.resolve(spec.outputPath)
    : path.join(cfg.artifactsDir, 'sim', runId, 'simfile.sim');
  await atomicWriteFile(simfilePath, text);

  let wroteRoot = false;
  let rootPath;
  if (spec.writeRootSimfile) {
    rootPath = path.join(cfg.dataDir, 'simfile.sim');
    await atomicWriteFile(rootPath, text);
    wroteRoot = true;
  }
  return { simfilePath, text, wroteRoot, ...(rootPath ? { rootPath } : {}) };
}

/**
 * cosim 复用入口（DESIGN §11.4）：不落盘，返回路径与文本。
 * @param {import('../config.mjs').Config} cfg
 * @param {{runId?: string, parPath: string, extModelStep?: number, outPath?: string}} opts
 */
export function generateSimfileForCosim(cfg, opts) {
  const runId = assertRunId(opts.runId || 'Run_cosim');
  const parPath = path.resolve(String(opts.parPath));
  const text = renderSimfile({
    runId,
    parPath,
    datadir: cfg.dataDir,
    progDir: cfg.progDir,
    ...(opts.extModelStep !== undefined ? { extModelStep: opts.extModelStep } : {}),
  });
  const simfilePath = opts.outPath
    ? path.resolve(opts.outPath)
    : path.join(cfg.artifactsDir, 'cosim', runId, 'simfile.sim');
  return { simfilePath, text };
}

export default { SIMFILE_LINE_COUNT, renderSimfile, parseSimfile, buildSimfile, generateSimfileForCosim };
