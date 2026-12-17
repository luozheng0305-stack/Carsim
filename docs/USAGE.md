# CarSim MCP 使用手册（中文）

> 适用版本：CarSim 2022.1 + MATLAB R2023b + Node.js ≥ 20.11（本机实测 24.17.0）
> 平台：Windows x64。全部命令在项目根目录执行——
> `C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP`（**路径含中文，命令里一律加引号**）。

本手册覆盖四件事：A 改参数跑独立仿真并取结果、B 参数扫描/工况批量对比、
C CarSim↔Simulink 联合仿真、D 界面与动画。接口的字段级定义见 [`TOOL_SPEC.md`](./TOOL_SPEC.md)，
设计取舍见 [`DESIGN.md`](./DESIGN.md)。[`REVIEW.md`](./REVIEW.md) 是 t6 审查时的快照：
其中 **R1/R2/R3/R4/R5/R6/R7 已在 t3 修复**、**R8/R13/R14 已在 t10 修复**，
仍存在的是 R10（`set_params` 两种 diff 格式）与 R22（绝对路径不设白名单）——当前行为一律以本手册
§5「已知限制」为准（每条都标了修复状态）。

---

## 0. 读前须知（三条铁律 + 环境变量）

### 0.1 三条铁律

1. **CarSim 侧文件必须落在纯 ASCII 目录。**
   CarSim 2022.1 按 GBK/ANSI 打开文件，路径里出现中文必定打不开（报
   `problem opening PARSFILE`）。所以：CarSim 的 `.par` / `simfile.sim` / `Results`
   由服务器调度到纯 ASCII 目录（默认 `%LOCALAPPDATA%\carsim-mcp`，cosim 用
   `%LOCALAPPDATA%\CarsimMCP\stage`），而**数据库本身**（`carsim_data`）可以是中文路径——
   那是 CarSim 自己按 ANSI 打开的，本机验证可用。
   → 结论：不要把 `.par`、`simfile.sim` 手工丢进含中文的目录再让 CarSim 读。
2. **同一 DATADIR 默认只允许 1 个求解器实例。**
   每个 DATADIR 一个信号量，`CARSIM_MCP_MAX_PARALLEL` 默认 `1`。并发第二次调用会拿到
   `CARSIM_BUSY`（附占用者 pid/runId；`CARSIM_BUSY` 其实来自两层锁——core 槽位锁与 MCP
   DATADIR 互斥锁，区别见 §5 第 18 条）。想并行要显式调大该变量并自行确认许可充裕。
3. **每次 run 独占自己的目录。**
   `DATADIR\Runs\<runId>.par`、`DATADIR\Results\<runId>\`、
   `artifacts\sim\<runId>\simfile.sim`（对外副本，即响应里的 `simfilePath`）、
   `artifacts\runs\<runId>\provenance.json` + `solver.out.log` / `solver.err.log`、
   `<CARSIM_MCP_WORK_DIR>\runs\<runId>\root\`（求解器真实 cwd，默认
   `%LOCALAPPDATA%\carsim-mcp`，见 §5.10）、
   `<CARSIM_MCP_WORK_DIR>\runs\<runId>\overrides\`（派生副本）。
   默认**不写** `DATADIR\simfile.sim`（那是全局单例，见 §5.10）。

### 0.2 环境变量表

来源：`src/config.mjs`（env 优先，未设则用默认值）。别名两种写法等价。

| 变量 | 别名 | 默认值 | 说明 |
|---|---|---|---|
| `CARSIM_PROG_DIR` | `CARSIM_PROG` | `C:\Program Files (x86)\CarSim2022.1_Prog` | CarSim 程序目录（只读） |
| `CARSIM_DATA_DIR` | `CARSIM_DATADIR` | `C:\Users\luozh\Desktop\carsim_data` | 可写数据库根（`Runs/`、`Results/`、`Procedures/`…） |
| `CARSIM_MCP_ARTIFACTS` | — | `<项目>\artifacts` | 产物根（simfile、动画 par、report、matlab 日志） |
| `CARSIM_MATLAB_EXE` | — | `C:\Program Files\MATLAB\R2023b\bin\matlab.exe` | 联合仿真用 MATLAB |
| `CARSIM_MCP_WORK_DIR` | — | `%LOCALAPPDATA%\carsim-mcp` | CarSim 侧临时工作目录，**必须纯 ASCII** |
| `CARSIM_MCP_LOCK_DIR` | — | `%LOCALAPPDATA%\CarsimMCP\locks` | 槽位锁文件目录 |
| `CARSIM_MCP_MAX_PARALLEL` | — | `1`（范围 1–4） | 同时跑几个求解器 |
| `CARSIM_MCP_DISABLE_GUI` | — | 未设 | `1` = 不加载 GUI 工具族（无桌面/服务器上跑） |
| `CARSIM_MCP_LOG_DIR` / `CARSIM_MCP_LOG_FILE` / `CARSIM_MCP_LOG_LEVEL` / `CARSIM_MCP_LOG_TO_FILE` | — | 见 `src/mcp/log.mjs` | 服务器自身日志（写 stderr 之外的文件时用） |
| `CARSIM_VSRAP_STAGE` | — | `%LOCALAPPDATA%\CarsimMCP\stage` | `-vsrap` 导出的 ASCII 暂存根 |

只读探测一行（PowerShell）：

```powershell
node -e "import('./src/config.mjs').then(m=>console.log(JSON.stringify(m.resolveConfig(),null,2)))"
```

期望输出（节选，字段名与真实一致）：

```json
{ "progDir": "C:\\Program Files (x86)\\CarSim2022.1_Prog",
  "dataDir": "C:\\Users\\luozh\\Desktop\\carsim_data",
  "artifactsDir": "C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\artifacts",
  "workDir": "C:\\Users\\luozh\\AppData\\Local\\carsim-mcp",
  "solverExe": "C:\\Program Files (x86)\\CarSim2022.1_Prog\\Programs\\VS_SolverWrapper_CLI_64.exe",
  "matlabExe": "C:\\Program Files\\MATLAB\\R2023b\\bin\\matlab.exe",
  "lockDir": "C:\\Users\\luozh\\AppData\\Local\\CarsimMCP\\locks" }
```

---

## 1. 工作流 A：改参数 → 跑一次独立仿真 → 取结果

目标：在不污染原始数据集的前提下，改 `tstep`（或工况参数）派生一个新 run、跑完、把通道数值取回来。
全程 5 个工具调用，实测耗时 < 1 s（求解 10 s 仿真，tstep 0.001）。

### A1 找基线 run

```jsonc
// carsim_list_datasets
{ "kind": "Run", "filter": "moose", "limit": 3 }
```

返回（实测）：

```json
{ "ok": true, "kind": "Run", "root": "Runs", "count": 3, "total": 577, "truncated": true,
  "datasets": [ { "name": "Run_moose_awd50_20.par",
                  "path": "C:\\Users\\luozh\\Desktop\\carsim_data\\Runs\\Run_moose_awd50_20.par",
                  "rel": "Run_moose_awd50_20.par", "dir": "", "size": 2298,
                  "mtimeMs": 1795249863802, "kind": "Run" } ] }
```

> `name` 带 `.par` 后缀；`total` 是扫描到的总数，`count` 才是本次返回条数。
> `kind` 的枚举只有 **`Run` / `Vehicle` / `Procedure` / `Road` / `Other`** 五个
> （Plot、Animator、IO_Channels 等都归 `Other`）；`root` 可以指任意子目录（如 `"root":"IO_Channels"`）
> 来精确浏览，`recursive:true` 递归。

本文统一用 `Run_moose_fwd50_50` 作基线（E-Class，前进 50 km/h，10 s）。

### A2 看当前参数

```jsonc
// carsim_get_params —— 从 run par 看 tstep（source:"run"）
{ "runId": "Run_moose_fwd50_50", "source": "run", "names": ["tstep", "iprint"] }
```

```jsonc
// 或从上次运行的 LastRun_end.par 看全量解析结果（source:"end"，537+ 项）
{ "runId": "Run_moose_fwd50_50", "source": "end", "names": ["TSTEP"] }
```

实测返回：

```json
{ "ok": true, "source": "end",
  "path": "C:\\Users\\luozh\\Desktop\\carsim_data\\Results\\Run_moose_fwd50_50\\LastRun_end.par",
  "count": 1, "total": 1, "truncated": false,
  "params": [ { "name": "TSTEP", "value": "0.0005", "numericValue": 0.0005, "lineNo": 79 } ],
  "entries": [ { "name": "TSTEP", "value": "0.0005", "numericValue": 0.0005, "lineNo": 79 } ] }
```

> **用 `params`，忽略 `entries`**。`entries` 是历史遗留的同内容副本（REVIEW R8 待清理）。
> `names` 支持 `match:"glob"`（如 `["SPEED*"]`）与 `match:"contains"`。

顺带看整个 run par 的结构（行数、换行、BOM、include 闭包）：

```jsonc
// carsim_read_par —— 注意路径参数叫 path，不是 parPath
{ "runId": "Run_moose_fwd50_50", "limit": 3 }
```

```json
{ "ok": true, "path": "C:\\...\\Runs\\Run_moose_fwd50_50.par", "format": "par",
  "lineCount": 87, "eol": "\r\n", "hasBom": false,
  "entries": [ { "name": "PARSFILE", "value": "", "lineNo": 1, "kind": "directive", "raw": "PARSFILE" },
               { "name": "PRODUCT_NAME", "value": "CarSim", "lineNo": 2, "kind": "entry", "raw": "PRODUCT_NAME CarSim" } ],
  "includes": [ { "rel": "", "abs": "C:\\Users\\luozh\\Desktop\\carsim_data", "exists": true } ] }
```

`format` 可选 `auto`/`par`/`simfile`；`path` 可以指向任意 `.par` 或 `simfile.sim`。

### A3 改参数：先 dryRun 看 diff，再真派生

```jsonc
// carsim_set_params（dryRun，不落盘）
{ "runId": "Run_moose_fwd50_50", "target": "procedure",
  "set": { "SPEED_TARGET_CONSTANT": 30 }, "dryRun": true }
