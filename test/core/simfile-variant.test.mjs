import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { SIMFILE_LINE_COUNT, parseSimfile, renderSimfile } from '../../src/core/simfile.mjs';

const FIXTURE = path.join(import.meta.dirname, '..', 'fixtures', 'simfile.moose22.sim');

/** 以规范样板为底，模拟 CarSim GUI 2026-12-14 08:09 的重写形态 */
async function guiVariant() {
  let text = await fsp.readFile(FIXTURE, 'utf8');
  text = text.replace('SIMFILE\r\n', 'SIMFILE\r\n\r\n'); // 文件头后空行
  text = text.replace(/(SET_MACRO \$\(OUTPUT_FILE_PREFIX\)\$[^\r\n]*\r\n)/u, '$1\r\n'); // 宏组后空行
  text = text.replace(
    'PROGDIR C:\\CarSim2022.1_Prog\\\r\n',
    'PROGDIR C:\\CarSim2022.1_Prog\\\r\nGUI_REFRESH_V CarSim_RefreshEvent_8152\r\n',
  );
  text = text.replace(
    'RESOURCEDIR C:\\CarSim2022.1_Prog\\Resources\\',
    'RESOURCEDIR C:\\CarSim2022.1_Prog\\\\Resources\\', // 双反斜杠原样
  );
  text = text.replace(
    'PRODUCT_VER 2022.1\r\n',
    'PRODUCT_VER 2022.1\r\nANIFILE C:\\carsim_data\\runs\\animator.par\r\n',
  );
  text = text.replace('PORTS_EXP 1,28\r\n', 'PORTS_EXP 1,28\r\n\r\n'); // END 前空行
  return text;
}

test('GUI 变体（空行 + GUI_REFRESH_V + ANIFILE + 双反斜杠）parse→render 逐字节相等', async () => {
  const text = await guiVariant();
  assert.ok(text.split('\r\n').length - 1 > SIMFILE_LINE_COUNT, '变体应比样板多出行');
  const spec = parseSimfile(text);
  assert.equal(renderSimfile(spec), text);

  // 结构化字段仍正确
  assert.deepEqual(spec.portsIn, [1, 6]);
  assert.deepEqual(spec.portsOut, [1, 28]);
  assert.equal(spec.extModelStep, 0.001);
  assert.match(spec.runId, /^Run_fixture_22$/u);

  // 空行与未知键按原始顺序留在 extras 里（含位置）
  const blanks = spec.extras.filter((e) => e.kind === 'blank');
  assert.ok(blanks.length >= 3, `空行应 ≥3，实际 ${blanks.length}`);
  const unknown = spec.extras.filter((e) => e.kind === 'entry').map((e) => e.raw);
  assert.ok(unknown.some((l) => l.startsWith('GUI_REFRESH_V CarSim_RefreshEvent_8152')), JSON.stringify(unknown));
  assert.ok(unknown.some((l) => l.startsWith('ANIFILE C:\\carsim_data\\runs\\animator.par')), JSON.stringify(unknown));
  const lineNos = spec.extras.map((e) => e.lineNo);
  assert.deepEqual(lineNos, [...lineNos].sort((a, b) => a - b), 'extras 必须按原始顺序');

  // 双反斜杠原样保留（不被规范化）
  const resLine = spec.doc.lines.find((l) => /^RESOURCEDIR/u.test(l.raw));
  assert.ok(resLine.raw.includes('\\\\Resources\\'), `RESOURCEDIR 双反斜杠被改动：${resLine.raw}`);
});

test('GUI 变体去掉末尾 CRLF（实测 DATADIR 就是 END 无换行）仍逐字节回吐', async () => {
  const text = (await guiVariant()).replace(/\r\n$/u, '');
  const spec = parseSimfile(text);
  assert.equal(renderSimfile(spec), text);
  assert.equal(spec.lineCount, text.split('\r\n').length);
  assert.deepEqual(spec.portsOut, [1, 28]);
});

test('未知键不影响必需字段解析，也不会被误当宏', async () => {
  const text = await guiVariant();
  const spec = parseSimfile(text);
  assert.equal(spec.macros['$(ROOT_FILE_NAME)$'], 'Run_fixture_22');
  assert.equal(spec.macros['$(GUI_REFRESH_V)$'], undefined);
  assert.equal(spec.prefix, 'C:\\carsim_data\\Results\\Run_fixture_22\\LastRun');
  assert.equal(spec.parPath, 'C:\\carsim_data\\Runs\\Run_fixture_22.par');
  assert.equal(spec.productId, 'CarSim');
  assert.equal(spec.vehicleCode, 'i_i');
});
