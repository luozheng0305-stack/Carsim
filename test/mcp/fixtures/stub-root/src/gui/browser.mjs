/** 测试桩：gui/browser.mjs —— 立刻返回 pid，不真的起窗口。 */
export function isBrowserRunning() {
  return false;
}

export async function launchBrowser(cfg, options = {}) {
  return {
    pid: 4242,
    reused: false,
    args: ['-p', options.datadir || cfg.dataDir],
    windowSeen: false,
    startedAt: Date.now(),
  };
}

export async function ensureBrowserForLicense() {
  return { pid: 4242, reused: true, waitedMs: 0 };
}