```

实测返回：

```json
{ "ok": true, "dryRun": true, "target": "procedure",
  "baseParPath": "C:\\Users\\luozh\\Desktop\\carsim_data\\Runs\\Run_moose_fwd50_50.par",
  "changes": [ { "target": "procedure", "name": "SPEED_TARGET_CONSTANT", "from": "50", "to": "30",
                 "lineNo": 29,
                 "file": "C:\\Users\\luozh\\Desktop\\carsim_data\\Procedures\\Proc_moose_fwd50_50.par" } ],
  "diff": "SPEED_TARGET_CONSTANT: 50 -> 30", "overrides": [] }
```

去掉 `dryRun`（或置 `false`）即真派生，返回里多 `parPath`（`Runs\Run_moose_fwd50_50_mcp001.par`）、
`overrides[]`、`provenancePath`，`diff` 变成两行 `-键 旧值` / `+键 新值`。

> **`target` 要选对**：`tstep`/`iprint`/`OPT_*` 在 **run par** 里（`target:"run"`）；
> `SPEED_TARGET_CONSTANT`、`TSTOP`、路面/转向设置等在被 `PARSFILE` 引用的子数据集里
> （`target:"procedure"` / `"vehicle"`）。选错会报 `CARSIM_ARG_INVALID`（键不存在）。
> 结构键（`PARSFILE`/`MODEL_LAYOUT`/`SIMFILE`/`END` …）默认拒绝，需 `allowStructural:true`。

### A4 跑：一步合并「派生 + 运行」

```jsonc
// carsim_run —— runId 是**基线**，newRunId 是新 run 的名字；set 等价于先 set_params
{ "runId": "Run_moose_fwd50_50",
  "newRunId": "Run_docs_sample",
  "target": "run",
  "set": { "TSTEP": 0.001 },
  "mode": "headless",
  "timeoutMs": 300000 }
```

实测返回（真实运行，`durationMs` 指求解器进程）：

```json
{ "ok": true, "runId": "Run_docs_sample",
  "runDir": "C:\\Users\\luozh\\Desktop\\carsim_data\\Results\\Run_docs_sample",
  "mode": "headless", "driver": "cli",
  "parPath": "C:\\Users\\luozh\\Desktop\\carsim_data\\Runs\\Run_docs_sample.par",
  "simfilePath": "C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\artifacts\\sim\\Run_docs_sample\\simfile.sim",
  "exitCode": 0, "timedOut": false, "durationMs": 410,
  "status": { "stopTime": 10, "stopReason": "Stop time reached",
              "rtime": 0.017581, "readTime": 0.108632, "errors": [], "licenseSuspected": false },
  "artifacts": { "csv": "...\\Results\\Run_docs_sample\\LastRun.csv",
                 "vs":  "...\\Results\\Run_docs_sample\\LastRun.vs",
                 "log": "...\\Results\\Run_docs_sample\\LastRun_log.txt",
                 "endPar": "...\\Results\\Run_docs_sample\\LastRun_end.par" },
  "licenseSuspected": false,
  "warnings": [ "已派生参数副本：runId=Run_docs_sample（base 未改动）。" ],
  "derivedFrom": "Run_moose_fwd50_50", "overrides": [] }
```

判读要点：

- `ok:true` + `exitCode:0` 是最低门槛；**源码判定**还要看 `status.stopTime` 是否等于目标时长。
- `status.rtime` = 计算时间/仿真时间（越小越快）；`status.readTime` = 读输入参数耗时。
- 出错时看 `logTail`（最后 20 行）与 `status.errors`；`licenseSuspected:true` 时改用
  `mode:"browser-license"`（见 §5.4）。

### A5 取结果：通道 + 统计

```jsonc
// carsim_read_results
{ "runId": "Run_docs_sample",
  "channels": ["Time", "Vx", "AAx"],
  "maxRows": 5,
  "stats": true }
```

实测返回：

```json
{ "ok": true, "runId": "Run_docs_sample",
  "csvPath": "C:\\Users\\luozh\\Desktop\\carsim_data\\Results\\Run_docs_sample\\LastRun.csv",
  "totalRows": 201, "rows": 5, "stride": 50,
  "channels": ["Time", "Vx", "AAx"],
  "time": [0, 2.5, 5, 7.5, 10],
  "data": { "Vx":  [50, 48.65634983482, 36.02899301381, 25.35335120399, 26.37266884727],
            "AAx": [-1.634197355813e-17, 5.424331476916, -1.60566330725,
                    0.5403768509389, -2.769432846418] },
  "stats": { "Vx":  { "min": 24.06964497904, "max": 50, "mean": 36.13042731079,
                      "last": 26.37266884727, "rms": 37.520316503119034 },
             "AAx": { "min": -7.271012651965, "max": 7.753984762678,
                      "mean": -0.006226534875267121, "last": -2.769432846418,
                      "rms": 3.0882455850925985 } },
  "truncated": true, "warnings": [] }
```

- `totalRows` 是 CSV 全部数据行（`10 s / 0.001 + 1 = 10001` 才对；**201 行 = 10 s / 0.05 s**，
  因为 `iprint 50` 抽稀写盘）——要改输出密度就一起改 `iprint`。
- `stats` 用**全量行**算，与 `maxRows` 降采样无关。
- 通道名大小写敏感，写错不报错而是落进 `warnings`（`unknown channel: Vx`）并从 `channels` 省略。
- 想要全部列名与列数：`"includeColumns": true`（回 `columns` 对象，`columns.count` 是列数，见 §5.4）。
- 响应超 48 KB 会自动落 `artifacts\reports\results_<runId>_<ts>.json` 并回 `artifactPath + preview`。

### A6 物理判读（本次真实数据）

| 量 | 值 | 含义 |
|---|---|---|
| `Vx` 初值 | 50 km/h | 与 procedure 的目标车速一致（参数确实生效） |
| `Vx` 末值 | 26.37 km/h | 松油门后 10 s 内自然减速到 26 km/h |
| `AAx` min | −7.27 m/s² | 峰值减速度（初段风阻 + 滚阻 + 传动阻力） |
| `AAx` rms | 3.09 m/s² | 全程减速度均方根 |

对照基线 `Run_moose_fwd50_50`（`tstep 0.0005`、201 行以外的 401 行）：
`Vx` min 23.88、`AAx` min −7.82 —— 同工况不同步长，量级一致，说明改 `tstep` 没有破坏模型。

---

## 2. 工作流 B：参数扫描 / 工况批量对比

### 2.1 一次调用扫多个点

```jsonc
// carsim_run_sweep —— 每点派生独立 run，按槽位串/并行
{ "baseRunId": "Run_moose_fwd50_50",
  "target": "procedure",
  "points": [ { "SPEED_TARGET_CONSTANT": 30 }, { "SPEED_TARGET_CONSTANT": 50 }, { "SPEED_TARGET_CONSTANT": 70 } ],
  "prefix": "spd",
  "concurrency": 1,
  "mode": "headless",
  "readResults": { "channels": ["Vx", "AAx"], "maxRows": 50 } }
```

返回结构：

```json
{ "ok": true, "total": 3, "succeeded": 3, "failed": 0, "durationMs": 4210,
  "points": [ { "index": 0, "runId": "Run_moose_fwd50_50_spd_p1",
                "params": { "SPEED_TARGET_CONSTANT": 30 },
                "ok": true, "durationMs": 1203,
                "status": { "stopTime": 10, "stopReason": "Stop time reached", "rtime": 0.02 },
                "samples": { "Vx": { "min": 22.1, "max": 30, "mean": 24.6 },
                             "AAx": { "min": -6.9, "max": 0.4, "mean": -0.2 } } } ] }
```

规则：

- `points` 1–50 个，支持两种写法（R14 已修：t10）：扁平 `{"键": 值}`，或结构化
  `{target:"procedure", set:{...}, parPath?}`（`target` 可 run/procedure/vehicle/file，
  `file` 必须给 `parPath`）。同一组 `(target, parPath)` 只打一个数据集，跨数据集请分组或分两轮。
- 单点失败不影响其它点：`points[i].ok=false` + `points[i].error{code,message}`；
  **部分失败时顶层 `ok` 仍是 `true`**，看 `failed` 计数。
- `concurrency` 受 `CARSIM_MCP_MAX_PARALLEL` 夹紧；许可只够一个就在 `MAX_PARALLEL=1` 下排队。
- `readResults` 存在时才会把每点的通道统计塞进 `samples`；不给就只有 `status`。

### 2.2 手工对比（不写脚本）

```jsonc
{ "runId": "Run_moose_fwd50_50_spd_p1", "channels": ["Vx", "AAx"], "stats": true, "maxRows": 1 }
{ "runId": "Run_moose_fwd50_50_spd_p3", "channels": ["Vx", "AAx"], "stats": true, "maxRows": 1 }
```

比 `stats.mean` / `stats.min` 即可（`maxRows:1` 只要统计，不搬数据）。

### 2.3 稳健性建议

1. **先 dryRun 验键名**：`set_params` 跑一次 `dryRun:true`，确认 `changes` 非空再批量。
2. 点数 × 单点耗时决定总时长，超过 `timeoutMs`（默认 600 s）会被整体判定失败。
3. 每点会真实写入 `Runs\` 与 `Results\`；批量后按需清理 `Run_<base>_<prefix>_p*`。

---

## 3. 工作流 C：CarSim ↔ Simulink 联合仿真（6 进 / 28 出）

### 3.1 原理

CarSim 提供 `Solver_SF.slx` 里的 **CarSim S-Function** 块（底层 `vs_sf.mexw64`）。
块在运行期用两份文件工作：

1. `simfile.sim`（结构固定、**行数不固定**：由 CarSim 维护并会追加 `GUI_REFRESH_V` / `ANIFILE`
   等键，工具按结构解析不按行数）——声明 `PORTS_IMP 1,6`、`PORTS_EXP 1,28`、`EXT_MODEL_STEP 0.001`、
   输入/输出文件前缀；
2. 派生后的 run `.par` → 其中再引用
   `IO_Channels\I_Channels\Import_cosim.par`（6 个导入通道）、
   `IO_Channels\O_Channels\Export_cosim.par`（28 个导出通道）、
   `Models\Simulink\Simlink_cosim.par`（`OPT_IO_SYNC_FM 0`、`TSTEP 0.001`、`FREQ_MODEL 1000`）。

缺 1、2 中任何一项，`mdlStart` 会越界，表现为 MATLAB access violation——**不是模型画错了**，
而是数据库侧的 IO 通道数据集没配好。本服务器的 `carsim_build_cosim_model` 会自动派生这三份文件。

### 3.2 模型接线（自动生成，可手改）

```
In1 ──┐
In2 ──┤
In3 ──┼─▶ Mux(6) ─▶ ┌───────────────────────┐ ─▶ Demux(28) ─▶ Terminator ×28
In4 ──┤             │ CarSim S-Function     │
In5 ──┤             │ (vs_sf.mexw64)        │
In6 ──┘             └───────────────────────┘
                     SIMFILE = artifacts\sim\<runId>\simfile.sim
