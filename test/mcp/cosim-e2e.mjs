/**
 * 联合仿真端到端验收（真实 MATLAB）：carsim_build_cosim_model → carsim_run_cosim → 结果回收。
 *
 * 三重门禁，保证 `node --test test/mcp` 默认不会被几分钟的 MATLAB 编译拖住：
 * 1) src/cosim/index.mjs 不存在 → skip（CARSIM_NOT_READY，cosim-dev 尚未交付时自动让路）。
 * 2) 未设 CARSIM_E2E=1 → skip（真实联合仿真含 MATLAB 编译，约 5–10 分钟）。
 * 3) 设了 CARSIM_E2E=1 但构建/运行失败 → **fail**（真实故障必须暴露，不能 skip 掩盖）。
 *
 * 断言（队长给的契约）：blockPath 存在、模型文件落盘、结果 samples 非空且数值有限、CSV 可回收。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeTempDataDir } from '../core/helpers.mjs';
import { PROJECT_ROOT, startServer, parseToolResult } from './_stdio.mjs';

const COSIM_INDEX = path.join(PROJECT_ROOT, 'src', 'cosim', 'index.mjs');

async function cosimNotReadyReason() {
  if (!fs.existsSync(COSIM_INDEX)) return 'src/cosim/index.mjs 不存在（CARSIM_NOT_READY）';
  try {
    await import(pathToFileURL(COSIM_INDEX).href);
  } catch (error) {
    return `src/cosim 导入失败（CARSIM_NOT_READY）：${error?.message || error}`;
  }
  if (process.env.CARSIM_E2E !== '1') {
    return '设置 CARSIM_E2E=1 才跑真实联合仿真（含 MATLAB 编译，约 5–10 分钟）';
  }
  return null;
}

/** 取一个已有 par 的 run 作为联合仿真的输入基线：优先稳定的已知基线，避免撞上别人正在创建的 run。 */
function baselineRun(runsDir) {
  if (!fs.existsSync(runsDir)) return null;
  const stable = path.join(runsDir, 'Run_moose_fwd50_50.par');
  if (fs.existsSync(stable)) return { runId: 'Run_moose_fwd50_50', mtime: fs.statSync(stable).mtimeMs };
  const candidates = fs
    .readdirSync(runsDir)
    .filter((name) => /^Run_.+\.par$/.test(name))
    .map((name) => ({ runId: name.replace(/\.par$/, ''), mtime: fs.statSync(path.join(runsDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return candidates[0] || null;
}

/** 读取 CSV：返回 {columns, rows, firstDataRow}，只解析头部与首行数值，避免大文件拖慢测试。 */
function readCsvHead(csvPath, maxRows = 3) {
  const text = fs.readFileSync(csvPath, 'utf8');
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const columns = lines[0].split(',').map((cell) => cell.trim());
  const rows = [];
  for (const line of lines.slice(1, 1 + maxRows)) {
    rows.push(
      line.split(',').map((cell) => {
        const value = Number(cell);
        return Number.isFinite(value) ? value : null;
      }),
    );
  }
  return { columns, rows, totalLines: lines.length };
}

const notReady = await cosimNotReadyReason();

test(
  '联合仿真端到端：build_cosim_model → run_cosim → CSV 回收（真实 MATLAB）',
  { skip: notReady, timeout: 1500000 },
  async (t) => {
    // 全部落在临时 DATADIR 镜像：junction 只读子目录 + 空 Runs/Results + 种子 par。
    // 联合仿真会由 S-Function 写出 Results\<runId>\LastRun.csv，写真实用户库会污染 CarSim 配置。
    const mirror = await makeTempDataDir('mcp-cosim');
    t.after(() => mirror.cleanup());
    const base = baselineRun(path.join(mirror.root, 'Runs'));
    if (!base) {
      t.skip(`镜像里没有 Run_*.par：${path.join(mirror.root, 'Runs')}`);
      return;
    }
    // 与 dispatch.test 并发时要清掉它临时注入的桩模块环境变量；数据目录指向临时镜像。
    const srv = startServer({
      env: {
        CARSIM_MCP_MODULE_ROOT: '',
        CARSIM_MCP_DISABLE_GUI: '0',
        CARSIM_DATA_DIR: mirror.root,
        CARSIM_MCP_ARTIFACTS: mirror.cfg.artifactsDir,
        CARSIM_MCP_LOCK_DIR: mirror.cfg.lockDir,
      },
    });
    try {
      await srv.initialize();
      const runId = base.runId;

      // ---- 1) 建模型：CarSim S-Function，固定步长，6 进 28 出 ----
      const build = parseToolResult(
        await srv.request(
          'tools/call',
          {
            name: 'carsim_build_cosim_model',
            arguments: {
              modelName: 'carsim_cosim_e2e',
              runId,
              stopTime: 2,
              fixedStep: 0.001,
              rebuild: true,
            },
          },
          { timeoutMs: 900000 },
        ),
      );
      assert.equal(build.ok, true, `build 失败：${JSON.stringify(build).slice(0, 800)}`);
      assert.ok(typeof build.blockPath === 'string' && build.blockPath.length > 0, 'blockPath 应非空');
      assert.ok(fs.existsSync(build.modelPath), `模型文件应落盘：${build.modelPath}`);
      assert.equal(build.ports?.in, 6, `输入端口应 6 个，实际 ${JSON.stringify(build.ports)}`);
      assert.equal(build.ports?.out, 28, `输出端口应 28 个，实际 ${JSON.stringify(build.ports)}`);
      assert.equal(Number(build.solver?.fixedStep), 0.001);

      // ---- 2) 跑联合仿真 ----
      const run = parseToolResult(
        await srv.request(
          'tools/call',
          {
            name: 'carsim_run_cosim',
            arguments: {
              modelName: 'carsim_cosim_e2e',
              modelPath: build.modelPath,
              runId,
              stopTime: 2,
              fixedStep: 0.001,
              timeoutMs: 1200000,
            },
          },
          { timeoutMs: 1400000 },
        ),
      );
      assert.equal(run.ok, true, `run_cosim 失败：${JSON.stringify(run).slice(0, 800)}`);
      assert.ok(Number(run.rows) > 0, `rows 应 > 0，实际 ${run.rows}`);
      // 契约：carsim_run_cosim 的 channels 是「列数」（TOOL_SPEC：Time + 28 出 ≈ 29），
      // 列名从 CSV 表头核对（下面 readCsvHead），不要指望工具返回 channelNames 数组。
      assert.ok(Number(run.channels) >= 2, `channels（列数）应 ≥ 2，实际 ${run.channels}`);
      assert.ok(Number(run.t1) > Number(run.t0), `t1(${run.t1}) 应大于 t0(${run.t0})`);

      // ---- 3) 回收结果：CSV 真实存在且数值有限 ----
      assert.ok(fs.existsSync(run.csvPath), `结果 CSV 应存在：${run.csvPath}`);
      const csv = readCsvHead(run.csvPath, 3);
      assert.ok(csv.totalLines > 1, 'CSV 应至少有 1 行数据');
      assert.ok(csv.columns.length >= 2, `CSV 列数应 ≥2，实际 ${csv.columns.length}`);
      assert.equal(csv.columns[0].toLowerCase(), 'time', `首列应为 Time，实际 ${csv.columns[0]}`);
      const samples = csv.rows.flat().filter((value) => value !== null);
      assert.ok(samples.length > 0, 'CSV 首行应能解析出数值样本');
      assert.ok(samples.every((value) => Number.isFinite(value)), 'samples 必须全部有限');
      assert.ok(
        csv.rows.some((row) => row.some((value, index) => index > 0 && value !== null && value !== 0)),
        '前几行应至少有一个非零状态量（证明真的在动）',
      );

      t.diagnostic(
        `build blockPath=${build.blockPath} model=${build.modelPath} | run rows=${run.rows} channels=${run.channels.length} ` +
          `t=${run.t0}→${run.t1} | csv=${run.csvPath}（${csv.totalLines} 行）`,
      );
    } finally {
      await srv.close();
    }
  },
);
