import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { deriveRun, resolveDatasetRef } from '../../src/core/derive.mjs';
import { readParFile, getEntries } from '../../src/core/par.mjs';
import { exists } from '../../src/core/paths.mjs';
import { BASE_RUN, cfg, inData, makeTempDataDir, makeTestRunId } from './helpers.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const ASCII = /^[\x20-\x7e]+$/u;

test('resolveDatasetRef 以 DATADIR 根为基准解析相对 PARSFILE', () => {
  assert.equal(
    resolveDatasetRef(cfg, 'Procedures\\Proc_moose_fwd50_50.par'),
    inData('Procedures', 'Proc_moose_fwd50_50.par'),
  );
  assert.equal(resolveDatasetRef(cfg, 'Runs\\Run_x.par'), inData('Runs', 'Run_x.par'));
  assert.ok(path.isAbsolute(resolveDatasetRef(cfg, inData('Runs', 'a.par'))));
});

test('deriveRun dryRun：只算改动不落盘', async () => {
  const runId = makeTestRunId('dryrun');
  const r = await deriveRun(cfg, {
    baseRunId: BASE_RUN,
    newRunId: runId,
    target: 'procedure',
    edits: { SPEED_TARGET_CONSTANT: 45 },
    dryRun: true,
  });
  assert.equal(r.dryRun, true);
  assert.equal(r.written, false);
  assert.deepEqual(r.overrides, []);
  assert.equal(r.provenancePath, null);
  assert.ok(r.changes.some((c) => c.name === 'SPEED_TARGET_CONSTANT' && String(c.to) === '45'));
  assert.equal(await exists(inData('Runs', `${runId}.par`)), false, 'dryRun 不得写 run par');
});

test('deriveRun 真实派生：override 落 ASCII 目录、include 保持相对路径、不改基座文件', { timeout: 60_000 }, async (t) => {
  const temp = await makeTempDataDir('derive');
  t.after(temp.cleanup);
  const dcfg = temp.cfg;
  const runId = makeTestRunId('derive');
  const baseProc = inData('Procedures', 'Proc_moose_fwd50_50.par');
  const baseHash = sha(await fsp.readFile(baseProc));
  try {
    const r = await deriveRun(dcfg, {
      baseRunId: BASE_RUN,
      newRunId: runId,
      target: 'procedure',
      edits: { SPEED_TARGET_CONSTANT: 45 },
    });
    assert.equal(r.written, true);
    assert.equal(r.runId, runId);
    assert.equal(r.parPath, path.join(dcfg.dataDir, 'Runs', `${runId}.par`));
    assert.ok(await exists(r.parPath), '派生 run par 应存在');

    assert.equal(r.overrides.length, 1, `overrides=${JSON.stringify(r.overrides)}`);
    const override = r.overrides[0];
    assert.ok(ASCII.test(override), `override 路径必须是 ASCII：${override}`);
    assert.ok(override.startsWith(dcfg.workDir), `override 应落在 workDir：${override}`);

    const overrideDoc = await readParFile(override);
    const spd = getEntries(overrideDoc, 'SPEED_TARGET_CONSTANT').entries[0];
    assert.equal(String(spd?.value), '45', '副本里参数应已改');

    const runDoc = await readParFile(r.parPath);
    const inc = runDoc.lines.find((l) => l.kind === 'include' && /Proc_/u.test(l.value));
    assert.ok(inc, '派生 run par 应保留 procedure include');
    assert.ok(ASCII.test(String(inc.value)), `include 必须 ASCII：${inc.value}`);
    assert.equal(
      sha(await fsp.readFile(baseProc)),
      baseHash,
      '基座 Procedures\\Proc_moose_fwd50_50.par 不得被改',
    );

    assert.ok(r.provenancePath && (await exists(r.provenancePath)), 'provenance.json 应存在');
    const prov = JSON.parse(await fsp.readFile(r.provenancePath, 'utf8'));
    assert.equal(prov.runId ?? prov.newRunId ?? runId, runId);
  } finally {
    await temp.cleanup();
  }
});

test('deriveRun 拒绝越权输入：未知参数 / 同名 runId / 非法 id', async () => {
  await assert.rejects(
    deriveRun(cfg, { baseRunId: BASE_RUN, newRunId: makeTestRunId('neg'), target: 'procedure', edits: { NOPE_XYZ: 1 } }),
    (e) => e.code === 'CARSIM_NOT_FOUND',
  );
  await assert.rejects(
    deriveRun(cfg, { baseRunId: BASE_RUN, newRunId: BASE_RUN, edits: { TSTEP: 0.001 } }),
    (e) => e.code === 'CARSIM_ARG_INVALID',
  );
  await assert.rejects(
    deriveRun(cfg, { baseRunId: BASE_RUN, newRunId: 'Run_bad id', edits: { TSTEP: 0.001 } }),
    (e) => e.code === 'CARSIM_ARG_INVALID',
  );
  await assert.rejects(deriveRun(cfg, { edits: {} }), (e) => e.code === 'CARSIM_ARG_INVALID');
});
