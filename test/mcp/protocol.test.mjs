/**
 * 真实 stdio 协议测试：起子进程，走 initialize → tools/list → tools/call，
 * 断言错误语义不崩进程、日志只走 stderr。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { startServer, parseToolResult } from './_stdio.mjs';
import { EXPECTED_TOOL_NAMES } from '../../src/mcp/tools/expected.mjs';

test('stdio：initialize → tools/list → tools/call 全链路', { timeout: 90_000 }, async () => {
  const server = startServer();
  try {
    const init = await server.initialize();
    assert.equal(init.serverInfo.name, 'carsim-mcp');
    assert.ok(init.capabilities.tools);

    const listed = await server.request('tools/list', {});
    assert.equal(listed.tools.length, 17);
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      [...EXPECTED_TOOL_NAMES].sort(),
    );

    const status = parseToolResult(
      await server.request('tools/call', { name: 'carsim_status', arguments: {} }),
    );
    assert.equal(status.ok, true);
    assert.equal(status.tools, 17);

    // 错误不会打断服务器：先来一次未知工具，再来一次非法参数，最后 status 仍然正常。
    const unknown = await server.request('tools/call', { name: 'carsim_unknown', arguments: {} });
    assert.equal(unknown.isError, true);
    assert.equal(parseToolResult(unknown).code, 'CARSIM_ARG_INVALID');

    const invalid = await server.request('tools/call', {
      name: 'carsim_read_par',
      arguments: { runId: 'bad run id' },
    });
    assert.equal(invalid.isError, true);
    assert.equal(parseToolResult(invalid).code, 'CARSIM_ARG_INVALID');

    const after = parseToolResult(
      await server.request('tools/call', { name: 'carsim_status', arguments: {} }),
    );
    assert.equal(after.ok, true);

    // R4：缺 name 时必须是明确错误（协议 -32602，或 dispatcher 归一成 CARSIM_ARG_INVALID），
    // 而不是 -32603 内部错误；空字符串 name 走 dispatcher → 结构化 CARSIM_ARG_INVALID。
    let missingNamePayload = null;
    try {
      const res = await server.request('tools/call', { arguments: {} });
      missingNamePayload = parseToolResult(res);
    } catch (error) {
      assert.ok([-32602, -32600].includes(error.code), `缺 name 的返回码是 ${error.code}`);
      assert.ok(typeof error.message === 'string' && error.message.length > 0 && !error.message.startsWith('['));
    }
    if (missingNamePayload) {
      assert.equal(missingNamePayload.ok, false);
      assert.equal(missingNamePayload.code, 'CARSIM_ARG_INVALID');
    }
    const emptyName = await server.request('tools/call', { name: '', arguments: {} });
    assert.equal(emptyName.isError, true);
    assert.equal(parseToolResult(emptyName).code, 'CARSIM_ARG_INVALID');

    // 日志只走 stderr：stdout 全部是 JSON-RPC 帧（走到这里说明没有解析失败），
    // stderr 里应能看到带 [carsim-mcp] 前缀的日志行。
    const stderr = server.stderr();
    assert.match(stderr, /\[carsim-mcp\]/, `stderr 没有日志：${stderr.slice(0, 400)}`);
    assert.doesNotMatch(stderr, /"jsonrpc"/, 'stderr 混入了协议帧');
  } finally {
    await server.close();
  }
});

test('stdio：--version 不启动服务器', { timeout: 30_000 }, async () => {
  const server = startServer({ args: ['--version'] });
  const closed = new Promise((resolve) => server.child.once('exit', resolve));
  const code = await closed;
  assert.equal(code, 0);
  assert.equal(server.notifications.length, 0);
});
