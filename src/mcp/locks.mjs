/**
 * DATADIR 级互斥锁（MCP 层）。
 *
 * 规则（DESIGN §9.1 + t3 硬要求）：
 * - **只有** `carsim_run`（headless / browser-license）、`carsim_run_sweep`、
 *   `carsim_build_simfile({writeRootSimfile:true})` 占锁；
 * - GUI 打开/动画/看结果/只读解析/导出全部**不占锁**；
 * - 锁文件按 `sha1(normalizeDatadir)` 分目录，因此不同 DATADIR 可并行；
 * - 同一 DATADIR 槽位占满 → `CARSIM_BUSY`，detail 里给占用者 pid/runId；
 * - 进程被杀留下的残留槽按「pid 不存在」或「超过 staleMs」回收。
 *
 * 本锁独立于 src/core/lock.mjs（core 的槽位由 core-dev 管），文件命名加了 `mcp.` 前缀避免互相踩。
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODES, CarSimError } from './errors.mjs';
import { normalizeDatadir } from './paths.mjs';

export const DEFAULT_STALE_MS = 6 * 60 * 60 * 1000;

function clampSlots(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(4, Math.max(1, Math.trunc(n)));
}

export function lockSlots() {
  return clampSlots(process.env.CARSIM_MCP_LOCK_SLOTS || 1);
}

export function lockFileDir(cfg) {
  return path.join(cfg.lockDir || path.join(os.tmpdir(), 'CarsimMCP', 'locks'), 'mcp');
}

export function datadirKey(datadir) {
  return createHash('sha1').update(normalizeDatadir(datadir).toLowerCase()).digest('hex').slice(0, 16);
}

export function slotFile(cfg, datadir, slot) {
  return path.join(lockFileDir(cfg), `${datadirKey(datadir)}.slot${slot}.lock`);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM 表示进程存在但无权限发信号 → 仍视为存活
    return Boolean(err && err.code === 'EPERM');
  }
}

/**
 * 读槽文件：**总是**返回 mtimeMs，好让「刚被创建但还没写完」的空文件不被误判为残留。
 * R6：旧实现 open('wx') 后 write 之间有空窗，另一个进程读到空文件会当成 stale 直接删掉 → 双跑。
 */
function readSlot(file) {
  let mtimeMs = NaN;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    mtimeMs = NaN;
  }
  try {
    const raw = readFileSync(file, 'utf8');
    return { info: JSON.parse(raw), raw, mtimeMs };
  } catch {
    return { info: null, raw: null, mtimeMs };
  }
}

export const SLOT_CREATE_GRACE_MS = 10_000;

function isStale(parsed, staleMs) {
  const info = parsed?.info;
  if (!info || typeof info !== 'object') {
    // 解析不出来 ≠ 残留：只看它存在多久。创建 10 s 内一律视为「正在写」，继续等/跳过。
    const mtimeMs = Number(parsed?.mtimeMs);
    if (!Number.isFinite(mtimeMs)) return true;
    return Date.now() - mtimeMs > SLOT_CREATE_GRACE_MS;
  }
  if (!pidAlive(Number(info.pid))) return true;
  const startedAt = Number(info.startedAt);
  if (!Number.isFinite(startedAt)) return true;
  return Date.now() - startedAt > staleMs;
}

/** 原子占槽：先写完整临时文件，再 link 到槽文件（NTFS 上 link 遇已存在会 EEXIST）。 */
function tryCreateSlot(dir, file, payload, token, slot) {
  const tmp = path.join(dir, `.tmp-${token}-slot${slot}`);
  writeFileSync(tmp, JSON.stringify(payload));
  try {
    linkSync(tmp, file);
    return true;
  } catch (err) {
    if (err && err.code === 'EEXIST') return false;
    // 某些文件系统/受限目录不支持硬链接：退回「创建后立刻写」，但此时槽文件已有完整内容。
    try {
      writeFileSync(file, JSON.stringify(payload), { flag: 'wx' });
      return true;
    } catch (inner) {
      if (inner && inner.code === 'EEXIST') return false;
      throw new CarSimError(
        CODES.IO,
        `锁文件创建失败：${file}`,
        '检查 CARSIM_MCP_LOCK_DIR 的写权限。',
        { path: file, errno: inner?.code },
        inner,
      );
    }
  } finally {
    try {
      unlinkSync(tmp);
    } catch {
      /* 临时文件已被 link 或清理失败都不影响槽状态 */
    }
  }
}