```

- 求解器：`Fixed-step` / `FixedStepDiscrete`，`FixedStep = 0.001`，`StopTime = stopTime`。
- **28 路输出默认接 Terminator、不接 Outport、不开 SaveOutput**：`vs_sf.mexw64` 在
  `sim()` 收尾阶段对端口很敏感，接 Outport 会触发崩溃。要取数请读 CarSim 自己写的
  `LastRun.csv`（`carsim_run_cosim` 就是这么做的）。
- 生成后的模型：`models\carsim_cosim.slx`（`rebuild:true` 会丢弃手工改动重建）。

### 3.3 六个输入通道（`PORTS_IMP 1,6`）

| # | 通道 | 单位 | 说明 |
|---|---|---|---|
| In1 | `IMP_STEER_SW` | deg | 方向盘转角（正=左转） |
| In2 | `IMP_THROTTLE_ENGINE` | 0–1 | 油门开度 |
| In3 | `IMP_PCON_BK` | MPa | 主缸制动压力 |
| In4 | `IMP_GEAR_TRANS` | — | 目标挡位（0=空挡，1..n=前进挡，负=倒挡） |
| In5 | `IMP_CLUTCH_D1` | 0–1 | 离合器 1 位置（1=分离） |
| In6 | `IMP_MENGINE` | rpm | 发动机转速 |

> 开环模式下这 6 路**不参与物理计算**（驾驶员模型照常工作），只用于闭环/外部控制器接管。
> 想真正接管驾驶，把样机改成闭环并在 `Import_cosim.par` 里加 `OPT_*` 开关。

### 3.4 二十八个输出通道（`PORTS_EXP 1,28`）

顺序与 `vs_sf` 块的输出端口一一对应，`carsim_run_cosim` 回读的 CSV 列名也是这一套：

| 组 | 通道（按端口顺序） |
|---|---|
| 速度（6） | `Vx` `Vy` `Vz` `AVx` `AVy` `AVz` |
| 加速度（3） | `Ax` `Ay` `Az` |
| 姿态（3） | `Yaw` `Pitch` `Roll` |
| 位置（3） | `Xo` `Yo` `Zo` |
| 侧偏角（1） | `Beta` |
| 转向（3） | `Steer_SW` `Steer_L1` `Steer_R1` |
| 轮胎力（6） | `Fx_L1` `Fx_R1` `Fy_L1` `Fy_R1` `Fz_L1` `Fz_R1` |
| 轮胎状态（2） | `Kappa_L1` `Alpha_L1` |
| 里程（1） | `Station` |

（L1/R1 = 左前/右前轮。要加后轮或换通道，改 `matlab/cosim_prepare.m` 里的 `cfg.exports`
并同步 `PORTS_EXP 1,28` 与模型端口数。）

### 3.5 固定步长注意事项（必读）

1. `FixedStep` 必须等于 `simfile.sim` 的 `EXT_MODEL_STEP`（默认 **0.001 s**）——
   两者不等会直接崩在 `mdlStart`。
2. run par 里的 `tstep` 也要对齐到 `0.001`（`matlab/cosim_prepare.m` 自动改）。
3. 输出行数 ≈ `StopTime / (iprint × tstep) + 1`，默认 `iprint 25` ⇒ 每 0.025 s 一行；
   想要 1001 行就把 `iprint` 改成 1（文件会明显变大）。
4. 变步长求解器（ode45 等）**不可用**，S-Function 只支持离散/定步长调用。
5. 仿真结束后的 MATLAB 子进程可能以 `-1073740940`（`0xC0000374`，堆损坏）退出——
   这是 S-Function 卸载阶段的已知现象，**此时 CSV 已经完整落盘**。判据看
   `rows > 0` 且 `channels > 0`，不要看退出码（见 §5.9）。

### 3.6 跑法一：MCP 两个调用

```jsonc
// ① 建/更新模型
{ "carsim_build_cosim_model": { "runId": "Run_moose_fwd50_50", "stopTime": 1 } }
```

返回（节选）：

```json
{ "ok": true, "modelPath": "C:\\...\\CarsimMCP\\models\\carsim_cosim.slx",
  "simfilePath": "C:\\...\\artifacts\\sim\\Run_moose_fwd50_50\\simfile.sim",
  "blockPath": "carsim_cosim/Mux6",
  "ports": { "in": 6, "out": 28 },
  "solver": { "type": "FixedStepDiscrete", "fixedStep": 0.001, "stopTime": 1 },
  "warnings": [] }
```

```jsonc
// ② 跑联合仿真并回收结果
{ "carsim_run_cosim": { "runId": "Run_moose_fwd50_50", "stopTime": 1 } }
```

返回（节选，字段名与真实一致）：

```json
{ "ok": true, "jobId": "cosim_example_run", "modelPath": "...\\models\\carsim_cosim.slx",
  "csvPath": "...\\artifacts\\cosim\\cosim_example_run\\Results\\LastRun.csv",
  "rows": 9, "channels": 674, "t0": 0, "t1": 0.2,
  "matlabExitCode": -1073740940,
  "sampleValues": { "Vx": 49.90788534952, "Vy": 5.258931128976e-17, "AVz": -9.51333243001e-17,
                    "Ay": 1.09574736603e-17, "Steer_SW": 0, "Time": 0.2 },
  "warnings": [ "...工作目录含非 ASCII 字符，已自动暂存到 ASCII 根...",
                "CarSim results recovered from disk (the MATLAB child ended during S-Function teardown)" ] }
```

> 上面 `rows=9 / t1=0.2` 是 `stopTime=0.2` 的示例运行（实测 67.2 s 墙钟）。
> `stopTime=10` 大约 3–5 分钟（含 MATLAB 编译）。**首次编译最慢，之后有缓存**。

### 3.7 跑法二：一条命令（Node）

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"
node examples\cosim-hello\run_cosim.mjs --stop 1
```

期望输出（形状固定，数字随机器）：

```
[1/2] 构建模型 …
  ok=true model=C:\...\CarsimMCP\models\carsim_cosim.slx
  block=carsim_cosim/Mux6 ports=6进/28出 fixedStep=0.001 reused=false
[2/2] 运行联合仿真（stopTime=1s）…
  ok=true status=completed verdict=success
  rows=41 channels=674 t0=0 t1=1 rtime=null
  samples: Vx=49.9079 Vy=0.0000 AVz=-0.0000 Ay=0.0000 Beta=0.0000 Steer_SW=0.0000 Time=1.0000
  csv=C:\...\artifacts\cosim\cosim_example_run\Results\LastRun.csv
  matlab exit=-1073740940 (teardown 崩溃码 -1073740940 属已知可容错路径)
```

### 3.8 跑法三：MATLAB 侧自检（不经过 MCP）

```powershell
& "C:\Program Files\MATLAB\R2023b\bin\matlab.exe" -batch "run('C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP\matlab\cosim_selftest.m')"
```

`cosim_selftest.m` 做 8 项检查：MATLAB 版本、`Solver_SF.slx` 存在、`vs_sf.mexw64` 可加载、
`addpath` 生效、S-Function 端口数、`cosim_prepare` 能否派生 IO 通道、模型能否 update diagram、
一次极短 `sim()`。任何一步失败都会打印具体缺项。

### 3.9 联合仿真常见报错 → 处置

| 现象 | 根因 | 处置 |
|---|---|---|
| `CARSIM_NOT_READY`（matlab/Solver_SF/vs_sf 缺失） | `CARSIM_MATLAB_EXE` 指错，或 CarSim 未装 Simulink 接口 | 设 `CARSIM_MATLAB_EXE`；确认 `<PROG>\Programs\solvers\Matlab\vs_sf.mexw64` 存在 |
| `matlab access violation` / `0xC0000005` | IO 通道数据集没配（缺 `Import_cosim.par` / `Export_cosim.par`），或端口数不匹配 | 用 `carsim_build_cosim_model` 重新派生；别手改 `PORTS_IMP/PORTS_EXP` |
| `Unable to open ... simfile.sim` | `simfile.sim` 落在含中文的路径 | 交给服务器调度（自动落 `%LOCALAPPDATA%\CarsimMCP\stage`）；CARSIM_VSRAP_STAGE 同样要 ASCII |
| 模型能编译但一跑就崩在 `mdlStart` | `FixedStep ≠ EXT_MODEL_STEP` | 统一 `0.001` |
| `CARSIM_TIMEOUT` | 首次编译 + 长 stopTime | `timeoutMs` 给 900000，先 `stopTime:1` 试通 |
| `CARSIM_MATLAB_FAILED`（带 `matlabLogTail`） | 许可被占、模型语法错、路径错 | 读 `artifacts\matlab\<job>\matlab.log` |
| `rows=0` | CarSim 侧没跑起来（IO 通道/许可） | 看 `artifacts\cosim\<job>\Results\LastRun_log.txt` |

---

## 4. 工作流 D：界面、动画与「人在界面点 Run」

### 4.1 打开 CarSim 界面

```jsonc
{ "carsim_open_gui": { "minimized": false, "noLicensePopup": true, "waitForWindowMs": 15000 } }
```

```json
{ "ok": true, "pid": 18080, "reused": false,
  "args": ["-min", "-nolicensepopup", "-p", "C:\\Users\\luozh\\Desktop\\carsim_data"],
  "datadir": null,
  "effectiveDatadir": "C:\\Users\\luozh\\Desktop\\carsim_data", "windowSeen": true }
```

