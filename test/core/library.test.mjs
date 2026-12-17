/**
 * library.mjs 单测：发布派生 run 到 CarSim 库（GUI 可见的 Agent 数据集）。
 *
 * 全部用例使用 fs.mkdtemp 自建的**最小假库**（ASCII 临时路径），绝不读写真实 DATADIR。
 * 夹具覆盖：cp936(GBK) 字节行、CRLF、DATADIR 相对 include、workDir 绝对 include、
 * Results/Runs/Configuration 同名诱饵（定位原数据集时必须跳过）。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolveConfig } from '../../src/config.mjs';
import { CODES, fail, toErrorPayload } from '../../src/core/errors.mjs';
import { PUBLISH_LOCK_FILE, publishRunToLibrary } from '../../src/core/library.mjs';
import { atomicWriteFile, exists } from '../../src/core/paths.mjs';

const CRLF = '\r\n';
/** “中文说明”的 cp936 字节（d6 d0 ce c4 cb b5 c3 f7），以 latin1 字符写进夹具 */
const GBK_ZH = '\xd6\xd0\xce\xc4\xcb\xb5\xc3\xf7';
const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** @param {string} p @param {Buffer} buf */
async function put(p, buf) {
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, buf);
}
/** latin1 行数组 → par Buffer（CRLF 结尾） */
function parBuf(lines) {
  return Buffer.from(`${lines.join(CRLF)}${CRLF}`, 'latin1');
}
/** @param {string} p */
async function sha256(p) {
  return crypto.createHash('sha256').update(await fsp.readFile(p)).digest('hex');
}
/** 目录树文件 → sha256 映射（只读） */
async function snapshotTree(root) {
  const map = new Map();
  async function walk(d) {
    const entries = await fsp.readdir(d, { withFileTypes: true });
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) map.set(p, await sha256(p));
    }
  }
  await walk(root);
  return map;
}
async function assertUnchanged(snapshot, label) {
  for (const [p, h] of snapshot) {
    if (!(await exists(p))) assert.fail(`${label}：既有文件消失 ${p}`);
    assert.equal(await sha256(p), h, `${label}：既有文件被改动 ${p}`);
  }
}
async function listFiles(root) {
  const out = [];
  async function walk(d) {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out.push(p);
    }
  }
  await walk(root);
  return out.sort();
}
const readLatin1 = async (p) => (await fsp.readFile(p)).toString('latin1');
const linesOf = (text) => text.split(/\r?\n/u);

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/** 基础夹具：1 个 Procedure override + Run Control（绝对 include override） */
async function makeBasicFixture(runId = 'Run_basic') {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'carsim-mcp-library-'));
  const dataDir = path.join(root, 'lib');
  const workDir = path.join(root, 'work');
  const procOrig = path.join(dataDir, 'Procedures', 'Proc_demo_abc.par');
  const overrideProc = path.join(workDir, 'runs', runId, 'overrides', 'Proc_demo_abc.par');
  const runParPath = path.join(dataDir, 'Runs', `${runId}.par`);
  const simfile = path.join(dataDir, 'simfile.sim');
  const animator = path.join(dataDir, 'Runs', 'animator.par');

  const origLines = [
    'PARSFILE',
    '#FullDataName Procedures`Demo Procedure`Handling Testing',
    'OPT_STOP 1',
    'TSTOP 10',
    'k_tire 0.85',
    '#EMBEDDED_NOTES',
    `#${GBK_ZH}`,
    '#END_EMBEDDED_NOTES',
    '',
    'LOG_ENTRY Used Dataset: Procedures; { Handling Testing } Demo Procedure',
    '#Library : Procedures',
    '#DataSet : Demo Procedure',
    '#Category: Handling Testing',
    '#FileID  : Proc_demo_abc',
    '#Modified: 01-02-2020 03:04:05',
    '#Product : CarSim 2022.1',
    '#DataVer : 2022.1',
    '',
    'END',
  ];
  const overrideLines = origLines.map((l) => (l === 'TSTOP 10' ? 'TSTOP 20' : l === 'k_tire 0.85' ? 'k_tire 0.92' : l));
  await put(procOrig, parBuf(origLines));
  await put(overrideProc, parBuf(overrideLines));

  // 同名诱饵：定位原数据集时必须跳过（否则会报“不唯一”）
  await put(path.join(dataDir, 'Results', 'SomeRun', 'Proc_demo_abc.par'), Buffer.from('decoy-results', 'latin1'));
  await put(path.join(dataDir, 'Configuration', 'Proc_demo_abc.par'), Buffer.from('decoy-config', 'latin1'));
  await put(path.join(dataDir, 'Runs', 'Proc_demo_abc.par'), Buffer.from('decoy-runs', 'latin1'));

  await put(simfile, Buffer.from('SIMFILE\r\nSET_MACRO $(ROOT_FILE_NAME)$ Run_basic\r\nEND\r\n', 'latin1'));
  await put(animator, Buffer.from('PARSFILE\r\nDISPLAY OFF\r\nEND\r\n', 'latin1'));

  const runLines = [
    'PARSFILE',
    'PRODUCT_NAME CarSim',
    'MODEL_LAYOUT i_i',
    '',
    'tstep 0.0005',
    'iprint 50',
    '',
    '#FullDataName CarSim Run Control`Base Run`AI Auto Simulation',
    '#VEHICLECODE Ind_Ind',
    'symbol_push  <<id_run>> Run_basic',
    '',
    'OPT_ALL_WRITE 0',
    'PARSFILE Animator\\Cameras\\Camera_32ea.par',
    '#BlueLink0 Animator: Camera Setup`13 Azm` Vehicle Reference` , Animator camera`Camera_32ea',
    '',
    `PARSFILE ${overrideProc}`,
    '# derived-from Procedures\\Proc_demo_abc.par (base Run_basic)',
    '#BlueLink28 Procedures`Demo Procedure` Handling Testing` , Procedure`Proc_demo_abc',
    '',
    'Title Base Run <AI Auto Simulation>',
    'CATEGORY AI Auto Simulation',
    'DATASET_TITLE Base Run',
    'LOG_ENTRY Used Dataset: CarSim Run Control; { AI Auto Simulation } Base Run',
    '#Library : CarSim Run Control',
    '#DataSet : Base Run',
    '#Category: AI Auto Simulation',
    '#FileID  : Run_basic',
    '#Modified: 01-02-2020 03:04:05',
    '#Product : CarSim 2022.1',
    '#DataVer : 2022.1',
    '',
    'END',
  ];
  await put(runParPath, parBuf(runLines));

  const cfg = resolveConfig({ dataDir, workDir, lockDir: path.join(root, 'locks') });
  return { root, dataDir, workDir, cfg, procOrig, overrideProc, runParPath, simfile, animator, origLines, overrideLines };
}

