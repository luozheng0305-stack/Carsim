/**
 * 测试共用夹具：真实 CarSim 数据目录 + 运行产物清理。
 * 仅读 CARSim 数据；会写文件的用例一律改用 makeTempDataDir()（junction 镜像只读子目录），
 * 绝不写 CARSIM_DATA_DIR 真身。
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveConfig } from '../../src/config.mjs';
import { exists } from '../../src/core/paths.mjs';

export const cfg = resolveConfig({});
export const DATADIR = cfg.dataDir;
export const BASE_RUN = 'Run_moose_fwd50_50';

export const inData = (...parts) => path.join(DATADIR, ...parts);
export const realSimfile = () => inData('simfile.sim');
export const realRunPar = (id = BASE_RUN) => inData('Runs', `${id}.par`);
export const realResultDir = (id = BASE_RUN) => inData('Results', id);

/** 求解器是否就绪（缺 exe 时相关用例 skip 而不是 fail） */
export async function solverReady() {
  return exists(cfg.solverExe);
}

/** 删除一次测试 run 留下的全部痕迹；不存在则忽略。 */
export async function cleanupRun(runId, { artifacts = true } = {}) {
  const targets = [
    inData('Results', runId),
    inData('Runs', `${runId}.par`),
    path.join(cfg.workDir, 'runs', runId),
  ];
  if (artifacts) {
    targets.push(path.join(cfg.artifactsDir, 'runs', runId), path.join(cfg.artifactsDir, 'sim', runId));
    targets.push(path.join(cfg.artifactsDir, 'runs', `${runId}.json`));
  }
  for (const t of targets) await fsp.rm(t, { recursive: true, force: true }).catch(() => {});
}

/** 生成本次测试专用的 runId（时间戳 + 随机尾，避免并行进程撞名）。 */
export function makeTestRunId(tag = 'core') {
  const stamp = Date.now().toString(36);
  const rnd = Math.random().toString(36).slice(2, 6);
  return `Run_${tag}_${stamp}${rnd}`;
}

export async function dirSize(p) {
  try {
    const st = await fsp.stat(p);
    return st.size;
  } catch {
    return 0;
  }
}

/** 先删 junction 链接再删树，避免 rm -r 顺着链接删到真实 CarSim 数据目录。 */
async function removeTreeNoFollow(base) {
  const stack = [base];
  while (stack.length > 0) {
    const d = stack.pop();
    let entries = [];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) await fsp.rm(p, { force: true }).catch(() => {});
      else if (e.isDirectory()) stack.push(p);
    }
  }
  await fsp.rm(base, { recursive: true, force: true }).catch(() => {});
}

/**
 * 临时数据目录：把真实 DATADIR 的只读子目录（Vehicles/Procedures/Animator…）用 junction
 * 挂进 mkdtemp 根，Runs/Results 是空真目录，再种子 BASE_RUN.par 与 animator.par。
 * 这样 deriveRun/runSolver/runSweep 的写入全部落在临时根，绝不碰用户数据。
 * @param {string} [tag]
 */
export async function makeTempDataDir(tag = 'data') {
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), `carsim-mcp-${tag}-`));
  const root = path.join(base, 'data');
  await fsp.mkdir(root, { recursive: true });
  for (const e of await fsp.readdir(DATADIR, { withFileTypes: true })) {
    if (e.name === 'Runs' || e.name === 'Results') continue;
    const src = path.join(DATADIR, e.name);
    const dst = path.join(root, e.name);
    if (e.isDirectory()) await fsp.symlink(src, dst, 'junction');
    else if (e.isFile()) await fsp.copyFile(src, dst).catch(() => {});
  }
  await fsp.mkdir(path.join(root, 'Runs'), { recursive: true });
  await fsp.mkdir(path.join(root, 'Results'), { recursive: true });
  for (const f of [`${BASE_RUN}.par`, 'animator.par']) {
    await fsp.copyFile(path.join(DATADIR, 'Runs', f), path.join(root, 'Runs', f)).catch(() => {});
  }
  const workBase = await fsp.mkdtemp(path.join(os.tmpdir(), `carsim-mcp-${tag}-work-`));
  const tempCfg = resolveConfig({
    dataDir: root,
    workDir: path.join(workBase, 'work'),
    lockDir: path.join(workBase, 'locks'),
  });
  return { cfg: tempCfg, root, base, cleanup: () => removeTreeNoFollow(base) };
}
