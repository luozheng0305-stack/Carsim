/** test/gui/state.test.mjs — gui.state / index.cache 读写（全部在临时目录，绝不动真实 DATADIR）。 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_SCREEN,
  GUI_STATE_REL,
  INDEX_CACHE_REL,
  INDEX_REBUILD_WARNING,
  backupStamp,
  guiStatePath,
  indexCachePath,
  invalidateIndexCache,
  parseGuiState,
  prepareGuiForDataset,
  readGuiState,
  resolveDataDir,
  resolveWorkDir,
  setGuiLastDataset,
} from '../../src/gui/state.mjs';
import { DEFAULT_DATADIR, GUI_CODES } from '../../src/gui/procs.mjs';

const RUN_A = 'Run_c869ac35-2851-4158-ad43-d3a229dbde03';
const RUN_B = 'Run_a631f256-16f6-4786-822c-364716aa9dcc';

/** 与真实 DATADIR 同形状的 gui.state（库名含空格、反引号分隔、CRLF、末尾空行）。 */
const REAL_STATE = [
  `LastDS CarSim Run Control\`${RUN_A}`,
  'LastDS ADAS Sensors for Range and Tracking`Radar_57a31db5-b7af-4675-88ac-0bafd95a07c8',
  'LastDS Procedures`Proc_d21ae647-0031-44d9-878c-036042aee02c',
  'LastScreen CarSim Run Control',
  '',
].join('\r\n');

function makeCfg(stateText = REAL_STATE) {
  const root = mkdtempSync(path.join(tmpdir(), 'carsim state 测试-'));
  const datadir = path.join(root, 'carsim_data');
  const workDir = path.join(root, 'work');
  mkdirSync(path.join(datadir, 'Configuration'), { recursive: true });
  mkdirSync(workDir, { recursive: true });
  const cfg = { dataDir: datadir, workDir };
  if (stateText !== null) writeFileSync(guiStatePath(cfg), stateText, 'utf8');
  return { root, datadir, workDir, cfg };
}

function readStateRaw(cfg) {
  return readFileSync(guiStatePath(cfg), 'utf8');
}

test('parseGuiState 解析含空格的库名、反引号 id 与 LastScreen，坏行不抛', () => {
  const parsed = parseGuiState(REAL_STATE + 'Unknown Line\r\nLastDS NoBacktickHere\r\n\r\n');
  assert.equal(parsed.lastScreen, 'CarSim Run Control');
  assert.equal(parsed.lastDs.length, 4);
  assert.deepEqual(parsed.lastDs[0], { library: 'CarSim Run Control', id: RUN_A });
  assert.deepEqual(parsed.lastDs[1], { library: 'ADAS Sensors for Range and Tracking', id: 'Radar_57a31db5-b7af-4675-88ac-0bafd95a07c8' });
  assert.deepEqual(parsed.lastDs[3], { library: 'NoBacktickHere', id: '' });
});

test('readGuiState：文件不存在时 exists=false 且不抛', async () => {
  const { cfg } = makeCfg(null);
  const st = await readGuiState(cfg);
  assert.equal(st.exists, false);
  assert.equal(st.file, guiStatePath(cfg));
  assert.deepEqual(st.lastDs, []);
  assert.equal(st.lastScreen, null);
  assert.equal(st.datasetId, null);
});

test('readGuiState：真实形状文件给出 lastScreen / lastDs / datasetId', async () => {
  const { cfg } = makeCfg();
  const st = await readGuiState(cfg);
  assert.equal(st.exists, true);
  assert.equal(st.lastScreen, 'CarSim Run Control');
  assert.equal(st.lastDs.length, 3);
  assert.equal(st.datasetId, RUN_A);
  assert.ok(st.bytes > 100);
});

