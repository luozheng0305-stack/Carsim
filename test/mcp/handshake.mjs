#!/usr/bin/env node
/**
 * 手写 JSON-RPC 握手验收（不依赖 MCP SDK）。
 *
 * 直接运行：node test/mcp/handshake.mjs
 * 也可被 test/mcp/protocol.test.mjs import：runHandshake()。
 */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { startServer, parseToolResult } from './_stdio.mjs';
import { EXPECTED_TOOL_NAMES } from '../../src/mcp/tools/expected.mjs';

const line = (text) => process.stdout.write(`${text}\n`);

/**
 * @param {{quiet?:boolean}} [options]
 */
export async function runHandshake(options = {}) {
  const log = options.quiet ? () => {} : line;
  const server = startServer();
  const startedAt = Date.now();
  const checks = [];
  const check = (name, fn) => {
    const result = fn();
    checks.push(name);
    log(`  ✓ ${name}`);
    return result;
  };

  try {
    // 1) initialize
    const init = await server.initialize();
    check('initialize 返回 serverInfo.carsim-mcp', () => {
      assert.equal(init?.serverInfo?.name, 'carsim-mcp');
      assert.ok(init?.serverInfo?.version, '缺少 serverInfo.version');
      assert.ok(init?.capabilities?.tools, '缺少 capabilities.tools');
      assert.ok(init?.protocolVersion, '缺少 protocolVersion');
    });
    log(`  · protocolVersion=${init.protocolVersion} server=${init.serverInfo.name}@${init.serverInfo.version}`);

    // 2) tools/list
    const listed = await server.request('tools/list', {});
    const tools = listed?.tools ?? [];
    check('tools/list 返回 17 个工具', () => assert.equal(tools.length, 17));
    check('工具名集合与 docs/TOOL_SPEC.md 完全一致', () => {
      assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        [...EXPECTED_TOOL_NAMES].sort(),
      );
    });
    check('每个工具都有 description 与 object 型 inputSchema', () => {
      for (const tool of tools) {
        assert.equal(typeof tool.description, 'string');
        assert.ok(tool.description.length > 40, `${tool.name} 描述过短`);
        assert.equal(tool.inputSchema?.type, 'object', `${tool.name} inputSchema 不是 object`);
        assert.ok(!('signal' in (tool.inputSchema?.properties ?? {})), `${tool.name} 暴露了 signal`);
      }
    });
    log(`  · tools=${tools.length}（${tools.map((t) => t.name).join(',')}）`);

    // 3) tools/call：carsim_status
    const statusResult = await server.request('tools/call', { name: 'carsim_status', arguments: {} });
    check('tools/call carsim_status 成功', () => {
      assert.notEqual(statusResult?.isError, true, 'status 返回 isError');
    });
    const status = parseToolResult(statusResult);
    check('status.ok=true 且 tools===17 且 version=2022.1', () => {
      assert.equal(status.ok, true);
      assert.equal(status.tools, 17);
      assert.equal(status.product?.version, '2022.1');
      assert.equal(status.product?.id, 'CarSim');
    });
    log(`  · progDir=${status.product.progDir}`);
    log(`  · dataDir=${status.product.dataDir}（存在=${status.product.dataDirExists}）`);

    // 4) 错误语义：未知工具 / 非法参数 / 能力不支持
    const unknown = await server.request('tools/call', { name: 'carsim_not_exists', arguments: {} });
    check('未知工具返回 isError + CARSIM_ARG_INVALID', () => {
      assert.equal(unknown.isError, true);
      const payload = parseToolResult(unknown);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, 'CARSIM_ARG_INVALID');
      assert.ok(payload.hint, '缺少 hint');
    });
    check('未知工具走结构化结果而非 JSON-RPC error / 空回复', () => {
      // 反向断言：tools/call 的失败必须落在 result 信封里（isError+code），
      // 不能退化成交互层 -32602/-32603（客户端会当成协议崩溃），也不能是一条空 content。
      assert.equal(Object.hasOwn(unknown, 'error'), false, '出现了 JSON-RPC 顶层 error');
      assert.ok(Array.isArray(unknown.content) && unknown.content.length > 0, 'content 为空');
      assert.equal(unknown.content[0].type, 'text');
      const payload = JSON.parse(unknown.content[0].text);
      assert.match(payload.message, /carsim_not_exists/, '错误信息没带工具名');
      assert.equal(typeof payload.hint, 'string');
    });

    const badArgs = await server.request('tools/call', {
      name: 'carsim_get_params',
      arguments: { no_such_key: 1 },
    });
    check('未声明参数被拒绝（CARSIM_ARG_INVALID）', () => {
      assert.equal(badArgs.isError, true);
      const payload = parseToolResult(badArgs);
      assert.equal(payload.code, 'CARSIM_ARG_INVALID');
      assert.match(payload.message, /参数校验失败/);
    });

    // interactiveDriver:"com" 只在 mode:"interactive" 合法；与 headless 组合必须是参数错误（不真的碰 COM）。
    const comDriver = await server.request('tools/call', {
      name: 'carsim_run',
      arguments: { runId: 'Run_moose_fwd50_50', mode: 'headless', interactiveDriver: 'com' },
    });
    check('carsim_run headless + interactiveDriver:"com" → CARSIM_ARG_INVALID', () => {
      assert.equal(comDriver.isError, true);
      const payload = parseToolResult(comDriver);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, 'CARSIM_ARG_INVALID');
      assert.match(payload.hint, /mode:"interactive"/i, 'hint 应指路 mode:"interactive"');
    });

    // 5) 反向断言：以上错误都不能弄死进程，后续调用仍然可用
    const alive = await server.request('tools/call', { name: 'carsim_status', arguments: { verbose: true } });
    check('错误之后服务器仍然存活（status 可再调用）', () => {
      assert.notEqual(alive?.isError, true);
      assert.equal(parseToolResult(alive).ok, true);
    });

    const durationMs = Date.now() - startedAt;
    log(`\n握手验收通过：${checks.length} 项断言，耗时 ${durationMs} ms`);
    return { ok: true, checks: checks.length, durationMs, tools: tools.length, status };
  } finally {
    await server.close();
  }
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url &&
  !process.env.NODE_TEST_CONTEXT;

if (invokedDirectly) {
  line('carsim-mcp stdio 握手验收');
  runHandshake().then(
    () => {
      process.exit(0);
    },
    (error) => {
      process.stderr.write(`\n握手验收失败：${error?.stack || error}\n`);
      process.exit(1);
    },
  );
}
