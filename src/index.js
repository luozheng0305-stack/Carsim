/**
 * 公共 JS API（供测试与其它 Node 程序直接 import，不必走 stdio）。
 *
 * 例：
 *   import { callTool } from 'carsim-mcp';
 *   const result = await callTool('carsim_status', {});
 */
export { createServer, startStdio, SERVER_NAME, SERVER_VERSION, listTools } from './mcp/server.mjs';
export { callTool, runTool, toolInfo, guiDisabled, jsonSchemaOf } from './mcp/dispatch.mjs';
export { TOOLS, TOOL_COUNT, TOOLS_BY_NAME, toolNames, assertToolset } from './mcp/tools/index.mjs';
export { EXPECTED_TOOLS, EXPECTED_TOOL_NAMES, GUI_TOOL_NAMES } from './mcp/tools/expected.mjs';
export { CODES, CarSimError, toErrorPayload } from './mcp/errors.mjs';
export { loadConfig, fallbackResolveConfig } from './mcp/config.mjs';
export { acquireDatadirLock, listOccupants, isRunIdLocked } from './mcp/locks.mjs';
export { MAX_INLINE_BYTES, spillPayload } from './mcp/artifacts.mjs';
