import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { mirrorJobArtifacts, stageJobDir, pickStagingRoot, stagingRoots } from '../../src/cosim/stage.mjs';
import { resolveConfig, PROJECT_ROOT } from '../../src/config.mjs';

const cfg = resolveConfig();

test('stagingRoots 都是纯 ASCII 且首个为 %LOCALAPPDATA%', () => {
  const roots = stagingRoots();
  assert.ok(roots.length >= 2);
  for (const r of roots) assert.match(r, /^[A-Za-z]:\\[\x20-\x7e]*$/u, `非 ASCII 暂存根: ${r}`);
  assert.match(roots[0], /CarsimMCP/iu);
});

test('pickStagingRoot 返回可创建目录的根', async () => {
  const root = await pickStagingRoot();
  assert.ok(root);
  assert.match(root, /^[A-Za-z]:\\[\x20-\x7e]*$/u);
  await fs.mkdir(root, { recursive: true });
});

test('stageJobDir：中文路径一律 stage 到 ASCII 根', async () => {
  const chineseDir = path.join(PROJECT_ROOT, 'artifacts', 'cosim-test-stage');
  const r = await stageJobDir(cfg, { runId: 'cosim_stage_1', jobDir: chineseDir });
  assert.equal(r.staged, true, `中文路径应触发 stage，实际 ${JSON.stringify(r)}`);
  assert.match(r.jobDir, /^[A-Za-z]:\\[\x20-\x7e]*$/u);
  assert.equal(r.mirrorDir, path.resolve(chineseDir));
  assert.ok(r.warnings.length >= 1);
  assert.equal(r.warnings[0].includes('ASCII'), true);
});

test('stageJobDir：ASCII 路径不 stage', async () => {
  const asciiDir = path.join(os.tmpdir(), 'cosim_stage_ascii').replace(/[^\x20-\x7e]/gu, '');
  const r = await stageJobDir(cfg, { runId: 'cosim_stage_2', jobDir: asciiDir });
  assert.equal(r.staged, false);
  assert.equal(r.jobDir, path.resolve(asciiDir));
  assert.equal(r.mirrorDir, path.resolve(asciiDir));
});

test('mirrorJobArtifacts 把 CSV 与 result.json 复制回项目目录', async () => {
  const src = await fs.mkdtemp(path.join(os.tmpdir(), 'cosim-stage-src-'));
  const dst = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'cosim-mirror-')), 'nested', 'cosim_stage_3');
  await fs.mkdir(path.join(src, 'Results'), { recursive: true });
  await fs.writeFile(path.join(src, 'Results', 'LastRun.csv'), 'Time,Vx\r\n0,1\r\n', 'utf8');
  await fs.writeFile(path.join(src, 'Results', 'LastRun_log.txt'), 'Run stopped at t = 0.\r\n', 'utf8');
  await fs.writeFile(path.join(src, 'result.json'), '{"status":"completed"}', 'utf8');

  const r = await mirrorJobArtifacts(src, dst, { runId: 'cosim_stage_3' });
  assert.ok(r.copied.length >= 3, JSON.stringify(r));
  const csv = await fs.readFile(path.join(dst, 'Results', 'LastRun.csv'), 'utf8');
  assert.match(csv, /Time,Vx/u);
  const manifest = JSON.parse(await fs.readFile(path.join(dst, 'mirror.json'), 'utf8'));
  assert.equal(manifest.stagedFrom, src);
  assert.equal(manifest.runId, 'cosim_stage_3');
});

test('mirrorJobArtifacts 源目录不存在时只给警告', async () => {
  const dst = path.join(os.tmpdir(), 'cosim_mirror_missing');
  const r = await mirrorJobArtifacts(path.join(os.tmpdir(), 'no-such-job-dir-xyz'), dst, { runId: 'x' });
  assert.equal(r.copied.length, 0);
  assert.ok(r.warnings.some((w) => w.includes('不存在')));
});