> `datadir` 回的是**你传进来的那个值**（没传就是 `null`），真正生效的是 `effectiveDatadir`
> （来自 `CARSIM_DATA_DIR`）——`src/mcp/tools/gui.mjs:59-60`。

实测：开窗约 **4.1 s**，标题 `[carsim_data] CarSim Run Control`，窗口 2900×1560。
幂等：已在跑则 `reused:true` 且 pid 不变，不重复拉起。
（实现细节：`-p <DATADIR>` 必须是命令行**最后一个**参数，CarSim 会把其后所有 argv 拼进路径。）

`waitForWindowMs` 的限制分**两层**，别写成一句：

- **MCP 层拒绝**：schema 是 `z.number().int().min(0).max(60000)`（`src/mcp/tools/gui.mjs:37`），
  传 `60001` 或 `1.5` 直接 `CARSIM_ARG_INVALID`，不会进 GUI 层。
- **GUI 层夹紧**：`src/gui/browser.mjs:56` `MAX_WAIT_FOR_WINDOW_MS = 60000`，`:62-77`
  `clampWaitForWindowMs` 把越界值夹到边界并给 `warning`（`:73`）；负数归 0 且 warning（`:66`），
  非数字归 0 但**不告警**（`:64`）。生效点 `:201-202` / `:212-218` / `:246`，`playAnimation`
  同样走这套夹紧。

手写命令行还有一条硬要求：`Start-Process CarSim_64.exe` 不带 `-WorkingDirectory` 时 CarSim
起不来并弹 `...\sgui_lib\all_panels.uir` 找不到——**cwd 必须是 PROGDIR**（`launchBrowser` 已正确设置，
自己拼命令行的人会踩）。

**想让界面直接显示某次 run？** `carsim_open_gui({showRunId, showName?})`（t23 起）会先把这个 run
发布成库里的 Agent 数据集、写 `gui.state`，再启动：顺序是 `assertRunId` → `isBrowserRunning`（在跑就
`CARSIM_BUSY`）→ `publishRunToLibrary` → `prepareGuiForDataset` → 原启动流程；返回体追加
`showRunId` / `published{runDataset,datasets,warnings}` / `indexRebuildExpected:true` / `warnings`。
完整流程与界面里看到什么，见 §4.8。

### 4.2 回放动画

```jsonc
{ "carsim_animate": { "runId": "Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9",
                      "display": "on", "windowSize": [1280, 720], "runSlot": 3 } }
```

```json
{ "ok": true, "runId": "Run_4c3cbae4-...",
  "parPath": "C:\\...\\artifacts\\anim\\Run_4c3cbae4-...\\animator.par",
  "launchParPath": "C:\\Users\\luozh\\AppData\\Local\\CarsimMCP\\stage\\play-9f2c1ab73d44\\animator.par",
  "staging": { "staged": true, "stageDir": "C:\\Users\\luozh\\AppData\\Local\\CarsimMCP\\stage\\play-9f2c1ab73d44",
               "source": "C:\\...\\artifacts\\anim\\Run_4c3cbae4-...\\animator.par" },
  "templateUsed": "vendored",
  "vsFile": "C:\\...\\Results\\Run_4c3cbae4-...\\LastRun.vs",
  "pid": 42310, "reused": false,
  "args": ["-res", "1280", "720", "C:\\Users\\luozh\\AppData\\Local\\CarsimMCP\\stage\\play-9f2c1ab73d44\\animator.par"],
  "edits": [ { "line": 28, "from": "DATASET ...LastRun.vs", "to": "DATASET ...\\Run_4c3cbae4-...\\LastRun.vs" },
             { "line": 32, "from": "DISPLAY OFF", "to": "DISPLAY ON" } ] }
```

**一条必须记住的结论：par 的「内容」是 UTF-8、无碍；par 的「路径」必须是纯 ASCII。**

这是「同一份 par 有时渲染成功、有时一片空白」的真因（此前文档把空白窗归因于 DirectX 抓图，那是另一码事）：

- 把 par 直接从中文路径传给 VS Visualizer：**窗口起得来，但画面空白**，状态栏停在 `0.00000/60.0`；
  `%LOCALAPPDATA%\VS Visualizer\2022\log.txt` 只到 GL 初始化，**没有** `Loading nested Parsfile` 这一行。
- 把同一份 par 拷到 ASCII 路径再启动：立刻正常渲染。
- 所以 `carsim_animate` 现在会先把 par **ASCII 暂存**到
  `%LOCALAPPDATA%\CarsimMCP\stage\play-<sha1 前 12 位>\animator.par` 再启动，回包里给
  `launchParPath`（真正传给 Visualizer 的路径）与 `staging`；`parPath` 仍是**生成物本体**
  （在 `artifacts\anim\...`，可能是中文路径，方便你查看）。

关于模板（旧文档说错，以此为准）：

- 模板**内置**在仓库 `assets\animator.template.par`（33 行 CRLF，`${DATADIR}` / `${PROGDIR}` /
  `${RUN_ID}` 占位，无写死路径）。选择顺序：显式 `templatePath` > **vendored（默认）** >
  `<DATADIR>\Runs\animator.par`（**仅兜底**，因为该文件会被 CarSim 每次运行重写）。
- 回包的 `templateUsed` 是 `'explicit'` / `'vendored'` / `'datadir'` 三值之一；默认应为 `vendored`。
- 若兜底读到共享模板且缺 `DATASET`（残片），服务器会用 vendored 重建并只给一条 `warning`。
- vendored 模板第 32 行是 `DISPLAY OFF`（批处理用），界面可见时被改成 `DISPLAY ON`；
  服务器只为本次 run 生成副本，**不改模板**。
- **动画 par 的 `PARSFILE` 指向 `Results\<runId>\LastRun_all.par`（展开版），不是 `Runs\<runId>.par`**。
  `LastRun_all.par` 里才有 `ADD_REFERENCE_FRAME L1 Wheel` / `SET_X_NAME X_L1` 等车轮参考帧定义；
  指原始 run par 时车身、道路、锥桶都正常，但**车轮停在车底不随车动**（2026-12-15 实测，已修）。
  CarSim GUI 自己生成的 `Runs\animator.par` 同样指向 `LastRun_all.par`。
- 前置检查 `CARSIM_PRECONDITION`：缺 `LastRun.vsb`、缺 `LastRun_all.par`、缺路面 `.ani` 直接拒绝
  （CarSim 自己的错误弹窗会晚 10 s 以上，等弹窗等于误判成功）。
- 3D 视口是 DirectX 表面，**截图 API 抓不到内容**（白底）——这与上面的 ASCII 路径问题不是同一件事：
  前者是抓图限制（状态栏时间仍在前进），后者是根本不渲染（状态栏停在 0）。
- 只想导出不要窗口：用 `carsim_export_animation`（内部按 `display:"off"` 生成 par）。

### 4.3 等人在界面里点 Run（先看两条先决条件）

**先决条件 1：界面 run 默认没有 CSV。** run par 里的 `OPT_VS_FILETYPE` 决定输出格式：
`2` = 32 位 VS 二进制（只写 `LastRun.vs` / `.vsb` / `_all.par` / `_echo.par` / `_end.par` / `_log.txt`，
**没有 `LastRun.csv`**）；`4` = CSV 文本（`LastRun.csv` + `.vs`，**没有 `.vsb`**）；`1` = 64 位 VS。
界面点 Run 的 run par 是 `2`。实测 `Results\Run_a631f256-16f6-4786-822c-364716aa9dcc`：`.vs` 21,170 B、
`.vsb` 870,372 B，无 CSV。要 CSV：`carsim_set_params({ runId, set: { OPT_VS_FILETYPE: 4 } })` 派生副本，
再 `carsim_run({ runId: <新 runId>, mode: "interactive", interactiveDriver: "com" })` 跑副本
（副本不再出 `.vsb`，动画仍用原 run 调 `carsim_animate`）。而 `carsim_watch_results` 的 `requireCsv`
**默认 `true`**——拿默认值去接界面 run 会一直等不到「完整」，候选里带 `missing:["csv-missing"]`，
最后 `CARSIM_TIMEOUT`（hint 会提示检查是否点了 Run / `includeExisting`）。所以接界面 run 必须显式 `requireCsv:false`：

**先决条件 2：CarSim 会原地重写 Results 目录。** 它用 par 名做目录名，同一个 par 再点一次 Run 是
**重写同一目录**（实测 `Run_a631f256-...` 的 mtime 02:46 → 03:19，目录数不变）。因此
`includeExisting:false`（默认）可能把「刚被重写的老目录」当成已有而漏掉；界面场景用
`includeExisting:true` + `sinceMs` 时间窗（按目录创建时间过滤）最稳。

```jsonc
{ "carsim_watch_results": { "timeoutMs": 300000, "requireCsv": false,
                            "includeExisting": true, "sinceMs": 1800000, "maxRuns": 3 } }
```

```json
{ "ok": true, "scanned": 412, "waitedMs": 23500,
  "runs": [ { "runId": "Run_a631f256-...", "complete": true, "missing": [], "csvSize": 0,
              "status": { "stopTime": 50, "stopReason": "Stop time reached", "rtime": 2.02744 } } ] }
```

完成判定 = `LastRun_log.txt` 命中 `Run stopped at t =` / `Stop time reached` /
`Computational time ratio`，且（**仅当 `requireCsv:true`**）`LastRun.csv` 存在非空、大小在
`stableMs`（默认 1500 ms）内不再变化。`src/gui/watch.mjs:107-160`：`requireCsv:false` 时整段
CSV 判定跳过（`csvStable=true`），只靠日志完成标记。超时且无完整 run → `CARSIM_TIMEOUT` +
`detail.candidates` 列出「已出现但未完成」的目录及其 `missing` 原因。

也可用 `carsim_run` 的 `mode:"interactive"`：它拉起界面后自己不求解，改为等 `Results\` 里出现新 run，
返回里多 `requestedPar` 与 `detectedRunId`（不匹配会在 `warnings` 说明）。

#### 4.3.1 界面 run 缺 CSV 时工具怎么回

上面两条先决条件不是「你注意一下」的提醒，而是工具回包里能看见的字段。三种情形分开看：

**① `requireCsv:true`（默认）——不再静默超时。** 目录命中、但缺 CSV 时，工具把候选列进
`skipped` 而不是干等到 `timeoutMs`：

```jsonc
{ "ok": false, "code": "CARSIM_TIMEOUT",
  "matched": null,
  "skipped": [ { "runId": "Run_a631f256-16f6-4786-822c-364716aa9dcc", "reason": "no-csv" } ],
  "warnings": ["1 个候选 run 缺 LastRun.csv，已跳过（requireCsv:true）"],
  "hint": "界面里点的 Run 默认不写 LastRun.csv；要收这类 run 请传 requireCsv:false。" }
