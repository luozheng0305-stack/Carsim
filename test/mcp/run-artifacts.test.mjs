/**
 * 2026-12-16 修复回归：产物只报实际存在的文件；CSV 缺失时给 OPT_VS_FILETYPE 指引。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { existingResultArtifacts, resultArtifacts } from '../../src/mcp/tools/common.mjs';
import { listChannels } from '../../src/core/results.mjs';

test('existingResultArtifacts：只报实际存在的产物，缺失给 null', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-art-'));
  try {
    const cfg = { dataDir };
    const dir = path.join(dataDir, 'Results', 'Run_x');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'LastRun.vs'), '{"VsChannelGroup":{}}');

    const first = existingResultArtifacts(cfg, 'Run_x');
    assert.equal(first.vs, path.join(dir, 'LastRun.vs'));
    assert.equal(first.csv, null);
    assert.equal(first.log, null);
    assert.equal(first.endPar, null);
    // 预测路径本身保持原口径（内部拼路径/错误提示用）
    assert.equal(resultArtifacts(cfg, 'Run_x').csv, path.join(dir, 'LastRun.csv'));

    fs.writeFileSync(path.join(dir, 'LastRun.csv'), 'Time,Vx\n0,50\n');
    const second = existingResultArtifacts(cfg, 'Run_x');
    assert.equal(second.csv, path.join(dir, 'LastRun.csv'));
    assert.equal(second.vs, path.join(dir, 'LastRun.vs'));
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('lastRun.vs 存在但无 CSV → CARSIM_NOT_FOUND 的 hint 指向 OPT_VS_FILETYPE 4', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-hint-'));
  try {
    const cfg = { dataDir };
    const dir = path.join(dataDir, 'Results', 'Run_y');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'LastRun.vs'), '{"VsChannelGroup":{}}');
    await assert.rejects(
      () => listChannels(cfg, { runId: 'Run_y' }),
      (err) => {
        assert.equal(err.code, 'CARSIM_NOT_FOUND');
        assert.match(err.hint, /OPT_VS_FILETYPE/);
        assert.match(err.hint, /carsim_set_params/);
        return true;
      },
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('目录里连 .vs 都没有 → hint 退回通用指引（不给 OPT_VS_FILETYPE）', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-hint2-'));
  try {
    const cfg = { dataDir };
    const dir = path.join(dataDir, 'Results', 'Run_z');
    fs.mkdirSync(dir, { recursive: true });
    await assert.rejects(
      () => listChannels(cfg, { runId: 'Run_z' }),
      (err) => {
        assert.equal(err.code, 'CARSIM_NOT_FOUND');
        assert.doesNotMatch(err.hint, /OPT_VS_FILETYPE/);
        return true;
      },
    );
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
