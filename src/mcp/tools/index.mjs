/**
 * 工具注册表：所有 ToolDef 的**唯一**汇总点。
 *
 * - TOOLS 顺序即 tools/list 顺序（与 EXPECTED_TOOLS 一致）；
 * - 导入时立刻自检：漏注册 / 多注册 / 重名 → 直接抛错，服务器不会带着半套工具启动；
 * - TOOL_COUNT 由此派生，carsim_status 与测试都读它（禁止硬编码 16）。
 */
import { EXPECTED_TOOL_NAMES, TOOL_COUNT as EXPECTED_COUNT } from './expected.mjs';
import { statusTool } from './status.mjs';
import { listDatasetsTool } from './datasets.mjs';
import { parTools } from './par.mjs';
import { paramTools } from './params.mjs';
import { buildSimfileTool } from './simfile.mjs';
import { runTool } from './run.mjs';
import { readResultsTool } from './results.mjs';
import { runSweepTool } from './sweep.mjs';
import { cosimTools } from './cosim.mjs';
import { guiTools } from './gui.mjs';
import { publishTools } from './publish.mjs';

export const TOOLS = Object.freeze([
  statusTool,
  listDatasetsTool,
  ...parTools,
  ...paramTools,
  buildSimfileTool,
  runTool,
  readResultsTool,
  runSweepTool,
  ...cosimTools,
  ...guiTools,
  ...publishTools,
]);

export const TOOL_COUNT = TOOLS.length;

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

export function toolNames() {
  return TOOLS.map((tool) => tool.name);
}

/**
 * 注册完整性自检（TOOL_SPEC §17）。
 * @returns {true}
 */
export function assertToolset() {
  const names = toolNames();
  const dupes = names.filter((name, index) => names.indexOf(name) !== index);
  if (dupes.length) throw new Error(`工具重复注册：${[...new Set(dupes)].join(', ')}`);

  const missing = EXPECTED_TOOL_NAMES.filter((name) => !TOOLS_BY_NAME.has(name));
  const extra = names.filter((name) => !EXPECTED_TOOL_NAMES.includes(name));
  if (missing.length || extra.length) {
    throw new Error(
      `工具注册表与 TOOL_SPEC 不一致：缺少 [${missing.join(', ')}]，多出 [${extra.join(', ')}]`,
    );
  }
  if (TOOL_COUNT !== EXPECTED_COUNT) {
    throw new Error(`工具数量不一致：注册 ${TOOL_COUNT}，spec ${EXPECTED_COUNT}`);
  }
  for (const tool of TOOLS) {
    if (!tool.description || tool.description.length < 40) {
      throw new Error(`工具 ${tool.name} 的 description 太短（需 >40 字符，中文并含「什么时候用」「写入」）`);
    }
    if (!tool.inputSchema || typeof tool.inputSchema !== 'object') {
      throw new Error(`工具 ${tool.name} 缺少 inputSchema（ZodRawShape）`);
    }
  }
  return true;
}

// 导入即校验：registry 漂移属于开发期错误，必须立刻暴露。
assertToolset();
