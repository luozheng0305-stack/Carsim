/**
 * t23：carsim_publish_run + carsim_open_gui(showRunId/showName) 的 MCP 适配层测试。
 *
 * - 用 test/mcp/fixtures/publish-root 的桩 core/library + gui/browser + gui/state 断言调用映射与顺序；
 * - 模块缺失（empty-root）→ CARSIM_NOT_READY；
 * - 末尾一条用**真实** core/library.mjs 在 os.tmpdir 假库上跑通发布（不触碰真实 DATADIR）；
 * - 需要改写 CARSIM_MCP_MODULE_ROOT，故 test/mcp/index.js 用独立子进程运行本文件。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLISH_ROOT = path.join(HERE, 'fixtures', 'publish-root');
const EMPTY_ROOT = path.join(HERE, 'fixtures', 'empty-root');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-publish-'));
const DATA = path.join(tmp, 'data');
fs.mkdirSync(path.join(DATA, 'Runs'), { recursive: true });
const RECORD = path.join(tmp, 'record.json');

const ENV_KEYS = [
  'CARSIM_MCP_MODULE_ROOT',
  'CARSIM_MCP_ARTIFACTS',
  'CARSIM_MCP_LOCK_DIR',
  'CARSIM_MCP_WORK_DIR', // cfg.workDir（发布清单 published.json 落这里）——必须指向 tmp，绝不能写共享的 %LOCALAPPDATA%\carsim-mcp
  'CARSIM_MCP_DISABLE_GUI',
  'CARSIM_TEST_RECORD',
  'CARSIM_TEST_BROWSER_RUNNING',
  'CARSIM_TEST_PUBLISH_FAIL',
  // t26：cfg.dataDir 的来源（默认库）；publishTest 默认清空，确保用例不串到真实 DATADIR
  'CARSIM_DATA_DIR',
  'CARSIM_DATADIR',
];
const ORIGINAL_ENV = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

const { callTool, listTools } = await import('../../src/mcp/dispatch.mjs');
const { resetModuleCache } = await import('../../src/mcp/modules.mjs');
const { resetConfigCache } = await import('../../src/mcp/config.mjs');
const { RUN_ID_RE } = await import('../../src/mcp/paths.mjs');

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function applyEnv(env) {
  for (const key of ENV_KEYS) {
    if (env[key] === undefined) delete process.env[key];
    else process.env[key] = env[key];
  }
  resetModuleCache();
  resetConfigCache();
}

function readRecord() {
  if (!fs.existsSync(RECORD)) return [];
  return JSON.parse(fs.readFileSync(RECORD, 'utf8'));
}

function resetRecord() {
  if (fs.existsSync(RECORD)) fs.unlinkSync(RECORD);
}

const parse = (result) => JSON.parse(result.content[0].text);

/**
 * 每个用例：进入时设桩模块根 + 临时 artifacts/locks + 记录文件；退出时原样还原。
 * @param {string} name
 * @param {Function} fn
 * @param {{root?:string}} [opts]
 */
function publishTest(name, fn, opts = {}) {
  return test(name, async (t) => {
    const saved = snapshotEnv();
    resetRecord();
    applyEnv({
      CARSIM_MCP_MODULE_ROOT: opts.root ?? PUBLISH_ROOT,
      CARSIM_MCP_ARTIFACTS: path.join(tmp, 'artifacts'),
      CARSIM_MCP_LOCK_DIR: path.join(tmp, 'locks'),
      CARSIM_MCP_WORK_DIR: path.join(tmp, 'work'),
      CARSIM_TEST_RECORD: RECORD,
      ...(opts.env || {}),
    });
    try {
      return await fn(t);
    } finally {
      resetRecord();
      applyEnv(saved);
    }
  });
}

// ---------- 工具表 ----------

test('tools/list 含 17 个工具：publish_run 必填 runId，open_gui 暴露 showRunId/showName', () => {
  const listed = listTools();
  assert.equal(listed.length, 17);
  const byName = new Map(listed.map((entry) => [entry.name, entry]));
  assert.ok(byName.has('carsim_publish_run'), '缺少 carsim_publish_run');

  const publish = byName.get('carsim_publish_run');
  assert.deepEqual(publish.inputSchema.required, ['runId']);
  assert.equal(publish.inputSchema.properties.runId.pattern, RUN_ID_RE.source);
  assert.ok(publish.inputSchema.properties.name, 'publish_run 缺少 name 参数');
  assert.equal(publish.inputSchema.properties.signal, undefined);

  const openGui = byName.get('carsim_open_gui');
  assert.ok(openGui.inputSchema.properties.showRunId, 'open_gui 缺少 showRunId');
  assert.ok(openGui.inputSchema.properties.showName, 'open_gui 缺少 showName');
  assert.equal(JSON.stringify(openGui.inputSchema).includes('"signal"'), false);

  for (const entry of listed) {
    assert.match(entry.description, /什么时候用/, `${entry.name} 描述缺少「什么时候用」`);
    assert.match(entry.description, /写入/, `${entry.name} 描述缺少「写入」说明`);
  }
});

