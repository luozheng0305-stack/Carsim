import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  RUN_ID_RE,
  VENDORED_TEMPLATE_REL,
  asciiStageRoot,
  buildAnimatorPar,
  buildVisualizerArgs,
  checkAnimationData,
  expandTemplatePlaceholders,
  exportVsrap,
  judgeVsrapOutcome,
  needsAsciiStage,
  playAnimation,
  resolveAnimatorTemplate,
  stageParForLaunch,
  vendoredTemplatePath,
} from '../../src/gui/animator.mjs';
import { makeGuiFixture } from './fixture.mjs';

test('needsAsciiStage: 识别中文/百分号编码等非 ASCII 路径（-vsrap 会把它们抹成 _）', () => {
  assert.equal(needsAsciiStage('C:\\Users\\luozh\\Desktop\\carsim_data\\Runs\\animator.par'), false);
  assert.equal(needsAsciiStage('C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\a.par'), true);
  assert.equal(needsAsciiStage('C:\\x\\01-%E8%BD%A6%E8%BE%86.par'), false); // %XX 是纯 ASCII，可以过命令行
  assert.equal(needsAsciiStage('C:\\x\\中文.vsrap'), true);
  assert.equal(needsAsciiStage(''), false);
});

test('asciiStageRoot: 返回纯 ASCII 目录（否则暂存失去意义）', () => {
  const root = asciiStageRoot();
  assert.equal(path.isAbsolute(root), true);
  assert.equal(needsAsciiStage(root), false, `暂存根目录必须是 ASCII: ${root}`);
});

test('RUN_ID_RE 符合契约 ^Run_[A-Za-z0-9_.-]{1,76}$', () => {
  assert.equal(RUN_ID_RE.test('Run_moose_fwd50_50'), true);
  assert.equal(RUN_ID_RE.test('Run_EV.Moose-1_2'), true);
  assert.equal(RUN_ID_RE.test('Run_'), false);
  assert.equal(RUN_ID_RE.test('moose'), false);
  assert.equal(RUN_ID_RE.test('Run_EV Moose'), false);
});

test('buildAnimatorPar: display on 不含 DISPLAY OFF，DATASET/PARSFILE 指向目标 run', async () => {
  const fx = makeGuiFixture();
  const before = statSync(fx.templatePath).mtimeMs;
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: fx.runId,
    artifactsDir: fx.artifactsDir,
    display: 'on',
  });
  const after = statSync(fx.templatePath).mtimeMs;

  assert.equal(res.ok, true);
  assert.equal(res.display, 'on');
  assert.equal(res.templateUntouched, true);
  assert.equal(before, after, '模板 mtime 不得变化');
  assert.equal(res.text.includes('DISPLAY OFF'), false, '界面可见 par 不得含 DISPLAY OFF');
  assert.match(res.text, /^DISPLAY ON$/m);

  const datasetLine = res.text.split(/\r?\n/).find((l) => /^DATASET\s/.test(l));
  assert.ok(datasetLine, '必须保留 DATASET 行');
  assert.ok(datasetLine.endsWith(path.join('Results', fx.runId, 'LastRun.vs')));
  const parLine = res.text.split(/\r?\n/).filter((l) => /^PARSFILE\s+\S/.test(l)).at(-1);
  assert.ok(parLine.endsWith(path.join('Results', fx.runId, 'LastRun_all.par')));
  assert.ok(res.parPath.startsWith(fx.artifactsDir));
  assert.equal(res.parPath.includes(fx.runId), true);
  assert.ok(Array.isArray(res.edits));
  assert.ok(res.edits.some((e) => /^DISPLAY ON$/.test(e.to.trim())));
});

