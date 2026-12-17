/**
 * MCP 服务器装配（stdio transport）。
 *
 * 关键点：
 * 1. stdout 只属于 JSON-RPC —— 本文件与 bin 都不往 stdout 写日志；
 * 2. tools/list 用 dispatch.listTools()（Zod → JSON Schema），顺序与 TOOL_SPEC 一致；
 * 3. tools/call 用**自定义 handler 覆盖** SDK 默认实现，保证：
 *    - 校验失败也是 {ok:false,code,message,hint} 的 isError 结果；
 *    - 任何异常都不会把进程带崩；
 * 4. GUI 模块缺失时工具仍在列表里，调用返回 CARSIM_NOT_READY（动态 import）。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { callTool, listTools } from './dispatch.mjs';
import { log, LOG_PATHS } from './log.mjs';
import { TOOLS, TOOL_COUNT } from './tools/index.mjs';

export const SERVER_NAME = 'carsim-mcp';
export const SERVER_VERSION = '0.1.0';

function defaultToolHandler(name, args, opts) {
  return callTool(name, args, opts);
}

/**
 * @param {{name?:string, version?:string, toolHandler?:(name:string,args:object,opts:object)=>Promise<object>, registerEachTool?:boolean}} [options]
 */
export function createServer(options = {}) {
  const { name = SERVER_NAME, version = SERVER_VERSION, toolHandler = defaultToolHandler } = options;
  const server = new McpServer(
    { name, version },
    {
      capabilities: { tools: { listChanged: false } },
      instructions:
        'CarSim 2022.1 本地 MCP：读写数据集/参数、无 GUI 批处理仿真、CarSim↔Simulink 联合仿真。' +
        '第一次用先跑 carsim_status 体检；工具失败会返回 {ok:false,code,message,hint}。',
    },
  );

  // 让 SDK 的 tools/list 也有内容（随后被下面的自定义 handler 覆盖，保持同一份数据源）。
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: z.object(tool.inputSchema),
      },
      async () => ({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              code: 'CARSIM_INTERNAL',
              message: 'dispatcher 未安装：本回调不应被调用（tools/call 已被覆盖）。',
              hint: '升级/回退到带 dispatch.mjs 的版本。',
            }),
          },
        ],
        isError: true,
      }),
    );
  }

  const low = server.server;
  low.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools() }));

  /**
   * tools/call 的原始 handler。
   *
   * 注意：SDK 的 setRequestHandler 会先用 CallToolRequestSchema 校验 params，缺 name 时抛
   * McpError → 客户端看到 -32603（Zod 数组），这不符合我们的错误语义。
   * 因此这里直接装入 `_requestHandlers`（SDK 内部 Map，setRequestHandler 本身也只是往里面塞
   * 一个校验包装），由我们自己先做可读的参数检查，再交给 dispatcher。
   */
  const rawCallHandler = async (request, extra) => {
    const params = request?.params || {};
    const toolName = typeof params.name === 'string' ? params.name.trim() : '';
    if (!toolName) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: false,
              code: 'CARSIM_ARG_INVALID',
              message: 'tools/call 缺少 name（工具名）',
              hint: '请求体应为 {"name":"carsim_status","arguments":{...}}；可用工具见 tools/list。',
            }),
          },
        ],
        isError: true,
      };
    }
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    try {
      return await toolHandler(toolName, args, {
        signal: extra?.signal,
        sessionId: extra?.sessionId,
        requestId: extra?.requestId,
      });
    } catch (err) {
      const { toToolError } = await import('./result.mjs');
      return toToolError(err, { tool: toolName });
    }
  };

  if (low._requestHandlers && typeof low._requestHandlers.set === 'function') {
    low._requestHandlers.set('tools/call', rawCallHandler);
  } else {
    // SDK 结构变化时的退路：仍能工作，只是缺 name 的报错由协议层给出。
    low.setRequestHandler(CallToolRequestSchema, rawCallHandler);
  }

  return server;
}

/** 连上 stdio 并开始服务；返回 {server, transport} 供测试/优雅关闭。 */
export async function startStdio(options = {}) {
  const server = createServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info(
    `carsim-mcp v${options.version || SERVER_VERSION} 已就绪：${TOOL_COUNT} 个工具；日志=${LOG_PATHS.file}`,
  );
  return { server, transport };
}

export { listTools };