/** 两级递归夹具：Run Control → Vehicle override → SprMass override（被引用两次） */
async function makeNestedFixture() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'carsim-mcp-library-'));
  const dataDir = path.join(root, 'lib');
  const workDir = path.join(root, 'work');
  const runId = 'Run_nested';

  const sprOrig = path.join(dataDir, 'Vehicles', 'Sprung_Mass', 'SprMass_bbb.par');
  const vehOrig = path.join(dataDir, 'Vehicles', 'Assembly', 'Vehicle_aaa.par');
  const overrideSpr = path.join(workDir, 'runs', runId, 'overrides', 'SprMass_bbb.par');
  const overrideVeh = path.join(workDir, 'runs', runId, 'overrides', 'Vehicle_aaa.par');
  const runParPath = path.join(dataDir, 'Runs', `${runId}.par`);

  const sprLines = [
    'PARSFILE',
    '#FullDataName Vehicle: Sprung Mass`Ego Body`B-Class',
    'SPRUNG_MASS 1450',
    '#EMBEDDED_NOTES',
    `#${GBK_ZH} sprung mass`,
    '#END_EMBEDDED_NOTES',
    '',
    'LOG_ENTRY Used Dataset: Vehicle: Sprung Mass; { B-Class } Ego Body',
    '#Library : Vehicle: Sprung Mass',
    '#DataSet : Ego Body',
    '#Category: B-Class',
    '#FileID  : SprMass_bbb',
    '#Modified: 03-18-2022 16:08:43',
    '#Product : CarSim 2022.1',
    '#DataVer : 2022.1',
    '',
    'END',
  ];
  const sprOverrideLines = sprLines.map((l) => (l === 'SPRUNG_MASS 1450' ? 'SPRUNG_MASS 1510' : l));
  await put(sprOrig, parBuf(sprLines));
  await put(overrideSpr, parBuf(sprOverrideLines));

  const vehLines = [
    'PARSFILE',
    '#FullDataName Vehicle: Assembly`Ego A`B-Class',
    'VEH_MASS 1400',
    'PARSFILE Vehicles\\Sprung_Mass\\SprMass_bbb.par',
    '#BlueLink0 Vehicle: Sprung Mass`Ego Body` B-Class` , Sprung Mass`SprMass_bbb',
    '',
    'LOG_ENTRY Used Dataset: Vehicle: Assembly; { B-Class } Ego A',
    '#Library : Vehicle: Assembly',
    '#DataSet : Ego A',
    '#Category: B-Class',
    '#FileID  : Vehicle_aaa',
    '#Modified: 11-21-2026 10:00:00',
    '#Product : CarSim 2022.1',
    '#DataVer : 2022.1',
    '',
    'END',
  ];
  await put(vehOrig, parBuf(vehLines));

  const vehOverrideLines = [
    'PARSFILE',
    '#FullDataName Vehicle: Assembly`Ego A`B-Class',
    'VEH_MASS 1500',
    `PARSFILE ${overrideSpr}`,
    '#BlueLink0 Vehicle: Sprung Mass`Ego Body` B-Class` , Sprung Mass`SprMass_bbb',
    `PARSFILE ${overrideSpr}`,
    '#BlueLink9 Vehicle: Sprung Mass`Ego Body` B-Class` , Sprung Mass`SprMass_bbb',
    'PARSFILE Powertrain\\4wd\\4WD_x.par',
    '#BlueLink5 Powertrain: 4WD`AWD` Electric` , Powertrain`4WD_x',
    '',
    'LOG_ENTRY Used Dataset: Vehicle: Assembly; { B-Class } Ego A',
    '#Library : Vehicle: Assembly',
    '#DataSet : Ego A',
    '#Category: B-Class',
    '#FileID  : Vehicle_aaa',
    '#Modified: 11-21-2026 10:00:00',
    '#Product : CarSim 2022.1',
    '#DataVer : 2022.1',
    '',
    'END',
  ];
  await put(overrideVeh, parBuf(vehOverrideLines));

  // 诱饵：同名 SprMass_bbb.par 放在被跳过的顶层目录
  await put(path.join(dataDir, 'Results', 'OldRun', 'SprMass_bbb.par'), Buffer.from('decoy-results', 'latin1'));
  await put(path.join(dataDir, 'Configuration', 'SprMass_bbb.par'), Buffer.from('decoy-config', 'latin1'));

  const runLines = [
    'PARSFILE',
    'PRODUCT_NAME CarSim',
    'MODEL_LAYOUT i_i',
    '',
    '#FullDataName CarSim Run Control`Nested Run`AI Auto Simulation',
    'symbol_push  <<id_run>> Run_nested',
    '',
    `PARSFILE ${overrideVeh}`,
    '# derived-from Vehicles\\Assembly\\Vehicle_aaa.par (base Run_nested)',
    '#BlueLink2 Vehicle: Assembly`Ego A` B-Class` , Math Model`Vehicle_aaa',
    '',
    'PARSFILE Procedures\\Proc_extra.par',
    '#BlueLink28 Procedures`Extra` Handling Testing` , Procedure`Proc_extra',
    '',
    'Title Nested Run <AI Auto Simulation>',
    'CATEGORY AI Auto Simulation',
    'DATASET_TITLE Nested Run',
    'LOG_ENTRY Used Dataset: CarSim Run Control; { AI Auto Simulation } Nested Run',
    '#Library : CarSim Run Control',
    '#DataSet : Nested Run',
    '#Category: AI Auto Simulation',
    '#FileID  : Run_nested',
    '#Modified: 01-02-2020 03:04:05',
    '#Product : CarSim 2022.1',
    '#DataVer : 2022.1',
    '',
    'END',
  ];
  await put(runParPath, parBuf(runLines));

  const cfg = resolveConfig({ dataDir, workDir, lockDir: path.join(root, 'locks') });
  return { root, dataDir, workDir, cfg, runId, sprOrig, vehOrig, overrideSpr, overrideVeh, runParPath, sprLines, sprOverrideLines, vehLines, vehOverrideLines, runLines };
}

// ---------------------------------------------------------------------------
// ① 基本发布
// ---------------------------------------------------------------------------