```

- `matched` 为 `null` 表示**没有任何完整命中**——别把 `ok:false` 解读成「没跑」，
  `skipped` 里的 run 可能确实跑完了，只是没有 CSV。
- 判读顺序：先看 `skipped[].reason`（当前只有 `no-csv`），再决定是改参数还是改判据。

**② `requireCsv:false`——正常命中，并告诉你缺了什么。** 命中的 run 带 `csvMissing:true`，
外加该目录里**实际存在的**产物清单：

```jsonc
{ "ok": true, "matched": { "runId": "Run_a631f256-...", "csvMissing": true,
                           "availableArtifacts": ["LastRun.vs", "LastRun.vsb", "LastRun_log.txt",
                                                  "LastRun_all.par", "LastRun_echo.par", "LastRun_end.par"],
                           "status": { "stopTime": 50, "rtime": 2.02744 } },
  "skipped": [] }
```

`availableArtifacts` 是**实列**（不是猜的固定清单）：只有 `.vs` 的 run 就不会出现 `.vsb`。
拿它去决定下一步——有 `.vsb` 才能 `carsim_animate`，只有 `.vs` 会 `CARSIM_PRECONDITION`；
要数值则用 `carsim_set_params({ runId, set: { OPT_VS_FILETYPE: 4 } })` 派生副本再跑（com 路径见上），
或在 CarSim 的 Run Control 把输出格式切到 CSV；无界面直跑的 `OPT_VS_FILETYPE=2` run 同样不出 CSV。

**③ 原地重写——给出首尾 mtime 与两条出路。** 命中「watch 开始前已存在、期间被重写」的目录时：

```jsonc
{ "ok": true, "matched": { "runId": "Run_a631f256-...", "rewrittenInPlace": true,
                           "mtimeBefore": "2026-12-14T02:46:11.000Z",
                           "mtimeAfter":  "2026-12-14T03:19:42.000Z", "csvMissing": true },
  "hint": "该目录在 watch 期间被原地重写；如需只认新结果，用 includeExisting:true + sinceMs 收窄时间窗，或先让开旧路径再点 Run。" }
```

- `rewrittenInPlace:true` + 首尾 mtime 是「同一个目录被覆盖」的证据，不是新 run；
- 两条出路：`includeExisting:true` + `sinceMs`（时间窗，推荐）或换一个 par 名再点 Run（让开旧路径）。

> 口径来源：本节的字段名与语义按 t14 的实现约定编写；**若实际回包与上面不一致，以工具实际返回为准**
> （`src/gui/watch.mjs` 为准绳），文档会随实现同步。

### 4.4 导出可离线分发的动画包

```jsonc
{ "carsim_export_animation": { "runId": "Run_4c3cbae4-...",
                               "outFile": "C:\\...\\artifacts\\anim\\demo.vsrap" } }
```

```json
{ "ok": true, "outFile": "C:\\...\\artifacts\\anim\\demo.vsrap", "bytes": 16764753,
  "exitCode": -1, "staged": true, "copiedBack": true,
  "warnings": [ "par/输出路径含非 ASCII，已暂存到 %LOCALAPPDATA%\\CarsimMCP\\stage 导出后拷回" ] }
```

- 实测 16,764,753 B / 10.4 s。
- **`-vsrap` 正常结束退出码也是 −1**，成功判据是「产物 > 0 且 `<out>.vsrap.log` 无
  `VSRAP Creation Failed`」。
- 命令行里非 ASCII 会被 Visualizer 抹成 `_`，服务器自动 ASCII 暂存再拷回（`staged/copiedBack`）。

### 4.5 诊断

```jsonc
{ "carsim_gui_status": { "verbose": false } }
```

返回 `processes[] / windows[] / browser{running,count,datadirs} / visualizer{running} /
licenseManager{running} / ps{available}`。无进程时 `ok:true` 且各 `running:false`。

### 4.6 能不能让 Agent 自己点界面？——能，但只当兜底

实测（2026-12-14，本机 2900×1560、100% 缩放）：

- **UIA 控件树是空的**：CarSim Run Control 是 Qt 自绘窗口，`control_count = 0`
  （`meaningfulOnly:false` 也是 0）——没有可点控件，按控件语义点击无从下手。
- **键盘加速器全部无效**：Enter / F5 / Ctrl+R / Ctrl+Enter 各试一次、每次等 9 s，
  `Results\` 目录数恒为 583，**没有一次触发运行**。
- **坐标点击有效**：先 `screen_view {region:"1420,300,320,130"}` 做 1:1 裁剪
  （`physical_origin 1420,300`、`scale 1`），量出 “Run Now” 矩形 x1482–1625 / y340–392，
  点中心 **(1553,366)**，7 s 内 `Results\` 新增目录并跑完
  （`Run stopped at t = 50`、`RTIME = 2.02744`）。

结论：**能自动化，但不稳定**——坐标依赖窗口位置、窗口缩放与屏幕分辨率，换机器/换主题即失效。
推荐顺序：

1. **首选**：Agent 自己 `carsim_run`（headless，快且可复现）+ `carsim_animate` 把动画放给人看；
2. 必须人机同屏时用 `carsim_run{mode:"interactive"}` 或 `open_gui` + `watch_results`（人点、Agent 收）；
3. 只有非得点那个按钮才用坐标点击，并写死分辨率前提，点完用
   `watch_results({requireCsv:false})` 确认真的跑起来了——**别假设点成功**。

### 4.7 CarSim 会改写 DATADIR 里的「生活文件」——别当成故障

排查时最容易误判的一条：**`<DATADIR>\simfile.sim` 和 `<DATADIR>\Runs\animator.par` 会自己变**，
不是本工具写坏的，是 CarSim GUI 自己在写。

实测（2026-12-14 08:09:32，CarSim GUI pid **8152**）：

| 文件 | 变化 |
|---|---|
| `<DATADIR>\simfile.sim` | 由 22 行变 **24 行 / 988 B**（行数会随 CarSim 版本与会话变化，**别按行数断言**）；`INPUT` 从 `Runs\Run_*.par` 改成 `Results\$(ROOT_FILE_NAME)$\Run_all.par` |
| 同上，新增键 | `GUI_REFRESH_V CarSim_RefreshEvent_8152`（GUI 存活令牌，数字是进程号）、`ANIFILE C:\Users\luozh\Desktop\carsim_data\runs\animator.par` |
| `<DATADIR>\Runs\animator.par` | 被重写成 **9–10 行残片** |

怎么理解：

- 这是 **CarSim 的正常行为**：GUI 每次刷新会在根 `simfile.sim` 里写「我还在」的令牌和当前输入指向，
  会话结束也不一定清掉。看到 `GUI_REFRESH_V` 的数字在变，说明那个 pid 的 GUI 还活着。
- `Runs\animator.par` 是**共享可覆盖文件**，CarSim 每次跑完都会重写它——
  所以它只是**兜底模板**，不能当权威模板读（内容随时可能是残片）。
- 本工具**已不依赖这两个文件**，而且是**无损**对待它们：
  - 动画模板走仓库内置的 `assets\animator.template.par`（33 行 CRLF、`${DATADIR}`/`${PROGDIR}`/`${RUN_ID}`
    占位、无写死路径），选择顺序 `templatePath`(显式) > vendored(默认) > `<DATADIR>\Runs\animator.par`(兜底)，
    回包 `templateUsed` 明说是哪一种；
  - 运行走**沙箱自生成**的 `simfile.sim`（`<CARSIM_MCP_WORK_DIR>\runs\<runId>\root\simfile.sim`），
    默认不读也不写 `<DATADIR>\simfile.sim`（`writeRootSimfile:true` 才会写）。
  - simfile 解析**按结构不按行数**：`parseSimfile` 保留空行、注释与未知键（`extras` 带 `lineNo`），
    `renderSimfile` 逐字节回吐，CarSim 写进去的 `GUI_REFRESH_V` / `ANIFILE` 不会丢，
    `RESOURCEDIR` 的双反斜杠也不会被规范化。测试样板在 `test\fixtures\simfile.moose22.sim`。
- 结论：手动排查时**看到这两个文件内容在变属正常**；怀疑「工具把 simfile 写坏了」之前，先看
  `GUI_REFRESH_V` 里的 pid 是不是一个正在跑的 CarSim 窗口。

**硬约定：测试与本工具都不会写这两份文件。**

- 实测结论：`<DATADIR>\simfile.sim` 与 `<DATADIR>\Runs\animator.par` 的 `size` / `mtime` / `sha256`
  在跑完工具与跑完整套测试前后**都不变**，唯一会改它们的是 CarSim 自己的 GUI（见上表）。
- 这个约定由守护测试兜住：`test/core/no-datadir-writes.test.mjs`（跑真实 run 前后各取一次两份文件的
  `size + mtime + sha256` 比对，任何一项变化即 fail）。
- 背景：2026-12-14 20:17 曾有过一种已删除的「共享 cwd」模式（运行期备份并顶替 `<DATADIR>\simfile.sim`、
  跑完还原），并发下还原失败，把用户真实的 22 行 simfile 覆盖成 4 行残文件。该模式当天已从代码移除，
  现在是**单一模式**：求解器只在 ASCII 沙箱根（`<CARSIM_MCP_WORK_DIR>\runs\<runId>\root`）里跑。
- 只有一次例外是**你显式要求**：`carsim_build_simfile` 传 `writeRootSimfile:true` 时才写
  `<DATADIR>\simfile.sim`——那不是隐式行为，调用方自己承担。

---

### 4.8 让这次仿真设置留在 CarSim 界面里（`publish_run` / `open_gui showRunId`）

**用途**：把一次**派生 run** 变成 CarSim 数据集树里能直接打开的新数据集（Category=`Agent`），
这样界面里能看到你改过的值、能自己点 Run，而不必让 Agent 反复跑批处理。

#### 三步流程

```jsonc
// 1) 改参数并跑（也可先 set_params 再 run；这里 step 合并成一次）
{ "carsim_run": { "runId": "Run_moose_fwd50_50", "newRunId": "Run_gui_demo",
                  "target": "procedure", "set": { "SPEED_TARGET_CONSTANT": 45 },
                  "mode": "headless" } }

