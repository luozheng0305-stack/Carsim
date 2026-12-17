# CarsimMCP 设计文档（DESIGN）

- 版本：v1.1（2026-12-14，**对齐实现**：按 `src/core`、`src/cosim`、`src/gui`、`src/mcp` 现状校正 mode 入参、sandbox、路径编码、§12 签名）
- 文档负责人：architect
- 读者：core-dev / mcp-dev / cosim-dev / gui-dev / qa-verify / reviewer / docs-writer
- 配套契约：[`docs/TOOL_SPEC.md`](./TOOL_SPEC.md)（逐工具 inputSchema / 返回 / 错误码 / 断言）
- 状态：**与实现同步的基线**（v1.1）。文中路径、语法、参数名来自本机实测（CarSim 2022.1 + MATLAB R2023b + Node v24.17.0）；标注「待验证」的条目须补实测再回写本节。v1.1 修正：`licenseWaitMs`/无 `keepBrowser`、沙箱根与 ASCII 路径规则、`deriveRun(cfg, opts)`、`readResults` 的 `channelsTruncated`。

---

## 0. 一句话定位

把 CarSim 2022.1 的三条真实通道封装成一套 MCP 工具：

1. **无界面求解通道**：`VS_SolverWrapper_CLI_64.exe <simfile>` → `Results\<runId>\LastRun.*`；
2. **有界面通道**：`CarSim_64.exe -p <DATADIR>`（VS Browser，同时是外部 solver 的许可证宿主）+ `VsVisualizer.exe <animator.par>`（动画/可视化器）；
3. **联合仿真通道**：`Solver_SF.slx` 的 CarSim S-Function（6 进 28 出、固定步长 0.001）+ `matlab -batch`。

Agent 通过 17 个工具（12 headless + 5 GUI）完成「查环境 → 读参数 → 改参数 → 派生运行 → 读通道数值 → 看动画 → 跑联合仿真」。

---

## 1. 目标与非目标

### 1.1 目标（可验收）

| # | 目标 | 验收方式 |
|---|---|---|
| G1 | 任意 MCP 客户端 `initialize` / `tools/list` 拿到 17 个工具 | `node --test test/mcp`；REPL 冒烟 |
| G2 | 真实驱动一次无 GUI 仿真：改参数 → 跑 → 读 CSV 通道数值 | `docs/VERIFICATION.md` 里的命令 + 抽样数值 |
| G3 | 一条工具调用完成 CarSim↔Simulink 联合仿真并回收结果 | `carsim_run_cosim` 产出 CSV（28 通道） |
| G4 | 用户可「有界面」地看：打开 VS Browser、播动画、导出 VSRAP、监视人手点的 Run | `carsim_open_gui` / `carsim_animate` / `carsim_watch_results` / `carsim_export_animation` / `carsim_gui_status` |
| G5 | 中文文档可照做即用（README + USAGE_zh + INSTALL_MCP） | docs-writer 交付物 |

### 1.1 工具清单（17 个，契约见 TOOL_SPEC；2026-12-15 t23 新增 `carsim_publish_run`）

| 族 | 工具 | 一句话 |
|---|---|---|
| headless | `carsim_status` | 环境/许可/MATLAB/GUI 能力总览 |
| headless | `carsim_list_datasets` | 枚举 Run/Vehicle/Procedure/Road 数据集 |
| headless | `carsim_read_par` | 结构化读取 par / simfile |
| headless | `carsim_get_params` | 按名/模式取参数（`source:"end"` 为参数名发现索引） |
| headless | `carsim_set_params` | 改参数并派生新 run（不动 base） |
| headless | `carsim_build_simfile` | 按结构生成 simfile（默认落 artifacts；行数随 CarSim 版本可变） |
| headless | `carsim_run` | 跑一次仿真（headless / browser-license / interactive） |
| headless | `carsim_read_results` | 读 `LastRun.csv` 通道 + 统计 + 降采样 |
| headless | `carsim_run_sweep` | 参数扫描（每点独立 run，受槽位并发限制） |
| headless | `carsim_build_cosim_model` | 生成/更新 `Solver_SF` 模型（6 进 28 出） |
| headless | `carsim_run_cosim` | 跑联合仿真并回收 28 通道 CSV |
| headless（写入） | `carsim_publish_run` | 把派生 run 发布成库里可见的 Agent 数据集（原数据不改，见 TOOL_SPEC §19） |
| GUI | `carsim_open_gui` | 打开/复用 VS Browser（`-p/-min/-nolicensepopup`）；`showRunId` 时先发布再直显该数据集 |
| GUI | `carsim_animate` | 生成 run 专属 animator par 并拉起可视化器 |
| GUI | `carsim_watch_results` | 监视 `Results\`，捡回「人在界面里点的 Run」 |
| GUI | `carsim_export_animation` | `-vsrap` 导出可离线分发的动画包 |
| GUI | `carsim_gui_status` | 浏览器/可视化器/求解器进程与窗口存活 |

### 1.2 非目标

- 不做 CarSim 图形界面的自动点按（不模拟鼠标键盘去操作 VS Browser 的树控件）。GUI 工具只做**进程级**操作：拉起、前置、监视产物、拉起可视化器。需要真正「在界面里点按钮」时，由人点，`carsim_watch_results` 负责捡回结果；或由 `agent-desktop` 技能在会话层驱动。
- 不实现许可服务器/破解；本机许可已可用（见 §5）。
- 不解析 `.vs`（ERD 二进制）。只把它当动画输入与「运行完成」证据。
- 不改 CarSim 安装目录，不覆盖 `Runs\animator.par` 这类共享模板。

---

## 2. 已探明的环境事实（实现必须以此为准）

### 2.1 路径常量

| 名称 | 值 | 说明 |
|---|---|---|
| `PROG` | `C:\Program Files (x86)\CarSim2022.1_Prog` | 程序目录，**不可写** |
| `DATADIR` | `C:\Users\luozh\Desktop\carsim_data` | 可写数据库（真实数据） |
| `SOLVER` | `PROG\Programs\VS_SolverWrapper_CLI_64.exe` | 无 GUI 求解入口 |
| `BROWSER` | `PROG\CarSim_64.exe` | VS Browser（64 位） |
| `VISUALIZER` | `PROG\Programs\VsVisualizer\VsVisualizer64\VsVisualizer.exe` | 动画/可视化器（64 位） |
| `LICMGR` | `PROG\Programs\cslm.exe` | 独立许可管理器（备选许可来源） |
| `SFUN_DIR` | `PROG\Programs\solvers\Matlab` | `Solver_SF.slx` / `vs_sf.mexw64` 所在 |
| `MATLAB` | `C:\Program Files\MATLAB\R2023b\bin\matlab.exe` | 支持 `-batch` |

**注意**：`C:\Program Files (x86)\CarSim2022.1_Data` 是空壳；真实数据在桌面 `carsim_data`。两个目录都要能识别，默认取 `DATADIR`。

### 2.2 求解器行为

- 无参调用报 `Error: Unable to find sim file: simfile.sim ... located in your root database directory` → 说明它接受**显式 sim 文件路径**，也接受「当前目录 + 根数据库」查找。
- 支持参数：`-sim <simfile>` / `-par <parsfile>` / `-uuid <UUID>` / `-progdir` / `-datadir` / `-exit` / `-pause` / `-build` / `-statevars` / `-animatoronly` / `-fmu` …（见 `Help\Manuals\VS_SolverWrapper.pdf`）。MCP 只用「位置参数 + `-progdir` + `-datadir` + `-exit`」这几种。
- `-build` 只生成文档不跑；`-animatoronly` 只写 `animator.par`。**不要**在正常 run 里加这两个。

### 2.3 simfile.sim（22 行，实测结构）

```text
SIMFILE
SET_MACRO $(ROOT_FILE_NAME)$ Run_moose_fwd50_50
SET_MACRO $(OUTPUT_PATH)$ <DATADIR>\Results
SET_MACRO $(WORK_DIR)$ <DATADIR>\
SET_MACRO $(OUTPUT_FILE_PREFIX)$ $(WORK_DIR)$Results\Run_moose_fwd50_50\LastRun
FILEBASE $(OUTPUT_FILE_PREFIX)$
INPUT <DATADIR>\Runs\Run_moose_fwd50_50.par
INPUTARCHIVE $(OUTPUT_FILE_PREFIX)$_all.par
ECHO $(OUTPUT_FILE_PREFIX)$_echo.par
FINAL $(OUTPUT_FILE_PREFIX)$_end.par
LOGFILE $(OUTPUT_FILE_PREFIX)$_log.txt
ERDFILE $(OUTPUT_FILE_PREFIX)$.vs
PROGDIR <PROG>\
DATADIR <DATADIR>\
RESOURCEDIR <PROG>\Resources\
PRODUCT_ID CarSim
PRODUCT_VER 2022.1
VEHICLE_CODE i_i
EXT_MODEL_STEP 0.00100000
PORTS_IMP 1,6
PORTS_EXP 1,28
END
```

要点：

- 输出路径由 `$(OUTPUT_FILE_PREFIX)$` 唯一决定；**run 隔离 = 每个 run 一个前缀目录**。
- `PORTS_IMP 1,6` / `PORTS_EXP 1,28`：1 个输入端口 6 通道、1 个输出端口 28 通道。这两个数字同时决定 Simulink 侧 S-Function 的端口宽度，**派生 run 不得改动**。
- `EXT_MODEL_STEP 0.001`：联合仿真固定步长；headless 也保留该字段（默认 0.001）。
- 文件内全部使用绝对路径，因此 simfile 可放在 `artifacts\` 下，不必占用 `DATADIR\` 根目录（见 §9 根 simfile 冲突）。

### 2.4 Run Control par（`Runs\Run_*.par`）

实测 87 行、2.3 KB，结构：

```text
PARSFILE
PRODUCT_NAME CarSim
MODEL_LAYOUT i_i
tstep 0.0005
iprint 50
#VEHICLECODE Ind_Ind
#FullDataName CarSim Run Control`EV Moose fwd50_50`AI Auto Simulation
symbol_push <<vehicle>> 0
...
PARSFILE Animator\Cameras\Camera_<uuid>.par
PARSFILE Vehicles\Assembly\Vehicle_<uuid>.par
PARSFILE Procedures\Proc_<name>.par
CATEGORY AI Auto Simulation
DATASET_TITLE EV Moose fwd50_50
END
```

- 有 `CATEGORY` + `DATASET_TITLE`（第 67/68 行），**可程序化取到 dataset/category**；`#FullDataName` 用反引号分隔 `库\`数据集\`分类`，作为兜底解析。
- 引用子数据集一律用 `PARSFILE <相对 DATADIR 的路径>`；相对路径由 simfile 的 `DATADIR` 解析。
- 值不带单位；`PARSFILE` 行可出现多次，顺序即包含顺序。