test('① 基本发布：override 值保留、元数据/BlueLink/PARSFILE 正确、无 workDir 残留、字节级无损', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const before = await snapshotTree(fx.root);
  const now = new Date(2018, 2, 4, 9, 7, 5); // 本地时区：03-04-2018 09:07:05

  const r = await publishRunToLibrary(fx.cfg, 'Run_basic', { now }); // name 默认 Agent Run_basic
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Agent Run_basic');
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(Object.keys(r).sort(), ['datasets', 'name', 'ok', 'runDataset', 'warnings']);

  // --- runDataset ---
  assert.match(r.runDataset.id, new RegExp(`^Run_${UUID_RE}$`));
  assert.equal(r.runDataset.path, path.join(fx.dataDir, 'Runs', `${r.runDataset.id}.par`));
  assert.equal(r.runDataset.relPath, path.join('Runs', `${r.runDataset.id}.par`));
  assert.equal(r.runDataset.library, 'CarSim Run Control');
  assert.equal(r.runDataset.category, 'Agent');
  assert.equal(r.runDataset.dataSet, 'Agent Run_basic');
  assert.equal(r.runDataset.fileId, r.runDataset.id);
  assert.ok(await exists(r.runDataset.path), '新 Run Control 文件应存在');

  // --- datasets ---
  assert.equal(r.datasets.length, 1);
  const d = r.datasets[0];
  assert.match(d.id, new RegExp(`^Proc_${UUID_RE}$`));
  assert.equal(d.fileId, d.id);
  assert.equal(d.path, path.join(fx.dataDir, 'Procedures', `${d.id}.par`), '新数据集写回原目录');
  assert.equal(d.relPath, path.join('Procedures', `${d.id}.par`));
  assert.equal(d.library, 'Procedures');
  assert.equal(d.category, 'Handling Testing');
  assert.equal(d.dataSet, 'Demo Procedure [Agent Run_basic]');
  assert.equal(d.sourceOverride, fx.overrideProc);
  assert.equal(d.original, fx.procOrig);
  assert.deepEqual(Object.keys(d).sort(), ['category', 'dataSet', 'fileId', 'id', 'library', 'original', 'path', 'relPath', 'sourceOverride']);
  assert.ok(await exists(d.path), '新数据集文件应存在');

  // --- 发布后的数据集：字节级无损（只有 5 行元数据变化）+ override 的值保留 + GBK 字节保留 ---
  const pubBuf = await fsp.readFile(d.path);
  const pubText = pubBuf.toString('latin1');
  const pubLines = pubText.split(CRLF);
  const ovLines = fx.overrideLines;
  assert.equal(pubLines.length, ovLines.length + 1, '行数不变（末尾空行）');
  assert.ok(pubText.endsWith(CRLF), '保留 CRLF 行尾');
  assert.ok(!pubText.includes('\n\n'), '不引入非 CRLF 换行');

  const changed = [];
  for (let i = 0; i < ovLines.length; i++) {
    if (pubLines[i] !== ovLines[i]) changed.push(i);
  }
  const expectedChangedPrefixes = ['#FullDataName ', 'LOG_ENTRY Used Dataset:', '#DataSet ', '#FileID ', '#Modified:'];
  assert.equal(changed.length, expectedChangedPrefixes.length, `只有元数据 5 行应变化，实际变化：${JSON.stringify(changed.map((i) => ovLines[i]))}`);
  for (const i of changed) {
    assert.ok(
      expectedChangedPrefixes.some((p) => ovLines[i].startsWith(p)),
      `意外被改的行：${ovLines[i]}`,
    );
  }
  assert.ok(pubLines.includes('TSTOP 20'), 'override 改的 TSTOP 20 应保留');
  assert.ok(pubLines.includes('k_tire 0.92'), 'override 改的 k_tire 0.92 应保留');
  assert.ok(!pubLines.includes('TSTOP 10'));
  assert.ok(pubLines.includes(`#${GBK_ZH}`), 'GBK 中文注释行原样保留（latin1 字节不变）');
  assert.ok(pubBuf.includes(Buffer.from(`#${GBK_ZH}`, 'latin1')), 'GBK 中文注释行应逐字节保留（d6 d0 ce c4 cb b5 c3 f7）');

  assert.ok(pubLines.includes('#FullDataName Procedures`Demo Procedure [Agent Run_basic]`Handling Testing'));
  assert.ok(pubLines.includes('LOG_ENTRY Used Dataset: Procedures; { Handling Testing } Demo Procedure [Agent Run_basic]'));
  assert.ok(pubLines.includes('#DataSet : Demo Procedure [Agent Run_basic]'));
  assert.ok(pubLines.includes(`#FileID  : ${d.id}`));
  assert.ok(pubLines.includes('#Modified: 03-04-2018 09:07:05'));
  assert.ok(pubLines.includes('#Library : Procedures'));
  assert.ok(pubLines.includes('#Category: Handling Testing'));
  assert.ok(!pubText.toLowerCase().includes(fx.workDir.toLowerCase()), '发布的数据集不得残留 workDir 路径');

  // --- 发布后的 Run Control：PARSFILE 相对化、BlueLink 同步、元数据/命名 ---
  const runText = await readLatin1(r.runDataset.path);
  const runLines = linesOf(runText);
  assert.ok(runLines.includes(`PARSFILE Procedures\\${d.id}.par`), `PARSFILE 应指向新数据集（相对 DATADIR）：\n${runLines.find((l) => l.startsWith('PARSFILE Proced'))}`);
  assert.ok(
    runLines.includes(`#BlueLink28 Procedures\`Demo Procedure [Agent Run_basic]\` Handling Testing\` , Procedure\`${d.id}`),
    'BlueLink28 的 DataSet 文本与行尾 FileID 应同步',
  );
  assert.ok(runLines.includes('PARSFILE Animator\\Cameras\\Camera_32ea.par'), '相对 include 原样保留');
  assert.ok(
    runLines.includes('#BlueLink0 Animator: Camera Setup`13 Azm` Vehicle Reference` , Animator camera`Camera_32ea'),
    '未被发布的 BlueLink 行原样保留',
  );
  assert.ok(runLines.includes('# derived-from Procedures\\Proc_demo_abc.par (base Run_basic)'), '派生注释行保留');
  assert.ok(runLines.includes('#FullDataName CarSim Run Control`Agent Run_basic`Agent'));
  assert.ok(runLines.includes('LOG_ENTRY Used Dataset: CarSim Run Control; { Agent } Agent Run_basic'));
  assert.ok(runLines.includes('#Library : CarSim Run Control'));
  assert.ok(runLines.includes('#DataSet : Agent Run_basic'));
  assert.ok(runLines.includes('#Category: Agent'));
  assert.ok(runLines.includes(`#FileID  : ${r.runDataset.id}`));
  assert.ok(runLines.includes('#Modified: 03-04-2018 09:07:05'));
  assert.ok(runLines.includes(`symbol_push <<id_run>> ${r.runDataset.id}`));
  assert.ok(runLines.includes('DATASET_TITLE Agent Run_basic'));
  assert.ok(runLines.includes('CATEGORY Agent'));
  assert.ok(runLines.includes('Title Agent Run_basic <Agent>'));
  assert.ok(!runText.toLowerCase().includes(fx.workDir.toLowerCase()), '新 Run Control 不得残留 workDir 绝对路径');

  // --- 既有文件全部未改 ---
  await assertUnchanged(before, '基本发布');

  // --- 清单 ---
  const manifestPath = path.join(fx.workDir, 'runs', 'Run_basic', 'published.json');
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  assert.equal(manifest.runId, 'Run_basic');
  assert.equal(manifest.entries['Agent Run_basic'].runDataset.id, r.runDataset.id);
  assert.equal(manifest.entries['Agent Run_basic'].datasets[0].id, d.id);
});