// 2) 发布成界面可见的数据集（name 可选，ASCII，省略默认 "Agent <runId>"）
{ "carsim_publish_run": { "runId": "Run_gui_demo", "name": "Agent 45 km/h" } }

// 3) 打开界面并直接显示它（内部会再幂等地 publish 一次）
{ "carsim_open_gui": { "showRunId": "Run_gui_demo", "showName": "Agent 45 km/h" } }
```

> `name` 是幂等键：第 3 步的 `showName` 要跟第 2 步的 `name` **一字不差**才会复用同一份；
> 只传 `showRunId` 时代码会按默认名 `Agent <runId>` 再发一份（实测同一 run 两个 name → 两个数据集）。
第 2 步的返回（**下面这段是 2026-12-15 真机实测**，`Run_pub_probe` 同参数）：

```json
{ "ok": true, "name": "Agent 45 km/h",
  "runDataset": { "id": "Run_f73c169b-98cc-4689-b83f-beb71d27f39b",
                  "path": "C:\\Users\\luozh\\Desktop\\carsim_data\\Runs\\Run_f73c169b-98cc-4689-b83f-beb71d27f39b.par",
                  "relPath": "Runs\\Run_f73c169b-98cc-4689-b83f-beb71d27f39b.par",
                  "library": "CarSim Run Control", "category": "Agent",
                  "dataSet": "Agent 45 km/h", "fileId": "Run_f73c169b-98cc-4689-b83f-beb71d27f39b" },
  "datasets": [ { "id": "Proc_74b8488f-504a-411e-8571-c85e0b53b715",
                  "path": "C:\\Users\\luozh\\Desktop\\carsim_data\\Procedures\\Proc_74b8488f-504a-411e-8571-c85e0b53b715.par",
                  "library": "Procedures", "category": "Handling Testing",
                  "dataSet": "Moose FWD @ 50 km/h (Mu 0.50) [Agent 45 km/h]",
                  "sourceOverride": "C:\\Users\\luozh\\AppData\\Local\\carsim-mcp\\runs\\Run_gui_demo\\overrides\\Proc_moose_fwd50_50.par",
                  "original": "C:\\Users\\luozh\\Desktop\\carsim_data\\Procedures\\Proc_moose_fwd50_50.par" } ],
  "warnings": [] }
```

两点容易看错：

- 新数据集的 id **一律是 `Run_<uuid>` / `Proc_<uuid>`**，不继承原前缀（`Run_pub_probe` → `Run_f73c…`）；
- `datasets` 只列**需要发布的 override 副本**（这次改的是 Procedure，所以是 `Proc_…`；元素比
  `runDataset` 多 `sourceOverride`（workDir 里的副本路径）与 `original`（DATADIR 原文件绝对路径））。
  如果这个 run 没有 override 副本（例如直接发布库里已有 run），`datasets` 就是 `[]`。

第 3 步的返回 = 原 `open_gui` 信封 + `showRunId` + `published{runDataset,datasets,warnings}` +
`indexRebuildExpected:true` + `warnings`（含 gui.state 侧提示）。给了 `showRunId` 但 CarSim 已在跑 →
`CARSIM_BUSY`（`detail:{pid,showRunId,datadir}`），**先关窗口再重试**；`showName` 不能单独给。

只要发布不要开窗也行——`runDataset.id` 自己就能当 `showRunId` 的等价物用。

#### 打开后你会看到什么

- 窗口标题（实测抓到的前台窗口文本）：
  `[carsim_data] CarSim Run Control; { Agent } Agent Run_docs_sample`——方括号是 DATADIR
  目录名，`{ }` 里是数据集 **Category**（Agent 就是本工具发布的），后面是 DataSet 名
  （不传 `name` 时就是默认的 `Agent <runId>`）。
- 停在 **Run Control** 屏，右侧有 **Run Math Model** 按钮。
- 点进 `Vehicle: Assembly` / `Vehicle: Sprung Mass` 能看到你改过的值（例如把簧上质量改成
  `M_SU 1300`，界面里读到的就是 1300 而不是原数据集的 1100）；也可以在界面里继续改值、
  点 Run Math Model 自己跑。
- 首次打开（或索引缓存被标记失效后）会**重建数据库索引**：`open_gui` 返回的 `warnings` 里写着
  「首次打开会重建数据库索引，约 30–60 秒」；实测发布后约 40 s 内窗口出现、标题已显示该数据集。
  CarSim 自己的 `Log\log.txt` 这次是 0 字节，**没有**可对照的日志行——按耗时判断，别去 grep 日志。

#### 前提与限制（都实测过）

| 事项 | 说明 |
|---|---|
| CarSim 正在运行 | 不能切换数据集：`open_gui({showRunId})` 直接 `CARSIM_BUSY`，**先关窗口**；运行期间改的 `gui.state` 会被界面退出时覆盖 |
| 写 DATADIR | 这是**显式发布**：新数据集与递归发布出来的 override 副本会落到 `DATADIR` 的原数据集目录（新 `Run_<uuid>.par` / `Proc_<uuid>.par` 这类文件，id 是新生成的 uuid，不继承原前缀），与 §4.7「普通 headless run 不写 DATADIR」的约定**不冲突** |
| 原数据 | 原 run 文件、原数据集、`%LOCALAPPDATA%\carsim-mcp\runs\<runId>\overrides` **一个字节都不改**（新 id 写新文件；拒绝覆盖既有文件） |
| 幂等 | 同一个 `name` 已发布且文件仍在 → 直接返回旧结果、不写盘；**换一个 `name` 就会再发一份**（实测同一 run 用两个 name 各建一个数据集）；清单在 `<CARSIM_MCP_WORK_DIR>\runs\<runId>\published.json` |
| `name` 约束 | ASCII 可打印 1..160、非全空白、**不含反引号**；非法直接 `CARSIM_ARG_INVALID`，不触达 core |
| 界面里点 Run 的产物 | 仍是 `.vs`/`.vsb` **没有 CSV** → 用 `carsim_watch_results({requireCsv:false, includeExisting:true})` 拾取（同 §4.3） |
| 失败语义 | 任一步失败即停且**不启动浏览器**、不写文件；错误码 `CARSIM_NOT_FOUND`（run/数据集/gui.state 缺失）、`CARSIM_NOT_READY`（core 模块未就绪）、`CARSIM_ARG_INVALID`（参数）、`CARSIM_BUSY`（GUI 在跑） |

> 字段级契约见 [`TOOL_SPEC.md`](TOOL_SPEC.md) §19（`carsim_publish_run`）与 §12（`carsim_open_gui`）。

---

## 5. 已知限制（如实记录，别当完美产品用）

> 来源：`docs/REVIEW.md` 的 22 条 findings（t6 快照）+ 2026-12-14 复核。
> 标「已修」的说明当前行为已正确——**R1 / R2 / R3 / R4 / R7 已在 t3 修复**（对应下面第 10、13、1、14、15 条）；
> **R5**（`keepBrowser` 死参数已从 schema 删除）也不再构成限制；**R6** 同样已修，但它属于两套锁里
> **MCP 侧那一套**，为免与 core 槽位锁混淆，保留为第 18 条单列。
> **R8 / R13 / R14 已在 t10 修掉**（第 2、6、5 条已改写为当前行为）；**R18 不是缺陷**，是 MCP 层
> `columns` 的既定形状（第 4 条）。
> 真未修的是 **R10**（`set_params` 两种 diff 格式）与 **R22**（绝对路径不设白名单）。
> t5 新发现的 **R23**（派生 run 再派生）在 2026-12-14 09:30 复测**已不再复现**（见第 19 条）；
> **R25**（界面内点 Run Now 未验证成功）属「未验证」而非「已损坏」，见 §4.6；
> **R24**（`waitForWindowMs` 上限）已在本手册 §4.1 补齐。
>
> **两层锁，别混**：`CARSIM_BUSY` 可能来自 core 的**槽位锁**（`src/core/lock.mjs`，并发上限
> `maxParallelRuns` / `CARSIM_MCP_MAX_PARALLEL`，同机多跑时排队）或 MCP 的 **DATADIR 互斥锁**
> （`src/mcp/locks.mjs`，同一 DATADIR 上只允许一个写操作）。前者管「并发上限」，后者管「互斥」，
> 语义不同，判断「为什么被挡」时要看 `CARSIM_BUSY` 里带的占用者信息。

1. **`read_results` 的 `channels` 是「列名数组」**（`string[]`，例如
   `["Time","Vx","AAx"]`），**不是列数**。列数看 `includeColumns:true` 回包里的
   `columns.count`（`columns` 是对象，见第 4 条）。
   省略 `channels` 时回 `Time` + 前 32 个数值列（**共 33 个列名**），并置
   `channelsTruncated:true` + `warning: "channels omitted: returned first 32 of N numeric columns; pass channels to select"`。
   早期版本这里只返回 `Time`（R3，已修）；要全量列名就显式传 `channels` 或 `includeColumns:true`。
2. **`get_params` 只返回 `params` 一份**（R8 已修：t10）。早期版本同时回同内容的 `entries`，
   现已删除；脚本里若还读 `entries` 请改读 `params`。
3. **`set_params` 的 `diff` 仍有两种格式**（R10 未修）：`dryRun:true` 是
   `键: 旧 -> 新` 一行；真派生是 `-键 旧` / `+键 新` 两行（`src/core/derive.mjs:153-154`）。
   别用正则同时匹配两种。
4. **`read_results` 的 `includeColumns:true` 回 `columns` 对象**（R18，非缺陷）：
   MCP 层用 `core.listChannels()` 填充，形状是 `{channels:[...], count, csvPath}`——
   `channels` 是全部列名字符串数组、`count` 是列数。注意 core 内部 `readResults` 自己的
   `columns` 是数组 + `columnCount`，两层不同，脚本只应依赖 MCP 层这个对象。
5. **`run_sweep.points` 两种写法都收**（R14 已修：t10）：扁平 `{"A":1}` 与结构化
   `{target:"procedure", set:{...}, parPath?}`（`target` 可 run/procedure/vehicle/file；
   `file` 必须给 `parPath`）。一次扫描可按 target 分组，但同一组只打一个数据集。
6. **`animate` / `export_animation` 同时给 `runId` 与 `vsFile` 会报错**（R13 已修：t10）：
   抛 `CARSIM_ARG_INVALID`（`runId 与 vsFile 只能给一个`，`src/gui/animator.mjs:143`），
   不会静默只取其一。
7. **绝对路径不设白名单**（R22）：`read_par.path`、`read_results.csvPath` 能读任意路径。
   这是权限模型的问题，多用户机器上要自己收口。
8. **联合仿真要求路径纯 ASCII**（CarSim S-Function 的 SIMFILE 掩码参数拒绝非 ASCII）。
   报错码是 **`CARSIM_ARG_INVALID`**（`src/cosim/paths.mjs:96` `assertAsciiPath`，没有
   `CARSIM_COSIM_ASCII_PATH` 这种码），hint 会指到 `C:\carsim-mcp-artifacts`。
   工作目录含中文时会自动暂存到 `%LOCALAPPDATA%\CarsimMCP\stage` 并在跑完把结果拷回
   `artifacts\cosim\<job>\`；`warnings` 里会写明。副作用：`result.json` 里回写的中文 warning
   可能显示成乱码（UTF-8 被按 GBK 读），不影响数值。
9. **MATLAB 子进程 teardown 崩溃码合法**：`matlabExitCode = -1073740940`（`0xC0000374`）
   在 S-Function 卸载阶段出现，CSV 已完整。判据 = `rows > 0 && channels > 0`。
10. **`carsim_run` 走求解器沙箱**：响应里的 `simfilePath` 是
    `artifacts\sim\<runId>\simfile.sim`（对外副本），但求解器真正的 cwd 是
    `<CARSIM_MCP_WORK_DIR>\runs\<runId>\root\`（默认 `%LOCALAPPDATA%\carsim-mcp`，
    纯 ASCII）——里面放 `simfile.sim`、空的 `Runs\ Results\ Log\ Preferences\`，
    以及指向 DATADIR 同名目录的 junction（`Vehicles\`、`Procedures\` … 只读数据）。
    `artifacts\runs\<runId>\` 只放 `provenance.json` 与 `solver.out.log`/`solver.err.log`，
    派生副本在 `<CARSIM_MCP_WORK_DIR>\runs\<runId>\overrides\`（`src/core/derive.mjs:180`）。
    因此**不会**写 `DATADIR\simfile.sim`（R1 已修：不再顶替数据库根 simfile）。
    确实需要写根（比如别的手工工具依赖它）时用 `carsim_build_simfile` 的
    `writeRootSimfile:true`——那会独占槽位，并且真的改到共享状态。
11. **CarSim 按 GBK/ANSI 读文件**：所有 CarSim 侧 `.par`/`simfile` 必须在 ASCII 目录。
    `CARSIM_MCP_WORK_DIR` 与 `CARSIM_VSRAP_STAGE` 都要保持 ASCII。
12. **动画需要 `.vsb` + 路面 `.ani`**，缺一个就起不了窗口（`CARSIM_PRECONDITION` 秒级拦下）。
    旧 run 只有 `.vs` 时请重新跑一次生成 `.vsb`。
13. **超时边界**（R2 已修：t3）：外层 deadline = 内层 `timeoutMs` + `deadlineGraceMs`
    （`carsim_run` / `run_sweep` / `build_cosim_model` / `run_cosim` / `watch_results` /
    `export_animation` 各 +8000 ms），且放锁前 `await` 250 ms 等 `taskkill` 的进程树真正退出。
    所以卡在边界时仍能拿到带 run 明细的 `CARSIM_TIMEOUT`。真慢任务还是把 `timeoutMs` 留足，
    宽限只兜收尾、不兜计算。
14. **参数级错误是结构化错误码**（R4 已修：t3）：`tools/call` 缺 `name` 或传空 `name` 时返回
    `{"ok":false,"code":"CARSIM_ARG_INVALID","message":"tools/call 缺少 name（工具名）",…}`，
    不再是 `-32603` + Zod 数组（`src/mcp/server.mjs` 把原始 handler 装进 `_requestHandlers`，
    绕过 SDK 的预校验）。其余入参错误同样走 `CARSIM_ARG_INVALID` + `hint`。
15. **`purgeOnSuccess:true` 只清理自己刚派生的目录**（R7 已修：t3）。三个条件全满足才删：
    ① 本次带了 `set` 或 `newRunId` 且确实派生出新 run；② 目标目录 basename === 本次 `runId`
    且 mtime ≥ 本次开始时间 − 2 s；③ 派生过程留下了 provenance 记录。否则跳过，并在
    `warnings` 里写明「已删除本次新建的 Results\<runId>」或「跳过：无法证明由本次调用创建」。
    它**不再**按「最新运行目录」猜目标；但共享 DATADIR 上仍建议别开。
16. **COM 自动化（`interactiveDriver:"com"`，2026-12-16 起）**：先执行一次
    `"C:\Program Files (x86)\CarSim2022.1_Prog\CarSim.exe" /RegServer`（`carsim_status.com.registered`
    可查）。`carsim_run({mode:"interactive", interactiveDriver:"com"})` 流程：检查 CarSim 未运行 →
    `publishRunToLibrary`（发到 `CarSim Run Control\`Agent <runId>\``）→ 备份移走
    `Configuration\index.cache`（首次重建 30–60 s）→ `cscript //nologo` 跑 VBScript
    （`CreateObject("CarSim.Application")` → GoHome → Gotolibrary → Run → StartAnimator）→
    轮询 `Results\<新数据集id>\LastRun_log.txt`。返回 `driver:"com"`、`runId`=新数据集 id、
    `sourceRunId`=原 run、`published`、`animationTriggered:true`。CarSim 正在运行 → `CARSIM_BUSY`。
    仍想手工点 Run 用默认 `interactiveDriver:"watch"`。