// ---------- carsim_publish_run ----------

publishTest('publish_run 成功：映射 core 返回值并透传 runId/name', async () => {
  const result = await callTool('carsim_publish_run', {
    runId: 'Run_base',
    name: 'Agent Demo 1',
    datadir: DATA,
  });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.name, 'Agent Demo 1');
  assert.equal(payload.runDataset.id, 'Run_base_pub');
  assert.equal(payload.runDataset.dataSet, 'Agent Demo 1');
  assert.equal(payload.runDataset.category, 'Agent');
  assert.equal(payload.runDataset.library, 'CarSim Run Control');
  assert.equal(payload.runDataset.fileId, 'Run_base_pub');
  assert.equal(payload.datasets.length, 1);
  assert.deepEqual(payload.warnings, []);

  const calls = readRecord();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'publishRunToLibrary');
  assert.equal(calls[0].runId, 'Run_base');
  assert.deepEqual(calls[0].opts, { name: 'Agent Demo 1' });
  assert.equal(path.resolve(calls[0].dataDir).toLowerCase(), path.resolve(DATA).toLowerCase());
});

publishTest('publish_run 省略 name：opts 不传 name，沿用 core 默认名 Agent <runId>', async () => {
  const result = await callTool('carsim_publish_run', { runId: 'Run_base', datadir: DATA });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.name, 'Agent Run_base');
  assert.equal(payload.runDataset.dataSet, 'Agent Run_base');
  const calls = readRecord();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].opts, {});
});

publishTest('publish_run 参数校验：缺失/非法 runId、非 ASCII name、反引号、全空白、未知键', async () => {
  const cases = [
    ['缺失 runId', {}, /runId/],
    ['非法 runId', { runId: 'bad id' }, /runId/],
    ['runId 路径穿越', { runId: 'Run_../x' }, /runId/],
    ['中文 name', { runId: 'Run_x', name: '中文名' }, /ASCII/],
    ['反引号 name', { runId: 'Run_x', name: 'a`b' }, /反引号/],
    ['全空白 name', { runId: 'Run_x', name: '   ' }, /空白/],
    ['未知键', { runId: 'Run_x', foo: 1 }, /foo/],
  ];
  for (const [label, args, messageRe] of cases) {
    const result = await callTool('carsim_publish_run', args);
    assert.equal(result.isError, true, `${label} 应失败`);
    const payload = parse(result);
    assert.equal(payload.ok, false, label);
    assert.equal(payload.code, 'CARSIM_ARG_INVALID', `${label}: ${payload.message}`);
    assert.match(payload.message, messageRe, `${label} 的错误信息：${payload.message}`);
    assert.ok(payload.hint, `${label} 缺少 hint`);
  }
  assert.deepEqual(readRecord(), [], '参数校验失败时不应触达 core/library');
});

publishTest(
  'publish_run 模块缺失（empty-root）→ CARSIM_NOT_READY',
  async () => {
    const result = await callTool('carsim_publish_run', { runId: 'Run_base', datadir: DATA });
    assert.equal(result.isError, true);
    const payload = parse(result);
    assert.equal(payload.code, 'CARSIM_NOT_READY');
    assert.ok(payload.hint);
  },
  { root: EMPTY_ROOT },
);

publishTest('publish_run core 抛 NOT_FOUND → 结构化错误带 hint（不崩）', async () => {
  const result = await callTool('carsim_publish_run', { runId: 'Run_missing', datadir: DATA });
  assert.equal(result.isError, true);
  const payload = parse(result);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'CARSIM_NOT_FOUND');
  assert.match(payload.message, /Run Control 数据集不存在/);
  assert.match(payload.hint, /carsim_run/);
  assert.equal(payload.detail.runId, 'Run_missing');
  assert.equal(readRecord().length, 1);
}, { env: { CARSIM_TEST_PUBLISH_FAIL: '1' } });

// ---------- carsim_open_gui(showRunId/showName) ----------