test('buildAnimatorPar: 模板指向别的 run 时重写 DATASET/PARSFILE', async () => {
  const fx = makeGuiFixture({ runId: 'Run_other' });
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: 'Run_moose_fwd50_50',
    artifactsDir: fx.artifactsDir,
    // 强制走 DATADIR 模板（vendored 模板的 DATASET 已带 ${RUN_ID} 占位，展开后无需重写）
    vendoredTemplatePath: path.join(fx.root, 'no-vendored.par'),
    allowMissingVs: true,
    allowMissingRunPar: true,
    display: 'on',
  });
  assert.equal(res.templateUsed, 'datadir');
  const ds = res.edits.find((e) => /^DATASET\s/.test(e.to.trim()));
  assert.ok(ds, '应记录 DATASET 重写');
  assert.match(ds.to, /Run_moose_fwd50_50[\\/]LastRun\.vs$/);
  const pf = res.edits.find((e) => /^PARSFILE\s+.*\.par$/.test(e.to.trim()));
  assert.ok(pf, '应记录 Run PARSFILE 重写');
  assert.match(pf.to, /Results[\\/]Run_moose_fwd50_50[\\/]LastRun_all\.par$/);
});

test('buildAnimatorPar: PARSFILE 指向 LastRun_all.par（车轮参考帧必需）；缺它报 CARSIM_NOT_FOUND', async () => {
  const fx = makeGuiFixture();
  const res = await buildAnimatorPar({
    datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir, display: 'on',
  });
  const parLine = res.text.split(/\r?\n/).filter((l) => /^PARSFILE\s+\S/.test(l)).at(-1);
  assert.equal(parLine, `PARSFILE ${fx.allPar}`);
  assert.equal(parLine.endsWith(path.join('Runs', `${fx.runId}.par`)), false);

  const fx2 = makeGuiFixture({ allPar: false });
  await assert.rejects(
    buildAnimatorPar({ datadir: fx2.datadir, runId: fx2.runId, artifactsDir: fx2.artifactsDir }),
    (err) => err.code === 'CARSIM_NOT_FOUND' && /LastRun_all\.par/.test(err.message),
  );
});

test('buildAnimatorPar: display off 用于导出，显式 DISPLAY OFF', async () => {
  const fx = makeGuiFixture();
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: fx.runId,
    artifactsDir: fx.artifactsDir,
    display: 'off',
  });
  assert.match(res.text, /^DISPLAY OFF$/m);
  assert.equal(res.text.includes('DISPLAY ON'), false);
});

test('buildAnimatorPar: displayOn:false 等价 display off', async () => {
  const fx = makeGuiFixture();
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: fx.runId,
    artifactsDir: fx.artifactsDir,
    displayOn: false,
  });
  assert.match(res.text, /^DISPLAY OFF$/m);
});

test('buildAnimatorPar: 支持仅 vsFile（runId 从目录名推导）', async () => {
  const fx = makeGuiFixture();
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    vsFile: fx.vsFile,
    artifactsDir: fx.artifactsDir,
    display: 'on',
  });
  assert.equal(res.runId, fx.runId);
  assert.ok(res.text.includes(fx.vsFile));
  assert.equal(res.text.includes('DISPLAY OFF'), false);
});

test('buildAnimatorPar: runId 与 vsFile 互斥 → CARSIM_ARG_INVALID', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    buildAnimatorPar({ datadir: fx.datadir, runId: fx.runId, vsFile: fx.vsFile, artifactsDir: fx.artifactsDir }),
    (err) => err.code === 'CARSIM_ARG_INVALID',
  );
});

test('buildAnimatorPar: 两者都缺 → CARSIM_ARG_INVALID', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    buildAnimatorPar({ datadir: fx.datadir, artifactsDir: fx.artifactsDir }),
    (err) => err.code === 'CARSIM_ARG_INVALID',
  );
});

test('buildAnimatorPar: 非法 runId → CARSIM_ARG_INVALID', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    buildAnimatorPar({ datadir: fx.datadir, runId: 'Run_EV Moose', artifactsDir: fx.artifactsDir }),
    (err) => err.code === 'CARSIM_ARG_INVALID',
  );
});

test('buildAnimatorPar: 缺模板 → CARSIM_NOT_FOUND', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    buildAnimatorPar({
      datadir: fx.datadir,
      runId: fx.runId,
      artifactsDir: fx.artifactsDir,
      templatePath: path.join(fx.root, 'nope.par'),
    }),
    (err) => err.code === 'CARSIM_NOT_FOUND',
  );
});

