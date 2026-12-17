/**
 * 结果封装测试：>48KB 落 artifacts/ 只回路径+摘要；错误信封永不抛。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { z } from 'zod';

import { MAX_INLINE_BYTES, spillPayload } from '../../src/mcp/artifacts.mjs';
import { toToolError, toToolResult, parseToolResult } from '../../src/mcp/result.mjs';
import { CarSimError, CODES } from '../../src/mcp/errors.mjs';

const tmpCfg = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carsim-mcp-result-'));
  return { dataDir: dir, artifactsDir: path.join(dir, 'artifacts'), lockDir: path.join(dir, 'locks') };
};

test('小载荷内联返回，isError=false', () => {
  const result = toToolResult({ ok: true, value: 1 });
  assert.equal(result.isError, false);
  assert.deepEqual(parseToolResult(result), { ok: true, value: 1 });
});

test('超阈值载荷落盘并只回路径与摘要', async () => {
  const cfg = tmpCfg();
  const rows = Array.from({ length: 4000 }, (_, index) => ({ index, value: `row-${index}-${'x'.repeat(20)}` }));
  const payload = { ok: true, runId: 'Run_big', rows };

  const spilled = await spillPayload(cfg, payload, { name: 'big' });
  assert.equal(spilled.truncated, true);
  assert.ok(spilled.artifactPath, '缺少 artifactPath');
  assert.ok(fs.existsSync(spilled.artifactPath), 'artifact 文件不存在');
  assert.equal(spilled.rows ?? payload.rows.length, payload.rows.length);
  const saved = JSON.parse(fs.readFileSync(spilled.artifactPath, 'utf8'));
  assert.equal(saved.rows.length, rows.length);

  const result = toToolResult(spilled);
  assert.equal(result.isError, false);
  const inline = parseToolResult(result);
  assert.equal(inline.truncated, true);
  assert.ok(JSON.stringify(inline).length < MAX_INLINE_BYTES, '内联内容仍然过大');
});

test('CarSimError 转成 {code,message,hint} 且不抛', () => {
  const error = new CarSimError(CODES.BUSY, '槽位被占用', '等一会儿再试', { occupants: [] });
  const result = toToolError(error);
  assert.equal(result.isError, true);
  const payload = parseToolResult(result);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'CARSIM_BUSY');
  assert.equal(payload.message, '槽位被占用');
  assert.equal(payload.hint, '等一会儿再试');
});

test('ZodError 转成 CARSIM_ARG_INVALID', () => {
  const schema = z.object({ a: z.string() }).strict();
  const parsed = schema.safeParse({ b: 1 });
  assert.equal(parsed.success, false);
  const result = toToolError(parsed.error);
  const payload = parseToolResult(result);
  assert.equal(payload.code, 'CARSIM_ARG_INVALID');
  assert.match(payload.message, /参数校验失败/);
});

test('CARSIM_PRECONDITION 原样透传，不被兜底成 INTERNAL', () => {
  // gui 侧 checkAnimationData 抛的是自己的 CarSimError（不同模块实例），走鸭子类型透传。
  const guiError = Object.assign(new Error('缺 LastRun.vsb'), {
    name: 'CarSimError',
    code: 'CARSIM_PRECONDITION',
    hint: '重跑到完成或换 run',
    detail: { runDir: 'X', missing: [{ check: 'vsb', path: 'X\\LastRun.vsb' }], checks: [], roadAni: [] },
  });
  assert.equal(CODES.PRECONDITION, 'CARSIM_PRECONDITION');
  const result = toToolError(guiError);
  assert.equal(result.isError, true);
  const payload = parseToolResult(result);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, 'CARSIM_PRECONDITION');
  assert.equal(payload.hint, '重跑到完成或换 run');
  assert.equal(payload.detail.missing.length, 1);
  assert.equal(payload.detail.missing[0].check, 'vsb');
});

test('未知异常也不会抛出（INTERNAL 兜底）', () => {
  const result = toToolError(new Error('boom'));
  const payload = parseToolResult(result);
  assert.equal(payload.code, 'CARSIM_INTERNAL');
  assert.match(payload.message, /boom/);
});
