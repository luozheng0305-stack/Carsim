# 最小实例：CarSim ↔ Simulink 联合仿真（6 入 28 出）

这条实例只用一条命令，就能把 **CarSim 2022.1 的 S-Function 模型建出来、跑起来、把结果读回来**。
它覆盖 MCP 工具 `carsim_build_cosim_model` / `carsim_run_cosim` 背后的全部 Node 封装
（`src/cosim/`）。

```text
node examples/cosim-hello/run_cosim.mjs               # 默认 stopTime = 0.5 s
node examples/cosim-hello/run_cosim.mjs --stop 1      # 跑 1 s
node examples/cosim-hello/run_cosim.mjs --stop 0.5 --rebuild   # 强制重建模型
```

预期输出（实数会随工况略有浮动）：

```text
[1/2] 构建模型 …
  ok=true model=C:\...\CarsimMCP\models\carsim_cosim.slx
  block=carsim_cosim/Mux6 ports=6进/28出 fixedStep=0.001 reused=false
[2/2] 运行联合仿真（stopTime=0.5s）…
  ok=true status=completed verdict=success
  rows=21 channels=674 t0=0 t1=0.5 rtime=0.2
  samples: Time=0.5 Vx=49.4793 Vy=0.0000 AVz=-0.0000 Ay=-0.0000 Beta=0.0000 Steer_SW=0.0000
  csv=C:\carsim-mcp-artifacts\cosim-cosim_example_run\Results\LastRun.csv
  matlab exit=-1073740940 (teardown 崩溃码 -1073740940 属已知可容错路径)
成功：CarsimMCP\models\carsim_cosim.slx 跑出 21 行 × 674 列。
```

`rows = stopTime / (iprint × tstep) + 1`：CarSim 默认 `iprint=25`、`tstep=0.001`，
即每 0.025 s 写一行，所以 0.5 s → 21 行；列数是 CarSim 输出的全部通道（moose 工况 674 列）。

## 1. 模型长什么样

`matlab/cosim_build.m` 幂等生成 `models/carsim_cosim.slx`：

```text
In1..In6 → Mux(6) → [CarSim S-Function] → Demux(28) → Terminator ×28
                       ├ SIMFILE       = <ASCII 路径>\simfile.sim
                       ├ Run_RTs       = off
                       ├ vs_state_ind  = Run
                       └ StopMode_ind  = Vehicle Model
```

* 求解器：Fixed-step / FixedStepDiscrete，`FixedStep = 0.001`（等于 simfile 的 `EXT_MODEL_STEP`）。
* 端口数由 CarSim 的 simfile 决定：`PORTS_IMP 1,6` / `PORTS_EXP 1,28`。
* 开环（28 路输出接 Terminator）是**默认且唯一稳定**的配置，原因见第 4 节。
* 重跑不会重复堆块：模型已在且 `rebuild=false` 时只刷新参数。

## 2. 跑之前 CarSim 侧发生了什么

联合仿真不能直接拿原 Run Control par 去跑，否则 CarSim 会崩（access violation）。原因与派生规则：

| 派生数据集 | 作用 |
| --- | --- |
| `IO_Channels\I_Channels\Import_cosim.par` | 声明 6 个导入通道：`IMP_STEER_SW`、`IMP_THROTTLE_ENGINE`、`IMP_PCON_BK`、`IMP_GEAR_TRANS`、`IMP_CLUTCH_D1`、`IMP_MENGINE` |
| `IO_Channels\O_Channels\Export_cosim.par` | 声明 28 个导出通道：`Vx Vy Vz AVx AVy AVz Ax Ay Az Yaw Pitch Roll Xo Yo Zo Beta Steer_SW Steer_L1 Steer_R1 Fx_* Fy_* Fz_* Kappa_L1 Alpha_L1 Station` |
| `Models\Simulink\Simlink_cosim.par` | 绑定模型文件、`OPT_IO_SYNC_FM 0`、`*TSTEP/*FREQ_MODEL = 0.001/1000`、关掉 CarSim 错误弹窗 |