test('buildAnimatorPar: 模板无 DATASET → CARSIM_PARSE_ERROR', async () => {
  const fx = makeGuiFixture();
  const bad = path.join(fx.root, 'bad-animator.par');
  writeFileSync(bad, 'PARSFILE\r\nEND\r\n', 'utf8');
  await assert.rejects(
    buildAnimatorPar({ datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir, templatePath: bad }),
    (err) => err.code === 'CARSIM_PARSE_ERROR',
  );
});

test('buildAnimatorPar: 缺 vs → CARSIM_NOT_FOUND；allowMissingVs 可绕过', async () => {
  const fx = makeGuiFixture();
  const missing = path.join(fx.resultsDir, 'Run_nope', 'LastRun.vs');
  await assert.rejects(
    buildAnimatorPar({ datadir: fx.datadir, vsFile: missing, artifactsDir: fx.artifactsDir }),
    (err) => err.code === 'CARSIM_NOT_FOUND',
  );
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    vsFile: missing,
    artifactsDir: fx.artifactsDir,
    allowMissingVs: true,
    allowMissingRunPar: true,
  });
  assert.ok(res.parPath);
});

test('buildAnimatorPar: runSlot 写入 set_run_slot', async () => {
  const fx = makeGuiFixture();
  const res = await buildAnimatorPar({
    datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir, runSlot: 2,
  });
  assert.match(res.text, /^set_run_slot 2$/m);
  assert.equal(res.text.includes('set_run_slot 0'), false);
});

test('buildAnimatorPar: 中文 artifacts 路径可写', async () => {
  const fx = makeGuiFixture();
  const dir = path.join(fx.root, '产物 目录', '动画');
  const res = await buildAnimatorPar({
    datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir, outPar: path.join(dir, 'animator.par'),
  });
  assert.equal(res.parPath, path.join(dir, 'animator.par'));
  assert.ok(statSync(res.parPath).size > 0);
});

test('buildVisualizerArgs: 参数顺序与校验', () => {
  const par = path.join('C:', 'tmp', 'anim.par');
  const args = buildVisualizerArgs({
    parPath: par,
    configName: 'Default',
    fullscreen: true,
    instanceName: 'slot0',
    windowSize: [1280, 720],
  });
  assert.deepEqual(args, ['-c', 'Default', '-fs', '1', '-i', 'slot0', '-res', '1280', '720', path.resolve(par)]);
  assert.throws(() => buildVisualizerArgs({ parPath: par, windowSize: [0, 720] }), (e) => e.code === 'CARSIM_ARG_INVALID');
  assert.throws(() => buildVisualizerArgs({ parPath: par, windowSize: [1280] }), (e) => e.code === 'CARSIM_ARG_INVALID');
});

test('playAnimation: 缺 par → CARSIM_NOT_FOUND', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    playAnimation({ datadir: fx.datadir, parPath: path.join(fx.root, 'none.par'), visualizerExe: 'C:\\nope\\VsVisualizer.exe' }),
    (err) => err.code === 'CARSIM_NOT_FOUND',
  );
});

test('playAnimation: display off 拒绝起界面', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    playAnimation({ parPath: fx.templatePath, display: 'off', visualizerExe: 'C:\\nope\\VsVisualizer.exe' }),
    (err) => err.code === 'CARSIM_ARG_INVALID',
  );
});

test('playAnimation: dryRun 构造真实 args 但不 spawn', async () => {
  const fx = makeGuiFixture();
  const built = await buildAnimatorPar({
    datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir,
  });
  const fakeExe = path.join(fx.root, 'fake', 'VsVisualizer.exe');
  mkdirSync(path.dirname(fakeExe), { recursive: true });
  writeFileSync(fakeExe, 'fake');
  const res = await playAnimation({
    parPath: built.parPath,
    windowSize: [1024, 768],
    instanceName: 'slot0',
    dryRun: true,
    visualizerExe: fakeExe,
  });
  assert.equal(res.dryRun, true);
  assert.equal(res.pid, null);
  // 参数形状不变；最后一个参数是启动用 par 路径（中文路径会被暂存成 ASCII 副本）
  assert.deepEqual(res.args.slice(0, -1), ['-i', 'slot0', '-res', '1024', '768']);
  assert.equal(res.args.at(-1), res.launchParPath);
  assert.equal(needsAsciiStage(res.args.at(-1)), false);
  assert.equal(res.parPath, built.parPath);
});

