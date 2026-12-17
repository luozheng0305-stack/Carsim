/** 测试桩：gui/procs.mjs。 */
export async function listProcesses() {
  return [
    {
      name: 'CarSim_64.exe',
      pid: 4242,
      datadir: 'C:/Users/luozh/Desktop/carsim_data',
      commandLine: '"C:\\CarSim_64.exe" -p "C:\\Users\\luozh\\Desktop\\carsim_data"',
      windowTitle: 'CarSim 2022.1',
      startedAt: 1700000000000,
    },
  ];
}

export async function findWindows() {
  return [{ pid: 4242, title: 'CarSim 2022.1' }];
}

export function psAvailable() {
  return true;
}
