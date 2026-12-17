/**
 * publish-root 桩模块的调用记录器：把每次调用追加写进 process.env.CARSIM_TEST_RECORD 指向的 JSON 文件，
 * 供 publish.test.mjs 断言调用顺序与参数（跨动态 import 的桩模块共享这一份文件）。
 */
import fs from 'node:fs';

export function record(call) {
  const file = process.env.CARSIM_TEST_RECORD;
  if (!file) return;
  let prev = [];
  try {
    prev = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(prev)) prev = [];
  } catch {
    prev = [];
  }
  prev.push(call);
  fs.writeFileSync(file, JSON.stringify(prev));
}

export function fail(code, message, hint, detail) {
  const err = new Error(message);
  err.code = code;
  err.hint = hint;
  if (detail !== undefined) err.detail = detail;
  return err;
}
