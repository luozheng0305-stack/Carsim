/**
 * 数据集枚举。DESIGN §12.5。
 * 只扫白名单子目录（不整树遍历 Results/，那里有数百个 run 目录）。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { CODES, fail } from './errors.mjs';
import { assertInside, exists } from './paths.mjs';

export const DATASET_DIRS = Object.freeze([
  'Runs',
  'Vehicles',
  'Procedures',
  'Roads',
  'Suspensions',
  'Tires',
  'Powertrain',
  'Brakes',
  'Steering',
  'Control',
  'Engine_Mounts',
  'Aerodynamics',
  'Sensors_Traffic',
  'Payloads',
  'Hitches',
]);

const MAX_DEPTH = 8;

/** @param {string} p @param {string} root */
function relPosix(p, root) {
  return path.relative(root, p).split(path.sep).join('/');
}

/** 解析 root：相对名 → <datadir>\<root>；绝对 → 必须在 datadir 内 */
function resolveRoot(cfg, root) {
  const dataDir = path.resolve(cfg.dataDir);
  if (!root || String(root).trim() === '') return dataDir;
  const raw = String(root).trim();
  if (path.isAbsolute(raw)) return assertInside(raw, dataDir, 'root');
  const joined = path.resolve(dataDir, raw);
  return assertInside(joined, dataDir, 'root');
}

/**
 * @typedef {object} DatasetRow
 * @property {string} name
 * @property {string} path
 * @property {string} rel
 * @property {string} dir        所在目录（相对 datadir）
 * @property {number} size
 * @property {number} mtimeMs
 */

/**
 * @param {import('../config.mjs').Config} cfg
 * @param {{root?: string, ext?: string[], recursive?: boolean, filter?: string, limit?: number}} [opts]
 * @returns {Promise<{rows: DatasetRow[], total: number, truncated: boolean, root: string}>}
 */
export async function listDatasets(cfg, opts = {}) {
  const root = resolveRoot(cfg, opts.root);
  if (!(await exists(root))) {
    throw fail(CODES.NOT_FOUND, `数据集目录不存在：${root}`, '检查 DATADIR 是否正确（CARSIM_DATA_DIR）', { root });
  }
  const exts = Array.isArray(opts.ext) && opts.ext.length > 0
    ? opts.ext.map((e) => (String(e).startsWith('.') ? String(e).toLowerCase() : `.${String(e).toLowerCase()}`))
    : null;
  const recursive = opts.recursive !== false;
  const filter = opts.filter ? String(opts.filter).toLowerCase() : '';
  const limit = Number.isFinite(opts.limit) ? Math.max(0, Math.floor(opts.limit)) : 500;

  /** @type {DatasetRow[]} */
  const rows = [];
  let total = 0;
  let dropped = 0;

  /** @param {string} dir @param {number} depth */
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const ent of entries) {
      const abs = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (recursive && depth < MAX_DEPTH) await walk(abs, depth + 1);
        continue;
      }
      if (!ent.isFile()) continue;
      const ext = path.extname(ent.name).toLowerCase();
      if (exts && !exts.includes(ext)) continue;
      const rel = relPosix(abs, root);
      if (filter && !rel.toLowerCase().includes(filter)) continue;
      total += 1;
      if (rows.length >= limit) {
        dropped += 1;
        continue;
      }
      let st;
      try {
        st = await fsp.stat(abs);
      } catch {
        continue;
      }
      rows.push({
        name: ent.name,
        path: abs,
        rel,
        dir: relPosix(path.dirname(abs), root),
        size: st.size,
        mtimeMs: Math.round(st.mtimeMs),
      });
    }
  }

  const dataDir = path.resolve(cfg.dataDir);
  const isDatadir = path.resolve(root) === dataDir;
  if (isDatadir) {
    for (const name of DATASET_DIRS) {
      const abs = path.join(root, name);
      if (await exists(abs)) await walk(abs, 1);
    }
  } else {
    await walk(root, 0);
  }
  return { rows, total, truncated: dropped > 0, root };
}

export default { DATASET_DIRS, listDatasets };
