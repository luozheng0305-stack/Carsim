import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_SLOTS,
  acquireSlot,
  datadirKey,
  listSlots,
  lockRoot,
  slotCount,
  slotPath,
  withRunSlot,
} from '../../src/core/lock.mjs';
import { exists } from '../../src/core/paths.mjs';
import { cfg } from './helpers.mjs';

async function tempCfg(t) {
  const dir = await fsp.mkdtemp(path.join(cfg.artifactsDir, 'test-lock-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }).catch(() => {}));
  // slotCount = min(MAX_SLOTS, maxParallelRuns)：测试里放开到 4 才有多槽语义
  return { ...cfg, lockDir: dir, maxParallelRuns: MAX_SLOTS };
}

test('槽位常量与路径规则', async (t) => {
  const c = await tempCfg(t);
  assert.equal(slotCount(c), MAX_SLOTS);
  assert.equal(lockRoot(c), c.lockDir);
  assert.match(datadirKey(c), /^[0-9a-f]{40}$/u);
  assert.ok(slotPath(c, 1).includes(datadirKey(c)));
  assert.notEqual(slotPath(c, 1), slotPath(c, 2));
});

test('acquireSlot 互斥取不同槽位，release 释放文件', async (t) => {
  const c = await tempCfg(t);
  const a = await acquireSlot(c, { runId: 'Run_lock_a' });
  const b = await acquireSlot(c, { runId: 'Run_lock_b' });
  assert.notEqual(a.slot, b.slot);
  assert.ok(await exists(a.path));
  assert.equal((await listSlots(c)).length, 2);
  await a.release();
  assert.equal(await exists(a.path), false);
  await b.release();
  assert.equal((await listSlots(c)).length, 0);
});

test('满槽位且 waitMs=0 时抛 CARSIM_BUSY', async (t) => {
  const c = await tempCfg(t);
  const held = [];
  for (let i = 0; i < MAX_SLOTS; i += 1) held.push(await acquireSlot(c, { runId: `Run_full_${i}` }));
  try {
    await assert.rejects(acquireSlot(c, { runId: 'Run_full_x', waitMs: 0 }), (e) => e.code === 'CARSIM_BUSY');
  } finally {
    for (const h of held) await h.release();
  }
});

test('死 pid 的残留锁被判定 stale 并可回收', async (t) => {
  const c = await tempCfg(t);
  const held = await acquireSlot(c, { runId: 'Run_live' }); // 占住 0 号
  try {
    const target = (held.slot + 1) % MAX_SLOTS;
    const p = slotPath(c, target);
    const dead = { pid: 999_999, runId: 'Run_dead', startedAt: Date.now() - 60_000, host: 'x' };
    await fsp.writeFile(p, JSON.stringify(dead), 'utf8');
    const s1 = (await listSlots(c, { staleMs: 60_000 })).find((s) => s.slot === target);
    assert.equal(s1.stale, true);
    const got = await acquireSlot(c, { runId: 'Run_reclaim', staleMs: 60_000 });
    assert.equal(got.slot, target, '应复用被回收的槽位');
    const now = (await listSlots(c, { staleMs: 60_000 })).find((s) => s.slot === target);
    assert.equal(now.runId, 'Run_reclaim');
    assert.equal(now.stale, false);
    await got.release();
  } finally {
    await held.release();
  }
});

test('withRunSlot 保证异常时也释放槽位', async (t) => {
  const c = await tempCfg(t);
  await assert.rejects(
    withRunSlot(c, { runId: 'Run_throw' }, async () => {
      throw new Error('boom');
    }),
    /boom/u,
  );
  assert.equal((await listSlots(c)).length, 0);
  const v = await withRunSlot(c, { runId: 'Run_ok' }, async (slot) => slot + 1);
  assert.ok(Number.isInteger(v) && v >= 1, `withRunSlot 应把槽号传给 fn，得到 ${v}`);
  assert.equal((await listSlots(c)).length, 0);
});