// ---------------------------------------------------------------------------
// ② 两级递归 Vehicle → SprMass
// ---------------------------------------------------------------------------

test('② 两级递归 Vehicle→SprMass：两个数据集都发布、BlueLink 与 PARSFILE 逐层同步、相对 include 保留', async (t) => {
  const fx = await makeNestedFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const before = await snapshotTree(fx.root);
  const now = new Date(2024, 0, 2, 3, 4, 5); // 01-02-2024 03:04:05

  const r = await publishRunToLibrary(fx.cfg, fx.runId, { now });
  assert.equal(r.ok, true);
  assert.equal(r.name, 'Agent Run_nested');
  assert.equal(r.datasets.length, 2, 'Vehicle 与其 SprMass 各发布一次（SprMass 被引用两次也只发一次）');

  const [v, s] = r.datasets;
  assert.deepEqual(
    r.datasets.map((x) => x.id),
    [v.id, s.id],
  );
  assert.match(v.id, new RegExp(`^Vehicle_${UUID_RE}$`));
  assert.match(s.id, new RegExp(`^SprMass_${UUID_RE}$`));
  assert.equal(v.path, path.join(fx.dataDir, 'Vehicles', 'Assembly', `${v.id}.par`));
  assert.equal(s.path, path.join(fx.dataDir, 'Vehicles', 'Sprung_Mass', `${s.id}.par`));
  assert.equal(v.relPath, path.join('Vehicles', 'Assembly', `${v.id}.par`));
  assert.equal(s.relPath, path.join('Vehicles', 'Sprung_Mass', `${s.id}.par`));
  assert.equal(v.original, fx.vehOrig);
  assert.equal(s.original, fx.sprOrig);
  assert.equal(v.sourceOverride, fx.overrideVeh);
  assert.equal(s.sourceOverride, fx.overrideSpr);
  assert.equal(v.dataSet, 'Ego A [Agent Run_nested]');
  assert.equal(s.dataSet, 'Ego Body [Agent Run_nested]');
  assert.equal(v.category, 'B-Class');
  assert.equal(s.library, 'Vehicle: Sprung Mass');
  assert.deepEqual(r.warnings, []);

  // --- Vehicle 发布件 ---
  const vText = await readLatin1(v.path);
  const vLines = linesOf(vText);
  assert.ok(vLines.includes('VEH_MASS 1500'), 'Vehicle override 值保留');
  const sprRel = `PARSFILE Vehicles\\Sprung_Mass\\${s.id}.par`;
  assert.equal(vLines.filter((l) => l === sprRel).length, 2, `两处 SprMass include 都应改写为相对 DATADIR 的新路径：\n${vLines.filter((l) => l.startsWith('PARSFILE')).join('\n')}`);
  assert.ok(vLines.includes(`#BlueLink0 Vehicle: Sprung Mass\`Ego Body [Agent Run_nested]\` B-Class\` , Sprung Mass\`${s.id}`));
  assert.ok(vLines.includes(`#BlueLink9 Vehicle: Sprung Mass\`Ego Body [Agent Run_nested]\` B-Class\` , Sprung Mass\`${s.id}`));
  assert.ok(vLines.includes('PARSFILE Powertrain\\4wd\\4WD_x.par'), '相对 include 原样保留');
  assert.ok(vLines.includes('#BlueLink5 Powertrain: 4WD`AWD` Electric` , Powertrain`4WD_x'), '相对 include 的 BlueLink 不变');
  assert.ok(vLines.includes('#FullDataName Vehicle: Assembly`Ego A [Agent Run_nested]`B-Class'));
  assert.ok(vLines.includes('#DataSet : Ego A [Agent Run_nested]'));
  assert.ok(vLines.includes(`#FileID  : ${v.id}`));
  assert.ok(vLines.includes('#Modified: 01-02-2024 03:04:05'));
  assert.ok(!vText.toLowerCase().includes(fx.workDir.toLowerCase()), 'Vehicle 发布件不得残留 workDir 路径');

  // --- SprMass 发布件 ---
  const sText = await readLatin1(s.path);
  const sLines = linesOf(sText);
  assert.ok(sLines.includes('SPRUNG_MASS 1510'), 'SprMass override 值保留');
  assert.ok(sLines.includes('#FullDataName Vehicle: Sprung Mass`Ego Body [Agent Run_nested]`B-Class'));
  assert.ok(sLines.includes('#DataSet : Ego Body [Agent Run_nested]'));
  assert.ok(sLines.includes(`#FileID  : ${s.id}`));
  assert.ok(sLines.includes('#Modified: 01-02-2024 03:04:05'));
  assert.ok(sLines.includes(`#${GBK_ZH} sprung mass`), 'GBK 行保留');
  assert.ok(!sText.toLowerCase().includes(fx.workDir.toLowerCase()));

  // --- Run Control 发布件 ---
  const runText = await readLatin1(r.runDataset.path);
  const runLines = linesOf(runText);
  assert.ok(runLines.includes(`PARSFILE Vehicles\\Assembly\\${v.id}.par`));
  assert.ok(runLines.includes(`#BlueLink2 Vehicle: Assembly\`Ego A [Agent Run_nested]\` B-Class\` , Math Model\`${v.id}`));
  assert.ok(runLines.includes('PARSFILE Procedures\\Proc_extra.par'), 'Run Control 的相对 include 保留');
  assert.ok(runLines.includes('#BlueLink28 Procedures`Extra` Handling Testing` , Procedure`Proc_extra'), '相对 include 的 BlueLink 不变');
  assert.ok(runLines.includes('# derived-from Vehicles\\Assembly\\Vehicle_aaa.par (base Run_nested)'), '派生注释行保留');
  assert.ok(runLines.includes('#Modified: 01-02-2024 03:04:05'));
  assert.ok(!runText.toLowerCase().includes(fx.workDir.toLowerCase()), 'Run Control 发布件不得残留 workDir 路径');

  await assertUnchanged(before, '两级递归');
});

// ---------------------------------------------------------------------------
// ③ 幂等
// ---------------------------------------------------------------------------

