import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSelftestOutput } from '../../src/cosim/selftest.mjs';
import * as cosim from '../../src/cosim/index.mjs';

const PASS_TEXT = [
  'CARSIM_SELFTEST_START jobDir=C:\\carsim-mcp-artifacts\\cosim-selftest stopTime=1',
  'CARSIM_SELFTEST_CHECK carsim_path_setup.ok PASS',
  'CARSIM_SELFTEST_CHECK cosim_run.ok PASS status=completed rows=41 channels=674',
  'CARSIM_SELFTEST_CHECK result.rows PASS 41',
  'CARSIM_SELFTEST_CHECK result.channels PASS 674',
  'CARSIM_SELFTEST_SAMPLES Time=1.000000 Vx=49.479326 Vy=0.000000',
  'CARSIM_SELFTEST_JSON=C:\\proj\\artifacts\\cosim-selftest\\selftest.json',
  'CARSIM_SELFTEST=PASS 4/4',
].join('\r\n');

const FAIL_TEXT = [
  'CARSIM_SELFTEST_CHECK carsim_path_setup.ok PASS',
  'CARSIM_SELFTEST_CHECK cosim_run.ok FAIL status=failed rows=0 channels=0',
  'CARSIM_SELFTEST_CHECK result.rows FAIL 0',
  'CARSIM_SELFTEST=FAIL 1/3',
].join('\r\n');

test('parseSelftestOutput 解析通过的自检输出', () => {
  const r = parseSelftestOutput(PASS_TEXT);
  assert.equal(r.ok, true);
  assert.equal(r.verdict, 'PASS');
  assert.equal(r.passed, 4);
  assert.equal(r.total, 4);
  assert.equal(r.checks.length, 4);
  assert.equal(r.checks[1].name, 'cosim_run.ok');
  assert.equal(r.samples.Vx, 49.479326);
  assert.equal(r.samples.Time, 1);
  assert.match(r.reportPath, /selftest\.json$/u);
});

test('parseSelftestOutput 解析失败的自检输出', () => {
  const r = parseSelftestOutput(FAIL_TEXT);
  assert.equal(r.ok, false);
  assert.equal(r.verdict, 'FAIL');
  assert.equal(r.passed, 1);
  assert.equal(r.total, 3);
  assert.equal(r.checks.filter((c) => c.status === 'FAIL').length, 2);
});

test('parseSelftestOutput 空输出不误判为通过', () => {
  const r = parseSelftestOutput('');
  assert.equal(r.ok, false);
  assert.equal(r.verdict, 'UNKNOWN');
  assert.equal(r.checks.length, 0);
});

test('src/cosim/index.mjs 导出 TOOL_SPEC 约定接口（mcp 层依赖）', () => {
  const required = [
    'buildModel',
    'runCosim',
    'collectCosimResults',
    'prepareCosim',
    'generateSimfileForCosim',
    'runCosimFunction',
    'runCosimSelftest',
    'parseSelftestOutput',
    'resolveCosimRoot',
    'stageJobDir',
    'mirrorJobArtifacts',
    'portsFromSimfileText',
    'extStepFromSimfileText',
    'sanitizeRunId',
    'newRunId',
    'assertAsciiPath',
    'DEFAULT_SAMPLE_CHANNELS',
    'TEARDOWN_CRASH_CODE',
    'COSIM_ARTIFACT_ROOT',
  ];
  for (const name of required) {
    assert.ok(name in cosim, `缺少导出: ${name}`);
  }
  assert.equal(typeof cosim.buildModel, 'function');
  assert.equal(typeof cosim.runCosim, 'function');
  assert.equal(typeof cosim.collectCosimResults, 'function');
  assert.equal(cosim.TEARDOWN_CRASH_CODE, -1073740940);
  assert.ok(cosim.DEFAULT_SAMPLE_CHANNELS.includes('Vx'));
  assert.match(cosim.COSIM_ARTIFACT_ROOT, /^[A-Za-z]:\\/u);
});