规则一句话：**simfile 声明几路 I/O，run par 就必须定义几路 I/O 通道**。
原 Run Control par 一路都没定义，于是 `mdlStart` 越界 → MATLAB 直接 access violation。

`matlab/cosim_prepare.m` 会把整条 `PARSFILE` 引用闭包（本次 99 个文件）复制到
`<jobDir>\par\…` 并把每个 `PARSFILE` 改写成**绝对路径**，同时把顶层 par 的
`tstep` 对齐成 `EXT_MODEL_STEP`（0.001）。相对路径的 par 在别的目录里跑会在 T=0 报
`problem opening PARSFILE ... No such file or directory`，所以这一步不能省。

## 3. 为什么产物在 `C:\carsim-mcp-artifacts`

CarSim S-Function 的 `SIMFILE` 掩码参数**拒绝非 ASCII 路径**（报
`Simulink:Parameters:InvParamSetting`），而本项目路径含中文（`01-车辆仿真与工程`）。
`src/cosim/stage.mjs` 因此默认把工作目录 stage 到纯 ASCII 根
（`%LOCALAPPDATA%\CarsimMCP\stage`，其次 `C:\carsim-mcp-artifacts`），跑完再把
`LastRun.csv`、`LastRun_log.txt`、`result.json` 复制回项目 `artifacts\cosim-<runId>\`。
调用方不需要传任何路径参数。

## 4. 两个必须知道的实测结论

**（1）28 路输出不要接 Outport、不要开输出记录。**
接 Outport 或 `SaveOutput=on`（含 Dataset 格式）时，`sim()` 过程中 `vs_sf.mexw64`
会崩溃；同样的模型改成开环 + Terminator，CarSim 能一路算到 `StopTime`。
所以联合仿真的结果只从 CarSim 自己的 `LastRun.csv` 取，Simulink 侧只当"驱动骨架"用。

**（2）S-Function teardown 会把 MATLAB 子进程带崩，这是已知可容错路径。**
MATLAB 退出码 `-1073740940`（= `0xC0000374` heap corruption，日志里也写作 `-1.07374094E+9`）。
此时 CarSim 已经算完（`LastRun.csv` / `LastRun_log.txt` 都完整），所以：

* 成功判据 = **CSV 行数 > 0 且通道数 > 0**，退出码不作判据；
* 返回里带 `warnings: ["... the MATLAB child ended during S-Function teardown"]`；
* `matlab/cosim_run.m` 用的是"父进程写 driver、子进程 sim()"的两段式，
  父进程从不加载 `vs_sf`，因此 MCP 服务器本身不会被带崩。

## 5. MATLAB 侧对照（不经 Node）

```powershell
& "C:\Program Files\MATLAB\R2023b\bin\matlab.exe" -batch "addpath('C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP\matlab'); res = cosim_run(struct('stopTime',1,'rebuild',true)); disp(res.status); disp(res.rows); disp(res.sampleValues.Vx)"
```

一条命令自检（8 项检查，失败非 0 退出）：

```powershell
& "C:\Program Files\MATLAB\R2023b\bin\matlab.exe" -batch "run('C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP\matlab\cosim_selftest.m')"
```

## 6. 排错顺序

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `Simulink:Parameters:InvParamSetting` | SIMFILE 路径含中文 | 走 `stageJobDir`（默认已 stage），或把项目放到 ASCII 路径 |
| CarSim 日志 `problem opening PARSFILE` | par 用相对路径 | 用 `cosim_prepare` 生成的派生 par 闭包 |
| MATLAB `Access violation` 于 `vs_sf.mexw64+00020055` | simfile 声明 6/28 但 run par 没有 I/O 通道 | 派生 Import/Export/Models 三个数据集（本仓库已内置） |
| `sim()` 过程中崩溃 | 28 路输出接了 Outport / 开了输出记录 | 开环 + Terminator，结果读 CSV |
| exit `-1073740940` 但 CSV 有数据 | teardown 崩溃（已知） | 忽略退出码，按 CSV 判成功 |
| `cosim_build: 无法识别的字段名称 "sfBlock"` | 旧版本脚本字段名 | 已修复，用 `cfg.sfName` |
