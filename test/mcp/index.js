/**
 * 聚合入口：让 `node --test test/mcp`（目录参数）也能跑全套测试。
 *
 * Node 24 把 `--test` 的位置参数当 glob 处理，直接给目录会尝试 require 该目录；
 * 这里提供 index.js 兜住目录解析，再显式 import 每个测试文件（node:test 会注册它们）。
 * 用 glob 运行（`node --test "test/mcp/*.test.mjs"`）时不会经过本文件。
 *
 * 两个「桩环境」套件（dispatch / sweep）用**独立子进程**跑：它们把
 * CARSIM_MCP_MODULE_ROOT 指向 fixtures/stub-root 并改写 process.env，而 node:test
 * 在同一进程里并发执行不同文件的用例时，这份全局环境会漏给真数据用例（曾出现
 * 6 条 parammap + 1 条 sweep-real 假红灯）。子进程隔离后覆盖不减，也不再串味。
 *
 * 子进程要清掉 NODE_TEST_CONTEXT，否则 node:test 会把嵌套的 run() 判为递归调用
 * 并直接跳过（Warning: node:test run() is being called recursively ... skipping）。
 *
 * gui-e2e / cosim-e2e 自带门禁：模块未就绪或桌面没有 CarSim 进程时自动 skip，
 * 真实联合仿真还需 CARSIM_E2E=1。
 */
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import './result.test.mjs';
import './locks.test.mjs';
import './tools.test.mjs';
import './protocol.test.mjs';
import './parammap.test.mjs';
import './sweep-real.test.mjs';
import './watch-explain.test.mjs';
import './gui-e2e.mjs';
import './cosim-e2e.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

/** 在独立子进程里跑一个测试文件，避免桩环境串味；返回子进程输出。 */
function runIsolated(file, minPass) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test', path.join(HERE, file)], { cwd: ROOT, encoding: 'utf8', env });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.equal(result.status, 0, `${file} 子进程失败：\n${output.slice(-4000)}`);
  const passed = /ℹ pass (\d+)/.exec(output);
  assert.ok(passed && Number(passed[1]) >= minPass, `${file} 用例数不足（${passed?.[1] ?? 'n/a'}）：\n${output.slice(-1200)}`);
  return output;
}

test('dispatch 适配层（独立子进程，避免桩环境串味）', { timeout: 180_000 }, () => {
  runIsolated('dispatch.test.mjs', 16);
});

test('sweep 归一/分组/探针（独立子进程，避免桩环境串味）', { timeout: 180_000 }, () => {
  runIsolated('sweep.test.mjs', 9);
});

test('publish_run / open_gui(showRunId)（独立子进程，避免桩环境串味）', { timeout: 180_000 }, () => {
  runIsolated('publish.test.mjs', 13);
});
