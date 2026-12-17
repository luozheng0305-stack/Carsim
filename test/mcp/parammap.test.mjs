/**
 * include 图参数归属（t13）：循环安全、深度截断、真数据 M_SU/AREA_AERO 归属、get_params 开关。
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../../src/mcp/config.mjs';
import { runTool } from '../../src/mcp/dispatch.mjs';
import { CODES } from '../../src/mcp/errors.mjs';
import {
  buildParamIndex,
  describeParam,
  enrichNotFound,
  findIncludeChain,
  lookupParam,
} from '../../src/mcp/parammap.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures', 'paramgraph');
const REAL_RUN = 'Run_moose_fwd50_50';

const fixtureCfg = { dataDir: FIXTURES, artifactsDir: path.join(FIXTURES, 'artifacts') };

test('循环 include A→B→A 不死循环，参数都索引到', async () => {
  const index = await buildParamIndex(fixtureCfg, path.join(FIXTURES, 'A.par'));
  assert.equal(index.fileCount, 2, 'A、B 各读一次');
  assert.ok(lookupParam(index, 'ALPHA').length === 1);
  assert.ok(lookupParam(index, 'beta').length === 1, '大小写不敏感');
  assert.ok(lookupParam(index, 'CYCLE_PARAM').length === 1);
  assert.equal(lookupParam(index, 'HASH_COMMENT').length, 0, '# 注释不进索引');
  assert.equal(lookupParam(index, 'STAR_COMMENT').length, 0, '* 注释不进索引');
  const desc = describeParam(index, 'ALPHA');
  assert.equal(desc.foundIn.relPath, 'A.par');
  assert.equal(desc.foundIn.depth, 0);
  assert.equal(desc.values[0].numericValue, 1);
});

test('maxDepth 截断：超深层不展开且 truncated:true', async () => {
  const index = await buildParamIndex(fixtureCfg, path.join(FIXTURES, 'Deep0.par'), { maxDepth: 2 });
  assert.equal(index.truncated, true);
  assert.ok(lookupParam(index, 'DEEP2').length === 1, '第 2 层仍索引');
  assert.equal(lookupParam(index, 'DEEP3').length, 0, '第 3 层未展开');
  assert.ok(index.warnings.some((w) => w.includes('maxDepth=2')));
});

test('findIncludeChain：一级/深层链都返回 root→target，未知目标返回 null', async () => {
  const shallow = await findIncludeChain(fixtureCfg, path.join(FIXTURES, 'A.par'), path.join(FIXTURES, 'B.par'));
  assert.deepEqual(shallow.map((n) => path.basename(n.absPath)), ['A.par', 'B.par']);

  const deep = await findIncludeChain(fixtureCfg, path.join(FIXTURES, 'Deep0.par'), path.join(FIXTURES, 'Deep5.par'));
  assert.equal(deep.length, 6);
  assert.equal(path.basename(deep[5].absPath), 'Deep5.par');

  const missing = await findIncludeChain(fixtureCfg, path.join(FIXTURES, 'A.par'), path.join(FIXTURES, 'Nope.par'));
  assert.equal(missing, null);
});

test('真数据：M_SU / AREA_AERO / IXX_SU 在二级子数据集', async (t) => {
  const cfg = await loadConfig({});
  if (!existsSync(path.join(cfg.dataDir, 'Runs', `${REAL_RUN}.par`))) {
    t.skip('本机没有 Run_moose_fwd50_50.par');
    return;
  }
  const index = await buildParamIndex(cfg, REAL_RUN);
  const mass = describeParam(index, 'M_SU');
  assert.ok(mass, 'M_SU 应能在图里找到');
  assert.ok(mass.foundIn.relPath.startsWith('Vehicles\\Sprung_Mass\\'), `实际 ${mass.foundIn.relPath}`);
  assert.equal(mass.foundIn.depth, 2);
  assert.equal(mass.foundIn.docKind, 'vehicle');
  assert.equal(mass.values[0].numericValue, 1134);

  const aero = describeParam(index, 'AREA_AERO');
  assert.ok(aero.foundIn.relPath.startsWith('Aerodynamics\\Aero_Main\\'), `实际 ${aero.foundIn.relPath}`);
  assert.equal(aero.foundIn.depth, 2);

  const ixx = describeParam(index, 'IXX_SU');
  assert.ok(ixx.foundIn.relPath.startsWith('Vehicles\\Sprung_Mass\\'));
  assert.equal(ixx.values[0].numericValue, 440.6);
});

test('get_params：searchIncludes 默认生效、false 时只报 NOT_FOUND', async (t) => {
  const cfg = await loadConfig({});
  if (!existsSync(path.join(cfg.dataDir, 'Runs', `${REAL_RUN}.par`))) {
    t.skip('本机没有 Run_moose_fwd50_50.par');
    return;
  }

  const found = await runTool('carsim_get_params', { runId: REAL_RUN, name: 'M_SU' });
  assert.equal(found.ok, true);
  assert.equal(found.foundElsewhere, true);
  assert.equal(found.params.length, 0);
  assert.ok(found.foundIn.relPath.startsWith('Vehicles\\Sprung_Mass\\'));
  assert.equal(found.foundIn.depth, 2);
  assert.equal(found.values[0].numericValue, 1134);
  assert.equal(found.suggest.target, 'file');
  assert.match(found.hint, /target:'file'/u);
  assert.ok(found.graph.fileCount > 10);

  await assert.rejects(
    () => runTool('carsim_get_params', { runId: REAL_RUN, name: 'M_SU', searchIncludes: false }),
    (err) => {
      assert.equal(err.code, CODES.NOT_FOUND);
      assert.match(err.message, /M_SU/u);
      return true;
    },
  );

  // 本地存在的参数保持原路径（不被图解析顶替）
  const local = await runTool('carsim_get_params', { runId: REAL_RUN, names: ['TSTEP'] });
  assert.ok(local.count >= 1);
  assert.equal(local.foundElsewhere, undefined);
});

test('enrichNotFound：set_params/run_sweep 拿到 foundIn + suggest', async (t) => {
  const cfg = await loadConfig({});
  if (!existsSync(path.join(cfg.dataDir, 'Runs', `${REAL_RUN}.par`))) {
    t.skip('本机没有 Run_moose_fwd50_50.par');
    return;
  }
  const err = Object.assign(new Error('参数不存在：M_SU'), { code: CODES.NOT_FOUND });
  await enrichNotFound(cfg, REAL_RUN, err, 'M_SU');
  assert.equal(err.detail.foundIn.depth, 2);
  assert.ok(err.detail.foundIn.relPath.startsWith('Vehicles\\Sprung_Mass\\'));
  assert.deepEqual(err.detail.suggest, { target: 'file', parPath: err.detail.foundIn.relPath });
  assert.match(err.hint, /SprMass_.*\.par/u);
});
