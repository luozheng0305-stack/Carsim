# carsim-mcp

CarSim 2022.1 的 MCP 服务器（Node.js，stdio）。让 Agent 直接**读写 CarSim 数据集**、
**无 GUI 批处理跑整车仿真并解析输出**、**一键搭建并运行 CarSim↔Simulink 联合仿真**，
以及**开界面/放动画/等人点 Run**——全部走 MCP 工具调用，不需要点鼠标。

- 传输：stdio（`stdout` 只走 JSON-RPC，日志走 `stderr`）
- 工具数：**17**（12 个无界面 + 5 个界面族；2026-12-15 t23 起新增 `carsim_publish_run`）
- 实测环境：Windows x64 / CarSim 2022.1 / MATLAB R2023b / Node.js v24.17.0

```
Agent ──MCP──▶ carsim-mcp ──▶ VS_SolverWrapper_CLI_64.exe   （无界面求解）
                        ├──▶ Solver_SF.slx + vs_sf.mexw64     （联合仿真，经 matlab -batch）
                        └──▶ CarSim_64.exe / VsVisualizer64   （界面与动画）
```

---

## 能力清单

### 数据与参数（6）

| 工具 | 作用 | 典型用法 |
|---|---|---|
| `carsim_status` | 环境自检：程序目录、求解器、许可、MATLAB、S-Function、锁占用 | `{}` |
| `carsim_list_datasets` | 枚举数据集（`kind` 只有 Run/Vehicle/Procedure/Road/Other，`root` 可指任意子目录） | `{"kind":"Run","filter":"moose","limit":5}` |
| `carsim_read_par` | 读任意 `.par`（结构化行 + 注释 + 行号） | `{"runId":"Run_moose_fwd50_50"}` |
| `carsim_get_params` | 按键取值，支持精确/包含/glob；源可选 `run`/`end`/`simfile` | `{"runId":"…","source":"end","names":["TSTEP"]}` |
| `carsim_set_params` | 改参数并**派生**新 run（不动 base），支持 `dryRun` 只看 diff | `{"runId":"…","target":"procedure","set":{"SPEED_TARGET_CONSTANT":30},"dryRun":true}` |
| `carsim_build_simfile` | 生成 `simfile.sim`（端口/步长/输出前缀可调；按结构生成，行数随 CarSim 维护会变） | `{"runId":"…","extModelStep":0.001}` |

### 运行与结果（3）

| 工具 | 作用 | 典型用法 |
|---|---|---|
| `carsim_run` | 跑一次仿真（`headless` / `browser-license` / `interactive`；`interactiveDriver:"com"` 让 CarSim 自己展开 par、跑、出动画），返回统一信封 | `{"runId":"…","newRunId":"…","target":"run","set":{"TSTEP":0.001}}` / `{"runId":"…","mode":"interactive","interactiveDriver":"com"}` |
| `carsim_read_results` | 从 `LastRun.csv` 读通道 + 全量统计（默认降采样） | `{"runId":"…","channels":["Vx","AAx"],"stats":true}` |
| `carsim_run_sweep` | 参数扫描：每点独立派生 run，按槽位并发，顺带回采样 | `{"baseRunId":"…","points":[{"SPEED_TARGET_CONSTANT":40},{"SPEED_TARGET_CONSTANT":60}],"prefix":"spd"}` |

### 联合仿真（2）

| 工具 | 作用 | 典型用法 |
|---|---|---|
| `carsim_build_cosim_model` | 生成/更新 `models\carsim_cosim.slx`（6 进 28 出、定步长 0.001） | `{"runId":"…","stopTime":1}` |
| `carsim_run_cosim` | 跑联合仿真并从磁盘回收结果（`rows`/`channels`/`samples`） | `{"runId":"…","stopTime":1}` |

### 发布到 CarSim 数据集库（1）

| 工具 | 作用 | 典型用法 |
|---|---|---|
| `carsim_publish_run` | 把派生 run 发布成 CarSim 库里**界面可见**的新数据集（Category=`Agent`，原数据集一个字节不改） | `{"runId":"Run_quickstart","name":"Agent 50 km/h"}` |