publishTest('open_gui(showRunId+showName)：顺序 isBrowserRunning → publish → prepareGui → launchBrowser', async () => {
  const result = await callTool('carsim_open_gui', {
    showRunId: 'Run_base',
    showName: 'Agent Demo',
    datadir: DATA,
  });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.pid, 4242);
  assert.equal(payload.reused, false);
  assert.equal(payload.datadir, DATA, 'datadir 必须是入参回显');
  assert.equal(path.resolve(payload.effectiveDatadir).toLowerCase(), path.resolve(DATA).toLowerCase());
  assert.equal(payload.showRunId, 'Run_base');
  assert.equal(payload.indexRebuildExpected, true);
  assert.equal(payload.published.runDataset.id, 'Run_base_pub');
  assert.equal(payload.published.runDataset.dataSet, 'Agent Demo');
  assert.equal(payload.published.datasets.length, 1);
  assert.deepEqual(payload.published.warnings, []);
  assert.ok(Array.isArray(payload.warnings) && payload.warnings.length === 1, '应带 gui 索引重建 warning');

  const calls = readRecord();
  assert.deepEqual(
    calls.map((c) => c.fn),
    ['isBrowserRunning', 'publishRunToLibrary', 'prepareGuiForDataset', 'launchBrowser'],
  );
  assert.equal(calls[1].runId, 'Run_base');
  assert.deepEqual(calls[1].opts, { name: 'Agent Demo' });
  assert.equal(calls[2].runDatasetId, 'Run_base_pub');
});

publishTest('open_gui(showRunId) 不带 showName：publish opts 为空，默认名 Agent <runId>', async () => {
  const result = await callTool('carsim_open_gui', { showRunId: 'Run_base', datadir: DATA });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.showRunId, 'Run_base');
  assert.equal(payload.published.runDataset.dataSet, 'Agent Run_base');
  const calls = readRecord();
  assert.deepEqual(
    calls.map((c) => c.fn),
    ['isBrowserRunning', 'publishRunToLibrary', 'prepareGuiForDataset', 'launchBrowser'],
  );
  assert.deepEqual(calls[1].opts, {});
});

publishTest(
  'open_gui(showRunId) 且 CarSim 在跑 → CARSIM_BUSY（detail.pid + 关闭窗口 hint），不发布不改 gui.state',
  async () => {
    const result = await callTool('carsim_open_gui', { showRunId: 'Run_base', datadir: DATA });
    assert.equal(result.isError, true);
    const payload = parse(result);
    assert.equal(payload.ok, false);
    assert.equal(payload.code, 'CARSIM_BUSY');
    assert.equal(payload.detail.pid, 4321);
    assert.equal(payload.detail.showRunId, 'Run_base');
    assert.match(payload.hint, /请先关闭 CarSim 窗口再重试/);
    assert.deepEqual(readRecord().map((c) => c.fn), ['isBrowserRunning']);
  },
  { env: { CARSIM_TEST_BROWSER_RUNNING: '1' } },
);

// t26 / t25-F1：cfg 里的默认库（env）与入参 datadir 不同时，GUI 整条链路必须用入参那个库
publishTest(
  'open_gui(showRunId, datadir=X)：cfg.dataDir 与之不同时 isBrowserRunning/publish/launch 仍统一走 X',
  async () => {
    const result = await callTool('carsim_open_gui', { showRunId: 'Run_base', datadir: DATA });
    assert.equal(result.isError, false, result.content[0].text);
    const payload = parse(result);
    assert.equal(payload.ok, true);
    assert.equal(path.resolve(payload.effectiveDatadir).toLowerCase(), path.resolve(DATA).toLowerCase());
    const calls = readRecord();
    assert.deepEqual(
      calls.map((c) => c.fn),
      ['isBrowserRunning', 'publishRunToLibrary', 'prepareGuiForDataset', 'launchBrowser'],
    );
    for (const c of calls) {
      assert.equal(
        path.resolve(c.dataDir).toLowerCase(),
        path.resolve(DATA).toLowerCase(),
        `${c.fn} 未使用入参 datadir（F1 回落到 cfg 默认库）`,
      );
    }
    assert.match(payload.args.join(' '), new RegExp(path.basename(DATA), 'i'), 'launchBrowser 的 -p 必须是 X');
  },
  { env: { CARSIM_DATA_DIR: path.join(tmp, 'bogus-default-library') } },
);

publishTest(
  'open_gui(showRunId) 且 CarSim 在跑：isBrowserRunning 按入参库过滤，BUSY 的 detail.datadir 回显入参',
  async () => {
    const result = await callTool('carsim_open_gui', { showRunId: 'Run_base', datadir: DATA });
    assert.equal(result.isError, true);
    const payload = parse(result);
    assert.equal(payload.code, 'CARSIM_BUSY');
    assert.equal(path.resolve(payload.detail.datadir).toLowerCase(), path.resolve(DATA).toLowerCase());
    const calls = readRecord();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].fn, 'isBrowserRunning');
    assert.equal(path.resolve(calls[0].dataDir).toLowerCase(), path.resolve(DATA).toLowerCase());
  },
  { env: { CARSIM_TEST_BROWSER_RUNNING: '1', CARSIM_DATA_DIR: path.join(tmp, 'bogus-default-library') } },
);

