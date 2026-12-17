/**
 * 槽位锁（每个 DATADIR 一个信号量）。DESIGN §9.1、§12.8。
 *
 * 槽文件：<cfg.lockDir>\<sha1(normalizeDatadir)>.slot<k>.lock，内容 {pid, runId, startedAt, host}
 * 槽位数：cfg.maxParallelRuns（1..4）。残留槽（进程已死 / 超 staleMs）可回收。
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { exists, isPidAlive, pathKey, readJson } from './paths.mjs';

export const MAX_SLOTS = 4;
export const DEFAULT_STALE_MS = 6 * 60 * 60 * 1000;

/** @param {import('../config.mjs').Config} cfg */
export function datadirKey(cfg) {
  const norm = pathKey(path.resolve(String(cfg.dataDir)));
  return crypto.createHash('sha1').update(norm).digest('hex');
}

/** @param {import('../config.mjs').Config} cfg */
export function lockRoot(cfg) {
  return path.resolve(cfg.lockDir || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'CarsimMCP', 'locks'));
}

/** @param {import('../config.mjs').Config} cfg @param {number} k */
export function slotPath(cfg, k) {
  return path.join(lockRoot(cfg), `${datadirKey(cfg)}.slot${k}.lock`);
}

/** @param {import('../config.mjs').Config} cfg */
export function slotCount(cfg) {
  const n = Number(cfg.maxParallelRuns);
  if (!Number.isFinite(n)) return 1;
  return Math.min(MAX_SLOTS, Math.max(1, Math.floor(n)));
}

/** 读取单个槽；不存在返回 null */
async function readSlot(cfg, k, staleMs) {
  const p = slotPath(cfg, k);
  // 空槽不参与 listSlots（readJson 对 ENOENT 会包成 CARSIM_IO 错误，不能靠 catch 判断）
  if (!(await exists(p))) return null;
  let info;
  try {
    info = await readJson(p);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    // 损坏的槽文件：按残留处理
    return { slot: k, pid: 0, runId: '', startedAt: 0, stale: true, corrupt: true, path: p };
  }
  const pid = Number(info?.pid) || 0;
  const startedAt = Number(info?.startedAt) || 0;
  const age = Date.now() - startedAt;
  const stale = !isPidAlive(pid) || age > staleMs;
  return { slot: k, pid, runId: String(info?.runId || ''), startedAt, host: info?.host, stale, path: p };
}

/** @param {import('../config.mjs').Config} cfg @param {{staleMs?:number}} [opts] */
export async function listSlots(cfg, opts = {}) {
  const staleMs = Number.isFinite(opts.staleMs) ? opts.staleMs : DEFAULT_STALE_MS;
  const out = [];
  for (let k = 0; k < slotCount(cfg); k += 1) {
    const s = await readSlot(cfg, k, staleMs);
    if (s) out.push(s);
  }
  return out;
}

