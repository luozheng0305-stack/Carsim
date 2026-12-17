/** 测试桩：cosim/build.mjs。 */
export async function buildModel(cfg, options = {}) {
  return {
    modelPath: options.modelPath,
    simfilePath: options.simfilePath || `${cfg.artifactsDir}\\sim\\${options.runId}\\simfile.sim`,
    blockPath: 'carsim_cosim/CarSim S-Function',
    ports: { in: 6, out: 28 },
    solver: { type: 'FixedStepDiscrete', fixedStep: options.fixedStep || 0.001, stopTime: options.stopTime || 10 },
    warnings: [],
    matlabLog: 'stub matlab build ok',
  };
}
