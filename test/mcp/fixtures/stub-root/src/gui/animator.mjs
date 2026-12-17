/** 测试桩：gui/animator.mjs。 */
import fs from 'node:fs';
import path from 'node:path';

export function buildAnimatorPar(cfg, options = {}) {
  return { parPath: options.outPar, text: 'DATASET stub\r\nDISPLAY ON\r\n', edits: [] };
}

export async function playAnimation() {
  return { pid: 5555, reused: false, args: [] };
}

export async function exportVsrap(cfg, options = {}) {
  fs.mkdirSync(path.dirname(options.outFile), { recursive: true });
  fs.writeFileSync(options.outFile, 'VSRAP-STUB');
  return { outFile: options.outFile, bytes: 11, exitCode: 0 };
}