17. **只支持单机 Windows x64**：依赖 `CarSim_64.exe`、`VsVisualizer64.exe`、PowerShell
    `Get-CimInstance`、`taskkill`。
18. **槽位文件有两套实现，别混**（R6 已修：t3；本条只讲 MCP 侧，core 那套见 §0.1 第 2 条）：
    - `src/mcp/locks.mjs` = **MCP 的 DATADIR 互斥锁**（`dispatch.mjs:110` 调 `acquireDatadirLock`）。
      `SLOT_CREATE_GRACE_MS = 10_000`（`:75`）——**解析不出来的槽在创建后 10 s 内一律视为「正在写」**，
      不当残留删掉（`:79-84` 注释「解析不出来 ≠ 残留」）；原子入槽是「先写完整临时文件再
      `linkSync`」（`:92-99`，`EEXIST` 即视为已占用），只有不支持硬链接的卷才回退
      `writeFileSync(..., {flag:'wx'})`（`:102`）。
      旧实现的坑：`open('wx')` 与 `write` 之间有空窗，另一进程读到空文件会当 stale 删掉 → 双跑
      （`:58` 注释原文）。
    - `src/core/lock.mjs` = **core 的槽位锁**，只负责并发上限（`maxParallelRuns` 1..4）；
      损坏槽回收前会二次读取比对内容（`:71-99`），**没有** 10 s 写宽限。
19. **派生 run 再派生：t5 报过 R23，2026-12-14 09:30 复测已不再复现**。t5 当时的记录是
    `set_params` 派生件第 53 行写成绝对路径
    `PARSFILE C:\Users\luozh\AppData\Local\carsim-mcp\runs\<runId>\overrides\Proc_*.par`，
    对派生 run 再做 `target:"procedure"` 派生 → 12 ms 报「找不到 target=procedure 的 PARSFILE include」。
    **本次复测**（`Run_moose_fwd50_50 → Run_docs_r23 → 再派生`）：两次都 `ok:true`（34 ms / 13 ms），
    第 53 行仍是绝对路径但解析已能识别。若你在别的机器上仍遇到该报错，
    绕法是从**基准 run** 重新派生，或 `target:"run"` 改、不要打 procedure。
    另注意：派生 run 的 override 在 `%LOCALAPPDATA%` 下，清理工作目录后该 run 会失效。
20. **未展开的库存 run par 不能直接跑 CLI**：含 `symbol_push`/`symbol_add`、缺 `MODEL_LAYOUT`/`PRODUCT_NAME`
    且带 `CarSim Run Control` 头的 run par 直接给 `carsim_run` → **`CARSIM_PRECONDITION`**（不跑求解器）。
    原因是 CarSim 求解器要求 par 已展开；直接跑会在 T=0 报 `vs_set_units`（`L_RELAX_X_TABLE` 未识别）或
    `OPT_SPEED_OBJ`。可行路径：① CarSim 已展开的 `Results\<runId>\Run_all.par` 直接
    `carsim_run({parPath:"…\\Run_all.par", mode:"headless"})`；② `interactiveDriver:"com"` 自动展开；
    ③ 弹窗提示里也会给 `expandedParActive/expandedParPath`。
