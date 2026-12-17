/**
 * core 层进程内只读缓存（LRU + 命中计数）。
 *
 * 为什么需要：一次 `carsim_read_results` 要流式扫 2.9 MB CSV / 数百列，
 * 一次 `carsim_get_params source:"end"` 要解析 287 KB 的 LastRun_end.par。
 * Agent 每轮都要读同一批文件，重复解析纯属浪费；MCP server 是长进程，正好进程内缓存。
 *
 * 安全性：**只缓存成功结果，key 绑定文件的 size + mtimeMs**。
 * 文件被重写（CarSim 每次 run 都会重写 Results\<runId>\LastRun*.par/csv）时
 * size/mtime 变化 → key 变化 → 自动 miss，不会返回旧数据。
 * 缓存不落盘、不跨进程；`resetCache()` 供测试隔离。
 */

/** @typedef {{ value: unknown, at: number }} Entry */

/** @type {Map<string, Entry>} */
const store = new Map();
const counters = { hits: 0, misses: 0, evictions: 0 };

const DEFAULT_MAX_ENTRIES = 128;

/** 命中/未命中计数（MCP server 回报“缓存命中数”用）。 */
export function cacheStats() {
  const lookups = counters.hits + counters.misses;
  return {
    hits: counters.hits,
    misses: counters.misses,
    lookups,
    evictions: counters.evictions,
    entries: store.size,
    hitRate: lookups === 0 ? 0 : counters.hits / lookups,
  };
}

/** 清空缓存与计数（测试用）。 */
export function resetCache() {
  store.clear();
  counters.hits = 0;
  counters.misses = 0;
  counters.evictions = 0;
}

/**
 * @param {string} kind
 * @param {string} key
 * @param {() => Promise<any>|any} loader
 * @param {{maxEntries?: number}} [opts]
 */
export async function memoize(kind, key, loader, opts = {}) {
  const max = Number.isFinite(opts.maxEntries) ? Math.max(1, Math.floor(opts.maxEntries)) : DEFAULT_MAX_ENTRIES;
  const k = `${kind}\u0000${key}`;
  const hit = store.get(k);
  if (hit) {
    counters.hits += 1;
    // LRU：命中即刷新顺序
    store.delete(k);
    store.set(k, hit);
    return hit.value;
  }
  counters.misses += 1;
  const value = await loader();
  // 入库即深度冻结：缓存值在所有调用者之间共享引用，调用方就地改
  // （data.Vx.push(...) / stats 改字段 / parDoc.entries.push）必须抛 TypeError，
  // 而不是把缓存改脏、跨调用者串味。冻结不影响读取性能，也避免命中时深拷贝大数组。
  store.set(k, { value: deepFreeze(value), at: Date.now() });
  while (store.size > max) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
    counters.evictions += 1;
  }
  return value;
}

/**
 * 文件级缓存：key = 绝对路径 + size + mtimeMs。
 * 文件不存在时直接走 loader（让 loader 抛 NOT_FOUND），不写缓存。
 *
 * @param {string} kind
 * @param {string} filePath
 * @param {() => Promise<any>|any} loader
 * @param {{maxEntries?: number}} [opts]
 */
export async function memoizeFile(kind, filePath, loader, opts = {}) {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const abs = path.resolve(filePath);
  let st = null;
  try {
    st = await fs.stat(abs);
  } catch {
    st = null;
  }
  if (!st) return loader();
  // discriminator：同一文件被不同参数读取时（例如不同 channels/maxRows）分开缓存
  const extra = opts.discriminator === undefined ? '' : `|${String(opts.discriminator)}`;
  const key = `${abs}|${st.size}|${st.mtimeMs}${extra}`;
  return memoize(kind, key, loader, opts);
}

/**
 * 深度冻结普通对象/数组（循环引用安全）。
 *
 * 为什么不是深拷贝：Results CSV 单次解析可能带 40 万点数组，命中时复制等于白缓存；
 * 冻结是 O(n) 的一次性成本，且让"就地改缓存"变成显式 TypeError。
 * 只处理 Array / 普通对象 / Map / Set；TypedArray 与 Buffer 跳过（调用方只读）。
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (value instanceof Map) {
    for (const [k, v] of value) {
      deepFreeze(k);
      deepFreeze(v);
    }
    return Object.freeze(value);
  }
  if (value instanceof Set) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Date/Buffer/TypedArray 等
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

export default { cacheStats, resetCache, memoize, memoizeFile, deepFreeze };
