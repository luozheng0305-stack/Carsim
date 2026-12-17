/**
 * MATLAB 批处理封装（`matlab -batch`）。DESIGN §11.2、§12.13。
 *
 * 中文/编码策略：
 * - stdout/stderr 先按 UTF-8 解码；出现替换字符（U+FFFD）时回退 GBK（Node 24 自带 full ICU）。
 * - 结果走两条通道：stdout 的 `CARSIM_JSON_BEGIN/END` 标记区间（抗崩溃），
 *   以及 `<jobDir>/result.json` 兜底（便于人工排查）。
 */
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { CODES, fail } from './errors.mjs';
import { artifactDir, atomicWriteFile, exists } from './paths.mjs';
import { killTree } from './solver.mjs';

export const JSON_BEGIN = 'CARSIM_JSON_BEGIN';
export const JSON_END = 'CARSIM_JSON_END';

/** 解码：UTF-8 优先，坏字节回退 GBK */
export function decodeSmart(buf) {
  if (typeof buf === 'string') return buf;
  try {
    const utf8 = new TextDecoder('utf-8').decode(buf);
    if (!utf8.includes('\uFFFD')) return utf8;
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch {
      return utf8;
    }
  } catch {
    return Buffer.from(buf).toString('utf8');
  }
}

/** 脚本路径 → MATLAB 单引号字符串（`'` 双写，反斜杠保持原样） */
export function matlabQuote(p) {
  return `'${String(p).replace(/'/gu, "''")}'`;
}

/**
 * 生成 `-batch` 语句。.m 文件用 `run(...)`；其余当作内联语句。
 * @param {string} scriptPathOrCode
 */
export function buildMatlabStatement(scriptPathOrCode) {
  const s = String(scriptPathOrCode);
  if (/\.m$/iu.test(s)) return `run(${matlabQuote(path.resolve(s))})`;
  return s;
}

/**
 * 从 stdout 提取 JSON（标记区间优先，其次整段 maxish JSON）。
 * @param {string} stdout
 */