### 2.5 LastRun 产物

`Results\<runId>\` 下：

| 文件 | 实测大小 | 用途 |
|---|---|---|
| `LastRun.csv` | 2,982,366 B | 通道数据，首行表头，`Time` 为首列 |
| `LastRun.vs` | 162,252 B | ERD 二进制（动画输入） |
| `LastRun_log.txt` | 38,244 B | 运行日志（状态/耗时/停止原因） |
| `LastRun_end.par` | 215,855 B | **解析后**全量参数（带单位与说明） |
| `LastRun_all.par` / `LastRun_echo.par` | 2,298 / 196,201 B | 全部输入 / 回显 |

日志关键行（解析目标）：

```text
Time to read input = 0.122422
Run stopped at t = 10. Stop time reached.
Computational time ratio: RTIME = 0.0504028
```

CSV：`Time,AAx,AAy,...` 数百列；数值形如 `0, -1.81e-17, -0.0208`（逗号后带空格，必须 trim）；写入步长 `TSTEP_WRITE = TSTEP × IPRINT`（实测 0.0005×50 = 0.025 s）。

`LastRun_end.par`：`NAME  VALUE ; unit ! 说明`，`!` 续行，键可重复，含 `[D]/[I]/[L]` 标注。

### 2.6 动画

- 模板 `assets\animator.template.par`（33 行，vendored）：`search_path_append` × 5 + `SEARCH_PATH_ALIAS_PREPEND` × 20、`set_run_slot 0`、`DATASET <绝对路径>\Results\<runId>\LastRun.vs`、`PARSFILE <绝对路径>\Results\<runId>\LastRun_all.par`（**必须是展开版**——车轮参考帧 `ADD_REFERENCE_FRAME L1/R1/L2/R2 Wheel`、`SET_X_NAME X_L1…` 只存在于 `LastRun_all.par`；指原始 `Runs\<runId>.par` 时车身正常但车轮停在车底不动，2026-12-15 实测）、`LIVE_SERVER_REMOVE_ALL`、`SET_PATH_COLOR 1 1 1`、**`DISPLAY OFF`**、`END`。CarSim GUI 自己生成的 `Runs\animator.par` 同样指向 `LastRun_all.par`。
- `DISPLAY OFF` 是**批处理/无头渲染**开关。界面可见时必须改 `DISPLAY ON`（或删该行），否则现象是「进程起来了但没有可视窗口」。这条以实测为准，禁止照抄模板。
- 可视化器命令行（`Help\Manuals\VsVisualizer.pdf` p.98）：

```text
VsVisualizer.exe [-h|-help]
  | [[-c "配置名"] [-fs <0|1>] [-i 实例名] [-pos x y] [-res 宽 高]
     [-tb <0|1>] [[-vsrap "输出文件" [-vsrapoverwrite]] "输入 parsfile"]] ]
```

`-vsrap` 把 parsfile 转成自包含 VSRAP 后**自动退出**；默认不覆盖，需 `-vsrapoverwrite`。

### 2.7 联合仿真

- `slblocks.m`：库名 `CarSim S-Function`，`OpenFcn=Solver_SF`；库内 4 块：`CarSim S-Function`、`CarSim S-Function_video`、`CarSim Camera Sensor`、`Multiple Solvers`。
- `CarSim S-Function` 的 Mask 参数（实测）：`SIMFILE`(默认 `simfile.sim`)、`Run_RTs`(`off`)、`vs_state_ind`(`Run`)、`StopMode_ind`(`Vehicle Model`)。
- `add_block` 后 `get_param(...,'Ports')` = `[1 1 0 0 0 0 0 0 0 0]`（1 入 1 出，**未编译**）；宽度 6/28 需在编译期或运行期确认。因此建模型时必须**运行期校验** `PortHandles`/`CompiledPortWidths`，接线用 `Mux(6) → S-Function → Demux(28)` 这种「宽度无关」写法（见 §11）。

---

## 3. 架构总览

```text
                  MCP client (DSH / Claude Desktop / 任意 stdio 客户端)
                                    │  JSON-RPC over stdio