test('exportVsrap: 输出已存在且 overwrite:false → CARSIM_IO', async () => {
  const fx = makeGuiFixture();
  const out = path.join(fx.artifactsDir, 'run.vsrap');
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, 'old', 'utf8');
  await assert.rejects(
    exportVsrap({ parPath: fx.templatePath, outFile: out, overwrite: false }),
    (err) => err.code === 'CARSIM_IO' && /overwrite/.test(err.hint || ''),
  );
});

test('exportVsrap: 缺 par → CARSIM_NOT_FOUND', async () => {
  const fx = makeGuiFixture();
  await assert.rejects(
    exportVsrap({ parPath: path.join(fx.root, 'nope.par'), outFile: path.join(fx.root, 'x.vsrap') }),
    (err) => err.code === 'CARSIM_NOT_FOUND',
  );
});

// ---------------------------------------------------------------------------
// 前置校验：起窗口前拦下数据不完备的 run（CarSim 的错误弹窗可能延迟 >10s）
// ---------------------------------------------------------------------------

test('checkAnimationData: 完整 run 通过，返回 vs/vsb/road .ani 校验项', () => {
  const fx = makeGuiFixture();
  const res = checkAnimationData({ datadir: fx.datadir, runId: fx.runId });
  assert.equal(res.ok, true);
  assert.equal(res.runDir, fx.runDir);
  assert.deepEqual(res.checks.map((c) => c.check), ['vs', 'vsb', 'all-par']);
  assert.equal(res.checks.every((c) => c.ok), true);
  assert.equal(res.roadAni.length, 1);
  assert.match(res.roadAni[0].path, /Roads\\3D_Road\\Road_fixture\.ani$/i);
  assert.equal(res.roadAni[0].exists, true);
  assert.ok(res.allPar);
});

test('checkAnimationData: 缺 LastRun.vsb → CARSIM_PRECONDITION（只有 .vs 实测报 .vsb file is empty or does not exist）', () => {
  const fx = makeGuiFixture({ vsb: false });
  assert.throws(
    () => checkAnimationData({ datadir: fx.datadir, runId: fx.runId }),
    (err) => {
      assert.equal(err.code, 'CARSIM_PRECONDITION');
      assert.match(err.message, /LastRun\.vsb/);
      assert.equal(err.detail.missing.some((m) => m.check === 'vsb'), true);
      return true;
    },
  );
});

test('checkAnimationData: 缺 LastRun_all.par → CARSIM_PRECONDITION（车轮参考帧定义缺失）', () => {
  const fx = makeGuiFixture({ allPar: false });
  assert.throws(
    () => checkAnimationData({ datadir: fx.datadir, runId: fx.runId }),
    (err) => {
      assert.equal(err.code, 'CARSIM_PRECONDITION');
      assert.equal(err.detail.missing.some((m) => m.check === 'all-par'), true);
      return true;
    },
  );
});

test('checkAnimationData: 缺 road .ani → CARSIM_PRECONDITION，detail 指出具体文件', () => {
  const fx = makeGuiFixture({ roadAni: false });
  assert.throws(
    () => checkAnimationData({ datadir: fx.datadir, runId: fx.runId }),
    (err) => {
      assert.equal(err.code, 'CARSIM_PRECONDITION');
      const miss = err.detail.missing.find((m) => m.check === 'road-ani');
      assert.ok(miss, '应报 road-ani 缺失');
      assert.match(miss.path, /Road_fixture\.ani$/i);
      return true;
    },
  );
});

test('checkAnimationData: requireVsb:false 时只有 .vs 也放行；无 runId/vsFile/parPath → ARG_INVALID', () => {
  const fx = makeGuiFixture({ vsb: false });
  const res = checkAnimationData({ datadir: fx.datadir, runId: fx.runId, requireVsb: false });
  assert.equal(res.ok, true);
  assert.equal(res.vsb, null);
  assert.throws(() => checkAnimationData({ datadir: fx.datadir }), (e) => e.code === 'CARSIM_ARG_INVALID');
});

