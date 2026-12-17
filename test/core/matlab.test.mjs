import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  JSON_BEGIN,
  JSON_END,
  buildMatlabStatement,
  decodeSmart,
  matlabAvailable,
  matlabQuote,
  parseJsonEnvelope,
  runMatlabBatch,
} from '../../src/core/matlab.mjs';
import { exists } from '../../src/core/paths.mjs';
import { cfg } from './helpers.mjs';

test('decodeSmart：UTF-8 与 GBK 中文都能解出', () => {
  assert.equal(decodeSmart(Buffer.from('仿真 OK', 'utf8')), '仿真 OK');
  // MATLAB 在老代码页控制台下会把中文输出成 GBK：仿 = B7C2, 真 = D5E6
  assert.equal(decodeSmart(Buffer.from([0xb7, 0xc2, 0xd5, 0xe6])), '仿真');
  assert.equal(decodeSmart(Buffer.alloc(0)), '');
});

test('parseJsonEnvelope 优先取标记区间，其次整段 JSON，坏 JSON 返回 undefined', () => {
  const ok = `noise\n${JSON_BEGIN}\n{"runId":"Run_x","n":2}\n${JSON_END}\ntail`;
  assert.deepEqual(parseJsonEnvelope(ok), { runId: 'Run_x', n: 2 });
  assert.deepEqual(parseJsonEnvelope('{"a":[1,2]}'), { a: [1, 2] });
  assert.equal(parseJsonEnvelope(`${JSON_BEGIN} {oops} ${JSON_END}`), undefined);
  assert.equal(parseJsonEnvelope('plain text'), undefined);
  assert.equal(parseJsonEnvelope(''), undefined);
});

test('matlabQuote 双写单引号、保留反斜杠与中文；buildMatlabStatement 区分 .m 与内联', () => {
  assert.equal(matlabQuote(String.raw`C:\中文\it's.m`), String.raw`'C:\中文\it''s.m'`);
  const stmt = buildMatlabStatement('scripts/中文 脚本.m');
  assert.match(stmt, /^run\('/u);
  assert.match(stmt, /中文 脚本\.m'\)$/u);
  assert.ok(stmt.includes('\\'), 'run() 里应是 Windows 绝对路径');
  assert.equal(buildMatlabStatement('disp(1)'), 'disp(1)');
});

test('matlabAvailable(probe:false) 只查 exe 存在，不启动 MATLAB', async () => {
  const r = await matlabAvailable(cfg, { probe: false });
  assert.equal(r.exe, cfg.matlabExe);
  assert.equal(r.available, await exists(cfg.matlabExe));
});

test('真实 matlab -batch：中文路径脚本、stdout 中文与 JSON 回传', { timeout: 600_000 }, async (t) => {
  if (!(await exists(cfg.matlabExe))) {
    t.skip(`MATLAB 不存在：${cfg.matlabExe}`);
    return;
  }
  const dir = await fsp.mkdtemp(path.join(cfg.artifactsDir, 'test-matlab-中文-'));
  const resultPath = path.join(dir, 'result.json');
  const scriptPath = path.join(dir, 'probe_core.m');
  // 脚本自身写 JSON 文件（中文内容），同时向 stdout 打中文标记
  const script = [
    `fid = fopen(${matlabQuote(resultPath)}, 'w', 'n', 'UTF-8');`,
    `fprintf(fid, '%s', '{"ok":true,"msg":"中文通道 AAx","t":0.025}');`,
    `fclose(fid);`,
    `disp('${JSON_BEGIN}');`,
    `disp('{"ok":true,"from":"stdout"}');`,
    `disp('${JSON_END}');`,
    `disp('中文输出正常');`,
    '',
  ].join('\n');
  await fsp.writeFile(scriptPath, script, 'utf8');
  try {
    const r = await runMatlabBatch(cfg, {
      scriptPath,
      jobId: 'test_core_matlab',
      resultPath,
      timeoutMs: 300_000,
    });
    assert.equal(r.exitCode, 0, `stderr: ${r.stderr?.slice(-800)}`);
    assert.equal(r.timedOut, false);
    assert.match(r.stdout, /from/u);
    assert.deepEqual(r.json, { ok: true, from: 'stdout' }, 'stdout 标记里的 JSON 优先');
    assert.match(r.stdout, /中文输出正常/u, 'stdout 中文不得乱码');
    assert.ok(await exists(r.logPath));
    // 函数脚本需要入参：这里同时验证"脚本自身写 JSON"的兜底路径
    const onDisk = JSON.parse(await fsp.readFile(resultPath, 'utf8'));
    assert.equal(onDisk.msg, '中文通道 AAx');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});
