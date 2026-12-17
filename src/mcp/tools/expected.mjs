/**
 * 工具清单的**单一事实来源**：docs/TOOL_SPEC.md §0 表格（17 个：12 headless + 5 GUI）。
 *
 * tools/index.mjs 用它断言注册完整性；carsim_status 用它填报 tools 数量（禁止硬编码字面量）。
 */

/** @type {ReadonlyArray<{name:string, family:'headless'|'gui'}>} */
export const EXPECTED_TOOLS = Object.freeze([
  { name: 'carsim_status', family: 'headless' },
  { name: 'carsim_list_datasets', family: 'headless' },
  { name: 'carsim_read_par', family: 'headless' },
  { name: 'carsim_get_params', family: 'headless' },
  { name: 'carsim_set_params', family: 'headless' },
  { name: 'carsim_build_simfile', family: 'headless' },
  { name: 'carsim_run', family: 'headless' },
  { name: 'carsim_read_results', family: 'headless' },
  { name: 'carsim_run_sweep', family: 'headless' },
  { name: 'carsim_build_cosim_model', family: 'headless' },
  { name: 'carsim_run_cosim', family: 'headless' },
  { name: 'carsim_open_gui', family: 'gui' },
  { name: 'carsim_animate', family: 'gui' },
  { name: 'carsim_watch_results', family: 'gui' },
  { name: 'carsim_export_animation', family: 'gui' },
  { name: 'carsim_gui_status', family: 'gui' },
  { name: 'carsim_publish_run', family: 'headless' },
]);

export const EXPECTED_TOOL_NAMES = Object.freeze(EXPECTED_TOOLS.map((t) => t.name));

export const GUI_TOOL_NAMES = Object.freeze(
  EXPECTED_TOOLS.filter((t) => t.family === 'gui').map((t) => t.name),
);

export const TOOL_COUNT = EXPECTED_TOOLS.length;