test('playAnimation: 缺 vsb 的 run 在起窗口前被拦下（不开窗口、不 spawn）', async () => {
  const fx = makeGuiFixture({ vsb: false });
  await assert.rejects(
    playAnimation({ parPath: fx.templatePath, visualizerExe: 'C:\\nope\\VsVisualizer.exe' }),
    (err) => err.code === 'CARSIM_PRECONDITION',
  );
});

test('playAnimation: skipPreconditions:true 可显式跳过前置校验（dryRun 验证）', async () => {
  const fx = makeGuiFixture({ vsb: false });
  const fakeExe = path.join(fx.root, 'fake2', 'VsVisualizer.exe');
  mkdirSync(path.dirname(fakeExe), { recursive: true });
  writeFileSync(fakeExe, 'fake');
  const res = await playAnimation({
    parPath: fx.templatePath, visualizerExe: fakeExe, dryRun: true, skipPreconditions: true,
  });
  assert.equal(res.preflight, null);
  assert.equal(res.dryRun, true);
});

test('playAnimation: dryRun 也跑前置校验并回传 preflight', async () => {
  const fx = makeGuiFixture();
  const built = await buildAnimatorPar({ datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir });
  const fakeExe = path.join(fx.root, 'fake3', 'VsVisualizer.exe');
  mkdirSync(path.dirname(fakeExe), { recursive: true });
  writeFileSync(fakeExe, 'fake');
  const res = await playAnimation({ parPath: built.parPath, visualizerExe: fakeExe, dryRun: true });
  assert.equal(res.preflight.ok, true);
  assert.equal(res.preflight.checks.length, 3);
});

// ---------------------------------------------------------------------------
// VSRAP 判定：正常导出的退出码也是 -1，只能看产物 + 日志
// ---------------------------------------------------------------------------

test('judgeVsrapOutcome: 退出码 -1 + 有产物 + 日志干净 → 成功', () => {
  const v = judgeVsrapOutcome({
    bytes: 16764753,
    logText: '2026-12-13T21:53:14 (Info): Loading nested Parsfile: "Plot\\Setup\\Plot_1.par"',
    exitCode: 4294967295,
  });
  assert.equal(v.ok, true);
  assert.equal(v.reason, 'output-with-clean-log');
  assert.match(v.note, /-1/);
});

test('judgeVsrapOutcome: 日志含 VSRAP Creation Failed → 失败(log-failed)', () => {
  const v = judgeVsrapOutcome({
    bytes: 0,
    logText: '(Error): VSRAP Creation Failed: Error reading input Parsfile.',
    exitCode: 4294967295,
  });
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'log-failed');
});

test('judgeVsrapOutcome: 有产物但日志报 Unable to open parsfile → 仍判失败', () => {
  const v = judgeVsrapOutcome({
    bytes: 1024,
    logText: 'Unable to open parsfile file: "C:\\x\\01-_______\\a.par"',
    exitCode: -1,
  });
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'log-failed');
});

test('judgeVsrapOutcome: 日志干净但 0 字节 → 失败(no-output)', () => {
  const v = judgeVsrapOutcome({ bytes: 0, logText: '(Info): done', exitCode: -1 });
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'no-output');
});

// ---------------------------------------------------------------------------
// 模板内置化：DATADIR\Runs\animator.par 会被 CarSim 覆盖，不能当唯一模板
// ---------------------------------------------------------------------------

const FRAGMENT_TEMPLATE = [
  'PARSFILE',
  'search_path_append .',
  'search_path_append C:\\Users\\luozh\\Desktop\\carsim_data\\',
  'search_path_append C:\\Program Files (x86)\\CarSim2022.1_Prog\\Resources\\',
  'set_run_slot 0',
  'PARSFILE Results\\Run_be8b4f77-a02c-4369-acfe-701f442b76d1\\Run_all.par',
  'FILEBASE Run_be8b4f77-a02c-4369-acfe-701f442b76d1',
  'DISPLAY OFF',
  'END',
  '',
].join('\r\n');

