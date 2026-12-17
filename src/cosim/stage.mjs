/**
 * ASCII 暂存（staging）：CarSim S-Function 的 SIMFILE 掩码参数拒绝非 ASCII
 * 字符（Simulink:Parameters:InvParamSetting），所以联合仿真的工作目录必须
 * 自动落到纯 ASCII 根下，跑完再把产物复制回项目 artifacts。
 *
 * 这条规则是**默认行为**，调用方不需要手动传路径。
 */

import path from 'node:path';
import fs from 'node:fs/promises';

import { PROJECT_ROOT, isAsciiPath } from '../config.mjs';
import { cosimJobDir, sanitizeRunId } from './paths.mjs';

/** 暂存根：%LOCALAPPDATA%\CarsimMCP\stage，其次 C:\carsim-mcp-artifacts。 */
export function stagingRoots() {
  const local = process.env.LOCALAPPDATA || process.env.USERPROFILE;
  const list = [];
  if (local) list.push(path.join(local, 'CarsimMCP', 'stage'));
  list.push('C:\\carsim-mcp-artifacts');
  return list;
}

/**
 * 选一个可写的 ASCII 暂存根（返回路径字符串；空串表示没有可用根）。
 * @returns {Promise<string>}
 */
export async function pickStagingRoot() {
  const candidates = stagingRoots().filter((p) => isAsciiPath(p));
  for (const c of candidates) {
    try {
      await fs.mkdir(c, { recursive: true });
      return c;
    } catch {
      /* try next */
    }
  }
  return '';
}

/**
 * 计算联合仿真真正使用的工作目录。
 *
 * @param {object} cfg
 * @param {{runId: string, jobDir?: string}} opts
 * @returns {Promise<{jobDir: string, staged: boolean, mirrorDir: string, stageRoot: string, warnings: string[]}>}
 */
export async function stageJobDir(cfg, opts) {
  const runId = sanitizeRunId(opts.runId);
  const mirrorDir = opts.jobDir
    ? path.resolve(opts.jobDir)
    : path.join(cfg?.artifactsDir || path.join(PROJECT_ROOT, 'artifacts'), 'cosim', runId);
  const warnings = [];

  if (opts.jobDir && isAsciiPath(opts.jobDir)) {
    return { jobDir: path.resolve(opts.jobDir), staged: false, mirrorDir, stageRoot: '', warnings };
  }
  const root = await pickStagingRoot();
  if (!root) {
    warnings.push('找不到可写的 ASCII 暂存根，SIMFILE 会含非 ASCII 字符并可能被 S-Function 拒绝');
    return { jobDir: mirrorDir, staged: false, mirrorDir, stageRoot: '', warnings };
  }
  warnings.push(
    `工作目录含非 ASCII 字符，已自动暂存到 ASCII 根：${root}（CarSim S-Function 的 SIMFILE 掩码参数不接受非 ASCII 路径）；` +
      `跑完会把结果复制回 ${mirrorDir}`,
  );
  return { jobDir: cosimJobDir(root, runId), staged: true, mirrorDir, stageRoot: root, warnings };
}

/** 联合仿真产物（相对于 jobDir）。 */
const RESULTS = ['Results/LastRun.csv', 'Results/LastRun.vs', 'Results/LastRun_log.txt', 'Results/LastRun_end.par'];
const ROOT_FILES = ['result.json', 'simfile.sim', 'job.json'];

/**
 * 把暂存目录里的结果复制回项目 artifacts（CSV / 日志 / result.json / simfile）。
 *
 * @param {string} fromJobDir
 * @param {string} toDir
 * @param {{runId?: string}} [opts]
 * @returns {Promise<{copied: string[], destDir: string, warnings: string[]}>}
 */
export async function mirrorJobArtifacts(fromJobDir, toDir, opts = {}) {
  const warnings = [];
  const copied = [];
  const destDir = path.resolve(toDir);
  if (path.resolve(fromJobDir) === destDir) return { copied, destDir, warnings };
  try {
    await fs.access(fromJobDir);
  } catch {
    warnings.push(`源目录不存在：${fromJobDir}（没有可复制的联合仿真产物）`);
    return { copied, destDir, warnings };
  }
  await fs.mkdir(destDir, { recursive: true });

  for (const rel of [...ROOT_FILES, ...RESULTS]) {
    const src = path.join(fromJobDir, ...rel.split('/'));
    const dst = path.join(destDir, ...rel.split('/'));
    try {
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.copyFile(src, dst);
      copied.push(rel);
    } catch (err) {
      if (err?.code !== 'ENOENT') warnings.push(`复制失败 ${rel}: ${err.message}`);
    }
  }
  if (opts.runId) {
    const meta = {
      runId: opts.runId,
      stagedFrom: path.resolve(fromJobDir),
      mirroredAt: new Date().toISOString(),
      copied,
    };
    await fs.writeFile(path.join(destDir, 'mirror.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8').catch(() => {});
  }
  return { copied, destDir, warnings };
}

export default { stagingRoots, pickStagingRoot, stageJobDir, mirrorJobArtifacts };