发布后 `runDataset.id` 与 `carsim_open_gui({showRunId})` 等价；界面里能直接打开这次 run 的
Run Control，看到改过的参数并自己点 Run Math Model（见 [`docs/USAGE.md`](docs/USAGE.md) §4.8）。

### 界面与动画（5）

| 工具 | 作用 | 典型用法 |
|---|---|---|
| `carsim_open_gui` | 幂等打开（或复用）VS Browser；`showRunId` 时先发布再让界面直接显示该数据集 | `{"waitForWindowMs":15000}` / `{"showRunId":"Run_quickstart","showName":"Agent 50 km/h"}` |
| `carsim_animate` | 为某 run 生成专属 animator par 并拉起可视化器 | `{"runId":"…","display":"on","windowSize":[1280,720]}` |
| `carsim_watch_results` | 捡起「人在界面里点的 Run」，等文件稳定后返回 | `{"timeoutMs":300000,"requireCsv":false,"includeExisting":true}` |
| `carsim_export_animation` | 导出可离线分发的 `.vsrap` 动画包 | `{"runId":"…","outFile":"…\\demo.vsrap"}` |
| `carsim_gui_status` | 诊断：谁在跑、窗口标题、许可管理进程 | `{"verbose":false}` |

**接界面 run 的两条前提**（细节见 [`docs/USAGE.md`](docs/USAGE.md) §4.3/§4.6）：

- 界面里点 Run 产出的是 **`.vs`/`.vsb`，没有 `LastRun.csv`**（run par 的 `OPT_VS_FILETYPE`
  为 2 = 32 位 VS 二进制；4 才是 CSV，可用 `carsim_set_params` 派生副本改）→ 必须 `requireCsv:false`，否则 `watch_results` 只会等到 `CARSIM_TIMEOUT`；
- CarSim 用 par 名做 `Results\` 目录名，**同一个 par 再点 Run 会原地重写同一目录** →
  用 `includeExisting:true` + `sinceMs` 时间窗，别指望「新目录」。
- 想让 Agent 自己点界面：「Run Now」所在窗口是 Qt 自绘，UIA 控件数 0，键盘加速器
  Enter/F5/Ctrl+R/Ctrl+Enter 全部无效；只有**坐标点击**能用，且依赖窗口位置与分辨率
  （本机 2900×1560 下是 `(1553,366)`）——**只当兜底**，首选仍是 `carsim_run` + `carsim_animate`。

工具在 DSH 里以 `mcp__carsim__<tool>` 出现（客户端不同前缀可能不同）。
字段级契约见 [`docs/TOOL_SPEC.md`](docs/TOOL_SPEC.md)。

---

## 30 秒上手

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"   # 路径含中文，必须引号

node --version                       # → v24.17.0
node bin\carsim-mcp.mjs --version    # → carsim-mcp 0.1.0
node test\mcp\handshake.mjs          # → 握手验收通过：11 项断言，耗时 ~3.8 s
```

第一次真正跑一次仿真（改 `tstep` → 跑 → 读通道），用任意 MCP 客户端依次调：

```jsonc
{ "carsim_run":          { "runId": "Run_moose_fwd50_50", "newRunId": "Run_quickstart",
                           "target": "run", "set": { "TSTEP": 0.001 }, "mode": "headless" } }
{ "carsim_read_results": { "runId": "Run_quickstart", "channels": ["Vx", "AAx"], "stats": true } }
```

实测返回（`Run_docs_sample` 同参数）：`ok:true`、`exitCode:0`、`durationMs:410`、
`status.stopTime:10`、CSV 201 行，`Vx` 从 `50` 降到 `26.37` km/h、`AAx` 最小 `−7.27` m/s²。
完整分步教程见 [`docs/USAGE.md`](docs/USAGE.md) §1。

想让这次 run **留在 CarSim 界面里**自己点（改过的值能直接看到、能手动 Run）：

