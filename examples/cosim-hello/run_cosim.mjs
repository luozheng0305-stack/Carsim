/**
 * 最小实例：CarSim ↔ Simulink 联合仿真（6 入 28 出）。
 *
 * 用法（在项目根目录执行）：
 *   node examples/cosim-hello/run_cosim.mjs
 *   node examples/cosim-hello/run_cosim.mjs --stop 0.5 --rebuild
 *
 * 做三件事：
 *   1) buildModel  生成/复用 models\carsim_cosim.slx（Mux6 → CarSim S-Function → Demux28 → Terminator）
 *   2) runCosim    准备派生 run par + simfile，调 MATLAB 子进程 sim()，从磁盘回收结果
 *   3) 打印 rows / channels / 末值抽样，并给出 CSV 路径
 */

import path from 'node:path';
import process from 'node:process';

import { resolveConfig, PROJECT_ROOT } from '../../src/config.mjs';
import { buildModel, runCosim } from '../../src/cosim/index.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

const stopTime = Number(arg('stop', 0.5));
const rebuild = Boolean(arg('rebuild', false));

const cfg = resolveConfig();
console.log('[1/2] 构建模型 …');
const b = await buildModel(cfg, { rebuild, stopTime, runId: 'cosim_example' });
console.log(`  ok=${b.ok} model=${b.modelPath}`);
console.log(`  block=${b.blockPath} ports=${b.ports.in}进/${b.ports.out}出 fixedStep=${b.fixedStep} reused=${b.reused}`);
for (const w of b.warnings || []) console.log(`  warning: ${w}`);

if (!b.ok) {
  console.error('模型构建失败，终止。');
  process.exit(1);
}

console.log(`[2/2] 运行联合仿真（stopTime=${stopTime}s）…`);
const t0 = Date.now();
const r = await runCosim(cfg, { runId: 'cosim_example_run', stopTime, rebuild: false });
const wall = ((Date.now() - t0) / 1000).toFixed(1);

console.log(`  ok=${r.ok} status=${r.status} verdict=${r.verdict}`);
console.log(`  rows=${r.rows} channels=${r.channels} t0=${r.t0} t1=${r.t1} rtime=${r.rtime}`);
console.log(`  samples: ${Object.entries(r.sampleValues).map(([k, v]) => `${k}=${Number(v).toFixed(4)}`).join(' ')}`);
console.log(`  csv=${r.csvPath}`);
console.log(`  carsim log=${r.carsimLogPath}`);
console.log(`  matlab exit=${r.matlabExitCode} (teardown 崩溃码 ${-1073740940} 属已知可容错路径)`);
console.log(`  wall=${wall}s jobDir=${r.jobDir}`);
for (const w of r.warnings || []) console.log(`  warning: ${w}`);

console.log(
  r.ok
    ? `\n成功：${path.basename(PROJECT_ROOT)}\\models\\carsim_cosim.slx 跑出 ${r.rows} 行 × ${r.channels} 列。`
    : '\n失败：没有回收到达标的结果，请检查上面的 warnings / simError。',
);
process.exit(r.ok ? 0 : 1);