21. **MCP 服务器进程长驻**：改 `src\` 后旧进程仍跑旧代码（2026-12-15 的 4 小时弯路就包括这一点）；
    `carsim_status().server.codeStale === true` 会在 `warnings` 里提示「源码在服务器进程启动后被修改…需重启 DSH / 重连 MCP」。
    `assets\animator.template.par` 等数据文件改动无需重启。
22. **`Configuration\index.cache` 重建**：`carsim_publish_run` 与 `open_gui(showRunId)`、COM 分支都会
    备份移走 `index.cache`（写 `gui.state` 的 `LastDS` 行），CarSim 下次启动重建约 30–60 s，正常。
    CarSim 运行中不要做这些改动（退出时会把 `gui.state` 写回原样）→ `CARSIM_BUSY`。

---

## 6. 错误码 → 处置

**错误码分三层，别记错**：core `CODES` **14 键**（`src/core/errors.mjs:8-23`）、MCP 层
**15 键**（`src/mcp/errors.mjs:12-28`，比 core 多一个 `CARSIM_PRECONDITION`）、GUI `GUI_CODES`
**10 键**（`src/gui/procs.mjs:34-46`，是上面两层的子集，复用同名 code）。
**不存在 `CARSIM_COSIM_ASCII_PATH` 这个码**——联合仿真路径含非 ASCII 时报的是
`CARSIM_ARG_INVALID`（`src/cosim/paths.mjs:96` `assertAsciiPath`，hint 直接指向
`C:\carsim-mcp-artifacts`）。

| 错误码 | 典型触发 | 处置 |
|---|---|---|
| `CARSIM_ARG_INVALID` | 参数类型/枚举/键名非法、`runId` 不匹配正则 | 照 `hint` 改入参；先 `get_params` 确认键存在 |
| `CARSIM_NOT_FOUND` | run par / CSV / vs 文件不存在 | `list_datasets` 核对 runId；先跑一次 |
| `CARSIM_NOT_READY` | 求解器/MATLAB/S-Function 缺失 | 查 `carsim_status.bins.*.exists` |
| `CARSIM_BUSY` | 两层锁之一被占：core 槽位锁（并发上限 `maxParallelRuns`，同机多跑）或 MCP DATADIR 互斥锁（同一 DATADIR 写互斥） | 等占用者结束，或调 `CARSIM_MCP_MAX_PARALLEL`；两层区别见 §5 第 18 条 |
| `CARSIM_PARSE_ERROR` | par/CSV 结构异常（附行号列号） | 检查文件是否被手工改坏 |
| `CARSIM_LICENSE` | 求解器日志出现许可字样 | `mode:"browser-license"` 或运行 `PROG\Programs\cslm.exe -min` |
| `CARSIM_RUN_FAILED` | 求解器非 0 退出 | 看 `logTail` 与 `status.errors` |
| `CARSIM_TIMEOUT` | 超过 `timeoutMs`（外层已自动加 8 s 宽限，见 §5.13） | 延长超时、缩短 stopTime |
| `CARSIM_IO` | 写盘失败 / 目标已存在（`overwrite:false`） | 换输出路径或开 `overwrite` |
| `CARSIM_GUI_FAILED` | 拉起/查询 GUI 失败 | `gui_status` 看进程；关闭残留窗口重试 |
| `CARSIM_MATLAB_FAILED` | MATLAB 报错（附 `matlabLogTail`） | 读 `artifacts\matlab\<job>\matlab.log` |
| `CARSIM_UNSUPPORTED` | 未实现的扩展分支（预留） | 改走现有分支；`interactiveDriver:"com"` 已支持 |
| `CARSIM_PRECONDITION` | 动画数据不全（缺 vsb / road ani）；未展开的库存 run par | 重跑生成 / `skipPreconditions:true`（不推荐）；展开用 `Run_all.par` 或 `interactiveDriver:"com"` |
| `CARSIM_CANCELLED` | 调用方取消 | 重试 |
| `CARSIM_INTERNAL` | 未预期异常 | 带 `tool` 与堆栈报 issue |

---

## 7. 5 分钟上手

```powershell
# 0) 进目录（路径含中文，必须引号）
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"

# 1) 依赖与版本（应打印 v24.x）
node --version
node bin\carsim-mcp.mjs --version      # → carsim-mcp 0.1.0

# 2) 协议自检：17 个工具 + 11 项断言
node test\mcp\handshake.mjs            # → 握手验收通过：11 项断言，耗时 ~3.8 s

# 3) 环境自检（求解器/MATLAB/S-Function/许可）
node -e "import('./src/config.mjs').then(m=>console.log(JSON.stringify(m.resolveConfig(),null,2)))"
```

然后在任意 MCP 客户端里按顺序调：

1. `carsim_status` → 确认 `bins.solver.exists:true`、`cosim.matlabAvailable:true`
2. `carsim_run` `{runId:"Run_moose_fwd50_50", newRunId:"Run_quickstart", target:"run", set:{TSTEP:0.001}}`
   → 等 `ok:true`、`exitCode:0`
3. `carsim_read_results` `{runId:"Run_quickstart", channels:["Vx","AAx"], stats:true}`
   → `totalRows` 非 0、`stats.Vx.max` ≈ 50
4. `carsim_build_cosim_model` `{runId:"Run_moose_fwd50_50", stopTime:1}`
5. `carsim_run_cosim` `{runId:"Run_moose_fwd50_50", stopTime:1}` → `rows>0 && channels>0`
6. `carsim_open_gui` `{waitForWindowMs:15000}` → `windowSeen:true`
7. `carsim_animate` `{runId:"<有 .vsb 的 runId>"}` → 窗口弹出并逐帧播放

装到 DSH：见 [`REGISTER.md`](./REGISTER.md)。示例脚本清单：见 [`EXAMPLES.md`](./EXAMPLES.md)。

---

## 8. 验收证据

> 全部数字来自 [`VERIFICATION.md`](./VERIFICATION.md)（t5，2026-12-13 23:34 — 2026-12-14 01:53 实测），
> 本节只做摘录，不复算、不四舍五入。

| 场景 | 命令 | 结果 | 关键数值（原样） | 耗时 |
|---|---|---|---|---|
| S1 握手与工具面 | `node test/mcp/handshake.mjs` | 通过 | 11 项断言全过；16 工具（t5 快照，2026-12-15 起为 17）；`protocolVersion=2024-11-05`；`server=carsim-mcp@0.1.0` | 3623 ms（脚本自报）/ 3708 ms（墙钟）；另一次 4734 ms |
| S2 无界面改参→跑→读 | `node artifacts/verify-t5/s2-headless.mjs` | 通过 | `Vx[0]=45`（基准 50）；`exitCode 0`；CSV 122 行 / 121 数据行 / 674 列 / 925,401 B；`rtime 0.0393721` | 2266 ms（run 1517 ms） |
| S3 联合仿真（真 MATLAB） | `$env:CARSIM_E2E='1'; node --test test/mcp/cosim-e2e.mjs` | 通过 | `blockPath=carsim_cosim_e2e/Mux6`；`rows=80`；`t=0→1.975`；CSV 81 行 / 674 列 / 611,559 B | **115,137 ms** |
| S4 界面 + 动画回放 | `node artifacts/verify-t5/s4b-open.mjs`、`s4d-animate.mjs` | 通过（1 子项未验） | `open_gui pid=18828 windowSeen=true`；`animate pid=19184`；状态栏 `0.00000→6.65519`；负例 10 ms `CARSIM_PRECONDITION` | 开窗 2367 ms、动画 934 ms、`gui_status` 1624 ms |
| S5 负例/并发/协议韧性 | `node artifacts/verify-t5/s5-negative.mjs`、`s5b-concurrency.mjs` | 通过 | 并发 1 `ok`(741 ms) + 1 `CARSIM_BUSY`(15 ms)；坏 JSON/未知方法后 pid 不变；`list_datasets` kind=Vehicle `total=255` | 5841 ms / 2298 ms |
| S6 中文路径 | 见 VERIFICATION 第七节 | 通过 | `CARSIM_MCP_WORK_DIR` 未设置；`%LOCALAPPDATA%\carsim-mcp` 非 ASCII 名字数 = **0**；锁目录为空 | 即时 |
| 门禁 | `node --test` | 通过 | tests 318 / pass 313 / fail 0 / skipped 5（t5 快照；当前仓库 374 / 369 / 0 fail / 5 skip） | 22,329 ms，exit 0 |

各场景的判读要点（照报告抄，别自行演绎）：

- **S2**：`wroteRoot=false` 说明没有污染 `<DATADIR>\simfile.sim`；121 个数据行 = `3/0.0005/50 + 1`，
  末行 t=3 与 `TSTOP=3` 一致——**参数改动确实作用到了求解结果**。产物里**没有 `.vsb`**
  （所以 S4 的动画样本另选了 `Run_4c3cbae4-...`）。
- **S3**：MATLAB 编译是主要耗时，**首次约 2 分钟**；成功判据是 `CSV 行数>0 且通道数>0`
  （teardown 可能返回 `-1073740940`）。报告记录的观察项：e2e 日志里 `channels=undefined`
  是脚本取值路径问题，CSV 实际 674 列。
- **S4**：`-p` 指定的数据目录生效（标题 `[carsim_data] CarSim Run Control …`，窗口 2892×1556）；
  动画把模板第 32 行 `DISPLAY OFF` 改成 `DISPLAY ON`；3D 视口是 DirectX 表面，截图抓不到内容，
  进度证据取状态栏文本。
- **S5**：并发语义正确——恰好一个成功、另一个 15 ms 拿到 `CARSIM_BUSY` 且 `occupants` 带
  pid/runId/tool；`afterBusy` 证明锁已释放。**`list_datasets{root:"Results"}` 会扫 4 千多个目录
  （1212 ms）并落盘报告，别在生产里对 `Results` 做递归列举。**
- **S6**：中文项目路径没有进入 CarSim 侧文件系统；派生 run 的 par / override / simfile 副本都在
  `%LOCALAPPDATA%\carsim-mcp`，递归扫描非 ASCII 文件名 = 0。

报告里**明确没做成**的三项（如实转述，别写成已通过）：

1. 界面内「Run Now」坐标点击未验证成功（两次点击都没产生 `Results\` 目录，判断为方法问题）；
2. VS Visualizer 的 3D 视口抓不到图（采集限制，非产品缺陷）；
3. **派生 run 再派生**：报告记为 **R23**（待修），但 **2026-12-14 09:30 复测已不再复现**——
   `Run_moose_fwd50_50 → Run_docs_r23 → 再派生 procedure` 两次都 `ok:true`（34 ms / 13 ms）。
   仍保留提示：派生件的 override 在 `%LOCALAPPDATA%` 下，清理工作目录后该 run 失效。

三处对外交付判定见 VERIFICATION 第十节；未解决项清单（R1–R25）见第十一节，其中 R24
（`waitForWindowMs` 上限 60000 未写进 TOOL_SPEC）已在本手册 §4.1 补齐，R25 即上面第 1 条。

<!-- 数字来源：docs/VERIFICATION.md S1–S6，2026-12-14 实测（门禁行另注当前仓库复测值） -->
