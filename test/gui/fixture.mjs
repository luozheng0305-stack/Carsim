/** 测试夹具：在系统临时目录里造一个最小 CarSim DATADIR（含 Runs/Results 结构）。 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const FIXTURE_RUN_ID = 'Run_test_1';

export const COMPLETE_LOG = [
  'Run made by CarSim 2022.1 at 16:31 on November 21, 2026.',
  'Time to read input = 0.122422',
  'Run started: CSV output file = ...',
  'Run stopped at t = 10. Stop time reached.',
  'Computational time ratio: RTIME = 0.0504028 (real time)/(simulation time)',
  '',
].join('\r\n');

export function makeGuiFixture(opts = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'carsim gui 数据-'));
  const datadir = path.join(root, 'carsim_data');
  const runsDir = path.join(datadir, 'Runs');
  const resultsDir = path.join(datadir, 'Results');
  const artifactsDir = path.join(root, 'artifacts');
  mkdirSync(runsDir, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });

  const runId = opts.runId || FIXTURE_RUN_ID;
  const runDir = path.join(resultsDir, runId);
  mkdirSync(runDir, { recursive: true });
  const vsFile = path.join(runDir, 'LastRun.vs');
  writeFileSync(vsFile, Buffer.from('VSFAKE-DATA', 'ascii'));
  // 真实 run 的必备伴生文件：LastRun.vsb（只有 .vs 时 CarSim 报 ".vsb file is empty or does not exist"）
  const vsbFile = path.join(runDir, 'LastRun.vsb');
  if (opts.vsb !== false) writeFileSync(vsbFile, Buffer.from('VSB-FAKE-BINARY', 'ascii'));
  const runPar = path.join(runsDir, `${runId}.par`);
  writeFileSync(runPar, 'PARSFILE\r\nCATEGORY Test\r\nEND\r\n', 'utf8');

  // LastRun_all.par 里引用路面动画（.ani）：实测缺它会报 Unable to open parsfile "...road.ani"
  const roadDir = path.join(datadir, 'Roads', '3D_Road');
  mkdirSync(roadDir, { recursive: true });
  const roadAniName = 'Road_fixture.ani';
  const roadAni = path.join(roadDir, roadAniName);
  if (opts.roadAni !== false) writeFileSync(roadAni, Buffer.from('ANI-FAKE', 'ascii'));
  const allPar = path.join(runDir, 'LastRun_all.par');
  if (opts.allPar !== false) {
    writeFileSync(
      allPar,
      [
        'PARSFILE',
        `ENTER_PARSFILE Roads\\3D_Road\\${roadAniName}`,
        'ENTER_PARSFILE Procedures\\Proc_fixture.par',
        'END',
        '',
      ].join('\r\n'),
      'utf8',
    );
  }

  const templatePath = path.join(runsDir, 'animator.par');
  const template = [
    'PARSFILE',
    'search_path_append .',
    `search_path_append ${datadir}\\`,
    'search_path_append C:\\Program Files (x86)\\CarSim2022.1_Prog\\Resources\\',
    'search_path_append C:\\Program Files (x86)\\CarSim2022.1_Prog\\',
    'set_run_slot 0',
    `DATASET ${vsFile}`,
    `PARSFILE ${runPar}`,
    'LIVE_SERVER_REMOVE_ALL',
    'SET_PATH_COLOR 1 1 1',
    'DISPLAY OFF',
    'END',
    '',
  ].join('\r\n');
  // template:false 模拟「CarSim 把共享模板删了」；templateText 模拟「被改写成残片」
  if (opts.template !== false) {
    writeFileSync(templatePath, opts.templateText || template, 'utf8');
  }

  if (opts.complete !== false) {
    if (opts.csv !== false) {
      writeFileSync(path.join(runDir, 'LastRun.csv'), 'Time,AAx,AVy\n0,0,0\n1,0.1,0.2\n', 'utf8');
    }
    writeFileSync(path.join(runDir, 'LastRun_log.txt'), opts.log || COMPLETE_LOG, 'utf8');
    writeFileSync(path.join(runDir, 'LastRun_end.par'), 'TSTEP 0.0005 ; s\r\nEND\r\n', 'utf8');
  }

  return {
    root, datadir, runsDir, resultsDir, artifactsDir, runId, runDir,
    vsFile, vsbFile, runPar, templatePath, allPar, roadAniName, roadAni,
  };
}