```jsonc
{ "carsim_publish_run": { "runId": "Run_quickstart", "name": "Agent 50 km/h" } }
{ "carsim_open_gui":    { "showRunId": "Run_quickstart" } }   // 或先 publish，再只传 showRunId
```

工具会回一条 warning「首次打开会重建数据库索引，约 30–60 秒」——实测窗口约 40 s 内出现，标题直接是
`[carsim_data] CarSim Run Control; { Agent } Agent <name>`，属正常。

**最快的一条全自动路径（含动画）**：库存 run par 是未展开的宏文件，CLI 直接跑会在 T=0 失败；
让 CarSim 自己展开、运行并弹出动画（COM 需先执行一次 `CarSim.exe /RegServer`，本机已注册）：

```jsonc
{ "carsim_run": { "runId": "Run_xxx", "mode": "interactive", "interactiveDriver": "com" } }
```

该调用会发布数据集（`Agent` 分类）→ 备份移走 `Configuration\index.cache`（首次重建约 30–60 s）→
COM `GoHome/Gotolibrary/Run/StartAnimator` → 轮询 `Results\<新数据集id>\LastRun_log.txt`。
返回 `driver:"com"`、`runId`（新数据集 id）、`sourceRunId`、`published`、`animationTriggered:true`。

联合仿真一条命令：

```powershell
node examples\cosim-hello\run_cosim.mjs --stop 1
# → ok=true rows=41 channels=674 … 成功：models\carsim_cosim.slx 跑出 41 行 × 674 列。
```

装进 DSH / Claude Desktop：见 [`docs/REGISTER.md`](docs/REGISTER.md)。

---

## 目录结构

```
CarsimMCP\
├─ bin\carsim-mcp.mjs            stdio 入口（--version / --help）
├─ src\
│  ├─ config.mjs                 环境变量 → 配置（含 ASCII 路径校验）
│  ├─ core\                      par 解析、参数派生、simfile、求解器、结果、批量、锁
│  ├─ cosim\                     S-Function 模型构建、暂存、MATLAB 调用、结果回收
│  ├─ gui\                       Browser/Visualizer/前置校验/结果监视
│  ├─ mcp\                       server / dispatch / 17 工具定义 / 错误码 / 日志
│  └─ index.js                   公共 JS API（callTool、runTool、TOOLS…）
├─ matlab\                       cosim 的 MATLAB 侧脚本（prepare/build/run/collect/selftest）
├─ models\                       carsim_cosim.slx（自动生成，可手改）
├─ test\                         core / mcp / gui / cosim 四族单测 + 真机 e2e
├─ docs\                         六份文档：使用手册 / 注册步骤 / 示例 / 设计 / 工具契约 / 审查
├─ examples\cosim-hello\         联合仿真一条命令示例
└─ artifacts\                    运行产物（simfile、动画 par、matlab 日志、report）
```

