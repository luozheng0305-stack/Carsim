import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertAsciiPath,
  extStepFromSimfileText,
  newRunId,
  portsFromSimfileText,
  resolveCosimRoot,
  sanitizeRunId,
} from '../../src/cosim/paths.mjs';

const SIMFILE = [
  'SIMFILE',
  'SET_MACRO $(ROOT_FILE_NAME)$ cosim_1',
  'SET_MACRO $(OUTPUT_PATH)$ C:\\carsim-mcp-artifacts\\cosim_1\\Results',
  'SET_MACRO $(WORK_DIR)$ C:\\carsim-mcp-artifacts\\cosim_1\\',
  'SET_MACRO $(OUTPUT_FILE_PREFIX)$ $(WORK_DIR)$Results\\LastRun',
  'FILEBASE $(OUTPUT_FILE_PREFIX)$',
  'INPUT C:\\carsim-mcp-artifacts\\cosim_1\\par\\Runs\\Run_moose.par',
  'EXT_MODEL_STEP 0.00100000',
  'PORTS_IMP 1,6',
  'PORTS_EXP 1,28',
  'END',
  '',
].join('\r\n');

test('portsFromSimfileText 读出 6 进 28 出', () => {
  const ports = portsFromSimfileText(SIMFILE);
  assert.deepEqual(ports.inPorts, [1, 6]);
  assert.deepEqual(ports.outPorts, [1, 28]);
  assert.equal(ports.countIn, 6);
  assert.equal(ports.countOut, 28);
});

test('portsFromSimfileText 缺省回退到 6/28 时必须带 warning', () => {
  const ports = portsFromSimfileText('SIMFILE\nEND\n');
  assert.equal(ports.countIn, 6);
  assert.equal(ports.countOut, 28);
  assert.equal(ports.defaulted, true, '兜底必须标记 defaulted');
  assert.equal(ports.warnings.length, 1);
  assert.match(ports.warnings[0], /ports defaulted to 6\/28/u);
});

test('portsFromSimfileText 读到真实端口时 defaulted=false、无 warning', () => {
  const ports = portsFromSimfileText(SIMFILE);
  assert.equal(ports.defaulted, false);
  assert.deepEqual(ports.warnings, []);
});

test('portsFromSimfileText 只缺一边时也提示缺哪个关键字', () => {
  const ports = portsFromSimfileText('PORTS_IMP 1,4\n');
  assert.equal(ports.countIn, 4);
  assert.equal(ports.countOut, 28);
  assert.match(ports.warnings[0], /PORTS_EXP/u);
});

test('extStepFromSimfileText 读 EXT_MODEL_STEP', () => {
  assert.equal(extStepFromSimfileText(SIMFILE), 0.001);
  assert.equal(extStepFromSimfileText('EXT_MODEL_STEP 0.002\n'), 0.002);
  assert.equal(extStepFromSimfileText('no step here'), 0.001);
});

test('sanitizeRunId 去掉路径穿越与非法字符', () => {
  assert.equal(sanitizeRunId('..\\..\\evil run'), 'evil_run');
  assert.equal(sanitizeRunId('Run_abc-123'), 'Run_abc-123');
  assert.equal(sanitizeRunId(''), 'cosim');
  assert.equal(sanitizeRunId('***'), 'cosim');
});

test('newRunId 形如 cosim_20260101_010203', () => {
  const id = newRunId('cosim', new Date(2026, 0, 1, 1, 2, 3));
  assert.equal(id, 'cosim_20260101_010203');
});

test('assertAsciiPath 拒绝中文路径，放行 ASCII 路径', () => {
  assert.throws(
    () => assertAsciiPath('C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\artifacts\\simfile.sim'),
    /ASCII/u,
  );
  assert.equal(assertAsciiPath('C:\\carsim-mcp-artifacts\\cosim_1\\simfile.sim'), 'C:\\carsim-mcp-artifacts\\cosim_1\\simfile.sim');
});

test('resolveCosimRoot 返回可写且纯 ASCII 的根', async () => {
  const r = await resolveCosimRoot({});
  assert.equal(r.ascii, true, `期望 ASCII 根，实际 ${r.root}`);
  assert.match(r.root, /^[A-Za-z]:\\[\x20-\x7e]+$/u);
});