test('setGuiLastDataset：替换已有 LastDS 行、备份到 workDir\\backup、保留 CRLF 与单条 LastScreen', async () => {
  const { cfg, workDir } = makeCfg();
  const res = await setGuiLastDataset(cfg, { runDatasetId: RUN_B });

  assert.equal(res.changed, true);
  assert.equal(res.previousId, RUN_A);
  assert.equal(res.screen, DEFAULT_SCREEN);
  assert.equal(res.eol, 'CRLF');
  assert.ok(res.backupPath && existsSync(res.backupPath));
  assert.equal(path.dirname(res.backupPath), path.join(workDir, 'backup'));
  assert.match(path.basename(res.backupPath), /^gui\.state\.bak-\d{8}-\d{6}$/);
  // 备份内容 == 改写前内容
  assert.equal(readFileSync(res.backupPath, 'utf8'), REAL_STATE);

  const raw = readStateRaw(cfg);
  assert.ok(raw.includes(`LastDS CarSim Run Control\`${RUN_B}`));
  assert.equal(raw.includes(RUN_A), false, '旧 id 应被替换掉');
  assert.equal(raw.split('\r\n').filter((l) => l.startsWith('LastScreen ')).length, 1);
  assert.ok(raw.endsWith('\r\n'), '保留文件末尾换行');
  assert.equal(raw.includes('\n\n'), false, '不应产生空行');
  // 其余行原样
  assert.ok(raw.includes('LastDS Procedures`Proc_d21ae647-0031-44d9-878c-036042aee02c'));
});

test('setGuiLastDataset：目标行不存在时追加，且沿用 LF 行尾', async () => {
  const lfState = `LastDS Other Library\`Thing_1\nLastScreen Other Library\n`;
  const { cfg } = makeCfg(lfState);
  const res = await setGuiLastDataset(cfg, { runDatasetId: RUN_B });

  assert.equal(res.eol, 'LF');
  assert.equal(res.previousId, null);
  const raw = readStateRaw(cfg);
  assert.equal(raw, `LastDS Other Library\`Thing_1\nLastDS CarSim Run Control\`${RUN_B}\nLastScreen CarSim Run Control\n`);
});

test('setGuiLastDataset：LastScreen 缺失时补齐且不改变其它行顺序', async () => {
  const { cfg } = makeCfg('LastDS A`X_1\r\nLastDS B`Y_1\r\n');
  const res = await setGuiLastDataset(cfg, { runDatasetId: RUN_B, screen: 'Procedures' });
  assert.equal(res.changed, true);
  const lines = readStateRaw(cfg).split('\r\n');
  assert.deepEqual(lines, [
    'LastDS A`X_1',
    'LastDS B`Y_1',
    `LastDS Procedures\`${RUN_B}`,
    'LastScreen Procedures',
    '',
  ]);
});

test('setGuiLastDataset：已指向同一 id 时 changed=false（仍留备份，文件字节不变）', async () => {
  const { cfg } = makeCfg();
  const before = readStateRaw(cfg);
  const res = await setGuiLastDataset(cfg, { runDatasetId: RUN_A });
  assert.equal(res.changed, false);
  assert.equal(res.previousId, RUN_A);
  assert.ok(res.backupPath && existsSync(res.backupPath));
  assert.equal(readStateRaw(cfg), before);
});

test('setGuiLastDataset：非法 id / 缺 id 抛 CARSIM_ARG_INVALID 且不落盘', async () => {
  const { cfg } = makeCfg();
  const before = readStateRaw(cfg);
  await assert.rejects(
    () => setGuiLastDataset(cfg, { runDatasetId: 'Run_bad`inject' }),
    (err) => err.code === GUI_CODES.ARG_INVALID,
  );
  await assert.rejects(
    () => setGuiLastDataset(cfg, {}),
    (err) => err.code === GUI_CODES.ARG_INVALID,
  );
  assert.equal(readStateRaw(cfg), before);
});

