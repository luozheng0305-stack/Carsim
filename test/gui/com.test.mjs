import assert from 'node:assert/strict';
import test from 'node:test';

import {
  COM_CATEGORY,
  COM_LIBRARY,
  buildComRunVbs,
  runCarSimCom,
} from '../../src/gui/com.mjs';

test('buildComRunVbs: 标准流程 CreateObject → GoHome → Gotolibrary → Run → StartAnimator', () => {
  const vbs = buildComRunVbs({ dataSet: 'Agent Run_abc', startAnimator: true, animatorDelayMs: 3000 });
  assert.match(vbs, /CreateObject\("CarSim\.Application"\)/);
  assert.match(vbs, /h\.GoHome/);
  assert.ok(vbs.includes(`h.Gotolibrary "${COM_LIBRARY}", "Agent Run_abc", "${COM_CATEGORY}"`));
  assert.ok(vbs.includes('h.Run "Agent Run_abc", "Agent"'));
  assert.match(vbs, /WScript\.Sleep 3000\r\nh\.StartAnimator/);
  assert.match(vbs, /WScript\.Echo "RUN_RETURNED"/);
  assert.match(vbs, /WScript\.Echo "ANIMATOR_RETURNED"/);
});

test('buildComRunVbs: startAnimator=false 时不调用 StartAnimator', () => {
  const vbs = buildComRunVbs({ dataSet: 'X', startAnimator: false });
  assert.ok(!vbs.includes('StartAnimator'));
  assert.match(vbs, /\r\n$/);
});

test('buildComRunVbs: 非法名字（引号 / 换行 / 空）被拒绝', () => {
  assert.throws(() => buildComRunVbs({ dataSet: 'a"b' }), (err) => err.code === 'CARSIM_ARG_INVALID');
  assert.throws(() => buildComRunVbs({ dataSet: 'a\r\nb' }), (err) => err.code === 'CARSIM_ARG_INVALID');
  assert.throws(() => buildComRunVbs({ dataSet: '  ' }), (err) => err.code === 'CARSIM_ARG_INVALID');
});

test('runCarSimCom: 缺 workDir/artifactsDir 直接参数错误', async () => {
  await assert.rejects(() => runCarSimCom({}, { dataSet: 'X' }), (err) => err.code === 'CARSIM_ARG_INVALID');
});