test('vendoredTemplatePath: 默认指向仓库内 assets/animator.template.par（33 行、含占位符）', () => {
  const p = vendoredTemplatePath();
  assert.equal(path.basename(p), 'animator.template.par');
  assert.equal(p.endsWith(VENDORED_TEMPLATE_REL), true);
  const text = readFileSync(p, 'utf8');
  assert.equal(text.trimEnd().split(/\r?\n/).length, 33, 'vendored 模板必须是 33 行');
  assert.match(text, /\$\{DATADIR\}/);
  assert.match(text, /\$\{PROGDIR\}/);
  assert.match(text, /\$\{RUN_ID\}/);
  assert.match(text, /^DATASET \$\{DATADIR\}\\Results\\\$\{RUN_ID\}\\LastRun\.vs$/m);
  assert.match(text, /^DISPLAY OFF$/m);
  assert.match(text, /^END$/m);
  assert.match(text, /SEARCH_PATH_ALIAS_PREPEND/);
  // 不写死本机用户名路径
  assert.equal(/C:\\Users\\/i.test(text), false, 'vendored 模板不得写死本机用户目录');
});

test('expandTemplatePlaceholders: 替换 ${DATADIR}/${PROGDIR}/${RUN_ID}，缺值保留原样', () => {
  const out = expandTemplatePlaceholders(
    'DATASET ${DATADIR}\\Results\\${RUN_ID}\\LastRun.vs\nsearch ${PROGDIR}\\Resources\\',
    { datadir: 'D:\\db', progDir: 'C:\\Prog', runId: 'Run_x' },
  );
  assert.equal(out, 'DATASET D:\\db\\Results\\Run_x\\LastRun.vs\nsearch C:\\Prog\\Resources\\');
  assert.equal(expandTemplatePlaceholders('${DATADIR}', {}), '${DATADIR}');
});

test('resolveAnimatorTemplate: explicit > vendored > datadir', () => {
  const fx = makeGuiFixture();
  const explicit = path.join(fx.root, 'my-template.par');
  writeFileSync(explicit, 'PARSFILE\nDATASET x\nEND\n', 'utf8');

  assert.deepEqual(
    resolveAnimatorTemplate({ datadir: fx.datadir, templatePath: explicit }, { datadir: fx.datadir }),
    { path: explicit, source: 'explicit' },
  );
  assert.equal(resolveAnimatorTemplate({ datadir: fx.datadir }, { datadir: fx.datadir }).source, 'vendored');
  assert.equal(
    resolveAnimatorTemplate(
      { datadir: fx.datadir, vendoredTemplatePath: path.join(fx.root, 'gone.par') },
      { datadir: fx.datadir },
    ).source,
    'datadir',
  );
});

test('buildAnimatorPar: DATADIR 模板被删掉也不影响（默认走 vendored，33 行）', async () => {
  const fx = makeGuiFixture({ template: false });
  assert.equal(statSync(fx.runsDir).isDirectory(), true);
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: fx.runId,
    artifactsDir: fx.artifactsDir,
    display: 'on',
  });
  assert.equal(res.ok, true);
  assert.equal(res.templateUsed, 'vendored');
  assert.equal(res.warnings.length, 0);
  assert.equal(res.text.trimEnd().split(/\r?\n/).length, 33);
  const ds = res.text.split(/\r?\n/).find((l) => /^DATASET\s/.test(l));
  assert.equal(ds, `DATASET ${fx.vsFile}`);
  assert.match(res.text, /^DISPLAY ON$/m);
});

test('buildAnimatorPar: DATADIR 模板被改写成 9 行残片 → 自愈用 vendored 重建，只给 warning', async () => {
  const fx = makeGuiFixture({ templateText: FRAGMENT_TEMPLATE });
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: 'Run_target_9',
    artifactsDir: fx.artifactsDir,
    // 显式指向那份「共享可变模板」——现实中 CarSim 覆盖的就是它
    templatePath: fx.templatePath,
    allowMissingVs: true,
    allowMissingRunPar: true,
    display: 'on',
  });
  assert.equal(res.ok, true);
  assert.equal(res.templateUsed, 'vendored');
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /缺 DATASET 行/);
  assert.match(res.warnings[0], /9 行/);
  assert.equal(res.text.trimEnd().split(/\r?\n/).length, 33);
  const ds = res.text.split(/\r?\n/).find((l) => /^DATASET\s/.test(l));
  assert.ok(ds.endsWith(path.join('Results', 'Run_target_9', 'LastRun.vs')), ds);
});

