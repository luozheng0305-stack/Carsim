/**
 * DATADIR 级互斥：同一 DATADIR 并发 solver 必须 CARSIM_BUSY；不同 DATADIR 可并行；
 * 只读工具不占槽。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-locks-'));
process.env.CARSIM_MCP_LOCK_DIR = path.join(tmp, 'locks');
process.env.CARSIM_MCP_ARTIFACTS = path.join(tmp, 'artifacts');

const { acquireDatadirLock, listOccupants, isRunIdLocked, slotFile } = await import('../../src/mcp/locks.mjs');
const { loadConfig } = await import('../../src/mcp/config.mjs');

const dataA = path.join(tmp, 'dataA');
const dataB = path.join(tmp, 'dataB');
fs.mkdirSync(dataA, { recursive: true });
fs.mkdirSync(dataB, { recursive: true });

const cfgA = await loadConfig({ dataDir: dataA });
const cfgB = await loadConfig({ dataDir: dataB });

test('同一 DATADIR 第二次获取 → CARSIM_BUSY，释放后可再取', async () => {
  const first = await acquireDatadirLock(cfgA, { tool: 'carsim_run' });
  try {
    assert.equal(isRunIdLocked(cfgA, cfgA.dataDir, null), true);
    const occupants = listOccupants(cfgA, cfgA.dataDir);
    assert.ok(occupants.length >= 1, '占用者列表为空');

    await assert.rejects(
      () => acquireDatadirLock(cfgA, { tool: 'carsim_run' }),
      (error) => {
        assert.equal(error.code, 'CARSIM_BUSY');
        assert.ok(error.hint, 'CARSIM_BUSY 缺少 hint');
        assert.ok(Array.isArray(error.detail?.occupants));
        return true;
      },
    );
  } finally {
    await first.release();
  }

  const again = await acquireDatadirLock(cfgA, { tool: 'carsim_run' });
  await again.release();
  assert.equal(listOccupants(cfgA, cfgA.dataDir).length, 0);
});

test('R6：刚创建但还没写完的空槽文件不会被当成残留抢走', async () => {
  const file = slotFile(cfgA, cfgA.dataDir, 0);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ''); // 模拟「创建完成、JSON 还没落盘」的空窗
  try {
    await assert.rejects(
      () => acquireDatadirLock(cfgA, { tool: 'carsim_run' }),
      (error) => error.code === 'CARSIM_BUSY',
      '空槽文件（10 s 内）必须视为占用，不能删掉重占',
    );
    assert.ok(fs.existsSync(file), '空槽文件被误删了');
  } finally {
    fs.rmSync(file, { force: true });
  }

  // 同一个空文件放置超过 grace 后，才允许作为残留回收。
  fs.writeFileSync(file, '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(file, old, old);
  const lock = await acquireDatadirLock(cfgA, { tool: 'carsim_run' });
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(info.tool, 'carsim_run');
    assert.ok(info.pid > 0);
  } finally {
    await lock.release();
  }
});

test('不同 DATADIR 可并行获取', async () => {
  const lockA = await acquireDatadirLock(cfgA, { tool: 'carsim_run' });
  const lockB = await acquireDatadirLock(cfgB, { tool: 'carsim_run' });
  try {
    assert.equal(listOccupants(cfgA, cfgA.dataDir).length, 1);
    assert.equal(listOccupants(cfgB, cfgB.dataDir).length, 1);
  } finally {
    await lockA.release();
    await lockB.release();
  }
});
