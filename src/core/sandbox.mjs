/**
 * 求解器沙箱根：CarSim 的 VS_SolverWrapper_CLI_64.exe 只认「<cwd>\simfile.sim」，
 * 且 par 里的相对 `PARSFILE xxx\yyy.par` 以 cwd 为基准解析（实测 2026-12-13）。
 *
 * 因此每次 run 都准备一个独立根目录：
 *   artifacts\runs\<runId>\root\
 *     simfile.sim            ← 本次 run 的 simfile（写在这里才会被读取）
 *     Runs\ Results\ Log\ Preferences\  ← 本地空目录（求解器会写回工作文件，不能污染数据库）
 *     Vehicles\ Procedures\ Animator\ ...  ← 指向 DATADIR 同名目录的 junction（只读数据）
 *
 * 这样多次 run 并行也不会互相覆盖 Runs\animator.par / Results\LastRun*。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { artifactDir, atomicWriteFile, exists } from './paths.mjs';

/** 求解器会写回数据库根的目录，沙箱内必须是真目录 */
export const LOCAL_DIRS = ['Runs', 'Results', 'Log', 'Preferences'];
/** 不建 junction 的名字（除 LOCAL_DIRS 外，结果目录也不链接） */
const SKIP = new Set([...LOCAL_DIRS]);

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {string} runId
 * @returns {string}
 */
export function solverRootPath(cfg, runId) {
  // 必须纯 ASCII：CarSim 按 ANSI 打开 cwd 下的 par，中文路径会乱码
  const base = cfg.workDir || cfg.artifactsDir;
  return path.join(base, 'runs', runId, 'root');
}

const isLink = async (p) => {
  try {
    const st = await fsp.lstat(p);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * 准备（或复用）沙箱根，返回 { root, simfilePath }。
 * @param {import('../config.mjs').Config} cfg
 * @param {{runId: string, simfileText?: string, simfilePath?: string, extraJunctions?: string[]}} opts
 */
export async function prepareSolverRoot(cfg, opts) {
  const runId = opts.runId;
  const root = solverRootPath(cfg, runId);
  await fsp.mkdir(root, { recursive: true });

  const readText = async () => {
    if (typeof opts.simfileText === 'string') return opts.simfileText;
    if (!opts.simfilePath) throw fail(CODES.ARG_INVALID, 'prepareSolverRoot 需要 simfileText 或 simfilePath', '传入 simfile 内容', { runId });
    const p = path.resolve(opts.simfilePath);
    if (!(await exists(p))) throw fail(CODES.NOT_FOUND, `simfile 不存在：${p}`, '先 build 再 run', { runId, simfilePath: p });
    return fsp.readFile(p, 'utf8');
  };
  const text = await readText();

  // 1) 本地可写目录
  for (const name of LOCAL_DIRS) await fsp.mkdir(path.join(root, name), { recursive: true });

  // 2) 只读数据目录 junction（不存在则重建）
  // 注意：cfg.dataDir 或其子目录本身可能就是 junction/符号链接（临时数据目录镜像、
  // 企业重定向数据目录都这样），Dirent.isDirectory() 对链接返回 false，必须 stat 跟随。
  const entries = await fsp.readdir(cfg.dataDir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    let isDir = e.isDirectory();
    if (!isDir && e.isSymbolicLink()) {
      const st0 = await fsp.stat(path.join(cfg.dataDir, e.name)).catch(() => null);
      isDir = Boolean(st0?.isDirectory());
    }
    if (!isDir) continue;
    const target = path.join(cfg.dataDir, e.name);
    const link = path.join(root, e.name);
    const st = await fsp.lstat(link).catch(() => null);
    if (st) {
      if (st.isSymbolicLink()) continue;
      continue; // 同名真目录/文件，保留本地版本
    }
    try {
      await fsp.symlink(target, link, 'junction');
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        // junction 建不出来就退化为符号链接；都失败则记下，等调用方决定
        try {
          await fsp.symlink(target, link, 'dir');
        } catch {
          /* ignore */
        }
      }
    }
  }

  // 3) 写 simfile.sim（wrapper 只认这个名字）
  const simfilePath = path.join(root, 'simfile.sim');
  await atomicWriteFile(simfilePath, text);
  return { root, simfilePath, text };
}

/** 清掉沙箱根：先解 junction 再删目录，绝不递归跟进链接目标 */
export async function cleanupSolverRoot(cfg, runId) {
  const root = solverRootPath(cfg, runId);
  if (!(await exists(root))) return false;
  const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (await isLink(p)) await fsp.unlink(p).catch(() => {});
  }
  // 本地目录（Runs/Results/Log/Preferences）里只有求解器的工作文件
  for (const name of LOCAL_DIRS) await fsp.rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  return true;
}

export default { LOCAL_DIRS, prepareSolverRoot, cleanupSolverRoot, solverRootPath };
