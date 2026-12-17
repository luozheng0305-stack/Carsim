/** 测试桩：core/simfile.mjs —— 返回 22 行 simfile 文本。 */
export async function buildSimfile(cfg, options = {}) {
  const runId = options.runId || 'Run_stub';
  const portsIn = options.portsIn || [1, 6];
  const portsOut = options.portsOut || [1, 28];
  const lines = [
    'SIMFILE',
    `SET_MACRO $(ROOT_FILE_NAME)$ ${runId}`,
    `SET_MACRO $(OUTPUT_PATH)$ ${cfg.dataDir}\\Results`,
    `SET_MACRO $(WORK_DIR)$ ${cfg.dataDir}\\`,
    `SET_MACRO $(OUTPUT_FILE_PREFIX)$ $(WORK_DIR)$Results\\${runId}\\LastRun`,
    'FILEBASE',
    `INPUT ${options.parPath || `${cfg.dataDir}\\Runs\\${runId}.par`}`,
    `INPUTARCHIVE ${runId}_all.par`,
    `ECHO ${runId}_echo.par`,
    `FINAL ${runId}_end.par`,
    `LOGFILE ${runId}_log.txt`,
    `ERDFILE ${runId}.vs`,
    `PROGDIR ${cfg.progDir}`,
    `DATADIR ${cfg.dataDir}`,
    `RESOURCEDIR ${cfg.progDir}\\Resources`,
    'PRODUCT_ID CarSim',
    `PRODUCT_VER ${options.productVer || '2022.1'}`,
    `VEHICLE_CODE ${options.vehicleCode || 'i_i'}`,
    `EXT_MODEL_STEP ${options.extModelStep || 0.001}`,
    `PORTS_IMP ${portsIn.join(',')}`,
    `PORTS_EXP ${portsOut.join(',')}`,
    'END',
  ];
  const text = lines.join('\r\n');
  return { simfilePath: options.outputPath, text, wroteRoot: options.writeRootSimfile === true };
}