┌───────────────────────────────────▼────────────────────────────────────┐
│ src/mcp/  server.mjs  tools/*.mjs         ← mcp-dev                     │
│  - zod 校验 → 归一化 → 调 core/cosim/gui → 统一信封 → isError 映射        │
│  - 动态 import src/gui、src/cosim（缺失 → CARSIM_NOT_READY，不崩）        │
└───────┬──────────────────────────┬──────────────────────────┬──────────┘
        │                          │                          │
┌───────▼──────────┐   ┌───────────▼──────────┐   ┌───────────▼──────────┐
│ src/core/        │   │ src/gui/             │   │ src/cosim/           │
│ par/simfile/     │   │ browser/animator/    │   │ build/run/collect    │
│ solver/lock/     │   │ watch/procs          │   │ + matlab/*.m         │
│ results/datasets │   │ (进程级 GUI 操作)     │   │ (Solver_SF + batch)  │
└───────┬──────────┘   └───────────┬──────────┘   └───────────┬──────────┘
        │ node:child_process        │ PowerShell(CIM)          │ matlab -batch
        ▼                          ▼                          ▼
 VS_SolverWrapper_CLI_64.exe   CarSim_64.exe / VsVisualizer   Solver_SF.slx
        │                          │                          │
        └──────────► DATADIR\Results\<runId>\LastRun.{csv,vs,log,end.par} ◄──┘
```

分层原则：

1. **core 只用 `node:` 标准库**（硬约束，t2）。不得引入 zod/axios 等；参数校验在 MCP 层用 zod 完成后传入 core。
2. GUI 与 cosim 是**可选层**：进程/文件/命令三件事，失败必须返回结构化错误，不允许让 server 进程退出。
3. MCP 层只做：schema 校验、默认值填充、超时/中止、结果裁剪、错误信封，并允许**编排**——`mode` 路由（headless / browser-license / interactive）、`kind`→目录/ext 映射、逐点采样（调 `readResults`）、入参回显；但**不得含数值算法**，业务原语（解析/派生/求解/结果统计）全部在 core（便于 `node --test test/core` 不依赖 MCP）。
4. 所有跨层错误都走 `CarSimError{code,message,hint}`；MCP 层原样透出。

---

## 4. 目录布局与写入负责人

```text
CarsimMCP/
├─ package.json                  mcp-dev        type:module / bin / scripts
├─ package-lock.json             mcp-dev
├─ bin/carsim-mcp.mjs            mcp-dev        stdio 入口，shebang，禁止 stdout 打日志
├─ src/
│  ├─ config.mjs                 core-dev       环境解析（env > 默认值）
│  ├─ core/                      core-dev       ★ 仅 node: 标准库
│  │   ├─ errors.mjs
│  │   ├─ paths.mjs
│  │   ├─ par.mjs
│  │   ├─ datasets.mjs
│  │   ├─ simfile.mjs
│  │   ├─ derive.mjs
│  │   ├─ lock.mjs
│  │   ├─ solver.mjs
│  │   ├─ results.mjs
│  │   └─ sweep.mjs
│  ├─ cosim/                     cosim-dev
│  │   ├─ matlab.mjs
│  │   ├─ simfile.mjs
│  │   ├─ build.mjs
│  │   ├─ run.mjs
│  │   └─ collect.mjs
│  ├─ gui/                       gui-dev
│  │   ├─ procs.mjs
│  │   ├─ browser.mjs
│  │   ├─ animator.mjs
│  │   └─ watch.mjs
│  └─ mcp/                       mcp-dev
│      ├─ server.mjs
│      ├─ result.mjs
│      └─ tools/{index,status,datasets,par,params,simfile,run,results,sweep,cosim,gui}.mjs
├─ matlab/                       cosim-dev
│  ├─ carsim_path_setup.m
│  ├─ cosim_build.m
│  ├─ cosim_run.m
│  └─ cosim_selftest.m
├─ models/carsim_cosim.slx       cosim-dev
├─ test/{core,mcp,gui,cosim}/   各模块负责人（见下）
├─ examples/                     cosim-dev + docs-writer
├─ docs/                         各文档作者（见 §4.2）
└─ artifacts/                    qa-verify（运行时产物，git 忽略）
```

### 4.1 目录与负责人（写范围，互不越界）

| 路径 | 负责人 | 说明 |
|---|---|---|
| `src/core/**`, `src/config.mjs`, `test/core/**` | **core-dev** | 仅 node: 标准库 |
| `src/mcp/**`, `bin/**`, `package.json`, `test/mcp/**` | **mcp-dev** | SDK + zod |
| `src/cosim/**`, `matlab/**`, `models/**`, `examples/**`, `test/cosim/**` | **cosim-dev** | |
| `src/gui/**`, `test/gui/**` | **gui-dev** | |
| `docs/VERIFICATION.md`, `artifacts/**` | **qa-verify** | 真实运行证据 |
| `docs/README.md`(根 `README.md`)、`docs/USAGE_zh.md`、`docs/INSTALL_MCP.md` | **docs-writer** | |
| `docs/DESIGN.md`, `docs/TOOL_SPEC.md` | **architect** | 本文件与契约 |
| `docs/REVIEW.md` | reviewer | |

> `artifacts/` 由各模块自建子目录（`artifacts/<kind>/<id>/`），跨模块只读不写；qa-verify 拥有整体清理权。

### 4.2 运行时产物布局（所有模块统一）

```text
artifacts/
├─ runs/<runId>/          provenance.json、derived overrides、solver stdout/stderr
├─ sim/<runId>/simfile.sim
├─ anim/<runId>/animator.par
├─ cosim/<jobId>/         build_cosim.m、cosim_run.m、matlab.log、result.json、cosim_*.csv
├─ matlab/<jobId>/        同上（构建阶段）
└─ reports/               MCP 大结果落盘（read_results 超限时）
```

`runId` 规则：`^Run_[A-Za-z0-9_.-]{1,76}$`（前缀已含在正则内，CarSim 目录命名习惯）。派生 run 默认 `Run_<base>_mcp<3位序号>`；用户可传 `newRunId` 覆盖。**禁止**用 `Run_../` 之类做路径穿越（`paths.assertRunId` 强制）。

---

## 5. 运行模型：三种 mode 的语义（`carsim_run.mode`）

许可事实（`Help\Memos\VS_API_Automation.pdf`、`vs_license_manager.pdf`）：

- Solver DLL 运行需要许可。**由 VS Browser 控制时，浏览器自动管理许可**；因此「同一台机器上 VS Browser 正在运行（可最小化）」即可让外部 CLI 求解器拿到许可。
- 无浏览器时用独立许可管理器 `cslm.exe`（`-min` 最小化、`-config`/`-configpath` 指定配置；Windows 可选，Linux 必须）。
- 本机已能无 GUI 跑通（日志完整），说明许可当前可用；**不要**把许可当成必配步骤写进主流程。

| mode | 做什么 | 何时用 | 返回 `driver` |
|---|---|---|---|
| `headless`（默认） | 只 spawn `VS_SolverWrapper_CLI_64.exe`，不碰任何 GUI | 批处理、CI、sweep、已有许可 | `"cli"` |
| `browser-license` | 先**幂等**确保该 `DATADIR` 的 VS Browser 在跑（无则 `-min -nolicensepopup` 后台拉起），等 `licenseWaitMs`（默认 8000，作为 `ensureBrowserForLicense` 的 `waitMs`）后跑 CLI；浏览器**保持运行**（实现无 `keepBrowser` 开关，下次调用幂等复用） | headless 报许可类错误时的自愈路径；或首次在新机器上跑 | `"browser+cli"` |
| `interactive` | `interactiveDriver:"watch"`（默认）：打开/前置**可见** Browser，然后 `watchResults` 等人（或桌面自动化）在界面里点 Run，直到新 run 完成或超时；`interactiveDriver:"com"`：发布数据集 → 清索引缓存 → 经 `cscript` 跑 VBScript COM（`CarSim.Application`）完成 GoHome/Gotolibrary/Run/StartAnimator，并轮询 `Results\<新数据集 id>\LastRun_log.txt` 回收 | 用户要在界面里看着跑、要看动画、要演示；COM 用于消除「未展开 run par 必须人工点 Run」这一瓶颈 | `"gui+watch"` / `"com"` |

统一约定：

- 三种 mode **返回同一个结果信封**（§6.3），`runId` 都指向 `Results\<runId>\`。
- `interactive` 不保证跑的是你传的 `parFile`：返回里同时给 `requestedPar`（回显）与 `detectedRunId`（实际捡到的目录）；不匹配时 `warnings[]` 里写一条。
- `browser-license` 的等待是**有界**的：等到进程存活 + 窗口出现（或 `licenseWaitMs` 到点）即继续；若求解仍失败且日志命中许可模式（`/licen[cs]e/i`），返回 `CARSIM_LICENSE`，`hint` 指向 `cslm.exe -min` 或 `mode:"browser-license"` 重试。
- **COM 自动化（`interactiveDriver:"com"`，2026-12-16 起）**：执行 `CarSim.exe /RegServer`（注册 `HKCR\CarSim.Application`）后，可用 `cscript //nologo` 跑 VBScript：`CreateObject("CarSim.Application") → GoHome → Gotolibrary "<库>","<数据集>","Agent" → Run "<数据集>","Agent" → StartAnimator`。实测这是唯一让 CarSim 自己完成 par 展开（生成 `Results\<id>\Run_all.par`）并生成动画数据的可靠自动化路径：库存 run par 是未展开的宏文件，直接给 CLI 会在 T=0 失败（`vs_set_units` 的 `L_RELAX_X_TABLE` 未识别 / `OPT_SPEED_OBJ`），而 GUI 的 Run 会把它展开。MCP 的 COM 分支流程：关闭中的 CarSim 检查（运行中 → `CARSIM_BUSY`，因为改 `gui.state`/索引缓存会被退出时覆盖）→ `publishRunToLibrary(cfg, sourceRunId)`（发布为 `CarSim Run Control\`Agent <runId>\``）→ `prepareGuiForDataset`（写 `gui.state` 的 `LastDS` 行、把 `Configuration\index.cache` 备份移走，首次重建约 30–60 s）→ `runCarSimCom` → 轮询新 `Results\<datasetId>\LastRun_log.txt`（**不能用 `watchResults({includeExisting:false})`**：COM 返回时结果目录可能已存在，会被当成 baseline 排除）。返回 `driver:"com"`，`runId` 是发布后的新数据集 id，`sourceRunId` 指回原 run，`published.dataSet` 给名字。VBS 文本对 dataSet/library/category 只允许 ≤120 字符且不含引号/反引号/换行。`cscript.exe` 走系统 PATH；`com.registered` 可在 `carsim_status` 里确认（`reg query HKCR\CarSim.Application`）。COM 走 CarSim 界面运行，不占 `DATADIR` 运行槽锁（与 `interactive` 一致），因此并发时需自行避让（运行中再调用会得到 `CARSIM_BUSY`）。

---

## 6. 统一契约

### 6.1 结果信封（MCP 层）

成功：

```json
{ "content": [{ "type": "text", "text": "<JSON 字符串>" }], "isError": false }
```

`text` 解开后必有 `ok: true` 与业务字段。失败：

```json
{ "content": [{ "type": "text", "text": "{\"ok\":false,\"code\":\"CARSIM_BUSY\",...}" }], "isError": true }
```

失败对象字段：`ok:false, code, message, hint, detail?`（`detail` 只在有结构化上下文时出现，例如 `{path, line, exitCode}`）。

大结果策略：单条返回 JSON 序列化后 **> 48 KB** 或行数 > `maxRows` 时，不内联数据，改为 `{ ok:true, truncated:true, artifactPath:"artifacts\\reports\\...", rows:<total>, columns:[...], preview:[前 5 行] }`。

### 6.2 错误码（15 个；`src/mcp/errors.mjs` 为 MCP 层全集，`src/core/errors.mjs` 为 14 个业务子集）

来源分层（两边必须同步，缺一即实现漂移）：

- `src/core/errors.mjs`：**14 键**（无 `PRECONDITION`）——core 不关心 GUI 前置数据。
- `src/mcp/errors.mjs`：**15 键** = core 的 14 个 + `PRECONDITION`（GUI 预检专用）。
- `src/gui/procs.mjs` 的 `GUI_CODES`：10 键子集（含 `PRECONDITION`）。
- 新增码必须三处同步，并在本节与 `TOOL_SPEC.md` §0.4 同步登记。

| code | 触发 | 典型 hint |
|---|---|---|
| `CARSIM_ARG_INVALID` | schema 通过但语义非法（runId 非法、同时给 `runId` 与 `parFile`、`set` 传了结构键） | 列出允许值/互斥项 |
| `CARSIM_NOT_FOUND` | 数据集/run/par/vs 文件不存在 | 附最近似候选（3 条） |
| `CARSIM_NOT_READY` | 可选模块缺失（`src/gui` 未就绪）、`matlab.exe` 不在、`Solver_SF.slx` 缺 | 说明缺什么、安装/构建命令 |
| `CARSIM_BUSY` | `DATADIR` 运行槽位已满（§9） | 给出占用槽位的 runId/pid |
| `CARSIM_PARSE_ERROR` | par/simfile/CSV/日志解析失败 | 文件路径 + 行号 |
| `CARSIM_LICENSE` | 日志命中许可错误或无结果且进程异常退出 | `mode:"browser-license"` / `cslm.exe -min` |
| `CARSIM_RUN_FAILED` | 求解器非 0 退出但无许可特征 | 日志尾部 20 行 |
| `CARSIM_TIMEOUT` | 超过 `timeoutMs` 且进程被杀 | 已产出的部分产物路径 |
| `CARSIM_CANCELLED` | 收到 AbortSignal | — |
| `CARSIM_IO` | 读写/权限/路径过长失败 | 路径 + errno |
| `CARSIM_GUI_FAILED` | 进程拉起/查询/可视化器失败 | PowerShell stderr 摘要 |
| `CARSIM_PRECONDITION` | 动画/导出前置数据缺失（`LastRun.vsb` 空或不存在、`LastRun_all.par` 缺失、`LastRun_all.par` 引用的 road `.ani` 缺失） | 给出 `missing[]` 与逐项检查结果；提示重跑该 run 或改用其它 run |
| `CARSIM_MATLAB_FAILED` | `matlab -batch` 非 0 或未产出 CSV | matlab.log 尾部 |
| `CARSIM_UNSUPPORTED` | 未实现的扩展分支（预留错误码） | — |
| `CARSIM_INTERNAL` | 兜底（含未知异常） | 建议附 issue 信息 |

> 禁止新造错误码；新增必须在 `errors.mjs` 与本文 §6.2 同步。

### 6.3 运行结果信封（`carsim_run` / `run_sweep` 的每一项）

```json
{
  "ok": true,
  "runId": "Run_moose_fwd50_50_mcp001",
  "runDir": "C:\\\\...\\\\carsim_data\\\\Results\\\\Run_moose_fwd50_50_mcp001",
  "mode": "headless",
  "driver": "cli",
  "parPath": "C:\\\\...\\\\Runs\\\\Run_moose_fwd50_50_mcp001.par",
  "simfilePath": "C:\\\\...\\\\artifacts\\\\sim\\\\Run_...\\\\simfile.sim",
  "exitCode": 0,
  "timedOut": false,
  "durationMs": 19843,
  "status": { "stopTime": 10, "stopReason": "Stop time reached", "rtime": 0.0504028, "readTime": 0.122422 },
  "artifacts": { "csv": "...LastRun.csv", "vs": "...LastRun.vs", "log": "...LastRun_log.txt", "endPar": "...LastRun_end.par" },
  "licenseSuspected": false,
  "logTail": ["..."],
  "warnings": []
}
```

---

## 7. 参数语义：两套 par，不要混

| | Run Control `Runs\Run_*.par` | 解析后 `Results\<runId>\LastRun_end.par` |
|---|---|---|
| 语义 | **输入**：用户/工具希望跑什么（含 PARSFILE 引用） | **结果**：实际生效的全量参数（含默认值、宏展开、单位、说明） |
| 可写 | 是（`carsim_set_params` 的主战场） | 否（只读；写入只能写副本，禁止回灌） |
| 值格式 | `NAME value`，无单位，`#`/`*` 为注释，`PARSFILE <rel>` 引用子集 | `NAME value ; unit ! doc`，`!` 可续行，键可重复 |
| 规模 | 87 行 / 2.3 KB | ~215 KB |
| 用途 | 改参数、派生 run | **参数名发现索引**（`get_params(source:"end")`）、审计「到底跑了什么」 |

实现规则：

1. `set_params` 的目标由 `target` 决定：
   - `"run"`（默认）：改 run par 本身；
   - `"procedure"`：找到 run par 里**第一条** `PARSFILE Procedures\...`，改那个文件（先复制到 `artifacts/runs/<newRunId>/overrides/`，再改副本，再把引用改成绝对路径）；
   - `"vehicle"`：同上，取 `PARSFILE Vehicles\...`；
   - `"file"`：`parPath` 显式给任意数据集文件。
2. **Upsert 规则**：键存在（大小写不敏感、只匹配行首 token、跳过 `#`/`*`/`!` 注释行）→ 只替换值 token，保留行尾 `; 单位 ! 说明`；键不存在 → 在 `END` 之前插入 `NAME value`（无 END 则 EOF）。保留原换行风格（CRLF/LF）与 BOM 状态（无 BOM）。
3. **结构键护栏**：`PARSFILE`/`MODEL_LAYOUT`/`PRODUCT_NAME`/`SIMFILE`/`END` 默认拒绝（`CARSIM_ARG_INVALID`），`allowStructural:true` 才动。`PARSFILE` 一律走 `derive` 的 include 重写，不用 `setParam` 拼。
4. 改完必须回读校验：解析副本、比对目标键的值，不一致 → `CARSIM_PARSE_ERROR`。
5. `LastRun_end.par` 里的键名可重复（同一参数在不同 include 里），`get_params` 返回数组而非 map；`set_params` 只对 run par 生效，因此不存在歧义。

---

## 8. 派生运行（deriveRun）：参数如何真正影响结果

改 run par 的 `tstep` 只影响积分步长；**要改车速、质量、路面 μ，必须改被引用的 Procedure/Vehicle/Road 文件**。因此 `carsim_set_params({target:"procedure", set:{SPEED_TARGET_CONSTANT:30}})` 的流程固定为：

```text
1) 读 base run par（Runs\Run_base.par）
2) 定位目标 include（Procedures\Proc_xxx.par）
3) 复制到 artifacts\runs\<newRunId>\overrides\Proc_xxx.par，在副本上 upsert
4) 读 base 的 CATEGORY / DATASET_TITLE（第 67/68 行；缺则解析 #FullDataName）
5) 写新 run par 到 <DATADIR>\Runs\<newRunId>.par：
   - 目标行 PARSFILE Procedures\Proc_xxx.par → PARSFILE <绝对路径>\overrides\Proc_xxx.par
   - 其余 include 原样保留（相对路径由 simfile 的 DATADIR 解析）
   - 不改 CATEGORY；DATASET_TITLE 保持 base 名（CarSim 不校验唯一性），
     真实身份由 runId + provenance.json 承担
6) 写 artifacts\runs\<newRunId>\provenance.json：
   {baseRunId, edits:[{file,key,from,to}], createdAt, simfile, notes}
7) buildSimfile(newRunId) → artifacts\sim\<newRunId>\simfile.sim
8) runSolver → Results\<newRunId>\LastRun.*
```

为什么派生 par 放 `Runs\`：CarSim 的 `Runs\*.par` 是 Run Control 数据集的正规位置，`list_datasets` 也能看到；simfile 与输出都靠绝对路径，与位置无关。**绝不覆盖 base par**。

已被验证可用的示例键（来自 `Procedures\Proc_moose_fwd50_50.par`）：`SPEED_TARGET_CONSTANT`（50，km/h 常值目标车速）、`TSTOP`（10）、`TSTART`、`SSTART/SSTOP`、`OPT_SC`（3=闭环车速控制）、`OPT_STOP`。用 `get_params({source:"end", match:"glob", names:["SPEED*","TSTOP"]})` 可在任意 run 上先发现再改——这是最稳的用法。

---

## 9. 并发与隔离

### 9.1 槽位锁（`src/core/lock.mjs`）

- 粒度：**每个 `DATADIR` 一个信号量**，槽位数 `maxParallelRuns`（默认 1，上限 4）。槽文件：`%LOCALAPPDATA%\CarsimMCP\locks\<sha1(normalizeDatadir)>.slot<k>.lock`，内容 `{pid, runId, startedAt, host}`。
- 获取：`fs.open(path,'wx')` 原子创建；失败则试下一槽；全满 → `CARSIM_BUSY`（附占用者）。
- 释放：`withRunSlot()` 的 `finally` 删除槽文件；进程被杀留下的槽由 `acquireSlot` 清理：`process.kill(pid,0)` 失败（ESRCH）或 `startedAt` 超过 `staleMs`（默认 6h）即视为残留并回收。
- **只有 solver 运行占槽**：`carsim_open_gui`、`carsim_animate`、`read_par`、`get_params`、`list_datasets`、`read_results`、`gui_status` 都不占槽（与 t3 一致）。`writeRootSimfile:true` 例外：占槽，因为会写 `DATADIR\simfile.sim`。

### 9.2 目录隔离

| 资源 | 每 run 独占 | 备注 |
|---|---|---|
| run par | `Runs\<runId>.par` | 新 runId |
| 输出 | `Results\<runId>\` | 由 `OUTPUT_FILE_PREFIX` 决定 |
| simfile | `artifacts\sim\<runId>\simfile.sim` | 不写 DATADIR 根 |
| animator par | `artifacts\anim\<runId>\animator.par` | 不改 `Runs\animator.par` |
| overrides | `<workDir>\runs\<runId>\overrides\` | 原文件只读；ASCII（§9.5） |
| 沙箱根 | `<workDir>\runs\<runId>\root\` | solver 的 cwd，见 §9.6 |

### 9.3 根 simfile 冲突（必须写进文档）

`DATADIR\simfile.sim` 是**共享单例**：VS Browser 每次点 Run 都会重写它。因此：

- 默认路径永不写根 simfile；
- `writeRootSimfile:true` 时：占独占槽 + 原子写（`simfile.tmp` → `rename`）+ 返回 `warnings:["root simfile 已被覆盖，GUI 运行可能覆盖本文件"]`；
- 联合仿真**不需要**根 simfile：`CarSim S-Function` 的 `SIMFILE` 参数设绝对路径即可。

### 9.4 超时与中止

`solver` 用 `child_process.spawn(exe, args, {windowsHide:true})`；`timeoutMs`（默认 `carsim_run` 600000，`sweep` 每点同值）到点 → `taskkill /pid <pid> /T /F` → 返回 `CARSIM_TIMEOUT` 并带上已产出的部分产物路径。`AbortSignal` 触发 → 同上，错误码 `CARSIM_CANCELLED`。stdout/stderr 全量落 `artifacts\runs\<runId>\solver.{out,err}.log`，只回 tail（各 4 KB）。

### 9.5 路径编码：Node 侧 UTF-8，交给 CarSim/Simulink 的路径必须纯 ASCII

- Node 侧全链路 UTF-8：禁 `shell:true`（避免 cmd 的 GBK 转义），一律 `spawn(exe, [args...])`；写文件 UTF-8；PowerShell 查询统一 `-NoProfile -NonInteractive`，脚本内先 `[Console]::OutputEncoding=[Text.UTF8Encoding]::new()` 再输出 JSON。
- **CarSim 自己的文件层按 ANSI(GBK) 打开路径**（实测）：par 内 `PARSFILE` 指向中文目录 → `problem opening PARSFILE`；S-Function 的 `SIMFILE` 掩码含中文 → `Simulink:Parameters:InvParamSetting`。因此凡「会交给 CarSim/Simulink 打开」的路径一律落纯 ASCII 根：
  1. **solver 运行**：`cwd = <workDir>\runs\<runId>\root`（§9.6）。`workDir` 默认 `%LOCALAPPDATA%\carsim-mcp`（纯 ASCII，可用 `CARSIM_MCP_WORK_DIR` 覆盖），`simfile.sim` 写在该 root 内。
  2. **参数 override 副本**：`src/core/derive.mjs:251` 把 overrides 副本落到 `cfg.workDir\runs\<newRunId>\overrides`（ASCII），再改 `DATADIR\Runs\<runId>.par` 里的 `PARSFILE` 指向它。
  3. **联合仿真**：`src/cosim/stage.mjs` + `src/cosim/paths.mjs` 选 ASCII 暂存根（顺序：显式 artifactsRoot → `CARSIM_COSIM_ARTIFACTS` → `C:\carsim-mcp-artifacts` → `cfg.artifactsDir` → 项目 artifacts），把 par 闭包与 simfile 整体 stage 过去跑，跑完把产物复制回项目 `artifacts\cosim\`；`assertAsciiSimfile` 不满足**直接失败**，不静默降级。
- 用户 `DATADIR`/`parPath` 含中文（本项目就在 `01-车辆仿真与工程` 下）可以照常用：Node 侧读写无碍，只是进入 CarSim 的那一层要走上面的 ASCII 根/暂存。
- 旧说法「中文路径已实测可用」作废：**中文只在 Node 侧可用，进 CarSim 前必须转 ASCII**。

### 9.6 求解器沙箱根（`src/core/sandbox.mjs`）

`solverRootPath(cfg, runId) = <cfg.workDir || cfg.artifactsDir>\runs\<runId>\root`，`prepareSolverRoot()` 做三件事：

1. 建**真目录** `Runs\ Results\ Log\ Preferences\`（求解器会写回工作文件的四个名字，必须本地）；
2. 其余 `DATADIR` 顶层子目录（`Vehicles/Procedures/Roads/Animator/...`）建 **junction** 挂入（`fs.symlink(target, link, 'junction')`，失败退化 `'dir'`；同名真目录存在则保留本地版），CarSim 仍按相对路径找到数据集；
3. 把本次 `simfile.sim` 写进 root（wrapper 只认 `<cwd>\simfile.sim`）。

- **清理**：`cleanupSolverRoot()` 先逐条 `unlink` 链接，再 `rm -rf` 四个本地目录，最后删 root；**绝不递归跟进链接目标**（否则会删用户 DATADIR）。
- **结果落点**：simfile 里 `OUTPUT_FILE_PREFIX` 是绝对路径 `$(WORK_DIR)$Results\<runId>\LastRun`，`WORK_DIR` 就是真实 DATADIR，所以产物仍写回 `DATADIR\Results\<runId>\`；沙箱只管 `cwd` 与相对 `PARSFILE` 的解析基准。
- **只有一种 cwd 模式**：**求解器一律在 ASCII 沙箱根里跑**，`cwd` 由 `prepareSolverRoot()` 给出
  （`src/core/solver.mjs` 的 `runSolver` 直接 `cwd = prepared.root`），**任何路径都不写用户的
  `<DATADIR>\simfile.sim`**。历史上曾有过一种「`cwd` 直接指向 `DATADIR`、运行期备份并顶替
  `<DATADIR>\simfile.sim`、`finally` 还原」的共享根模式，2026-12-14 已整体删除（函数与 `runSolver`
  的对应选项一并移除，`src/core/solver.mjs:177` 留了一行说明注释）：它唯一的效果是改用户的共享配置，
  2026-12-14 20:17 曾因并发还原失败把真实 22 行 simfile 覆盖成 4 行残文件。
  锁不再为它服务——**槽位锁仍管并发上限、`src/mcp/locks.mjs` 仍管同一 DATADIR 的写互斥**。


---

## 10. GUI 工具族设计（5 个）

定位：**进程级** GUI 编排，不做控件点按。

### 10.1 `carsim_open_gui`

```
CarSim_64.exe -p <DATADIR> [-min] [-nolicensepopup]
```

- 幂等：先 `procs.listProcesses({name:'CarSim_64.exe'})`，若存在 `CommandLine` 含 `-p <normalizeDatadir>` → `{reused:true, pid}`；否则 `spawn(..., {detached:true, stdio:'ignore'}).unref()`。
- `minimized` 默认 false（用户明确要"看得见"）；`noLicensePopup` 默认 true（许可已可用，避免弹窗打断）。
- 默认**立即返回** `{pid, reused, args, datadir, startedAt}`；可选 `waitForWindowMs`（默认 0，qa 用 15000）等到窗口标题出现再返回，超时不报错，只置 `windowSeen:false`。**取值 0..60000**：超出上限由 zod 拒绝为 `CARSIM_ARG_INVALID`，不静默截断、也不夹紧。
- 不占 DATADIR 槽；不等待初始化完成。

### 10.2 `carsim_animate`

```text
1) 读仓库内置模板 assets\animator.template.par（33 行；仅 vendored 缺失才回落 <DATADIR>\Runs\animator.par）
2) 定位/生成 run 专属 par → artifacts\anim\<runId>\animator.par
   - DATASET <DATADIR>\Results\<runId>\LastRun.vs        （绝对路径）
   - PARSFILE <DATADIR>\Results\<runId>\LastRun_all.par  （绝对路径，展开版；车轮参考帧定义必需）
   - set_run_slot <n>（默认 0，多实例用 1..3）
   - DISPLAY ON（display:"on" 时；批处理导出用 display:"off" → 写 DISPLAY OFF）
   - search_path_append / SEARCH_PATH_ALIAS_PREPEND：保留模板内容；若模板里的
     DATADIR/PROG 前缀与当前配置不同，逐条替换为新前缀
3) spawn VsVisualizer64.exe [-c 配置名] [-fs 1] [-i 实例名] [-res w h] "<par>"，
   detached + unref，立即返回 {pid, parPath, args}
```

- **`DISPLAY OFF` 不得照抄**：模板第 32 行就是 `DISPLAY OFF`（批处理用）。界面可见时必须改 `DISPLAY ON`（若实测不认该关键字，则删除该行），否则表现为「进程在但无窗口」。
- 去重：若已有 `VsVisualizer.exe` 的 `CommandLine` 含同一 par 路径 → `{reused:true}`。
- `display:"off"` 仅给 `carsim_export_animation` 内部使用。
- **前置数据检查**：起进程前查 `Results\<runId>\` 的 `LastRun.vs`（必需）、`LastRun.vsb`、`LastRun_all.par`（必需）与 roadAni 状态（`src/gui/animator.mjs` 的 `checkAnimationData`，checks 依次为 `vs`/`vsb`/`all-par`）。缺任一项 → `CARSIM_PRECONDITION`，`detail` 给出 `missing[]` 与逐项检查结果，hint 提示「到界面把该 run 跑一次以生成动画数据」。入参 `skipPreconditions:boolean`（默认 false）可显式绕过。

### 10.3 `carsim_watch_results`

目的：捡起「人在界面里点的 Run」。轮询 `Results\`：

```
完成判定（全部满足）：
  A. LastRun_log.txt 存在且命中 /Run stopped at t =|Stop time reached|Computational time ratio/
  B. LastRun.csv（requireCsv=true，默认 true）存在且 size > 0
  C. LastRun.csv size 在 stableMs（默认 1500）内不再变化
  D. 目录创建时间 >= now - sinceMs（默认 0；看历史给 600000）
返回：按目录创建时间升序的最多 maxRuns（默认 3）条 {runId, createdAt, status, artifacts}
```

- 基线：调用开始时快照已有 `Run_*` 目录名，只认**新出现**的（除非 `includeExisting:true`）。
- 轮询 500 ms；`timeoutMs` 默认 300000；到点无新完整 run → `CARSIM_TIMEOUT`，`detail.candidates` 列出「已出现但未完成」的目录与其缺失条件（诊断价值最高）。
- 不占槽、不写任何文件。

### 10.4 `carsim_export_animation`

```
VsVisualizer.exe -vsrap "<outFile>" [-vsrapoverwrite] "<par>"
```

- 用 `display:"off"` 生成的 par；`spawn` 非 detached，等退出（`timeoutMs` 默认 300000，到点杀进程树）。
- 与 `carsim_animate` 共用前置检查（缺 `.vsb`/roadAni → `CARSIM_PRECONDITION`），`skipPreconditions:true` 可绕过。
- 校验：`outFile` 存在且 `size>0`，否则 `CARSIM_GUI_FAILED`（附 stderr 与 `-h` 提示）。
- VSRAP 自包含，可离线分发（文档写明）。

### 10.5 `carsim_gui_status`

一次性 PowerShell（CIM，UTF-8 JSON）查询：

```text
CarSim_64.exe           → {pid, commandLine, datadir, startedAt, mainWindowTitle}
VsVisualizer.exe        → {pid, commandLine, par, mainWindowTitle}
VS_SolverWrapper_CLI_64.exe → {pid, commandLine}
cslm.exe                → 是否存在（许可管理器）
```

返回 `{ok, processes:[...], windows:[...], browser:{running, count, datadirs}, visualizer:{running, count}, licenseManager:{running}}`。查询失败（PowerShell 不可用）→ `CARSIM_GUI_FAILED` 但**不抛栈**，`detail` 带 stderr。

---

## 11. 联合仿真契约

### 11.1 模型结构（固定）

```text
[In1..In6] → Mux(6) → [CarSim S-Function] → Demux(28) → [Out1..Out28]
                 ↑ SIMFILE=<绝对 simfile>
                    Run_RTs=off, vs_state_ind=Run, StopMode_ind=Vehicle Model
```

- 为什么用 Mux/Demux：`add_block` 后 S-Function 显示 1 入 1 出（未编译），宽度由 simfile 的 `PORTS_IMP 1,6`/`PORTS_EXP 1,28` 在编译期决定。Mux/Demux 写法与宽度无关，避免「先猜 6/28 再改」。
- 模型配置：`SolverType=Fixed-step`、`Solver=FixedStepDiscrete`、`FixedStep=0.001`、`StartTime=0`、`StopTime=<stopTime>`、`SaveOutput=on`、`SaveFormat=Dataset`、`OutputSaveName=yout`、`SignalLogging=on`、`SignalLoggingName=logsout`、`StopTime` 与 `EXT_MODEL_STEP` 必须一致。
- 模型 `PreLoadFcn`：`addpath('<SFUN_DIR>')` + 校验 `vs_sf.mexw64`。否则 mex 解析失败（`Undefined function 'vs_sf'`）。
- Outport 命名 `y01..y28`，Inport 命名 `u01..u06`（可在 `inputNames`/`outputNames` 覆盖），CSV 表头即这些名字。
- 若 `models/carsim_cosim.slx` 已存在：`load_system` 后只 `set_param` 差异项，不重建（保留用户改动）；`rebuild:true` 才 `new_system` 覆盖。

### 11.2 MATLAB 调用

- 统一 `matlab -batch "<script>"`（R2023b 支持；无 `-nodisplay` 需求），`cwd = 项目根`，脚本路径用正斜杠或单引号包裹的 Windows 路径。
- 驱动脚本由 Node 生成到 `artifacts/{cosim|matlab}/<jobId>/`，内容 = `addpath('<项目根>/matlab')` + `opts = jsondecode('<JSON>')` + `carsim_path_setup` + `cosim_build(opts)` / `cosim_run(opts)`；**不把 JSON 写文件再读**（避免编码问题，中文路径走 `jsondecode` 会有转义风险 → JSON 里的路径统一用双反斜杠或正斜杠，MATLAB 侧 `strrep(p,'/','\')` 归一）。
- 结果回传：脚本 `fprintf` 一行 `CARSIM_JSON_BEGIN` / `CARSIM_JSON_END` 包住 `jsonencode(result)`；Node 只解析标记区间，其余 stdout 进 `matlab.log`。**这比读 result.json 更抗崩溃**（进程死了也能看到部分输出）。同时落 `result.json` 便于人工排查。
- 超时：默认 900000；到点 `taskkill /T /F`（MATLAB 会起子进程）→ `CARSIM_TIMEOUT`。

### 11.3 结果回收

- `matlab` 把 `out.logsout`/`out.yout`（Dataset）写成 CSV：首列 `Time`，其余 28 列按 Outport 名。
- `collect.mjs` 再校验：行数 > 1、列数 = 1+28、`Time` 单调递增、无全 NaN 列（有则 `warnings`）。
- 返回 `{ok, modelPath, jobId, csvPath, rows, channels, t0, t1, matlabExitCode, logPath, warnings}`。
- 若仿真跑完但 CSV 未生成 → `CARSIM_MATLAB_FAILED`，`detail.matlabLogTail`。

### 11.4 与 headless 的关系

联合仿真与 headless 互不占用同一条 pipeline：cosim 不写 `Results\<runId>`（除非用户显式要）。它消费的是「simfile + 模型」，产出是 `artifacts\cosim\<jobId>\cosim_*.csv`。二者共用 `generateSimfileForCosim` 与 `renderSimfile`（同一模板函数，`extModelStep` 参数化）。

---

## 12. 源码导出签名（照着写）

> 约定：所有 `async` 函数失败都 `throw new CarSimError(code, message, hint, detail)`；需要长任务时接受 `{signal}` 并支持中止。类型用 JSDoc，不引 TS 编译链（Node 24 直接跑 ESM）。

### 12.1 `src/config.mjs`

```js
/** @typedef {{progDir:string,dataDir:string,artifactsDir:string,solverExe:string,browserExe:string,
 *   visualizerExe:string,licenseMgrExe:string,sfuncDir:string,matlabExe:string,lockDir:string,
 *   maxParallelRuns:number,runTimeoutMs:number,watchStableMs:number,watchTimeoutMs:number,
 *   animatorTemplate:string,licenseWaitMs:number}} Config */
