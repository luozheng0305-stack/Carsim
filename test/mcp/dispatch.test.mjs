/**
 * 适配层调度测试：用 test/mcp/fixtures 里的桩 core/gui 模块验证
 * 参数校验、模块动态加载、互斥、超时、取消、GUI 工具与错误信封。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUB_ROOT = path.join(HERE, 'fixtures', 'stub-root');
const EMPTY_ROOT = path.join(HERE, 'fixtures', 'empty-root');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-dispatch-'));
const DATA = path.join(tmp, 'data');

// 环境变量只在「单个 dispatch 测试执行期间」有效。
// `node --test test/mcp` 会把 index.js 里的所有测试文件放在同一进程，且 node:test 的
// 顶层 before()/after() 是**根作用域**钩子（会影响 parammap / sweep 真数据用例），
// 所以改成给每个 dispatch 测试包一层：进入时设桩环境，退出时原样还原。
const ENV_KEYS = ['CARSIM_MCP_MODULE_ROOT', 'CARSIM_MCP_ARTIFACTS', 'CARSIM_MCP_LOCK_DIR', 'CARSIM_MCP_DISABLE_GUI'];
const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

const { callTool, runTool, listTools, guiDisabled } = await import('../../src/mcp/dispatch.mjs');
const { resetModuleCache } = await import('../../src/mcp/modules.mjs');

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function applyEnv(env) {
  for (const key of ENV_KEYS) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  resetModuleCache();
}

function restoreEnv() {
  applyEnv(ORIGINAL_ENV);
}

function setStubEnv() {
  applyEnv({
    CARSIM_MCP_MODULE_ROOT: STUB_ROOT,
    CARSIM_MCP_ARTIFACTS: path.join(tmp, 'artifacts'),
    CARSIM_MCP_LOCK_DIR: path.join(tmp, 'locks'),
  });
}

const stubTest = (name, fn) =>
  test(name, async (t) => {
    const saved = snapshotEnv();
    setStubEnv();
    try {
      return await fn(t);
    } finally {
      applyEnv(saved);
    }
  });

const parse = (result) => JSON.parse(result.content[0].text);

fs.mkdirSync(path.join(DATA, 'Runs'), { recursive: true });
for (const runId of ['Run_a', 'Run_b']) {
  fs.writeFileSync(
    path.join(DATA, 'Runs', `${runId}.par`),
    ['PARSFILE RunControl', 'CATEGORY RunControl', 'TSTOP 10', 'TSTEP 0.0005', 'END'].join('\r\n'),
  );
}

// ---------- 基础工具 ----------

stubTest('list_datasets：kind 映射为 Runs 目录并返回数据集', async () => {
  const result = await callTool('carsim_list_datasets', { kind: 'Run', datadir: DATA });
  assert.equal(result.isError, false);
  const payload = parse(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.kind, 'Run');
  assert.ok(payload.datasets.length >= 1);
  assert.equal(typeof payload.truncated, 'boolean');
});

stubTest('read_par：读 run par 并归一化 entries', async () => {
  const result = await callTool('carsim_read_par', { runId: 'Run_a', datadir: DATA });
  assert.equal(result.isError, false);
  const payload = parse(result);
  assert.equal(payload.format, 'par');
  assert.ok(payload.lineCount >= 5);
  assert.equal(payload.entries[0].name, 'TSTOP');
  assert.equal(payload.identity.title, 'stub dataset');
});

stubTest('get_params：数值字段同时给 value 与 numericValue', async () => {
  const result = await callTool('carsim_get_params', {
    runId: 'Run_a',
    names: ['TSTOP'],
    datadir: DATA,
  });
  assert.equal(result.isError, false);
  const payload = parse(result);
  assert.equal(payload.source, 'run');
  assert.equal(payload.params[0].name, 'TSTOP');
  assert.equal(payload.params[0].value, '10');
  assert.equal(payload.params[0].numericValue, 10);
});

stubTest('build_simfile：返回 22 行文本预览', async () => {
  const result = await callTool('carsim_build_simfile', { runId: 'Run_a', datadir: DATA });
  assert.equal(result.isError, false);
  const payload = parse(result);
  assert.equal(payload.lineCount, 22);
  assert.match(payload.textPreview, /SIMFILE/);
});

// ---------- 运行 / 互斥 / 超时 / 取消 ----------

stubTest('carsim_run 成功路径（桩 solver）', async () => {
  process.env.CARSIM_STUB_SOLVER_DELAY_MS = '0';
  const result = await callTool('carsim_run', { runId: 'Run_b', datadir: DATA });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.exitCode, 0);
  assert.equal(payload.status.stopTime, 10);
  assert.match(payload.artifacts.csv, /Run_b/);
  assert.ok(fs.existsSync(path.join(DATA, 'Results', 'Run_b', 'LastRun.csv')));
});

stubTest('并发两次 carsim_run → 第二个 CARSIM_BUSY', async () => {
  process.env.CARSIM_STUB_SOLVER_DELAY_MS = '400';
  const [first, second] = await Promise.all([
    callTool('carsim_run', { runId: 'Run_b', datadir: DATA }),
    callTool('carsim_run', { runId: 'Run_b', datadir: DATA }),
  ]);
  const results = [first, second];
  const busy = results.filter((item) => item.isError === true);
  const ok = results.filter((item) => item.isError === false);
  assert.equal(busy.length, 1, `期望恰好一个 BUSY，实际 ${JSON.stringify(results.map((r) => r.content[0].text.slice(0, 80)))}`);
  assert.equal(ok.length, 1);
  const busyPayload = parse(busy[0]);
  assert.equal(busyPayload.code, 'CARSIM_BUSY');
  // 负例契约：BUSY 必须带 occupants（谁占着 DATADIR），否则 Agent 无法判断该等还是该换目录。
  assert.ok(Array.isArray(busyPayload.detail?.occupants), `BUSY 应带 detail.occupants，实际 ${JSON.stringify(busyPayload)}`);
  assert.ok(busyPayload.detail.occupants.length > 0, 'occupants 不应为空');
  assert.ok(busyPayload.detail.occupants.some((item) => item && item.tool === 'carsim_run'), 'occupants 应记录占锁工具名');
});

stubTest('超时 → CARSIM_TIMEOUT（外层宽限归零时按内层预算触发）', async () => {
  process.env.CARSIM_STUB_SOLVER_DELAY_MS = '3000';
  const result = await callTool(
    'carsim_run',
    { runId: 'Run_b', datadir: DATA, timeoutMs: 1000 },
    { deadlineGraceMs: 0 },
  );
  assert.equal(result.isError, true);
  const payload = parse(result);
  assert.ok(['CARSIM_TIMEOUT', 'CARSIM_CANCELLED'].includes(payload.code), payload.code);
});

stubTest('R2：外层 deadline = 内层预算 + grace，不再与内层同值抢答', async () => {
  // 桩求解器 6 s 内完成、且不理 signal：若外层仍等于内层（1 s），会被误杀成 TIMEOUT。
  process.env.CARSIM_STUB_SOLVER_DELAY_MS = '6000';
  const started = Date.now();
  const result = await callTool('carsim_run', { runId: 'Run_b', datadir: DATA, timeoutMs: 1000 });
  const elapsed = Date.now() - started;
  assert.equal(result.isError, false, parse(result).code);
  assert.ok(elapsed >= 5000, `外层过早抢答：${elapsed} ms`);
});

stubTest('AbortSignal 取消 → CARSIM_CANCELLED', async () => {
  process.env.CARSIM_STUB_SOLVER_DELAY_MS = '800';
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 80);
  const result = await callTool(
    'carsim_run',
    { runId: 'Run_b', datadir: DATA },
    { signal: controller.signal },
  );
  assert.equal(result.isError, true);
  assert.equal(parse(result).code, 'CARSIM_CANCELLED');
});

// ---------- GUI 工具族 ----------

stubTest('open_gui 立即返回 pid，不占锁', async () => {
  assert.equal(guiDisabled(), false);
  const result = await callTool('carsim_open_gui', { datadir: DATA });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.pid, 4242);
  assert.equal(payload.reused, false);
  assert.equal(payload.datadir, DATA);
});

stubTest('animate 返回 pid 与 par 路径（仅 vsFile，避免与 runId 互斥）', async () => {
  const vsFile = path.join(DATA, 'Results', 'Run_a', 'LastRun.vs');
  fs.mkdirSync(path.dirname(vsFile), { recursive: true });
  fs.writeFileSync(vsFile, 'ERD-STUB');
  const result = await callTool('carsim_animate', {
    vsFile,
    datadir: DATA,
  });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.pid, 5555);
  assert.ok(payload.parPath.endsWith('animator.par'));
});

stubTest('watch_results 透传 runs', async () => {
  const result = await callTool('carsim_watch_results', { datadir: DATA, timeoutMs: 1000 });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.runs[0].runId, 'Run_stub_watch');
});

stubTest('gui_status 解析进程与 -p 数据目录', async () => {
  const result = await callTool('carsim_gui_status', {});
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.processes.length, 1);
  assert.equal(payload.browser.running, true);
  assert.equal(payload.browser.count, 1);
  assert.ok(payload.browser.datadirs[0].toLowerCase().includes('carsim_data'));
});

stubTest('CARSIM_MCP_DISABLE_GUI=1 时 GUI 工具返回 CARSIM_NOT_READY', async () => {
  process.env.CARSIM_MCP_DISABLE_GUI = '1';
  try {
    assert.equal(guiDisabled(), true);
    const result = await callTool('carsim_open_gui', {});
    assert.equal(result.isError, true);
    assert.equal(parse(result).code, 'CARSIM_NOT_READY');
  } finally {
    delete process.env.CARSIM_MCP_DISABLE_GUI;
  }
});

// ---------- 模块缺失不崩 ----------

stubTest('core/gui 模块缺失 → CARSIM_NOT_READY（进程不崩）', async () => {
  process.env.CARSIM_MCP_MODULE_ROOT = EMPTY_ROOT;
  resetModuleCache();
  try {
    const list = await callTool('carsim_list_datasets', {});
    assert.equal(list.isError, true);
    assert.equal(parse(list).code, 'CARSIM_NOT_READY');
    assert.match(parse(list).hint, /core-dev/);

    const gui = await callTool('carsim_open_gui', {});
    assert.equal(gui.isError, true);
    assert.equal(parse(gui).code, 'CARSIM_NOT_READY');

    // 未知工具仍然正常报参数错误（说明服务器没挂）
    const unknown = await callTool('carsim_nope', {});
    assert.equal(parse(unknown).code, 'CARSIM_ARG_INVALID');
  } finally {
    process.env.CARSIM_MCP_MODULE_ROOT = STUB_ROOT;
    resetModuleCache();
  }
});

stubTest('tools/list 在模块全缺失时也能返回 17 个工具', () => {
  assert.equal(listTools().length, 17);
  assert.equal(typeof runTool, 'function');
});

// node:test 的顶层 after() 要等**所有**文件跑完才执行，所以还原必须落在一条普通 test 上：
// index.js 按文件顺序注册测试、按注册顺序执行，后面的 parammap / sweep 真数据用例
// 才能重新拿到真 core（否则会命中桩模块，出现一串「真数据」红灯）。
stubTest('收尾：还原 CARSIM_MCP_* 环境变量，后续真数据用例拿到真 core', () => {
  restoreEnv();
  assert.notEqual(process.env.CARSIM_MCP_MODULE_ROOT, STUB_ROOT);
  assert.notEqual(process.env.CARSIM_MCP_MODULE_ROOT, EMPTY_ROOT);
});