test('③ 幂等：同名第二次调用不写任何文件、返回同一结果（即便 now 不同）', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const cfg2 = fx.cfg;
  const name = 'My Published Run';

  const first = await publishRunToLibrary(cfg2, 'Run_basic', { name, now: new Date(2021, 5, 6, 7, 8, 9) });
  assert.equal(first.name, name);
  assert.equal(first.runDataset.dataSet, name);
  assert.ok(first.datasets[0].dataSet.endsWith(`[${name}]`));

  const list1 = await listFiles(fx.root);
  const snap1 = await snapshotTree(fx.root);
  const mtimes1 = new Map();
  for (const p of list1) mtimes1.set(p, (await fsp.stat(p)).mtimeMs);
  const manifestPath = path.join(fx.workDir, 'runs', 'Run_basic', 'published.json');
  const manifestBytes1 = await fsp.readFile(manifestPath);

  const second = await publishRunToLibrary(cfg2, 'Run_basic', { name, now: new Date(2030, 11, 31, 23, 59, 59) });
  assert.deepEqual(second, first, '第二次应返回与第一次完全相同的结果');

  const list2 = await listFiles(fx.root);
  assert.deepEqual(list2, list1, '不得新增/删除任何文件');
  await assertUnchanged(snap1, '幂等二次调用');
  for (const p of list2) assert.equal((await fsp.stat(p)).mtimeMs, mtimes1.get(p), `文件不应被重写：${p}`);
  assert.deepEqual(await fsp.readFile(manifestPath), manifestBytes1, 'published.json 不应被重写');
  const manifest = JSON.parse(manifestBytes1.toString('utf8'));
  assert.deepEqual(Object.keys(manifest.entries), [name]);
  assert.equal(manifest.entries[name].datasets[0].dataSet, `${'Demo Procedure'} [${name}]`);

  // 不同 name → 发布第二份（新 uuid，不覆盖第一份）
  const third = await publishRunToLibrary(cfg2, 'Run_basic', { name: 'Second Agent Copy', now: new Date(2021, 5, 6, 7, 8, 9) });
  assert.notEqual(third.runDataset.id, first.runDataset.id);
  assert.equal(third.datasets.length, 1);
  assert.notEqual(third.datasets[0].id, first.datasets[0].id);
  assert.ok(await exists(first.datasets[0].path), '第一份发布件仍在');
  assert.ok(await exists(third.datasets[0].path), '第二份发布件已写');
  const manifest2 = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  assert.deepEqual(Object.keys(manifest2.entries).sort(), [name, 'Second Agent Copy'].sort());
});

// ---------------------------------------------------------------------------
// ④ 找不到原件 / 不唯一
// ---------------------------------------------------------------------------

test('④ 找不到原件 → CARSIM_NOT_FOUND（JSON 化后 ok:false），且不写任何文件；不唯一 → CARSIM_ARG_INVALID 列出候选', async (t) => {
  // 4a. override 存在但库内没有同名原数据集
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const missingOverride = path.join(fx.workDir, 'runs', 'Run_basic', 'overrides', 'Proc_missing_zzz.par');
  await put(missingOverride, parBuf(fx.origLines.map((l) => (l.includes('Proc_demo_abc') ? l.replaceAll('Proc_demo_abc', 'Proc_missing_zzz') : l))));
  const runMissing = fx.runParPath.replace(/Run_basic\.par$/u, 'Run_missing.par');
  await put(
    runMissing,
    parBuf([
      'PARSFILE',
      '#FullDataName CarSim Run Control`Missing Run`AI Auto Simulation',
      `PARSFILE ${missingOverride}`,
      '#BlueLink0 Procedures`Missing` Handling Testing` , Procedure`Proc_missing_zzz',
      'LOG_ENTRY Used Dataset: CarSim Run Control; { AI Auto Simulation } Missing Run',
      '#Library : CarSim Run Control',
      '#DataSet : Missing Run',
      '#Category: AI Auto Simulation',
      '#FileID  : Run_missing',
      '#Modified: 01-02-2020 03:04:05',
      'END',
    ]),
  );
  const before = await snapshotTree(fx.root);
  let caught = null;
  try {
    await publishRunToLibrary(fx.cfg, 'Run_missing', { name: 'Agent Missing' });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '应抛出错误');
  assert.equal(caught.code, 'CARSIM_NOT_FOUND');
  assert.equal(caught.name, 'CarSimError');
  const payload = toErrorPayload(caught);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'CARSIM_NOT_FOUND');
  assert.ok(payload.message.includes('Proc_missing_zzz'), `消息应点明缺失的 stem：${payload.message}`);
  // JSON 化可序列化
  assert.ok(JSON.stringify(payload).includes('CARSIM_NOT_FOUND'));
  await assertUnchanged(before, 'NOT_FOUND 失败不落盘');
  assert.ok(!(await exists(path.join(fx.workDir, 'runs', 'Run_missing', 'published.json'))), '失败时不应写清单');

  // 4b. override 文件本身不存在 → CARSIM_NOT_FOUND
  const ghostOverride = path.join(fx.workDir, 'runs', 'Run_basic', 'overrides', 'Proc_ghost_qqq.par');
  const runGhost = fx.runParPath.replace(/Run_basic\.par$/u, 'Run_ghost.par');
  await put(
    runGhost,
    parBuf([
      'PARSFILE',
      '#FullDataName CarSim Run Control`Ghost Run`AI Auto Simulation',
      `PARSFILE ${ghostOverride}`,
      '#BlueLink0 Procedures`Ghost` Handling Testing` , Procedure`Proc_ghost_qqq',
      'LOG_ENTRY Used Dataset: CarSim Run Control; { AI Auto Simulation } Ghost Run',
      '#Library : CarSim Run Control',
      '#DataSet : Ghost Run',
      '#Category: AI Auto Simulation',
      '#FileID  : Run_ghost',
      '#Modified: 01-02-2020 03:04:05',
      'END',
    ]),
  );
  await assert.rejects(
    publishRunToLibrary(fx.cfg, 'Run_ghost', { name: 'Agent Ghost' }),
    (e) => e.code === 'CARSIM_NOT_FOUND' && e.message.includes('Proc_ghost_qqq'),
  );

  // 4c. 同名原数据集不唯一（第二个副本放在会被搜索的目录 Procedures/_dup）→ ARG_INVALID 列出候选
  const dupPath = path.join(fx.dataDir, 'Procedures', '_dup', 'Proc_demo_abc.par');
  await put(dupPath, parBuf(fx.origLines));
  await assert.rejects(publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Dup' }), (e) => {
    assert.equal(e.code, 'CARSIM_ARG_INVALID');
    assert.ok(e.message.includes(fx.procOrig) && e.message.includes(dupPath), `消息应列出两个候选：${e.message}`);
    return true;
  });
});

// ---------------------------------------------------------------------------
// ⑤ 既有库文件前后哈希不变
// ---------------------------------------------------------------------------

