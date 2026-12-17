/**
 * tools/list 契约测试：工具集合、描述、schema 必须与 docs/TOOL_SPEC.md 完全一致。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { TOOLS, TOOL_COUNT, TOOLS_BY_NAME, toolNames, assertToolset } from '../../src/mcp/tools/index.mjs';
import { EXPECTED_TOOL_NAMES, GUI_TOOL_NAMES } from '../../src/mcp/tools/expected.mjs';
import { jsonSchemaOf, listTools } from '../../src/mcp/dispatch.mjs';
import { RUN_ID_RE } from '../../src/mcp/paths.mjs';

test('工具数量为 17，且名称集合与 TOOL_SPEC 一致', () => {
  assert.equal(TOOL_COUNT, 17);
  assert.equal(TOOLS.length, 17);
  assert.deepEqual([...toolNames()].sort(), [...EXPECTED_TOOL_NAMES].sort());
  assert.doesNotThrow(() => assertToolset());
});

test('工具名唯一且每个都有中文 title/description', () => {
  const seen = new Set();
  for (const tool of TOOLS) {
    assert.match(tool.name, /^carsim_[a-z_]+$/);
    assert.ok(!seen.has(tool.name), `重复工具名：${tool.name}`);
    seen.add(tool.name);
    assert.ok(tool.title && tool.title.length >= 4, `${tool.name} 缺少 title`);
    assert.ok(tool.description.length > 40, `${tool.name} 描述过短`);
    assert.match(tool.description, /什么时候用/, `${tool.name} 描述缺少「什么时候用」`);
    assert.match(tool.description, /写入/, `${tool.name} 描述缺少「写入」说明`);
    assert.equal(typeof tool.handler, 'function');
  }
});

test('GUI 工具族齐全（5 个）', () => {
  assert.deepEqual(
    [...GUI_TOOL_NAMES].sort(),
    ['carsim_animate', 'carsim_export_animation', 'carsim_gui_status', 'carsim_open_gui', 'carsim_watch_results'],
  );
  for (const name of GUI_TOOL_NAMES) {
    assert.ok(TOOLS_BY_NAME.has(name), `缺少 GUI 工具 ${name}`);
    assert.equal(TOOLS_BY_NAME.get(name).gui, true);
  }
});

test('tools/list 载荷与 schema：object、无 signal、枚举正确', () => {
  const listed = listTools();
  assert.equal(listed.length, 17);
  for (const entry of listed) {
    assert.equal(entry.inputSchema.type, 'object', `${entry.name} inputSchema 不是 object`);
    assert.ok(entry.inputSchema.properties, `${entry.name} 缺少 properties`);
    assert.equal('signal' in entry.inputSchema.properties, false, `${entry.name} 暴露了 signal`);
  }

  const byName = new Map(listed.map((entry) => [entry.name, entry]));
  assert.deepEqual(byName.get('carsim_run').inputSchema.properties.mode.anyOf[0].enum, [
    'headless',
    'browser-license',
    'interactive',
  ]);
  assert.deepEqual(byName.get('carsim_animate').inputSchema.properties.display.anyOf[0].enum, ['on', 'off']);
  assert.deepEqual(byName.get('carsim_get_params').inputSchema.properties.source.anyOf[0].enum, [
    'run',
    'end',
    'simfile',
  ]);
});

test('所有 runId 字段共用同一正则', () => {
  const expectedPattern = RUN_ID_RE.source;
  const findPattern = (schema) => {
    if (!schema || typeof schema !== 'object') return undefined;
    if (schema.pattern) return schema.pattern;
    for (const key of ['anyOf', 'oneOf', 'allOf']) {
      if (Array.isArray(schema[key])) {
        for (const branch of schema[key]) {
          const found = findPattern(branch);
          if (found) return found;
        }
      }
    }
    return undefined;
  };
  const withRunId = TOOLS.filter((tool) => 'runId' in tool.inputSchema);
  assert.ok(withRunId.length >= 8, `带 runId 的工具过少：${withRunId.length}`);
  for (const tool of withRunId) {
    const schema = jsonSchemaOf(tool.schema);
    assert.equal(findPattern(schema.properties.runId), expectedPattern, `${tool.name}.runId 正则不一致`);
  }
});

test('status 工具与 TOOL_COUNT 同源（禁止硬编码 16）', async () => {
  const { statusTool } = await import('../../src/mcp/tools/status.mjs');
  const cfg = {
    progDir: 'C:\\Program Files (x86)\\CarSim2022.1_Prog',
    dataDir: 'C:\\Users\\luozh\\Desktop\\carsim_data',
    artifactsDir: 'C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\artifacts',
    matlabExe: 'C:\\Program Files\\MATLAB\\R2023b\\bin\\matlab.exe',
    lockDir: 'C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\artifacts\\locks',
    guiDisabled: false,
  };
  const payload = await statusTool.handler({ verbose: false }, { cfg });
  assert.equal(payload.ok, true);
  assert.equal(payload.tools, TOOL_COUNT);
  assert.equal(payload.product.version, '2022.1');
});