/** 列出某 DATADIR 上的占用者（含残留标记），供 CARSIM_BUSY detail 与诊断使用。 */
export function listOccupants(cfg, datadir, opts = {}) {
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const slots = clampSlots(opts.slots ?? lockSlots());
  const occupants = [];
  for (let slot = 0; slot < slots; slot += 1) {
    const file = slotFile(cfg, datadir, slot);
    if (!existsSync(file)) continue;
    const parsed = readSlot(file);
    const info = parsed?.info || { pid: null, runId: null, tool: null, startedAt: null };
    occupants.push({
      slot,
      pid: info.pid ?? null,
      runId: info.runId ?? null,
      tool: info.tool ?? null,
      startedAt: info.startedAt ?? null,
      stale: isStale(parsed, staleMs),
      file,
    });
  }
  return occupants;
}

/** 是否有别的调用正占用该 runId（set_params 的 CARSIM_BUSY 判定用）。 */
export function isRunIdLocked(cfg, datadir, runId, opts = {}) {
  return listOccupants(cfg, datadir, opts).some((o) => o.runId === runId && !o.stale);
}

function busyError(datadir, occupants) {
  const living = occupants.filter((o) => !o.stale);
  const first = living[0] || occupants[0] || {};
  const who = living
    .map((o) => `${o.tool || 'unknown'} pid=${o.pid ?? '?'} runId=${o.runId ?? '?'}`)
    .join('; ');
  return new CarSimError(
    CODES.BUSY,
    `DATADIR 运行槽位已占用（${datadir}）：${who || '未知占用者'}`,
    '同一 DATADIR 同一时刻只允许一个求解任务。等占用者结束；或给 datadir 传另一个数据库目录；只读/GUI 工具不受此限制。',
    { datadir, occupants: living.length ? living : occupants },
  );
}

/**
 * 获取一个 DATADIR 运行槽。
 * @param {object} cfg
 * @param {{runId?:string, tool?:string, staleMs?:number, slots?:number}} [opts]
 * @returns {Promise<{slot:number,file:string,token:string,release:()=>Promise<void>}>}
 */
export async function acquireDatadirLock(cfg, opts = {}) {
  const datadir = normalizeDatadir(cfg.dataDir);
  const slots = clampSlots(opts.slots ?? lockSlots());
  const staleMs = opts.staleMs ?? DEFAULT_STALE_MS;
  const dir = lockFileDir(cfg);
  mkdirSync(dir, { recursive: true });
  const token = randomUUID();
  const payload = {
    tool: opts.tool || 'carsim_run',
    runId: opts.runId || null,
    pid: process.pid,
    startedAt: Date.now(),
    host: os.hostname(),
    datadir,
    token,
  };
  for (let slot = 0; slot < slots; slot += 1) {
    const file = slotFile(cfg, datadir, slot);
    let created = tryCreateSlot(dir, file, payload, token, slot);
    if (!created) {
      const parsed = readSlot(file);
      if (!isStale(parsed, staleMs)) continue;
      // 残留槽：删掉再原子占一次；若别人抢先占上，继续下一个槽。
      try {
        unlinkSync(file);
      } catch {
        /* 竞态下别人已删，继续 */
      }
      created = tryCreateSlot(dir, file, payload, token, slot);
      if (!created) continue;
    }
    let released = false;
    return {
      slot,
      file,
      token,
      info: payload,
      async release() {
        if (released) return;
        released = true;
        try {
          const parsed = readSlot(file);
          if (!parsed || parsed.info?.token === token) unlinkSync(file);
        } catch {
          /* 已不存在即视为释放成功 */
        }
      },
    };
  }
  throw busyError(datadir, listOccupants(cfg, datadir, { slots, staleMs }));
}

/** 不存在时返回 null；存在则直接抛 CARSIM_BUSY（供只读工具的可选预检）。 */
export async function assertDatadirIdle(cfg, opts = {}) {
  const occupants = listOccupants(cfg, cfg.dataDir, opts).filter((o) => !o.stale);
  if (occupants.length) throw busyError(normalizeDatadir(cfg.dataDir), occupants);
  return true;
}