test('⑤ 只读约束：既有库文件 / 原数据集 / 源 Run Control / simfile.sim / animate.par 哈希前后不变', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const watched = [fx.procOrig, fx.overrideProc, fx.runParPath, fx.simfile, fx.animator];
  const hashesBefore = await Promise.all(watched.map(sha256));
  const sourceRunBefore = await fsp.readFile(fx.runParPath);
  const before = await snapshotTree(fx.root);

  const r = await publishRunToLibrary(fx.cfg, 'Run_basic', { now: new Date(2020, 0, 1, 0, 0, 0) });
  assert.equal(r.ok, true);

  const hashesAfter = await Promise.all(watched.map(sha256));
  assert.deepEqual(hashesAfter, hashesBefore, '既有文件（含原数据集、override、源 Run Control、simfile.sim、animator.par）不得被改');
  assert.deepEqual(await fsp.readFile(fx.runParPath), sourceRunBefore, '源 Run Control 字节不变（仍保留 workDir 绝对 include）');
  assert.ok((await readLatin1(fx.runParPath)).toLowerCase().includes(fx.workDir.toLowerCase()), '源 Run Control 原本指向 workDir override 的绝对路径保持原样');
  await assertUnchanged(before, '只读约束');

  const after = await snapshotTree(fx.root);
  const newFiles = [...after.keys()].filter((p) => !before.has(p)).sort();
  assert.equal(newFiles.length, 3, `只应新增 3 个文件（新 Run Control + 新数据集 + 清单），实际：${newFiles.join(', ')}`);
  assert.ok(newFiles.includes(r.runDataset.path));
  assert.ok(newFiles.includes(r.datasets[0].path));
  const manifestPath = path.join(fx.workDir, 'runs', 'Run_basic', 'published.json');
  assert.ok(newFiles.includes(manifestPath), '应写入清单');
});

// ---------------------------------------------------------------------------
// ⑥ name 校验
// ---------------------------------------------------------------------------

test('⑥ name 含反引号/非 ASCII/控制字符/非字符串 → CARSIM_ARG_INVALID；非法 now 同理；均不落盘', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const before = await snapshotTree(fx.root);
  const manifestPath = path.join(fx.workDir, 'runs', 'Run_basic', 'published.json');

  const badNames = ['bad`name', 'Agent 车辆', 'Agent\nX', 'Agent\rX', 'Agent\tX', '', '   ', 123, null, {}];
  for (const name of badNames) {
    await assert.rejects(
      publishRunToLibrary(fx.cfg, 'Run_basic', { name }),
      (e) => {
        assert.equal(e.code, 'CARSIM_ARG_INVALID', `name=${JSON.stringify(name)} 应报 ARG_INVALID`);
        return true;
      },
      `name=${JSON.stringify(name)} 应被拒绝`,
    );
  }
  await assert.rejects(publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent OK', now: 'not-a-date' }), (e) => e.code === 'CARSIM_ARG_INVALID');
  await assert.rejects(publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent OK', now: new Date('invalid') }), (e) => e.code === 'CARSIM_ARG_INVALID');
  await assert.rejects(publishRunToLibrary(fx.cfg, 'Run_bad id', { name: 'Agent OK' }), (e) => e.code === 'CARSIM_ARG_INVALID');
  await assert.rejects(publishRunToLibrary(fx.cfg, 'Run_missing_src', { name: 'Agent OK' }), (e) => e.code === 'CARSIM_NOT_FOUND');

  await assertUnchanged(before, '校验失败');
  assert.ok(!(await exists(manifestPath)), '校验失败不应写清单');
  // 反引号确实是唯一被拒的 ASCII 标点之外——合法 name 仍可发布
  const ok = await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent OK (v1.2) #3' });
  assert.equal(ok.ok, true);
  assert.equal(ok.name, 'Agent OK (v1.2) #3');
});

// ---------------------------------------------------------------------------
// ⑦ 环形 include（visited 防环）
// ---------------------------------------------------------------------------

test('⑦ 环形 include：A↔B 两个 override 互相绝对引用，发布各一次且不递归死循环', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));

  // 第二个数据集 Proc_two_def（原数据集 + override 互引）
  const origTwoLines = fx.origLines.map((l) => l.replaceAll('Demo Procedure', 'Second Procedure').replaceAll('Proc_demo_abc', 'Proc_two_def'));
  const twoOrig = path.join(fx.dataDir, 'Procedures', 'Proc_two_def.par');
  const twoOverride = path.join(fx.workDir, 'runs', 'Run_basic', 'overrides', 'Proc_two_def.par');
  await put(twoOrig, parBuf(origTwoLines));

  // A（Proc_demo_abc override）引用 B（绝对）；B 反向引用 A（绝对）
  const insertAt = fx.overrideLines.indexOf('LOG_ENTRY Used Dataset: Procedures; { Handling Testing } Demo Procedure');
  const aLines = [
    ...fx.overrideLines.slice(0, insertAt),
    `PARSFILE ${twoOverride}`,
    '#BlueLink7 Procedures`Second Procedure` Handling Testing` , Procedure`Proc_two_def',
    ...fx.overrideLines.slice(insertAt),
  ];
  await put(fx.overrideProc, parBuf(aLines));
  const twoLines = [
    ...origTwoLines.slice(0, origTwoLines.indexOf('LOG_ENTRY Used Dataset: Procedures; { Handling Testing } Second Procedure')),
    `PARSFILE ${fx.overrideProc}`,
    '#BlueLink8 Procedures`Demo Procedure` Handling Testing` , Procedure`Proc_demo_abc',
    ...origTwoLines.slice(origTwoLines.indexOf('LOG_ENTRY Used Dataset: Procedures; { Handling Testing } Second Procedure')),
  ];
  await put(twoOverride, parBuf(twoLines));

  const r = await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Cycle', now: new Date(2022, 1, 2, 3, 4, 5) });
  assert.equal(r.datasets.length, 2, '两个数据集各发布一次');
  const a = r.datasets.find((d) => d.original === fx.procOrig);
  const b = r.datasets.find((d) => d.original === twoOrig);
  assert.ok(a && b, '应同时包含两个数据集');
  assert.match(a.id, new RegExp(`^Proc_${UUID_RE}$`));
  assert.match(b.id, new RegExp(`^Proc_${UUID_RE}$`));

  const aText = await readLatin1(a.path);
  const bText = await readLatin1(b.path);
  assert.ok(linesOf(aText).includes(`PARSFILE Procedures\\${b.id}.par`), 'A 的 include 指向 B 的新路径');
  assert.ok(linesOf(aText).includes(`#BlueLink7 Procedures\`Second Procedure [Agent Cycle]\` Handling Testing\` , Procedure\`${b.id}`));
  assert.ok(linesOf(bText).includes(`PARSFILE Procedures\\${a.id}.par`), 'B 的 include 指向 A 的新路径');
  assert.ok(linesOf(bText).includes(`#BlueLink8 Procedures\`Demo Procedure [Agent Cycle]\` Handling Testing\` , Procedure\`${a.id}`));
  assert.ok(!aText.toLowerCase().includes(fx.workDir.toLowerCase()));
  assert.ok(!bText.toLowerCase().includes(fx.workDir.toLowerCase()));
  // 首行 PARSFILE（无参数）不应被误改
  assert.ok(linesOf(aText).every((l, i) => i !== 0 || l === 'PARSFILE'));
});

