/**
 * src/gui/index.mjs — GUI 工具族底层统一出口（供 src/mcp/tools/gui.mjs 消费）。
 */

export {
  GuiError,
  GUI_CODES,
  asGuiError,
  isGuiError,
  normalizeDatadir,
  samePath,
  extractDatadirFromCmd,
  extractParFromCmd,
  projectRootDir,
  resolveProgDir,
  resolveDatadir,
  resolveArtifactsDir,
  resolveBrowserExe,
  resolveVisualizerExe,
  resolveSolverExe,
  psAvailable,
  psAvailableSync,
  runPowerShell,
  runPowerShellJson,
  queryDesktop,
  listProcesses,
  findWindows,
  waitForWindow,
  focusWindow,
  resizeWindow,
  killTree,
  getGuiStatus,
  writeFileAtomic,
  readTextSafe,
  sleep,
  mergeCfgOpts,
} from './procs.mjs';

export {
  BROWSER_PROCESS_NAMES,
  MAX_WAIT_FOR_WINDOW_MS,
  clampWaitForWindowMs,
  buildBrowserArgs,
  isBrowserRunning,
  launchBrowser,
  ensureBrowserForLicense,
  focusBrowser,
  stopBrowser,
} from './browser.mjs';

export {
  RUN_ID_RE,
  DEFAULT_DISPLAY,
  VENDORED_TEMPLATE_REL,
  vendoredTemplatePath,
  expandTemplatePlaceholders,
  resolveAnimatorTemplate,
  stageParForLaunch,
  buildAnimatorPar,
  buildVisualizerArgs,
  playAnimation,
  exportVsrap,
} from './animator.mjs';

export {
  GUI_STATE_REL,
  INDEX_CACHE_REL,
  DEFAULT_SCREEN,
  INDEX_REBUILD_WARNING,
  resolveDataDir,
  resolveWorkDir,
  guiStatePath,
  indexCachePath,
  backupStamp,
  parseGuiState,
  readGuiState,
  setGuiLastDataset,
  invalidateIndexCache,
  prepareGuiForDataset,
} from './state.mjs';

export {
  LOG_COMPLETE_RE,
  isLogComplete,
  parseRunLog,
  listRunDirs,
  watchResults,
} from './watch.mjs';

export {
  COM_LIBRARY,
  COM_CATEGORY,
  COM_PROG_ID,
  buildComRunVbs,
  runCarSimCom,
} from './com.mjs';
