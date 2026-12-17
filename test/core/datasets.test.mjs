import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { DATASET_DIRS, listDatasets } from '../../src/core/datasets.mjs';
import { BASE_RUN, cfg, inData, realRunPar } from './helpers.mjs';

test('listDatasets 默认只扫 15 个白名单目录、不碰 Results', async () => {
  const r = await listDatasets(cfg, { limit: 20 });
  assert.equal(r.root, cfg.dataDir);
  assert.ok(r.total > 100, `total=${r.total}`);
  assert.equal(r.rows.length, 20);
  assert.equal(r.truncated, true);
  const prefix = new Set(DATASET_DIRS);
  for (const row of r.rows) {
    const top = row.rel.split(/[\\/]/u)[0];
    assert.ok(prefix.has(top), `不该出现 ${row.rel}`);
    assert.ok(row.path.startsWith(cfg.dataDir));
    assert.ok(row.size > 0);
  }
});

test('listDatasets 支持 root 限定、扩展名过滤与全量 limit', async () => {
  const par = await listDatasets(cfg, { root: 'Runs', ext: ['par'], limit: 100_000 });
  assert.ok(par.total > 10, `Runs 下 par=${par.total}`);
  assert.equal(par.truncated, false);
  assert.ok(par.rows.every((r) => r.rel.toLowerCase().endsWith('.par')));
  assert.ok(par.rows.some((r) => r.rel === `${BASE_RUN}.par` || r.name === `${BASE_RUN}.par`));

  const shallow = await listDatasets(cfg, { root: 'Runs', recursive: false, limit: 100_000 });
  assert.ok(shallow.rows.every((r) => r.rel.split(/[\\/]/u).length <= 2), 'recursive:false 只返回一层');

  const filtered = await listDatasets(cfg, { root: 'Procedures', filter: 'moose', limit: 100_000 });
  assert.ok(filtered.total >= 1);
  assert.ok(filtered.rows.every((r) => r.rel.toLowerCase().includes('moose')));
  assert.equal((await listDatasets(cfg, { limit: 3 })).truncated, true);
});

test('listDatasets 拒绝 DATADIR 之外或穿出 DATADIR 的 root', async () => {
  await assert.rejects(listDatasets(cfg, { root: 'C:\\Windows' }), (e) => e.code === 'CARSIM_ARG_INVALID');
  await assert.rejects(listDatasets(cfg, { root: '..\\..' }), (e) => e.code === 'CARSIM_ARG_INVALID');
});

test('真实 run par 所在目录能被列到（中文路径不影响）', async () => {
  const r = await listDatasets(cfg, { root: 'Runs', filter: BASE_RUN, limit: 100_000 });
  // 其他测试文件可能并发派生 Run_moose_fwd50_50_* ，只要求精确那条在内
  assert.ok(r.total >= 1);
  const exact = r.rows.find((x) => x.rel === `${BASE_RUN}.par`);
  assert.ok(exact, `未列到 ${BASE_RUN}.par：${r.rows.map((x) => x.rel).join(',')}`);
  assert.equal(exact.path, realRunPar());
  assert.ok(inData('Runs', `${BASE_RUN}.par`).endsWith('.par'));
});
