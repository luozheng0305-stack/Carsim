/**
 * CarSim ↔ Simulink 联合仿真的 Node 封装（DESIGN §11 / §12.10）。
 *
 * 对外能力：
 *   prepareCosim / generateSimfileForCosim  生成 simfile + 派生 run par 闭包
 *   buildModel                              生成/重建 models\carsim_cosim.slx（6 入 28 出）
 *   runCosim                                一键 prepare→build→sim→回收结果
 *   collectCosimResults                     从磁盘回收 CSV 通道值（复用 core.readResults）
 *   runCosimSelftest / parseSelftestOutput  matlab -batch 自检
 *
 * 重要工程事实（实测，务必保留）：
 *  1. vs_sf.mexw64 在 MATLAB R2023b 下可用；但若 simfile 声明 PORTS_IMP/PORTS_EXP
 *     而 run par 没有对应数量的 I/O 通道数据集，mdlStart 会直接 access violation。
 *     因此 cosim 的 run par 必须带 Import(6)/Export(28)/Models:Simulink 三个派生数据集。
 *  2. 把 28 路 S-Function 输出接到 Outport 或开启输出记录会让 vs_sf 在 sim 过程中
 *     崩溃；默认开环（Terminator），结果只从 CarSim 的 LastRun.csv 取。
 *  3. S-Function teardown 会把 MATLAB 子进程带崩（0xC0000374 → int32 -1073740940），
 *     所以判定成功只看 CSV 行数>0 且通道数>0，退出码不作判据。
 *  4. SIMFILE 掩码参数拒绝非 ASCII 路径：工作目录自动 stage 到 ASCII 根
 *     （%LOCALAPPDATA%\CarsimMCP\stage 或 C:\carsim-mcp-artifacts），跑完复制回
 *     项目 artifacts（stage.mjs）。
 */

export {
  COSIM_ARTIFACT_ROOT,
  resolveCosimRoot,
  sanitizeRunId,
  newRunId,
  cosimJobDir,
  assertAsciiPath,
  portsFromSimfileText,
  extStepFromSimfileText,
} from './paths.mjs';

export { stagingRoots, pickStagingRoot, stageJobDir, mirrorJobArtifacts } from './stage.mjs';

export { runCosimFunction, DEFAULT_COSIM_TIMEOUT_MS } from './matlab.mjs';

export { prepareCosim, generateSimfileForCosim } from './simfile.mjs';

export { buildModel } from './build.mjs';

export { runCosim } from './run.mjs';

export {
  collectCosimResults,
  DEFAULT_SAMPLE_CHANNELS,
  TEARDOWN_CRASH_CODE,
} from './collect.mjs';

export { parseSelftestOutput, runCosimSelftest } from './selftest.mjs';