/** 清理残留槽（只删确认为 stale 且内容未变的文件） */
async function reclaim(cfg, slot, staleMs) {
  const p = slotPath(cfg, slot);
  let raw;
  try {
    raw = await fsp.readFile(p, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    return false;
  }
  let info = null;
  try {
    info = JSON.parse(raw);
  } catch {
    info = null;
  }
  const pid = Number(info?.pid) || 0;
  const startedAt = Number(info?.startedAt) || 0;
  const stale = !info || !isPidAlive(pid) || Date.now() - startedAt > staleMs;
  if (!stale) return false;
  try {
    // 再读一次确认没被别人抢走
    const again = await fsp.readFile(p, 'utf8');
    if (again !== raw) return false;
    await fsp.unlink(p);
    return true;
  } catch {
    return false;
  }
}

/** 原生 O_EXCL 建槽；已存在返回 false */
async function tryCreate(cfg, k, payload) {
  const p = slotPath(cfg, k);
  try {
    await fsp.writeFile(p, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (err) {
    if (err?.code === 'EEXIST') return false;
    throw err;
  }
}

/**
 * 申请一个槽位。默认不等待，全部被占时抛 CARSIM_BUSY。
 * @param {import('../config.mjs').Config} cfg
 * @param {{runId?: string, staleMs?: number, waitMs?: number, pollMs?: number, signal?: AbortSignal}} [opts]
 * @returns {Promise<{slot: number, path: string, release: () => Promise<void>}>}
 */
export async function acquireSlot(cfg, opts = {}) {
  const staleMs = Number.isFinite(opts.staleMs) ? opts.staleMs : DEFAULT_STALE_MS;
  const waitMs = Number.isFinite(opts.waitMs) ? Math.max(0, opts.waitMs) : 0;
  const pollMs = Number.isFinite(opts.pollMs) ? Math.max(20, opts.pollMs) : 250;
  const runId = opts.runId ? String(opts.runId) : '';
  await fsp.mkdir(lockRoot(cfg), { recursive: true });
  const deadline = Date.now() + waitMs;

  for (;;) {
    if (opts.signal?.aborted) throw fail(CODES.CANCELLED, '等待槽位时被取消', '', {});
    const busy = [];
    for (let k = 0; k < slotCount(cfg); k += 1) {
      const payload = { pid: process.pid, runId, startedAt: Date.now(), host: os.hostname() };
      if (await tryCreate(cfg, k, payload)) {
        /** @type {{slot:number, path:string, release:()=>Promise<void>}} */
        const handle = {
          slot: k,
          path: slotPath(cfg, k),
          release: async () => {
            const p = slotPath(cfg, k);
            try {
              const info = JSON.parse(await fsp.readFile(p, 'utf8'));
              if (Number(info?.pid) !== process.pid || String(info?.runId || '') !== runId) return;
              await fsp.unlink(p);
            } catch {
              /* 已被回收/删除 */
            }
          },
        };
        return handle;
      }
      const existing = await readSlot(cfg, k, staleMs);
      if (existing?.stale && (await reclaim(cfg, k, staleMs))) {
        if (await tryCreate(cfg, k, payload)) {
          return {
            slot: k,
            path: slotPath(cfg, k),
            release: async () => {
              const p = slotPath(cfg, k);
              try {
                const info = JSON.parse(await fsp.readFile(p, 'utf8'));
                if (Number(info?.pid) !== process.pid || String(info?.runId || '') !== runId) return;
                await fsp.unlink(p);
              } catch {
                /* ignore */
              }
            },
          };
        }
      }
      if (existing) busy.push({ slot: k, pid: existing.pid, runId: existing.runId, startedAt: existing.startedAt });
    }

    if (Date.now() >= deadline) {
      throw fail(
        CODES.BUSY,
        `CarSim 槽位已满（${busy.length}/${slotCount(cfg)} 占用）`,
        busy.length > 0
          ? `占用者：${busy.map((b) => `slot${b.slot} pid=${b.pid} run=${b.runId || '-'}`).join('；')}。等前一个 run 结束，或调大 CARSIM_MCP_MAX_PARALLEL（≤4）`
          : '稍后重试',
        { busy, maxParallelRuns: slotCount(cfg) },
      );
    }
    await new Promise((r) => {
      const t = setTimeout(r, pollMs);
      if (opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
    });
  }
}

/**
 * @template T
 * @param {import('../config.mjs').Config} cfg
 * @param {{runId?: string, staleMs?: number, waitMs?: number, pollMs?: number, signal?: AbortSignal}} opts
 * @param {(slot: number) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRunSlot(cfg, opts, fn) {
  const handle = await acquireSlot(cfg, opts);
  try {
    return await fn(handle.slot);
  } finally {
    await handle.release();
  }
}

export default { MAX_SLOTS, DEFAULT_STALE_MS, datadirKey, lockRoot, slotPath, slotCount, listSlots, acquireSlot, withRunSlot };
