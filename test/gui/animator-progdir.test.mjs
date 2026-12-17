import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAnimatorPar } from '../../src/gui/animator.mjs';
import { makeGuiFixture } from './fixture.mjs';

// 回归（2026-12-15）：显式 progDir 与 vendored 模板 `${PROGDIR}\\Resources\\` 同时出现时，
// inferTemplateProgDir 必须只取到 ...Prog，否则 replacePrefix 会把 Resources 削掉，
// VS Visualizer 找不到 3D 资源导致动画白屏。
test('buildAnimatorPar: 显式 progDir 保留模板 Resources search_path（动画白屏回归）', async () => {
  const fx = makeGuiFixture();
  const progDir = 'C:\\Program Files (x86)\\CarSim2022.1_Prog';
  const res = await buildAnimatorPar({
    datadir: fx.datadir,
    runId: fx.runId,
    artifactsDir: fx.artifactsDir,
    progDir,
  });

  const head = res.text.split(/\r?\n/).slice(0, 8).join('\n');
  assert.ok(
    res.text.includes(`${progDir}\\\\Resources\\`),
    `search_path 必须保留 Resources 目录，实际前 8 行:\n${head}`,
  );
  assert.ok(
    res.text.includes(`${progDir}\\\\Resources\\Animator\\Deprecated_Assets\\`),
    `Deprecated_Assets 搜索路径不得被削掉，实际前 8 行:\n${head}`,
  );
});
