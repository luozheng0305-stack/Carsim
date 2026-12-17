/**
 * 缓存防污染回归（t18）：命中路径必须返回**深度冻结**的同一对象，
 * 调用方就地改（push / 改字段）要抛 TypeError，且不能把缓存改脏。
 *
 * 背景：R25 的浅拷贝只护住了 warnings，data.Vx / stats / parDoc.lines 仍是共享引用。
 * 这里用真实数据复现队长探针（第 1 次 401 点 → push(999) → 第 2 次 402 点）并确认已修。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { resolveConfig } from '../../src/config.mjs';
import { cacheStats, resetCache } from '../../src/core/cache.mjs';
import { readResults } from '../../src/core/results.mjs';
import { readEndParams } from '../../src/core/params.mjs';
import { readParFile } from '../../src/core/par.mjs';

const cfg = resolveConfig({});
const RUN = 'Run_moose_fwd50_50';
const CSV = path.join(cfg.dataDir, 'Results', RUN, 'LastRun.csv');
const END_PAR = path.join(cfg.dataDir, 'Results', RUN, 'LastRun_end.par');
const RUN_PAR = path.join(cfg.dataDir, 'Runs', `${RUN}.par`);

const skipIfMissing = async (t, file) => {
  const fs = await import('node:fs/promises');
  const ok = await fs.stat(file).then(() => true, () => false);
  if (!ok) t.skip(`本机没有 ${file}`);
  return ok;
};

test('readResults：命中后 data 通道数组与 stats 都冻结，push/改字段抛 TypeError', async (t) => {
  if (!(await skipIfMissing(t, CSV))) return;
  resetCache();
  const opts = { runId: RUN, channels: ['Vx'], maxRows: 0 };
  const a = await readResults(cfg, opts);
  assert.ok(Array.isArray(a.data.Vx));
  const len = a.data.Vx.length;
  const last = a.data.Vx.at(-1);
  assert.ok(len > 0, 'Vx 不应为空');

  assert.throws(() => a.data.Vx.push(999), TypeError, 'data.Vx 应冻结');
  assert.throws(() => {
    a.stats.Vx.mean = -1;
  }, TypeError, 'stats.Vx 应冻结');
  assert.throws(() => {
    a.warnings.push('polluted');
  }, TypeError, 'warnings 应冻结');

  // 命中：同一对象、同一长度、末值未被 999 污染
  const b = await readResults(cfg, opts);
  assert.equal(b, a, '命中应返回同一冻结对象（不深拷贝）');
  assert.equal(b.data.Vx.length, len, `长度应保持 ${len}`);
  assert.equal(b.data.Vx.at(-1), last, '末值不应被改写');
  assert.equal(b.data.Vx.includes(999), false, '不应出现探针值 999');
  const s = cacheStats();
  assert.ok(s.hits >= 1, `应有命中，实际 ${JSON.stringify(s)}`);
});

test('readResults：缓存失效后读到的是文件真值（冻结不影响失效）', async (t) => {
  if (!(await skipIfMissing(t, CSV))) return;
  resetCache();
  const opts = { runId: RUN, channels: ['Vx'], maxRows: 0 };
  const a = await readResults(cfg, opts);
  const len = a.data.Vx.length;
  resetCache();
  const b = await readResults(cfg, opts);
  assert.notEqual(b, a, 'reset 后应是新解析对象');
  assert.equal(b.data.Vx.length, len);
  assert.ok(Object.isFrozen(b.data.Vx));
});

test('readParFile：parDoc.lines 与其元素冻结', async (t) => {
  if (!(await skipIfMissing(t, RUN_PAR))) return;
  resetCache();
  const doc = await readParFile(RUN_PAR);
  const n = doc.lines.length;
  assert.throws(() => doc.lines.push({ raw: 'X 1' }), TypeError, 'doc.lines 应冻结');
  assert.throws(() => {
    doc.lines[0].raw = 'tampered';
  }, TypeError, 'doc.lines[0] 应冻结');
  const doc2 = await readParFile(RUN_PAR);
  assert.equal(doc2, doc, '命中应返回同一对象');
  assert.equal(doc2.lines.length, n);
  assert.notEqual(doc2.lines[0].raw, 'tampered');
});

test('readEndParams：rows / entry / stats 冻结', async (t) => {
  if (!(await skipIfMissing(t, END_PAR))) return;
  resetCache();
  const parsed = await readEndParams(END_PAR);
  assert.ok(parsed.rows.length > 1000, `rows=${parsed.rows.length}`);
  assert.throws(() => parsed.rows.push({ name: 'X', value: '1' }), TypeError, 'rows 应冻结');
  assert.throws(() => {
    parsed.rows[0].value = 'tampered';
  }, TypeError, 'rows[0] 应冻结');
  assert.throws(() => {
    parsed.stats.total = -1;
  }, TypeError, 'stats 应冻结');
  const again = await readEndParams(END_PAR);
  assert.equal(again, parsed, '命中应返回同一对象');
  assert.notEqual(again.rows[0].value, 'tampered');
});
