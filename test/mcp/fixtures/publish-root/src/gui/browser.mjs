/**
 * 测试桩：gui/browser.mjs —— isBrowserRunning 受 CARSIM_TEST_BROWSER_RUNNING=1 控制
 * （在跑返回 {pid:4321}，否则 null）；launchBrowser 记录参数并立刻返回固定 pid。
 */
import { record } from '../../record.mjs';

export async function isBrowserRunning(cfg) {
  record({ fn: 'isBrowserRunning', dataDir: cfg.dataDir });
  if (String(process.env.CARSIM_TEST_BROWSER_RUNNING || '') === '1') {
    return {
      pid: 4321,
      name: 'CarSim_64.exe',
      commandLine: `CarSim_64.exe -p "${cfg.dataDir}"`,
      datadir: cfg.dataDir,
      windowTitle: 'CarSim',
      startedAt: Date.now(),
    };
  }
  return null;
}

export async function launchBrowser(cfg, options = {}) {
  record({
    fn: 'launchBrowser',
    dataDir: cfg.dataDir,
    opts: {
      minimized: options.minimized,
      noLicensePopup: options.noLicensePopup,
      waitForWindowMs: options.waitForWindowMs,
      focus: options.focus,
      hasSignal: Boolean(options.signal),
    },
  });
  return {
    pid: 4242,
    reused: false,
    args: ['-p', cfg.dataDir],
    windowSeen: false,
    startedAt: Date.now(),
  };
}
