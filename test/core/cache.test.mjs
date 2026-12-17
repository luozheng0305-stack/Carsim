/**
 * 进程内只读缓存：命中/失效/淘汰/计数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { cacheStats, memoize, memoizeFile, resetCache } from '../../src/core/cache.mjs';

test('memoize：同 key 第二次命中，计数正确', async () => {
  resetCache();
  let calls = 0;
  const load = async () => {
    calls += 1;
    return { n: calls };
  };
  const a = await memoize('k', 'x', load);
  const b = await memoize('k', 'x', load);
  assert.equal(a, b, '命中应返回同一对象');
  assert.equal(calls, 1, 'loader 只应执行一次');
  const s = cacheStats();
  assert.equal(s.hits, 1);
  assert.equal(s.misses, 1);
  assert.equal(s.lookups, 2);
  assert.equal(s.hitRate, 0.5);
});

test('memoizeFile：文件未变命中；重写（size 变化）后自动 miss', async () => {
  resetCache();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'carsim-cache-'));
  const file = path.join(dir, 'a.par');
  try {
    await fs.writeFile(file, 'A 1\n', 'utf8');
    let calls = 0;
    const load = async () => {
      calls += 1;
      return fs.readFile(file, 'utf8');
    };
    assert.equal(await memoizeFile('t', file, load), 'A 1\n');
    assert.equal(await memoizeFile('t', file, load), 'A 1\n');
    assert.equal(calls, 1, '第二次应命中');
    await fs.writeFile(file, 'A 1 ; longer value\n', 'utf8');
    assert.equal(await memoizeFile('t', file, load), 'A 1 ; longer value\n');
    assert.equal(calls, 2, '文件变化后应重新加载');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('memoizeFile：文件不存在时不写缓存、loader 的异常照常抛', async () => {
  resetCache();
  const missing = path.join(os.tmpdir(), 'carsim-cache-nope', `${Date.now()}.par`);
  let calls = 0;
  const boom = async () => {
    calls += 1;
    throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' });
  };
  await assert.rejects(() => memoizeFile('t', missing, boom), /NOT_FOUND/u);
  await assert.rejects(() => memoizeFile('t', missing, boom), /NOT_FOUND/u);
  assert.equal(calls, 2, '缺文件不应被缓存成负结果');
  assert.equal(cacheStats().entries, 0);
});

test('LRU：超过 maxEntries 淘汰最旧并计数', async () => {
  resetCache();
  await memoize('e', 'a', () => 1, { maxEntries: 2 });
  await memoize('e', 'b', () => 2, { maxEntries: 2 });
  await memoize('e', 'c', () => 3, { maxEntries: 2 });
  const s = cacheStats();
  assert.equal(s.entries, 2, '只保留 2 条');
  assert.equal(s.evictions, 1);
  // a 已被淘汰 → 再取是 miss
  const before = cacheStats().misses;
  await memoize('e', 'a', () => 4, { maxEntries: 2 });
  assert.equal(cacheStats().misses, before + 1);
});

test('resetCache：清空条目与计数', async () => {
  await memoize('r', 'k', () => 1);
  resetCache();
  const s = cacheStats();
  assert.deepEqual(
    { hits: s.hits, misses: s.misses, evictions: s.evictions, entries: s.entries, hitRate: s.hitRate },
    { hits: 0, misses: 0, evictions: 0, entries: 0, hitRate: 0 },
  );
});