export function resolveConfig(overrides?: Partial<Config>): Config
export const DEFAULTS: Partial<Config>
```

环境变量优先级：`CARSIM_PROG_DIR` > `CARSIM_PROG`（旧）> 默认；`CARSIM_DATA_DIR` > `CARSIM_DATADIR` > 默认；`CARSIM_MCP_ARTIFACTS`；`CARSIM_MATLAB_EXE`；`CARSIM_MCP_MAX_PARALLEL`；`CARSIM_MCP_LOCK_DIR`；`CARSIM_MCP_DISABLE_GUI`（=1 时不加载 `src/gui`，GUI 工具统一返回 `CARSIM_NOT_READY`，便于纯 headless 环境跑测试）。

### 12.2 `src/core/errors.mjs`

```js
export class CarSimError extends Error {
  constructor(code, message, hint, detail) { ... }   // this.code/this.hint/this.detail
}
export const CODES = Object.freeze({ ARG_INVALID:'CARSIM_ARG_INVALID', /* ... §6.2 全量 */ });
export function toErrorPayload(err, {includeStack=false}): {ok:false,code,message,hint,detail?}
export function isCarSimError(e): boolean
```

### 12.3 `src/core/paths.mjs`

```js
export function normalizeDatadir(p: string): string          // 去尾斜杠、大小写归一、path.resolve
export function assertRunId(runId: string): string           // 校验 ^Run_[A-Za-z0-9_.-]{1,76}$，含 '..' 拒绝
export function makeRunId(base: string, n: number): string   // Run_<base>_mcp001
export function resultsDir(cfg, runId): string
export function runParPath(cfg, runId): string               // <DATADIR>\Runs\<runId>.par
export function artifactDir(cfg, kind, id): Promise<string>  // artifacts/<kind>/<id>，自动 mkdir
export function isSubPath(child, parent): boolean
export function assertInside(child, parent, what): string     // 防越界写
```

### 12.4 `src/core/par.mjs`

```js
/** @typedef {{raw:string,keyword:string,value:string,suffix:string,lineNo:number,kind:'entry'|'include'|'macro'|'directive'|'comment'|'blank'}} ParLine */
/** @typedef {{format:'par'|'simfile',name:string,lines:ParLine[],eol:'\r\n'|'\n',hasBom:boolean}} ParDoc */
export function detectFormat(text: string): 'par'|'simfile'
export function parsePar(text: string, opts?: {name?: string}): ParDoc
export async function readParFile(filePath: string): Promise<ParDoc>
export function getEntries(doc: ParDoc, name?: string, opts?: {ci?: boolean, all?: boolean, limit?: number}):
  {entries: ParLine[], total: number, truncated: boolean}