publishTest('open_gui(showRunId) 发布失败 → 错误透传，且不 prepareGui / 不 launch', async () => {
  const result = await callTool('carsim_open_gui', { showRunId: 'Run_missing', datadir: DATA });
  assert.equal(result.isError, true);
  const payload = parse(result);
  assert.equal(payload.code, 'CARSIM_NOT_FOUND');
  assert.match(payload.hint, /carsim_run/);
  assert.deepEqual(readRecord().map((c) => c.fn), ['isBrowserRunning', 'publishRunToLibrary']);
}, { env: { CARSIM_TEST_PUBLISH_FAIL: '1' } });

publishTest('open_gui 参数校验：showName 不能单独给；showRunId 走统一 runId 正则', async () => {
  const onlyName = await callTool('carsim_open_gui', { showName: 'Agent Demo', datadir: DATA });
  assert.equal(onlyName.isError, true);
  assert.equal(parse(onlyName).code, 'CARSIM_ARG_INVALID');
  assert.match(parse(onlyName).hint, /showRunId/);

  const badRun = await callTool('carsim_open_gui', { showRunId: 'bad id', datadir: DATA });
  assert.equal(badRun.isError, true);
  assert.equal(parse(badRun).code, 'CARSIM_ARG_INVALID');

  const badName = await callTool('carsim_open_gui', {
    showRunId: 'Run_base',
    showName: '中文名',
    datadir: DATA,
  });
  assert.equal(badName.isError, true);
  assert.equal(parse(badName).code, 'CARSIM_ARG_INVALID');
  assert.deepEqual(readRecord(), []);
});

publishTest('open_gui 不带 showRunId：保持原行为（不探测是否在跑、不发布、不写 gui.state）', async () => {
  const result = await callTool('carsim_open_gui', { datadir: DATA });
  assert.equal(result.isError, false, result.content[0].text);
  const payload = parse(result);
  assert.equal(payload.ok, true);
  assert.equal(payload.pid, 4242);
  assert.equal(payload.datadir, DATA);
  assert.equal('showRunId' in payload, false);
  assert.equal('published' in payload, false);
  assert.equal('indexRebuildExpected' in payload, false);
  assert.deepEqual(readRecord().map((c) => c.fn), ['launchBrowser']);
});

// ---------- 真实 core/library.mjs（临时假库） ----------

test('真实 core：publish_run 在临时假库生成新 Run Control（不触碰真实 DATADIR）', async () => {
  const saved = snapshotEnv();
  const lib = path.join(tmp, 'real-lib');
  fs.mkdirSync(path.join(lib, 'Runs'), { recursive: true });
  fs.mkdirSync(path.join(lib, 'Results'), { recursive: true });
  const src = [
    'PARSFILE',
    '#FullDataName RunControl`Mini Run`Demo',
    '#Library : RunControl',
    '#DataSet : Mini Run',
    '#Category: Demo',
    '#FileID  : Run_mini',
    'TSTOP 10',
    'TSTEP 0.0005',
    'END',
  ].join('\r\n');
  fs.writeFileSync(path.join(lib, 'Runs', 'Run_mini.par'), Buffer.from(`${src}\r\n`, 'latin1'));

  applyEnv({
    CARSIM_MCP_ARTIFACTS: path.join(tmp, 'real-artifacts'),
    CARSIM_MCP_LOCK_DIR: path.join(tmp, 'real-locks'),
    CARSIM_MCP_WORK_DIR: path.join(tmp, 'real-work'),
  });
  try {
    const result = await callTool('carsim_publish_run', {
      runId: 'Run_mini',
      name: 'Agent Real Check',
      datadir: lib,
    });
    assert.equal(result.isError, false, result.content[0].text);
    const payload = parse(result);
    assert.equal(payload.ok, true);
    assert.equal(payload.name, 'Agent Real Check');
    assert.equal(payload.runDataset.library, 'CarSim Run Control');
    assert.equal(payload.runDataset.category, 'Agent');
    assert.equal(payload.runDataset.dataSet, 'Agent Real Check');
    assert.match(payload.runDataset.id, /^Run_[0-9a-f-]{36}$/);
    const newFile = path.join(lib, 'Runs', `${payload.runDataset.id}.par`);
    assert.ok(fs.existsSync(newFile), `未生成新 Run Control：${newFile}`);
    const text = fs.readFileSync(newFile, 'utf8');
    assert.match(text, /#DataSet : Agent Real Check/);
    assert.match(text, /#Category: Agent/);
    assert.equal(fs.existsSync(path.join(lib, 'Runs', 'Run_mini.par')), true, '原 run 文件必须保留');
  } finally {
    applyEnv(saved);
  }
});