`artifacts\` 与 `%LOCALAPPDATA%\CarsimMCP\` 都可以随时删（前者是产物，后者是锁与 ASCII 暂存）；
`C:\Users\luozh\Desktop\carsim_data` 里才是真实数据库。

---

## 依赖与版本

| 依赖 | 版本（本机实测） | 说明 |
|---|---|---|
| CarSim | 2022.1（`CarSim2022.1_Prog`） | 提供 `VS_SolverWrapper_CLI_64.exe`、`Solver_SF.slx`、`vs_sf.mexw64` |
| CarSim 数据目录 | `C:\Users\luozh\Desktop\carsim_data` | 可写库；`Programs(x86)\CarSim2022.1_Data` 是空壳 |
| MATLAB | R2023b（`C:\Program Files\MATLAB\R2023b\bin\matlab.exe`） | 需 Simulink；`matlab -batch` 可用 |
| Node.js | ≥ 20.11（实测 v24.17.0） | ESM，`node --test` 内置测试运行器 |
| `@modelcontextprotocol/sdk` | `^1.32.2` | `dependencies` |
| `zod` | `^4.6.7` | 工具入参校验 |
| 平台 | Windows x64 | 依赖 `CarSim_64.exe`、PowerShell `Get-CimInstance`、`taskkill` |

COM 自动化（可选，`interactiveDriver:"com"`）依赖 `HKCR\CarSim.Application`：本机已由
`CarSim.exe /RegServer` 注册（`carsim_status.com.registered` 可查）；不走 COM 时无此依赖。
无服务；注册表只在执行 `/RegServer` 时由 CarSim 自己写入。

---

## 文档

| 文件 | 内容 |
|---|---|
| [`docs/USAGE.md`](docs/USAGE.md) | **使用手册**：A 改参数跑仿真取结果 / B 参数扫描对比 / C 联合仿真（接线图、6 进 28 出通道表、定步长坑）/ D 界面与动画 / 已知限制 / 错误码处置 |
| [`docs/REGISTER.md`](docs/REGISTER.md) | **注册步骤**：DSH（`cordis.patch.yml` 确切路径 + 片段 + 校验 + 重启验证）、Claude Desktop、mcporter、手工 JSON-RPC 冒烟 |
| [`docs/EXAMPLES.md`](docs/EXAMPLES.md) | **示例清单**：每个示例干什么、怎么跑、期望输出、判成功标准、清理 |
| [`docs/DESIGN.md`](docs/DESIGN.md) | 架构与关键决策（模式语义、目录布局、锁、错误码） |
| [`docs/TOOL_SPEC.md`](docs/TOOL_SPEC.md) | 17 个工具的权威参数/返回/错误码/断言（v1.2） |
| [`docs/REVIEW.md`](docs/REVIEW.md) | 代码审查结论：22 条 findings（含未修项）与实测证据 |
| `docs/VERIFICATION.md` | 端到端验收的真实运行记录（命令、耗时、抽样数值）——由 qa-verify 产出，本版尚未落盘 |

---

## 已知限制（摘要）

完整 18 条见 [`docs/USAGE.md`](docs/USAGE.md) §5，最容易踩的 6 条：

1. **CarSim 侧文件必须在纯 ASCII 目录**（CarSim 按 GBK 读路径，中文必打不开）；
   `CARSIM_MCP_WORK_DIR` / `CARSIM_VSRAP_STAGE` 同理。
2. **`carsim_read_results.channels` 是列名数组**（`string[]`，不是列数）；省略时回
   `Time` + 前 32 个数值列（共 33 个列名）+ `channelsTruncated:true` + warning。
   列数看 `includeColumns:true` 的 `columns.count`。
3. **联合仿真要求路径纯 ASCII**（报 `CARSIM_ARG_INVALID`，没有 `CARSIM_COSIM_ASCII_PATH` 这种码）；
   含中文时自动暂存到 `%LOCALAPPDATA%\CarsimMCP\stage` 再拷回。
4. **MATLAB 收尾崩溃码合法**：`matlabExitCode = -1073740940`（`0xC0000374`）出现在
   S-Function 卸载阶段，此时 CSV 已完整；判据看 `rows > 0 && channels > 0`。
5. **`carsim_run` 默认不写 `DATADIR\simfile.sim`**（那个是全局单例）：对外 `simfilePath` 是
   `artifacts\sim\<runId>\simfile.sim`，求解器实际在
   `<CARSIM_MCP_WORK_DIR>\runs\<runId>\root\`（默认 `%LOCALAPPDATA%\carsim-mcp`）沙箱里跑
   （simfile + 空 `Runs/Results` + 指向 DATADIR 的 junction）。确实要写根用
   `carsim_build_simfile` 的 `writeRootSimfile:true`。
6. **界面 run 与批处理 run 不是一回事**：界面点的 Run 默认**没有 CSV**、且同一 par 会**原地
   重写** `Results\` 目录（详见 §4.3）；Agent 自动点界面的按钮只能靠坐标（§4.6），不稳定。
7. **`DATADIR` 根部的 `simfile.sim` 与 `Runs\animator.par` 会被 CarSim 自己改写**（实测
   `simfile.sim` 22 行 → 24 行 / 988 B，新增 `GUI_REFRESH_V` 与 `ANIFILE` 键——**行数会变，
   工具按结构解析不按行数**；`Runs\animator.par` 被压成 9–10 行残片）——这是 CarSim 的正常
   行为，**不是本工具写坏的**；本工具已不依赖这两个文件（模板内置在 `assets\`，simfile 由沙箱
   自生成且无损回吐附加键），详见 USAGE §4.7。
8. **派生 run 再派生**（VERIFICATION 记的 **R23**）：报告当时报 `CARSIM_NOT_FOUND`，但
   2026-12-14 09:30 复测已不再复现（两次派生都 `ok:true`）。仍需注意：派生件的 override 在
   `%LOCALAPPDATA%\carsim-mcp` 下，清理工作目录后该 run 会失效。

---

## 验收状态

真实运行证据（命令、耗时、抽样数值）全部来自 [`docs/VERIFICATION.md`](docs/VERIFICATION.md)，下表是按该报告抄录的摘要：

| 场景 | 命令 | 结果 | 关键数值 | 耗时 |
|---|---|---|---|---|
| S1 握手与工具面 | `node test/mcp/handshake.mjs` | 通过 | 11 项断言全过；16 工具（t5 快照，2026-12-15 起为 17）；protocolVersion `2024-11-05`；`carsim-mcp@0.1.0` | 3623 ms（脚本自报）/ 3708 ms（墙钟） |
| S2 无界面改参→跑→读 | `node artifacts/verify-t5/s2-headless.mjs` | 通过 | `Vx[0]=45`（基准 50）；`exitCode 0`；CSV 122 行 / 121 数据行 / 674 列 / 925,401 B；`rtime 0.0393721` | 2266 ms（run 1517 ms） |
| S3 联合仿真（真 MATLAB） | `$env:CARSIM_E2E='1'; node --test test/mcp/cosim-e2e.mjs` | 通过 | `blockPath=carsim_cosim_e2e/Mux6`；`rows=80`；`t=0→1.975`；CSV 81 行 / 674 列 | 115,137 ms |
| S4 界面 + 动画回放 | `node artifacts/verify-t5/s4b-open.mjs`、`s4d-animate.mjs` | 通过（1 项子项未验证） | `open_gui pid=18828 windowSeen=true`；`animate pid=19184`；状态栏 `0.00000→6.65519`；负例 10 ms `CARSIM_PRECONDITION` | 开窗 2367 ms、动画 934 ms、`gui_status` 1624 ms |
| S5 负例/并发/协议韧性 | `node artifacts/verify-t5/s5-negative.mjs`、`s5b-concurrency.mjs` | 通过 | 并发 1 `ok`(741 ms) + 1 `CARSIM_BUSY`(15 ms)；坏 JSON/未知方法后 pid 不变；`list_datasets` kind=Vehicle `total=255` | 5841 ms / 2298 ms |
| S6 中文路径 | 见 VERIFICATION 第七节 | 通过 | `CARSIM_MCP_WORK_DIR` 未设置；默认 `%LOCALAPPDATA%\carsim-mcp` 非 ASCII 名字数 = **0** | 即时 |
| 门禁 | `node --test` | 通过 | tests 318 / pass 313 / fail 0 / skipped 5（t5 快照；当前仓库 374 / 369 / 0 fail / 5 skip） | 22,329 ms，exit 0 |

未验证项与已知缺陷也照录：界面内「Run Now」坐标点击未验证成功、VS Visualizer 的 3D 视口抓不到图、
派生 run 再派生当时报 `CARSIM_NOT_FOUND`（报告记为 **R23**，2026-12-14 09:30 复测已不再复现）
——详见 VERIFICATION 第九、十一节。

审查结论（含未修问题与优先级）见 [`docs/REVIEW.md`](docs/REVIEW.md)。

<!-- 数字来源：docs/VERIFICATION.md S1–S6，2026-12-14 实测（门禁行另注当前仓库复测值） -->