export function getParam(doc: ParDoc, name: string, opts?: {ci?: boolean}): ParLine | undefined
export function setParam(doc: ParDoc, name: string, value: string|number, opts?: {createIfMissing?: boolean, allowStructural?: boolean}): {doc: ParDoc, change: {name,from,to,lineNo}}
export function replaceInclude(doc: ParDoc, matcher: (raw:string)=>boolean, newPath: string): {doc, change}
export function serializePar(doc: ParDoc): string              // 保序、保注释、保 EOL
export async function writeParFile(filePath: string, doc: ParDoc): Promise<void>
export function getDatasetIdentity(doc: ParDoc): {category?: string, title?: string, fullName?: string}
```

**导出组合关系**：`carsim_read_par` = `parseParFile` + `getDatasetIdentity` + `includes` 存在性 `stat`（identity/includes 不新增 core 导出，MCP 层组装）。`getEntries` 的 `limit` 在 core 侧裁剪并给出 `total/truncated`。

**不变式**（golden test）：`serializePar(parsePar(x)) === x`，对 `Runs\animator.par`、`Runs\Run_moose_fwd50_50.par`、`simfile.sim` 三个真实文件逐字节成立。

### 12.5 `src/core/datasets.mjs`

```js
/** @typedef {{name:string,path:string,kind:'Run'|'Vehicle'|'Procedure'|'Road'|'Other',dir:string,size:number,mtimeMs:number}} DatasetRow */
export async function listDatasets(cfg, opts?: {root?: string, ext?: string[], recursive?: boolean,
  filter?: string, limit?: number}): Promise<{rows: DatasetRow[], total: number, truncated: boolean, root: string}>