// ---------------------------------------------------------------------------
// ⑧ 并发互斥（t27 F2）：同 runId+name 并发只产生一套数据集
// ---------------------------------------------------------------------------

test('⑧ 并发互斥：同 runId+name Promise.all 只产生一套数据集且两份结果一致；不同 name 并发都在清单里；锁已释放', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const name = 'Agent Concurrent';
  const now = new Date(2025, 3, 5, 6, 7, 8);
  const runDir = path.join(fx.workDir, 'runs', 'Run_basic');
  const manifestPath = path.join(runDir, 'published.json');
  const lockFile = path.join(runDir, PUBLISH_LOCK_FILE);
  const beforeFiles = new Set(await listFiles(fx.root));

  // 8a 同 runId + 同 name 并发
  const [a, b] = await Promise.all([
    publishRunToLibrary(fx.cfg, 'Run_basic', { name, now }),
    publishRunToLibrary(fx.cfg, 'Run_basic', { name, now }),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual(b, a, '并发两次同 name 发布应返回完全相同的结果（同一套 uuid）');

  const files = await listFiles(fx.root);
  const newFiles = files.filter((p) => !beforeFiles.has(p)).sort();
  assert.deepEqual(
    newFiles,
    [a.runDataset.path, a.datasets[0].path, manifestPath].sort(),
    `并发同 name 发布只应新增 3 个文件（Run Control + 数据集 + 清单），实际新增：${newFiles.map((p) => path.relative(fx.root, p)).join(', ')}`,
  );
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  assert.deepEqual(Object.keys(manifest.entries), [name], '清单只能有一条同名记录');
  assert.equal(manifest.entries[name].runDataset.id, a.runDataset.id);
  assert.equal(manifest.entries[name].datasets[0].id, a.datasets[0].id);

  // 锁已释放：runDir 顶层只有 overrides 与清单，无锁/临时文件
  assert.equal(await exists(lockFile), false, '发布结束后锁文件应释放');
  assert.deepEqual(
    (await fsp.readdir(runDir)).sort(),
    ['overrides', 'published.json'],
    'runDir 顶层只应有 overrides 与 published.json（锁与临时文件都应清理）',
  );

  // 8b 同 runId + 两个不同 name 并发：清单读改写同样受锁保护，两条都保留
  const [x, y] = await Promise.all([
    publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Conc X', now }),
    publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Conc Y', now }),
  ]);
  assert.notEqual(x.runDataset.id, y.runDataset.id);
  assert.notEqual(x.datasets[0].id, y.datasets[0].id);
  const manifest2 = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  assert.deepEqual(Object.keys(manifest2.entries).sort(), [name, 'Agent Conc X', 'Agent Conc Y'].sort());
  assert.equal(manifest2.entries['Agent Conc X'].runDataset.id, x.runDataset.id);
  assert.equal(manifest2.entries['Agent Conc Y'].runDataset.id, y.runDataset.id);
  assert.ok(await exists(x.runDataset.path), 'X 的 Run Control 应存在');
  assert.ok(await exists(y.runDataset.path), 'Y 的 Run Control 应存在');
  assert.ok(await exists(x.datasets[0].path), 'X 的数据集应存在');
  assert.ok(await exists(y.datasets[0].path), 'Y 的数据集应存在');
  assert.equal(await exists(lockFile), false, '并发不同 name 完成后锁也应释放');
  assert.deepEqual(
    (await listFiles(fx.root)).filter((p) => p.includes('.tmp')),
    [],
    '不应残留临时文件',
  );
});

// ---------------------------------------------------------------------------
// ⑨ 发布锁等待 / 超时 / 陈旧锁回收（t27 F2）
// ---------------------------------------------------------------------------

test('⑨ 发布锁：等持有者释放后成功；超时 → CARSIM_BUSY 不写库不删锁；陈旧/损坏过期锁可回收', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const runDir = path.join(fx.workDir, 'runs', 'Run_basic');
  const lockFile = path.join(runDir, PUBLISH_LOCK_FILE);
  const manifestPath = path.join(runDir, 'published.json');
  await fsp.mkdir(runDir, { recursive: true });

  // 9a 持有者稍后释放 → 轮询等待后拿到锁并发布成功
  await fsp.writeFile(
    lockFile,
    JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: 'holder-x', runId: 'Run_basic', name: 'Other' }),
    'utf8',
  );
  const releaser = setTimeout(() => {
    fsp.unlink(lockFile).catch(() => {});
  }, 120);
  const r = await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Waited', lockWaitMs: 5000, lockPollMs: 10 });
  clearTimeout(releaser);
  assert.equal(r.ok, true);
  assert.equal(await exists(lockFile), false, '发布结束后锁文件应释放');

  // 9b 持有者不释放 → 超时报 CARSIM_BUSY（detail 带占用者），不写任何库文件，不删/不覆盖别人的锁
  const manifestBytes = await fsp.readFile(manifestPath);
  const dataBefore = await snapshotTree(fx.dataDir);
  await fsp.writeFile(
    lockFile,
    JSON.stringify({ pid: process.pid, startedAt: Date.now(), token: 'holder-y', runId: 'Run_basic', name: 'Other' }),
    'utf8',
  );
  let caught = null;
  try {
    await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Blocked', lockWaitMs: 80, lockPollMs: 10 });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '持有者不释放时应抛 CARSIM_BUSY');
  assert.equal(caught.code, CODES.BUSY);
  const payload = toErrorPayload(caught);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'CARSIM_BUSY');
  assert.equal(caught.detail.lockFile, lockFile);
  assert.equal(caught.detail.holder.pid, process.pid);
  assert.equal(caught.detail.holder.token, 'holder-y');
  assert.ok(caught.hint.includes('同一 runId'), `hint 应提示等占用者结束：${caught.hint}`);
  await assertUnchanged(dataBefore, 'BUSY 不写库');
  assert.deepEqual(await fsp.readFile(manifestPath), manifestBytes, 'BUSY 不应改清单');
  const still = JSON.parse(await fsp.readFile(lockFile, 'utf8'));
  assert.equal(still.token, 'holder-y', '别人的锁不应被删除或覆盖');

  // 9c 陈旧锁（pid 已死）可回收
  await fsp.writeFile(lockFile, JSON.stringify({ pid: 0, startedAt: Date.now(), token: 'dead-holder' }), 'utf8');
  const r2 = await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Reclaim Dead', lockWaitMs: 500, lockPollMs: 10 });
  assert.equal(r2.ok, true);
  assert.equal(await exists(lockFile), false);

  // 9d 陈旧锁（pid 活着但 startedAt 超过 staleMs）可回收
  await fsp.writeFile(
    lockFile,
    JSON.stringify({ pid: process.pid, startedAt: Date.now() - 60_000, token: 'expired-holder' }),
    'utf8',
  );
  const r3 = await publishRunToLibrary(fx.cfg, 'Run_basic', {
    name: 'Agent Reclaim Expired',
    lockWaitMs: 500,
    lockPollMs: 10,
    lockStaleMs: 1000,
  });
  assert.equal(r3.ok, true);
  assert.equal(await exists(lockFile), false);

  // 9e 损坏锁：宽限期内视为「持有者正在写」，不回收（超时 BUSY）；mtime 超过宽限期后可回收
  await fsp.writeFile(lockFile, '{not-json', 'utf8');
  await assert.rejects(
    publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Corrupt Fresh', lockWaitMs: 60, lockPollMs: 10 }),
    (e) => e.code === CODES.BUSY && e.detail.holder === null && e.detail.lockFile === lockFile,
  );
  assert.equal(await readLatin1(lockFile), '{not-json', '宽限期内的损坏锁不应被回收');
  const old = new Date(Date.now() - 60_000);
  await fsp.utimes(lockFile, old, old);
  const r4 = await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Corrupt Old', lockWaitMs: 500, lockPollMs: 10 });
  assert.equal(r4.ok, true);
  assert.equal(await exists(lockFile), false);

  // 五次成功发布（9a/9c/9d/9e 旧锁）都进了清单，且只有一个 published.json
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  assert.deepEqual(
    Object.keys(manifest.entries).sort(),
    ['Agent Waited', 'Agent Reclaim Dead', 'Agent Reclaim Expired', 'Agent Corrupt Old'].sort(),
  );
  assert.deepEqual(
    (await fsp.readdir(runDir)).sort(),
    ['overrides', 'published.json'],
    'runDir 顶层只应有 overrides 与 published.json（锁与临时文件都应清理）',
  );
});