test('buildAnimatorPar: vendored 缺失时回落 DATADIR 模板（templateUsed=datadir）', async () => {
  const fx = makeGuiFixture();
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: fx.runId,
    artifactsDir: fx.artifactsDir,
    vendoredTemplatePath: path.join(fx.root, 'no-such-vendored.par'),
    display: 'on',
  });
  assert.equal(res.templateUsed, 'datadir');
  assert.equal(res.warnings.length, 0);
  assert.equal(res.templatePath, fx.templatePath);
  const ds = res.text.split(/\r?\n/).find((l) => /^DATASET\s/.test(l));
  assert.ok(ds.endsWith(path.join('Results', fx.runId, 'LastRun.vs')));
});

test('buildAnimatorPar: 显式 templatePath 缺 DATASET 仍抛 CARSIM_PARSE_ERROR（不静默替换用户的文件）', async () => {
  const fx = makeGuiFixture();
  const explicit = path.join(fx.root, 'bad-template.par');
  writeFileSync(explicit, FRAGMENT_TEMPLATE, 'utf8');
  await assert.rejects(
    buildAnimatorPar({
      datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir, templatePath: explicit,
    }),
    (err) => err.code === 'CARSIM_PARSE_ERROR' && /缺少 DATASET 行/.test(err.message),
  );
});

// ---------------------------------------------------------------------------
// 启动路径暂存：VS Visualizer 命令行不认非 ASCII par 路径（窗口空白停在 0.00000/60.0）
// ---------------------------------------------------------------------------

test('stageParForLaunch: ASCII 路径原样返回（不复制）', () => {
  const ascii = path.join(os.tmpdir(), 'carsim-plain.par');
  const r = stageParForLaunch(ascii);
  assert.equal(r.staged, false);
  assert.equal(r.launchParPath, path.resolve(ascii));
  assert.equal(r.stageDir, null);
});

test('stageParForLaunch: 中文路径 → 拷到 ASCII 暂存目录，内容一致且路径稳定', () => {
  const fx = makeGuiFixture();
  const src = path.join(fx.root, '中文动画', 'animator.par');
  mkdirSync(path.dirname(src), { recursive: true });
  const body = 'PARSFILE\r\nDATASET C:\\Users\\luozh\\Desktop\\carsim_data\\Results\\Run_x\\LastRun.vs\r\nEND\r\n';
  writeFileSync(src, body, 'utf8');

  const r = stageParForLaunch(src);
  assert.equal(r.staged, true);
  assert.equal(needsAsciiStage(r.launchParPath), false, `暂存路径必须 ASCII: ${r.launchParPath}`);
  assert.equal(r.source, src);
  assert.equal(readFileSync(r.launchParPath, 'utf8'), body);

  const again = stageParForLaunch(src);
  assert.equal(again.launchParPath, r.launchParPath, '同一源 par 的暂存路径必须稳定（进程去重依赖它）');
});

test('playAnimation: dryRun 时 args 用 ASCII 暂存路径，并回传原 parPath', async () => {
  const fx = makeGuiFixture();
  const built = await buildAnimatorPar({ datadir: fx.datadir, runId: fx.runId, artifactsDir: fx.artifactsDir });
  const fakeExe = path.join(fx.root, 'fake4', 'VsVisualizer.exe');
  mkdirSync(path.dirname(fakeExe), { recursive: true });
  writeFileSync(fakeExe, 'fake');
  const res = await playAnimation({
    parPath: built.parPath, visualizerExe: fakeExe, dryRun: true,
  });
  assert.equal(res.parPath, built.parPath);
  assert.equal(needsAsciiStage(res.parPath), true, 'fixture 在中文临时目录下');
  assert.equal(res.staging.staged, true);
  assert.equal(needsAsciiStage(res.launchParPath), false);
  assert.equal(needsAsciiStage(res.args.at(-1)), false, '命令行最后一个参数必须是 ASCII 路径');
});