// 注：kind('Run'|'Vehicle'|...) 由 MCP 层映射为 root/ext，core 不感知 kind；
//     MCP 把 rows 改名为 datasets 并补 count，故工具层返回 {count,total,truncated,datasets}
```

只扫白名单子目录（`Runs Vehicles Procedures Roads Suspensions Tires Powertrain Brakes Steering Control Engine_Mounts Aerodynamics Sensors_Traffic Payloads Hitches`），不整树遍历（`Results/` 有数百目录，跳过）。

### 12.6 `src/core/simfile.mjs`

```js
/** @typedef {{runId:string,parPath:string,datadir:string,progDir:string,outDir?:string,
 *   extModelStep?:number,portsIn?:[number,number],portsOut?:[number,number],
 *   productId?:string,productVer?:string,vehicleCode?:string}} SimfileSpec */
export function renderSimfile(spec: SimfileSpec): string
export async function buildSimfile(cfg, spec: SimfileSpec & {
  outputPath?: string, writeRootSimfile?: boolean, signal?: AbortSignal
}): Promise<{simfilePath: string, text: string, wroteRoot: boolean}>
```

`renderSimfile` 生成 §2.3 的 22 行；`OUTPUT_PATH`/`WORK_DIR` 默认 `<DATADIR>\`；`OUTPUT_FILE_PREFIX` 固定 `$(WORK_DIR)$Results\<runId>\LastRun`。

### 12.7 `src/core/derive.mjs`

```js
/** @typedef {{file:string,key:string,from:string|null,to:string}} Edit */
export async function deriveRun(cfg, opts: {
  baseRunId?: string, baseParPath?: string,      // 二选一
  newRunId?: string, suffix?: string,
  target?: 'run'|'procedure'|'vehicle'|'file', parPath?: string,
  edits: Record<string, string|number>,
  allowStructural?: boolean, dryRun?: boolean, createMissing?: boolean,
  signal?: AbortSignal
}): Promise<{
  runId: string, parPath: string, dryRun: boolean, written: boolean,
  overrides: string[], provenancePath: string | null,
  edits: Array<{file:string,key:string,from:string|null,to:string}>,
  changes: number, diff: string
}>
```

- `dryRun:true` 只算 `edits` 与目标路径、**不写任何文件**：返回 `{dryRun:true, written:false, overrides:[], provenancePath:null}`，`carsim_set_params` 直接回 diff。
- `overrides` 是落到 `<workDir>\runs\<newRunId>\overrides\` 的副本列表（`derive.mjs:178-182`）；`provenancePath` 记本次编辑来源。

### 12.8 `src/core/lock.mjs`

```js
export async function acquireSlot(cfg, {runId, staleMs?}: {runId: string, staleMs?: number}):
  Promise<{slot: number, release: () => Promise<void>}>