// ---------------------------------------------------------------------------
// ⑩ 失败回滚（t27 F3）：写第 k 个文件失败 / 清单写失败 → 不留孤儿
// ---------------------------------------------------------------------------

test('⑩ 失败回滚：第 2 个文件写失败或清单写失败 → 删除本次已写出的新文件，库内无孤儿、锁已释放', async (t) => {
  const fx = await makeBasicFixture();
  t.after(() => fsp.rm(fx.root, { recursive: true, force: true }));
  const runDir = path.join(fx.workDir, 'runs', 'Run_basic');
  const lockFile = path.join(runDir, PUBLISH_LOCK_FILE);
  const manifestPath = path.join(runDir, 'published.json');
  const beforeDataFiles = await listFiles(fx.dataDir);
  const beforeDataSnap = await snapshotTree(fx.dataDir);

  // 10a 第 2 个文件写失败（第 1 个已写出的数据集文件必须被回滚删除）
  const seen = [];
  const injected = {
    async atomicWriteFile(p, data) {
      seen.push(p);
      if (seen.length === 2) throw fail(CODES.IO, 'injected write failure on 2nd file', 'test');
      return atomicWriteFile(p, data);
    },
  };
  let caught = null;
  try {
    await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Fail Mid', __io: injected });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, '注入写失败应抛错');
  assert.equal(caught.code, CODES.IO);
  assert.match(caught.message, /injected write failure/);
  assert.equal(seen.length, 2, '应已尝试写 2 个库文件：第 1 个成功、第 2 个失败');
  assert.equal(path.dirname(seen[0]), path.join(fx.dataDir, 'Procedures'), '第 1 个待写文件应是数据集');
  assert.match(path.basename(seen[0]), new RegExp(`^Proc_${UUID_RE}\\.par$`));
  assert.equal(path.dirname(seen[1]), path.join(fx.dataDir, 'Runs'), '第 2 个待写文件应是新 Run Control');
  assert.match(path.basename(seen[1]), new RegExp(`^Run_${UUID_RE}\\.par$`));
  assert.deepEqual(await listFiles(fx.dataDir), beforeDataFiles, '写失败后库内不得残留任何新文件（已写出的数据集应被回滚）');
  assert.deepEqual(await snapshotTree(fx.dataDir), beforeDataSnap, '库内既有文件也不得被改动');
  assert.equal(await exists(manifestPath), false, '失败时不应写清单');
  assert.equal(await exists(lockFile), false, '失败后锁必须释放');
  assert.deepEqual(
    (await fsp.readdir(runDir)).sort(),
    ['overrides'],
    'runDir 顶层只应剩 overrides（锁与临时文件都应清理，清单未写）',
  );

  // 10b 清单写失败（published.json 被目录占住 → 原子 rename 失败）：库文件已写出，必须全部回滚
  await fsp.mkdir(manifestPath, { recursive: true });
  let caught2 = null;
  try {
    await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent Fail Manifest' });
  } catch (e) {
    caught2 = e;
  }
  assert.ok(caught2, '清单写失败应抛错');
  assert.equal(caught2.code, CODES.IO, `清单写失败应报 CARSIM_IO，实际：${caught2.code} ${caught2.message}`);
  assert.deepEqual(await listFiles(fx.dataDir), beforeDataFiles, '清单写失败后库文件应全部回滚删除');
  assert.deepEqual(await snapshotTree(fx.dataDir), beforeDataSnap);
  assert.equal(await exists(lockFile), false, '失败后锁必须释放');
  assert.equal((await fsp.stat(manifestPath)).isDirectory(), true, '占位的目录不应被回滚误删');
  assert.deepEqual(
    (await listFiles(runDir)).filter((p) => p.includes('.tmp')),
    [],
    '清单原子写的临时文件应被清理',
  );

  // 10c 清掉占位目录后重试 → 发布成功（证明失败不留死锁/半成品）
  await fsp.rm(manifestPath, { recursive: true, force: true });
  const r = await publishRunToLibrary(fx.cfg, 'Run_basic', { name: 'Agent After Rollback' });
  assert.equal(r.ok, true);
  const afterFiles = await listFiles(fx.dataDir);
  const newFiles = afterFiles.filter((p) => !beforeDataFiles.includes(p)).sort();
  assert.deepEqual(newFiles, [r.runDataset.path, r.datasets[0].path].sort(), '重试只应新增本次发布的两个库文件');
  assert.ok(await exists(manifestPath), '重试成功应写清单');
  assert.equal(await exists(lockFile), false, '重试成功后锁已释放');
  const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
  assert.deepEqual(Object.keys(manifest.entries), ['Agent After Rollback']);
});