test('原子写：目录里不留 .tmp- 临时文件', async () => {
  const { cfg, datadir } = makeCfg();
  await setGuiLastDataset(cfg, { runDatasetId: RUN_B });
  const leftovers = readdirSync(path.join(datadir, 'Configuration')).filter((f) => f.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});

test('invalidateIndexCache：存在时移到 backup 且大小一致；不存在时 moved=false', async () => {
  const { cfg, workDir } = makeCfg();
  const cachePath = indexCachePath(cfg);

  const miss = await invalidateIndexCache(cfg);
  assert.equal(miss.moved, false);
  assert.equal(miss.backupPath, null);

  writeFileSync(cachePath, Buffer.alloc(2048, 7));
  const res = await invalidateIndexCache(cfg);
  assert.equal(res.moved, true);
  assert.equal(res.from, cachePath);
  assert.equal(res.sizeBytes, 2048);
  assert.equal(existsSync(cachePath), false);
  assert.ok(existsSync(res.backupPath));
  assert.equal(statSync(res.backupPath).size, 2048);
  assert.equal(path.dirname(res.backupPath), path.join(workDir, 'backup'));
  assert.match(path.basename(res.backupPath), /^index\.cache\.stale-\d{8}-\d{6}$/);
  // 第二次调用：已无 index.cache
  assert.equal((await invalidateIndexCache(cfg)).moved, false);
});

test('prepareGuiForDataset：GUI 在跑时抛 CARSIM_BUSY，且不改 gui.state / 不建备份', async () => {
  const { cfg, workDir } = makeCfg();
  const before = readStateRaw(cfg);
  await assert.rejects(
    () => prepareGuiForDataset(cfg, { runDatasetId: RUN_B, isRunning: async () => ({ pid: 4242 }) }),
    (err) => {
      assert.equal(err.code, GUI_CODES.BUSY);
      assert.equal(err.code, 'CARSIM_BUSY');
      assert.equal(err.detail.pid, 4242);
      assert.match(err.hint, /carsim_gui_status/);
      return true;
    },
  );
  assert.equal(readStateRaw(cfg), before);
  assert.equal(existsSync(path.join(workDir, 'backup')), false);
});

test('prepareGuiForDataset：正常路径 = 写 gui.state + 移走 index.cache + 重建警告', async () => {
  const { cfg } = makeCfg();
  writeFileSync(indexCachePath(cfg), Buffer.from('INDEX-CACHE'), 'utf8');

  const res = await prepareGuiForDataset(cfg, { runDatasetId: RUN_B, isRunning: async () => null });
  assert.equal(res.ok, true);
  assert.equal(res.runDatasetId, RUN_B);
  assert.equal(res.screen, DEFAULT_SCREEN);
  assert.equal(res.indexRebuildExpected, true);
  assert.deepEqual(res.warnings, [INDEX_REBUILD_WARNING]);
  assert.equal(res.guiState.changed, true);
  assert.equal(res.guiState.previousId, RUN_A);
  assert.ok(existsSync(res.guiState.backupPath));
  assert.equal(res.indexCache.moved, true);
  assert.equal(res.indexCache.sizeBytes, 'INDEX-CACHE'.length);
  assert.ok(existsSync(res.indexCache.backupPath));
  assert.equal(existsSync(indexCachePath(cfg)), false);
});

test('路径解析：dataDir / workDir 别名与默认值', () => {
  assert.equal(resolveDataDir({ dataDir: 'C:\\x\\data\\' }), path.resolve('C:\\x\\data'));
  assert.equal(resolveDataDir({ datadir: 'C:\\y' }), path.resolve('C:\\y'));
  assert.equal(resolveWorkDir({ workDir: 'C:\\w' }), path.resolve('C:\\w'));
  assert.ok(path.isAbsolute(resolveWorkDir({})));
  assert.match(backupStamp(new Date(2026, 0, 2, 3, 4, 5)), /^20260102-030405$/);
  assert.equal(GUI_STATE_REL, path.join('Configuration', 'gui.state'));
  assert.equal(INDEX_CACHE_REL, path.join('Configuration', 'index.cache'));
});

test('resolveDataDir: 默认值复用 procs.DEFAULT_DATADIR（无第二份硬编码，t25 F6）', () => {
  const saved = { a: process.env.CARSIM_DATA_DIR, b: process.env.CARSIM_DATADIR };
  try {
    delete process.env.CARSIM_DATA_DIR;
    delete process.env.CARSIM_DATADIR;
    assert.equal(resolveDataDir({}), DEFAULT_DATADIR);
    assert.equal(resolveDataDir({ dataDir: 'C:\\t26-cfg' }), path.resolve('C:\\t26-cfg'));
    assert.equal(resolveDataDir({ datadir: 'C:\\t26-opt', dataDir: 'C:\\t26-cfg' }), path.resolve('C:\\t26-opt'));
  } finally {
    for (const [k, v] of [['CARSIM_DATA_DIR', saved.a], ['CARSIM_DATADIR', saved.b]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