export async function withRunSlot<T>(cfg, opts, fn: (slot: number) => Promise<T>): Promise<T>
export async function listSlots(cfg): Promise<Array<{slot:number,pid:number,runId:string,startedAt:number,stale:boolean}>>
```

### 12.9 `src/core/solver.mjs`

```js
export function parseSolverLog(text: string): {
  stopTime: number|null, stopReason: string|null, rtime: number|null, readTime: number|null,
  errors: string[], licenseSuspected: boolean, raw: string[]
}
export async function runSolver(cfg, opts: {
  simfilePath: string, runId: string, timeoutMs?: number, signal?: AbortSignal,
  extraArgs?: string[], captureTailBytes?: number
}): Promise<{
  exitCode: number|null, timedOut: boolean, durationMs: number,
  stdoutTail: string, stderrTail: string, outLog: string, errLog: string,
  parsed: { stopTime: number|null, stopReason: string|null, rtime: number|null,
            readTime: number|null, errors: string[], licenseSuspected: boolean, raw: string[] }
}>
export async function waitForResults(cfg, opts: {
  runId: string, since?: number, timeoutMs?: number, pollMs?: number,
  stableMs?: number, requireCsv?: boolean, signal?: AbortSignal
}): Promise<{runId: string, createdAt: number, artifacts: {csv,vs,log,endPar}, status: any}>
```

### 12.10 `src/core/results.mjs`

```js
export async function listChannels(cfg, {runId, limit?: number}):
  Promise<{channels: string[], count: number, csvPath: string}>
export async function readResults(cfg, opts: {
  runId: string, channels?: string[], match?: 'exact'|'contains'|'glob',
  maxRows?: number, stride?: number, stats?: boolean, timeRange?: [number, number],
  includeColumns?: boolean
}): Promise<{
  runId: string, csvPath: string, rows: number, totalRows: number, fileRows: number,
  stride: number, channels: string[], time: number[], data: Record<string, number[]>,
  stats?: Record<string, {min,max,mean,last,rms}>, warnings: string[],
  truncated: boolean, channelsTruncated: boolean,
  columns?: string[], columnCount?: number
}>
```

**列选择语义（`results.mjs:186-203,312-326`）**：`channels` 省略时只回 `Time` + 前 32 个数值列（`maxChannels=32`，共 33 个名字），并置 `channelsTruncated:true` + `warnings` 一条 `channels omitted: returned first N of M numeric columns`；`includeColumns:true` 才追加 `columns/columnCount`（来自 `listChannels`）。这是防 674 列淹没上下文的**有意设计**。

### 12.11 `src/core/sweep.mjs`

```js
export async function runSweep(cfg, opts: {
  baseRunId?: string, baseParPath?: string, target?: 'run'|'procedure'|'vehicle',
  points: Array<Record<string, string|number>>,        // 每点一组 edits
  concurrency?: number, timeoutMs?: number, mode?: 'headless'|'browser-license',
  prefix?: string, signal?: AbortSignal
}): Promise<{total:number, succeeded:number, failed:number, durationMs:number,
  points: Array<{index:number, runId:string, params:Record<string,any>, ok:boolean,
    result?: any, error?: {code:string,message:string}}>}>
```

**注意**：`runSweep` 只做执行与汇总；逐点采样由 MCP 层对每个成功点调 `readResults`（core 不加 `readResults` 入参，避免跨层依赖）。

### 12.12 `src/gui/*`

```js
// procs.mjs
/** @typedef {{pid:number,name:string,commandLine:string,executablePath:string,windowTitle:string,startedAt:number|null}} ProcInfo */
export async function listProcesses(opts?: {names?: string[]}): Promise<ProcInfo[]>
export async function findWindows(opts?: {titles?: string[]}): Promise<Array<{pid:number,title:string,hwnd:number}>>
export async function killTree(pid: number): Promise<void>
export async function psAvailable(): Promise<boolean>       // pwsh > powershell

// browser.mjs
export async function isBrowserRunning(cfg): Promise<ProcInfo | null>
export async function launchBrowser(cfg, opts: {minimized?: boolean, noLicensePopup?: boolean,
  waitForWindowMs?: number, focus?: boolean, signal?: AbortSignal}):
  Promise<{pid:number|null, reused:boolean, args:string[], windowSeen:boolean, startedAt:number}>