export function parseJsonEnvelope(stdout) {
  const s = String(stdout ?? '');
  const begin = s.indexOf(JSON_BEGIN);
  if (begin >= 0) {
    const from = begin + JSON_BEGIN.length;
    const end = s.indexOf(JSON_END, from);
    const body = (end >= 0 ? s.slice(from, end) : s.slice(from)).trim();
    try {
      return JSON.parse(body);
    } catch {
      /* fallthrough */
    }
  }
  const trimmed = s.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** @type {Map<string, {at:number, value:{available:boolean, exe:string, version?:string}}>} */
const availabilityCache = new Map();

/**
 * MATLAB 是否可用（存在 + 可选真实探测版本）。
 * @param {import('../config.mjs').Config} cfg
 * @param {{probe?: boolean, timeoutMs?: number}} [opts]
 */
export async function matlabAvailable(cfg, opts = {}) {
  const exe = cfg.matlabExe;
  const cached = availabilityCache.get(exe);
  if (cached && Date.now() - cached.at < 60_000 && (!opts.probe || cached.value.version)) return cached.value;

  if (!(await exists(exe))) {
    const value = { available: false, exe };
    availabilityCache.set(exe, { at: Date.now(), value });
    return value;
  }
  if (!opts.probe) {
    const value = { available: true, exe };
    availabilityCache.set(exe, { at: Date.now(), value });
    return value;
  }
  const r = await runMatlabBatch(cfg, {
    scriptPath: 'disp(version)',
    timeoutMs: opts.timeoutMs || 120_000,
    jobId: `probe_${Date.now()}`,
  });
  const version = (r.stdout.match(/\d+\.\d+\.\d+(?:\.\d+)?/u) || [])[0];
  const value = { available: r.exitCode === 0 && !r.timedOut, exe, ...(version ? { version } : {}) };
  availabilityCache.set(exe, { at: Date.now(), value });
  return value;
}

/**
 * 跑 `matlab -batch "<statement>"`。
 * @param {import('../config.mjs').Config} cfg
 * @param {{scriptPath: string, args?: string[], cwd?: string, timeoutMs?: number,
 *   signal?: AbortSignal, jobId?: string, resultPath?: string, logName?: string}} opts
 */
export async function runMatlabBatch(cfg, opts) {
  const scriptPath = String(opts.scriptPath ?? '').trim();
  if (!scriptPath) throw fail(CODES.ARG_INVALID, 'runMatlabBatch 需要 scriptPath', '传 .m 路径或内联 MATLAB 语句');
  if (opts.signal?.aborted) throw fail(CODES.CANCELLED, 'MATLAB 调用已取消', '调用方 aborted');
  if (!(await exists(cfg.matlabExe))) {
    throw fail(CODES.NOT_READY, `MATLAB 不存在：${cfg.matlabExe}`, '设置 CARSIM_MATLAB_EXE 或安装 MATLAB R2023b', { exe: cfg.matlabExe });
  }

  const jobId = opts.jobId || `matlab_${Date.now()}_${process.pid}`;
  const dir = await artifactDir(cfg, 'matlab', jobId);
  const logPath = path.join(dir, opts.logName || 'matlab.log');
  const resultPath = path.resolve(opts.resultPath || path.join(dir, 'result.json'));
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(1000, Math.floor(opts.timeoutMs)) : 900_000;
  const statement = buildMatlabStatement(scriptPath);
  const startedAt = Date.now();

  const child = spawn(cfg.matlabExe, ['-batch', statement, ...(opts.args || []).map(String)], {
    cwd: opts.cwd ? path.resolve(opts.cwd) : process.cwd(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  /** @type {Buffer[]} */
  const outChunks = [];
  /** @type {Buffer[]} */
  const errChunks = [];
  let outBytes = 0;
  let errBytes = 0;
  const MAX = 8 * 1024 * 1024;
  child.stdout?.on('data', (c) => {
    if (outBytes < MAX) {
      outChunks.push(Buffer.from(c));
      outBytes += c.length;
    }
  });
  child.stderr?.on('data', (c) => {
    if (errBytes < MAX) {
      errChunks.push(Buffer.from(c));
      errBytes += c.length;
    }
  });

  let timedOut = false;
  let aborted = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void killTree(child.pid);
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => {
    aborted = true;
    void killTree(child.pid);
  };
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  const exit = await new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
    child.on('error', (e) => {
      errChunks.push(Buffer.from(`spawn error: ${e.message}\n`, 'utf8'));
      resolve({ code: null, signal: null });
    });
  });
  clearTimeout(timer);
  opts.signal?.removeEventListener('abort', onAbort);

  const stdout = decodeSmart(Buffer.concat(outChunks));
  const stderr = decodeSmart(Buffer.concat(errChunks));
  const durationMs = Date.now() - startedAt;

  let json = parseJsonEnvelope(stdout);
  if (json === undefined) {
    const onDisk = await fsp.readFile(resultPath, 'utf8').catch(() => '');
    if (onDisk.trim() !== '') {
      try {
        json = JSON.parse(onDisk);
      } catch {
        /* empty */
      }
    }
  }

  const header = [
    `# matlab -batch ${statement}`,
    `# exitCode=${exit.code} timedOut=${timedOut} durationMs=${durationMs}`,
    `# cwd=${opts.cwd ? path.resolve(opts.cwd) : process.cwd()}`,
    '',
  ].join('\n');
  await atomicWriteFile(logPath, `${header}${stdout}\n--- stderr ---\n${stderr}\n`);

  if (aborted) throw fail(CODES.CANCELLED, 'MATLAB 调用已被取消', '', { jobId, logPath });

  return {
    exitCode: exit.code,
    timedOut,
    durationMs,
    stdout,
    stderr,
    logPath,
    resultPath,
    ...(json !== undefined ? { json } : {}),
  };
}

/**
 * 生成驱动脚本：addpath + jsondecode(optsJson) + 调用入口函数。
 * 路径用正斜杠，避免 jsondecode 里的反斜杠转义问题（DESIGN §11.2）。
 * @param {{projectRoot: string, fn: string, opts: object, extraPath?: string[], outScriptPath: string}} p
 */
export async function writeMatlabDriver(p) {
  const json = JSON.stringify(p.opts ?? {}).replace(/\\/gu, '/');
  const paths = [path.join(p.projectRoot, 'matlab'), ...(p.extraPath || [])];
  const lines = [
    `% 由 carsim-mcp 生成，勿手改`,
    ...paths.map((x) => `addpath('${String(x).replace(/\\/gu, '/').replace(/'/gu, "''")}');`),
    `opts = jsondecode('${json.replace(/'/gu, "''")}');`,
    `result = ${p.fn}(opts);`,
    `fprintf('%s\\n', '${JSON_BEGIN}');`,
    `fprintf('%s\\n', jsonencode(result));`,
    `fprintf('%s\\n', '${JSON_END}');`,
    '',
  ];
  await atomicWriteFile(p.outScriptPath, lines.join('\n'));
  return p.outScriptPath;
}

export default {
  matlabAvailable,
  runMatlabBatch,
  parseJsonEnvelope,
  buildMatlabStatement,
  writeMatlabDriver,
  decodeSmart,
  matlabQuote,
  JSON_BEGIN,
  JSON_END,
};
