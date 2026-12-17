/**
 * src/gui/com.mjs — CarSim.Application COM 自动化（经 cscript + VBScript）。
 *
 * 实测流程（2026-12-15，本机）：
 *   1) "C:\Program Files (x86)\CarSim2022.1_Prog\CarSim.exe" /RegServer 注册 HKCR\CarSim.Application；
 *   2) publishRunToLibrary 把 run 发到库（CarSim Run Control / Agent / <name>），
 *      移走 Configuration\index.cache，让 CarSim 下次启动重建索引；
 *   3) COM：CreateObject("CarSim.Application") → GoHome → Gotolibrary →
 *      Run "name","Agent" → 等一会 → StartAnimator。
 *   CarSim 自己会做 par 展开（Results\<datasetId>\Run_all.par），并生成 LastRun.vsb，
 *   这是「未展开的库存 run par 直接丢给 CLI 会 T=0 失败」的绕行路径。
 *
 * VBS 用 cscript //nologo 跑；脚本落 <cfg.workDir>\com\。GUI 不一定要先开，COM 会拉起。
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GuiError, GUI_CODES } from './procs.mjs';

export const COM_LIBRARY = 'CarSim Run Control';
export const COM_CATEGORY = 'Agent';
export const COM_PROG_ID = 'CarSim.Application';

function validateVbsText(value, what) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 120 || /[\r\n"`]/.test(s)) {
    throw new GuiError(GUI_CODES.ARG_INVALID, `${what} 不能为空、不能含引号/反引号/换行，且不超过 120 字符`, { [what]: s.slice(0, 160) });
  }
  return s;
}

function vbsQuote(value) {
  return String(value).replace(/"/g, '""');
}

/** 生成驱动 CarSim 运行并（可选）启动动画的 VBS 源码。 */
export function buildComRunVbs({
  dataSet,
  library = COM_LIBRARY,
  category = COM_CATEGORY,
  startAnimator = true,
  animatorDelayMs = 2500,
} = {}) {
  const ds = validateVbsText(dataSet, 'dataSet');
  const lib = validateVbsText(library, 'library');
  const cat = validateVbsText(category, 'category');
  const delay = Math.max(0, Math.min(60000, Math.floor(Number(animatorDelayMs) || 0)));
  const lines = [
    'Option Explicit',
    'On Error Resume Next',
    'Dim h',
    'Set h = CreateObject("CarSim.Application")',
    'If Err.Number <> 0 Then WScript.Echo "ERR_CREATE:" & Err.Description : WScript.Quit 2',
    'h.GoHome',
    'If Err.Number <> 0 Then WScript.Echo "ERR_GOHOME:" & Err.Description : Err.Clear',
    'WScript.Sleep 300',
    `h.Gotolibrary "${vbsQuote(lib)}", "${vbsQuote(ds)}", "${vbsQuote(cat)}"`,
    'If Err.Number <> 0 Then WScript.Echo "ERR_GOTOLIBRARY:" & Err.Description : Err.Clear',
    'WScript.Sleep 600',
    `h.Run "${vbsQuote(ds)}", "${vbsQuote(cat)}"`,
    'If Err.Number <> 0 Then WScript.Echo "ERR_RUN:" & Err.Description : Err.Clear',
    'WScript.Echo "RUN_RETURNED"',
  ];
  if (startAnimator) {
    lines.push(
      `WScript.Sleep ${delay}`,
      'h.StartAnimator',
      'If Err.Number <> 0 Then WScript.Echo "ERR_ANIM:" & Err.Description : Err.Clear',
      'WScript.Echo "ANIMATOR_RETURNED"',
    );
  }
  lines.push('Set h = Nothing');
  return lines.join('\r\n') + '\r\n';
}

/**
 * 跑一段 VBS：把自己的 VBS 写到 <cfg.workDir>\com\com-run-<ts>.vbs，cscript //nologo 执行。
 * @param {object} cfg
 * @param {{dataSet:string, library?:string, category?:string, startAnimator?:boolean, animatorDelayMs?:number, timeoutMs?:number}} opts
 * @returns {Promise<{ok:boolean, scriptPath:string, exitCode:number|null, timedOut:boolean, stdout:string, stderr:string, errors:string[]}>}
 */
export async function runCarSimCom(cfg, opts = {}) {
  const vbs = buildComRunVbs(opts);
  const workDir = cfg?.workDir || cfg?.artifactsDir;
  if (!workDir) {
    throw new GuiError(GUI_CODES.ARG_INVALID, 'runCarSimCom 需要 cfg.workDir 或 cfg.artifactsDir', {}, '用 loadConfig() 的 cfg 调用');
  }
  const dir = path.join(workDir, 'com');
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new GuiError(GUI_CODES.IO, `创建 COM 脚本目录失败：${dir}`, { err: err?.message || String(err) });
  }
  const scriptPath = path.join(dir, `com-run-${Date.now()}.vbs`);
  try {
    writeFileSync(scriptPath, vbs, 'latin1');
  } catch (err) {
    throw new GuiError(GUI_CODES.IO, `写 COM 脚本失败：${scriptPath}`, { err: err?.message || String(err) });
  }
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(1000, Math.floor(opts.timeoutMs)) : 120000;

  return await new Promise((resolve) => {
    execFile(
      'cscript.exe',
      ['//nologo', scriptPath],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        const out = String(stdout || '');
        const errText = String(stderr || '');
        const errors = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /^ERR_/.test(l));
        const timedOut = Boolean(err && (err.killed || err.code === 'ETIMEDOUT'));
        const exitCode = err && typeof err.code === 'number' ? err.code : err ? null : 0;
        const ok = !err && exitCode === 0 && errors.length === 0 && /RUN_RETURNED/.test(out);
        resolve({
          ok,
          scriptPath,
          exitCode,
          timedOut,
          stdout: out,
          stderr: errText,
          errors,
          ...(err && !timedOut ? { error: err.message } : {}),
        });
      },
    );
  });
}

export default { COM_LIBRARY, COM_CATEGORY, COM_PROG_ID, buildComRunVbs, runCarSimCom };