export async function ensureBrowserForLicense(cfg, opts?: {waitMs?: number}):
  Promise<{pid:number|null, reused:boolean, waitedMs:number}>

// animator.mjs
export async function buildAnimatorPar(cfgOrOpts?, maybeOpts?, opts?: {runId?: string, vsFile?: string,
  display?: 'on'|'off', runSlot?: number, templatePath?: string, outPar?: string, configName?: string}):
  Promise<{parPath:string, text:string, edits:Array<{line:number,from:string,to:string}>}>
export async function playAnimation(cfgOrOpts?, maybeOpts?, opts?: {parPath: string, configName?: string,
  fullscreen?: boolean, windowSize?: [number, number], instanceName?: string,
  skipPreconditions?: boolean, signal?: AbortSignal}):
  Promise<{pid:number|null, reused:boolean, args:string[]}>
export async function exportVsrap(cfgOrOpts?, maybeOpts?, opts?: {parPath: string, outFile: string,
  overwrite?: boolean, timeoutMs?: number, skipPreconditions?: boolean, signal?: AbortSignal}):
  Promise<{outFile:string, bytes:number, exitCode:number|null}>

// watch.mjs —— 支持 (cfg, opts) 与 (opts) 两种调用（watch.mjs:192）
export async function watchResults(cfgOrOpts?, maybeOpts?, opts?: {datadir?: string, sinceMs?: number,
  timeoutMs?: number, stableMs?: number, pollMs?: number, requireCsv?: boolean,
  includeExisting?: boolean, maxRuns?: number, signal?: AbortSignal}):
  Promise<{runs: Array<{runId:string, createdAt:number, status:any,
    artifacts:{csv:string|null,vs:string|null,log:string|null,endPar:string|null}}>,
    scanned:number, waitedMs:number}>
```

`skipPreconditions` 的语义见 `animator.mjs` 的 `checkAnimationData`：缺 `LastRun.vsb`/roadAni 时默认抛 `CARSIM_PRECONDITION`（`detail.missing` 列出缺项），显式 `true` 则跳过检查继续、把缺失项降级为 `warnings`。

### 12.13 `src/cosim/*`

```js
// matlab.mjs
export async function matlabAvailable(cfg): Promise<{available:boolean, exe:string, version?:string}>
export async function runMatlabBatch(cfg, opts: {scriptPath: string, args?: string[], cwd?: string,
  timeoutMs?: number, signal?: AbortSignal, jobId?: string}):
  Promise<{exitCode:number|null, timedOut:boolean, stdout:string, stderr:string, logPath:string, json?:any}>

// simfile.mjs
export function generateSimfileForCosim(cfg, opts: {runId?: string, parPath: string,
  extModelStep?: number, outPath?: string}): {simfilePath:string, text:string}

// build.mjs
export async function buildModel(cfg, opts: {modelName?: string, modelPath?: string,
  simfilePath?: string, runId?: string, stopTime?: number, fixedStep?: number,
  inputNames?: string[], outputNames?: string[], rebuild?: boolean, openModel?: boolean,
  matlabExe?: string, timeoutMs?: number, signal?: AbortSignal}):
  Promise<{modelPath:string, simfilePath:string, blockPath:string, ports:{in:number, out:number},
    solver:{type:string, fixedStep:number, stopTime:number}, warnings:string[], matlabLog:string}>
// blockPath：实际返回 "<modelName>/Mux6"（SIMFILE 参数写在这只 Mux 上，build.mjs:56,107），
// 模型链路 In1..In6 → Mux6 → CarSim S-Function → Demux28；供 run_cosim/回执定位

// run.mjs
export async function runCosim(cfg, opts: {modelPath?: string, modelName?: string, stopTime?: number,
  fixedStep?: number, simfilePath?: string, runId?: string, timeoutMs?: number, signal?: AbortSignal}):
  Promise<{csvPath:string, jobId:string, rows:number, channels:string[], t0:number, t1:number,
    matlabExitCode:number|null, logPath:string, warnings:string[]}>

// collect.mjs
export async function collectCosimResults(cfg, opts: {jobDir: string, expectedChannels?: number}):
  Promise<{csvPath:string, rows:number, channels:string[], t0:number, t1:number, warnings:string[]}>
```

### 12.14 `src/mcp/*`

```js
// result.mjs
export function toToolResult(payload: any, opts?: {maxBytes?: number}): {content: any[], isError: boolean}
export function toToolError(err: unknown): {content: any[], isError: boolean}

// tools/index.mjs
/** @typedef {{name:string,title:string,description:string,inputSchema:import('zod').ZodRawShape,
 *   gui?:boolean,writes?:boolean,handler:(args:any, ctx:any)=>Promise<any>}} ToolDef */
export const TOOLS: ToolDef[]
export const TOOL_COUNT: number            // 必须 === 16

// server.mjs
export async function createServer(cfg): Promise<import('@modelcontextprotocol/sdk/server/mcp.js').McpServer>
export async function startStdio(cfg?): Promise<void>
```

---

## 13. 边界与不做的事

- 不写 `PROG` 下任何文件；不复制 mex/dll 到项目里（用 `addpath` 引用）。
- 不删除 `Results\` 下任何 `Run_*`（清理是用户/qa 的事；`carsim_run` 只 `purgeOnSuccess` 自己刚建的目录，且默认 false）。
- 不解析/改写 `.vs`；不改许可配置；不启停 FlexLM 服务。
- 不改 `Runs\animator.par` 模板；不改任何 base 数据集，一切修改走 `artifacts\runs\<runId>\overrides\`。
- 不做 GUI 控件自动化（见 §1.2）。

---

## 14. 验收与测试映射

| 层 | 测试文件 | 关键断言 | 负责人 |
|---|---|---|---|
| core | `test/core/par.test.mjs` | 三个真实文件 parse→serialize 逐字节相等；upsert 保留注释/单位；结构键拒绝 | core-dev |
| core | `test/core/simfile.test.mjs` | `renderSimfile` 产出 22 行、含 `PORTS_IMP 1,6`、`OUTPUT_FILE_PREFIX` 指向 runId 目录 | core-dev |
| core | `test/core/results.test.mjs` | 用真实 `LastRun.csv` 读 `Time,AAx`，行数>0、`Time` 单调、stats 字段齐全 | core-dev |
| core | `test/core/lock.test.mjs` | 同 DATADIR 第 2 个槽位在 `maxParallelRuns=1` 时 `CARSIM_BUSY`；残留槽可回收 | core-dev |
| core | `test/core/derive.test.mjs` | 派生 par 的 include 变绝对路径、base 未被改、provenance 齐全 | core-dev |
| gui | `test/gui/animator.test.mjs` | 生成 par 的 `DATASET` 指向目标 `.vs`；`display:"on"` 时**不含** `DISPLAY OFF` 或含 `DISPLAY ON` | gui-dev |
| cosim | `test/cosim/simfile.test.mjs` | `EXT_MODEL_STEP 0.001`、`PORTS_EXP 1,28` 保留 | cosim-dev |
| mcp | `test/mcp/tools.test.mjs` | `tools/list` 长度 16 且名字与 TOOL_SPEC 完全一致；错误码映射 | mcp-dev |
| e2e | `test/e2e/*.test.mjs` | `CARSIM_E2E=1` 才跑：真实 run、watch、cosim；证据落 `artifacts/` | qa-verify |

**每工具至少一条可验证断言**写在 `docs/TOOL_SPEC.md` 各工具小节（`断言` 行），实现时直接照抄成测试。

---

## 15. 风险与待验证项

| # | 风险 | 影响 | 处理 |
|---|---|---|---|
| R1 | `CarSim S-Function` 端口宽度 6/28 需编译期确认 | 接线错 → 建模型失败 | 用 Mux/Demux；构建脚本运行期 `get_param(block,'CompiledPortWidths')` 校验，不符则 `warnings` + 自动 `set_param` |
| R2 | COM 未注册 / cscript 不可用 / 被模态弹窗挡住 | COM 自动化跑不起来 | `carsim_status.com.registered` 可查；`CarSim.exe /RegServer` 已实测（2026-12-16）；失败时回退 `interactiveDriver:"watch"` 人工点 Run |
| R3 | 许可偶发不可用 | run 失败 | `mode:"browser-license"` 自愈；错误码 `CARSIM_LICENSE` + hint |
| R4 | `DISPLAY OFF` 误抄 | 动画无窗口 | §10.2 强制改写 + gui 测试断言 |
| R5 | 根 `simfile.sim` 单例冲突 | GUI/CLI 互相覆盖 | 默认不写；显式写入时占独占槽 + 警告 |
| R6 | 大批量 CSV 撑爆 MCP 返回 | 客户端 OOM | §6.1 48 KB 落盘策略 + `stride` 降采样 |
| R7 | 中文路径 + PowerShell 编码 | 进程查询乱码 | 全链路无 shell；PS 强制 UTF-8；已有 `diagnose-windows-sandbox-acl` 可排障 |
| R8 | `LastRun.csv` 在写完前被读到 | 半截数据 | `stableMs` + 日志完成判据 + 末行校验 |
