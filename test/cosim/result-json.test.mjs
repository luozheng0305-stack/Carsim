import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { finalizeResultJson } from '../../src/cosim/run.mjs';

test('finalizeResultJson 写完成态 result.json（UTF-8 无 BOM、原子替换）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cosim-finalize-'));
  const payload = {
    ok: true,
    status: 'completed',
    rows: 41,
    channels: 674,
    channelNames: ['Time', 'Vx'],
    t0: 0,
    t1: 1,
    rtime: 0.268813,
    csvPath: 'C:\\carsim-mcp-artifacts\\cosim_x\\Results\\LastRun.csv',
    modelPath: 'C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\models\\carsim_cosim.slx',
    warnings: [],
  };
  await fs.writeFile(path.join(dir, 'result.json'), '{"ok":false,"status":"running"}', 'utf8');

  const written = await finalizeResultJson([dir, ''], payload);
  assert.equal(written.length, 1);
  assert.equal(written[0], path.join(dir, 'result.json'));

  const raw = await fs.readFile(written[0]);
  assert.notEqual(raw[0], 0xef, '不能有 UTF-8 BOM');
  const text = raw.toString('utf8');
  const json = JSON.parse(text);
  assert.equal(json.status, 'completed');
  assert.equal(json.rows, 41);
  assert.equal(json.channels, 674);
  assert.equal(json.t1, 1);
  assert.equal(json.rtime, 0.268813);
  assert.equal(json.resultJsonSource, 'node/cosim-run');
  assert.ok(json.finishedAt);
  // 中文必须原样保留（不是 GBK 乱码）
  assert.ok(text.includes('01-车辆仿真与工程'), text.slice(0, 300));
  // 不能残留临时文件
  const entries = await fs.readdir(dir);
  assert.deepEqual(entries.sort(), ['result.json']);
  assert.equal((await fs.stat(written[0])).isFile(), true);
});

test('finalizeResultJson 目标目录不存在时自动创建，写失败不抛错', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cosim-finalize2-'));
  const dir = path.join(base, 'deep', 'nested');
  const written = await finalizeResultJson([dir], { ok: false, status: 'failed', rows: 0 });
  assert.equal(written.length, 1);
  const json = JSON.parse(await fs.readFile(path.join(dir, 'result.json'), 'utf8'));
  assert.equal(json.status, 'failed');
});
