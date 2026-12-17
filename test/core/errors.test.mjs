import assert from 'node:assert/strict';
import test from 'node:test';
import { CODES, CarSimError, fail, isCarSimError, toErrorPayload } from '../../src/core/errors.mjs';

test('CODES 覆盖 DESIGN §6.2 的全部错误码且无重复', () => {
  // 以 docs/DESIGN.md §6.2 与 MCP 层实际抛出为准（不含 CARSIM_INVALID_INPUT）
  const expected = [
    'CARSIM_ARG_INVALID',
    'CARSIM_NOT_FOUND',
    'CARSIM_PARSE_ERROR',
    'CARSIM_NOT_READY',
    'CARSIM_RUN_FAILED',
    'CARSIM_TIMEOUT',
    'CARSIM_BUSY',
    'CARSIM_UNSUPPORTED',
    'CARSIM_GUI_FAILED',
    'CARSIM_MATLAB_FAILED',
    'CARSIM_CANCELLED',
    'CARSIM_LICENSE',
    'CARSIM_IO',
    'CARSIM_INTERNAL',
  ];
  const actual = Object.values(CODES);
  assert.equal(actual.length, expected.length, `实际 ${actual.length} 个：${actual.join(',')}`);
  for (const code of expected) assert.ok(actual.includes(code), `缺少 ${code}`);
  assert.equal(new Set(actual).size, actual.length, '错误码重复');
});

test('CarSimError 序列化保留 code/message/hint/detail', () => {
  const err = fail(CODES.NOT_FOUND, '找不到 run', '检查 runId', { runId: 'Run_x' });
  assert.ok(err instanceof Error);
  assert.ok(err instanceof CarSimError);
  assert.equal(err.code, 'CARSIM_NOT_FOUND');
  assert.equal(err.message, '找不到 run');
  assert.equal(err.hint, '检查 runId');
  assert.deepEqual(err.detail, { runId: 'Run_x' });
  const payload = toErrorPayload(err);
  assert.equal(payload.code, 'CARSIM_NOT_FOUND');
  assert.equal(payload.hint, '检查 runId');
  assert.deepEqual(payload.detail, { runId: 'Run_x' });
});

test('非 CarSim 错误统一成 CARSIM_INTERNAL，isCarSimError 判别正确', () => {
  const plain = new Error('boom');
  assert.equal(isCarSimError(plain), false);
  assert.equal(isCarSimError(fail(CODES.INTERNAL, 'x')), true);
  const payload = toErrorPayload(plain);
  assert.equal(payload.code, 'CARSIM_INTERNAL');
  assert.match(payload.message, /boom/u);
});
