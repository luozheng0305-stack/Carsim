# CarSim MCP 端到端验收报告（T5）

- 验收人：reviewer（t5，attempt `55ccf356-168f-456d-86fa-68bdc3a76d80`）
- 时间：2026-12-13 23:34 — 2026-12-14 01:53（北京时间）
- 机器：Windows，CarSim 2022.1（`C:\Program Files (x86)\CarSim2022.1_Prog`），数据目录 `C:\Users\luozh\Desktop\carsim_data`，MATLAB R2023b，Node v24.17.0
- 方法：全部用真实 MCP 客户端（`test/mcp/_stdio.mjs` 的 `startServer` / `parseToolResult`）驱动真实进程与真实 CarSim/MATLAB；每个场景脚本落在 `artifacts/verify-t5/`，原始输出同名 `.out.json` / `.out.txt`，日志写独立的 `artifacts/verify-t5/logs/`（避免读到队友的共享日志）。除特别注明「引自 xxx」外，本文所有数字均为本次实测。

> **状态注（2026-12-15，t23 后追加）**：本文件是 2026-12-13/14 的验收快照，文中「16 工具」
> 「`tools===16`」等数字是**当时的实测记录，保留不改**。2026-12-15 t23 新增 `carsim_publish_run`
> （`docs/TOOL_SPEC.md` §19），工具总数为 **17**；同日重跑 `node test/mcp/handshake.mjs` 输出
> `✓ tools/list 返回 17 个工具`、`✓ status.ok=true 且 tools===17`（11 项断言，3283 ms）。
> 其余场景（S2–S6）涉及的 16 个工具行为未变。
## 一、结论表

| 场景 | 命令 | 结果 | 关键数值 | 耗时 |
|---|---|---|---|---|
| S1 握手与工具面 | `node test/mcp/handshake.mjs` | 通过 | 11 项断言全过；16 工具；protocolVersion 2024-11-05；server carsim-mcp@0.1.0 | 3623 ms（脚本自报）/ 3708 ms（墙钟），另一次 4734 ms |
| S2 无界面改参→跑→读 | `node artifacts/verify-t5/s2-headless.mjs` | 通过 | Vx[0]=**45**（基准 50）；exitCode 0；CSV 122 行/121 数据行/674 列/925,401 B；rtime 0.0393721 | 2266 ms（run 1517 ms） |
| S3 联合仿真（真 MATLAB） | `$env:CARSIM_E2E='1'; node --test test/mcp/cosim-e2e.mjs` | 通过 | build blockPath=`carsim_cosim_e2e/Mux6`；rows=80；t=0→1.975；CSV 81 行/674 列 | **115,137 ms** |
| S4 界面 + 动画回放 | `node artifacts/verify-t5/s4-gui.mjs` / `s4b-open.mjs` / `s4d-animate.mjs` | 通过（含 1 项未验证子项） | open_gui pid=18828 windowSeen=true；animate pid=19184；状态栏 0.00000→6.65519；负例 10 ms `CARSIM_PRECONDITION` | 开窗 2367 ms、动画 934 ms、gui_status 1624 ms |
| S5 负例/并发/协议韧性 | `node artifacts/verify-t5/s5-negative.mjs`、`s5b-concurrency.mjs` | 通过 | 并发 1 ok(741 ms)+1 `CARSIM_BUSY`(15 ms)；坏 JSON/未知方法后 pid 不变；`list_datasets` kind=Vehicle total=255 | 5841 ms / 2298 ms |
| S6 中文路径 | 见第五节 | 通过 | `CARSIM_MCP_WORK_DIR` 未设置；默认工作目录 `%LOCALAPPDATA%\carsim-mcp` 非 ASCII 名字数=**0** | 即时 |
| 门禁 | `node --test` | 通过 | tests 318 / pass 313 / fail 0 / skipped 5 | 22,329 ms，exit 0 |

## 二、S1 握手与工具面

```powershell
node test/mcp/handshake.mjs
```

```
carsim-mcp stdio 握手验收
  ✓ initialize 返回 serverInfo.carsim-mcp
  · protocolVersion=2024-11-05 server=carsim-mcp@0.1.0
  ✓ tools/list 返回 16 个工具
  ✓ 工具名集合与 docs/TOOL_SPEC.md 完全一致
  ✓ 每个工具都有 description 与 object 型 inputSchema
  · progDir=C:\Program Files (x86)\CarSim2022.1_Prog
  · dataDir=C:\Users\luozh\Desktop\carsim_data（存在=true）
  ✓ tools/call carsim_status 成功
  ✓ status.ok=true 且 tools===16 且 version=2022.1
  ✓ 未知工具返回 isError + CARSIM_ARG_INVALID
  ✓ 未知工具走结构化结果而非 JSON-RPC error / 空回复
  ✓ 未声明参数被拒绝（CARSIM_ARG_INVALID）
  ✓ carsim_run interactiveDriver:"com" → CARSIM_UNSUPPORTED
  ✓ 错误之后服务器仍然存活（status 可再调用）
握手验收通过：11 项断言，耗时 3623 ms
```

判读：`initialize` 的 capabilities/serverInfo 正常，`tools/list` 返回 16 个工具且**工具名集合与 `docs/TOOL_SPEC.md` 完全一致**（脚本逐名比对，不是只看数量）；业务错误一律走 `isError + CARSIM_*` 的结构化结果，不会退化成 JSON-RPC error 或空回复。耗时 3.6–4.7 s（两次实测 3623 ms / 4734 ms），其中含一次 `carsim_status` 安装目录探测（该调用在别处单独测得 1959 ms）。

## 三、S2 无界面：改参数 → 构建 simfile → 运行 → 读 CSV

```powershell
node artifacts/verify-t5/s2-headless.mjs     # 原始输出：artifacts/verify-t5/s2-headless.out.json
```

```jsonc
// 1) carsim_set_params 25 ms：基准 Run_moose_fwd50_50（Vx=50）派生 Run_qa_t5，改 SPEED_TARGET_CONSTANT=45、TSTOP=3
{ "ok": true, "runId": "Run_qa_t5", "target": "procedure",
  "changes": [ { "target": "procedure", "name": "SPEED_TARGET_CONSTANT", "from": "50", "to": "45" },
               { "target": "procedure", "name": "TSTOP", "from": "10", "to": "3" } ],
  "diff": "-SPEED_TARGET_CONSTANT 50\n+SPEED_TARGET_CONSTANT 45\n-TSTOP 10\n+TSTOP 3\n",
  "overrides": ["C:\\Users\\luozh\\AppData\\Local\\carsim-mcp\\runs\\Run_qa_t5\\overrides\\Proc_moose_fwd50_50.par"],
  "provenancePath": "artifacts\\runs\\Run_qa_t5\\provenance.json" }

// 2) carsim_build_simfile 6 ms
{ "ok": true, "simfilePath": "artifacts\\sim\\Run_qa_t5\\simfile.sim", "lineCount": 22,
  "wroteRoot": false, "ports": { "in": [1, 6], "out": [1, 28] }, "extModelStep": 0.001 }

// 3) carsim_run 1517 ms（内部 durationMs=1237）
{ "ok": true, "runId": "Run_qa_t5", "exitCode": 0, "timedOut": false,
  "status": { "stopTime": 3, "stopReason": "Stop time reached", "rtime": 0.0393721, "readTime": 0.113051, "errors": [] } }

// 4) carsim_read_results 20 ms
{ "ok": true, "totalRows": 121, "time": [0, 0.75, 1.5, 2.25, 3],
  "stats": { "Vx": { "max": 45, "rms": 44.51637629932799 },
             "AAx": { "rms": 0.9198768346617477 }, "Ay": { "rms": 0.3058152233173793 } } }
```

独立核对（不经过 MCP 工具，直接读文件）：

```
DATADIR\Results\Run_qa_t5\LastRun.csv   925,401 B / 122 行 / 674 列
列索引：Time=0  Vx=562  AAx=1  Ay=62
首行：t=0  Vx=" 45"  AAx=-1.68573237323e-17  Ay=2.11393493963e-24
末行：t=3
```

判读：**参数改动确实作用到了求解结果**——基准 run 的 `Vx` 首值 50，派生后首值 45，末行 t=3 与 `TSTOP=3` 一致，121 个数据行 = `3/0.0005/50 + 1`。`wroteRoot=false` 说明没有污染 `<DATADIR>\simfile.sim`（T6 报告里的 R1 已修复）。产物为 `LastRun.csv/.vs/_all.par/_echo.par/_end.par/_log.txt`，**没有 `.vsb`**——这点决定了 S4 的动画样本选择。

## 四、S3 联合仿真（CarSim S-Function ↔ Simulink，真实 MATLAB）

```powershell
$env:CARSIM_E2E='1'; node --test test/mcp/cosim-e2e.mjs
```

```
✔ 联合仿真端到端：build_cosim_model → run_cosim → CSV 回收（真实 MATLAB） (114967ms)
ℹ build blockPath=carsim_cosim_e2e/Mux6  model=...\models\carsim_cosim_e2e.slx
ℹ run   rows=80  t=0→1.975  csv=...\artifacts\cosim\Run_moose_fwd50_50\Results\LastRun.csv（81 行）
ℹ tests 1 / pass 1 / fail 0 / skipped 0 / duration_ms 115069.7
```

CSV 独立核对：81 行（80 数据行）、611,559 B、674 列；`Vx` 列索引 562，首行 t=0 时 `Vx=50`，末行 t=2 时 `Vx=48.9473548264`。

判读：一条命令完成「生成 CarSim S-Function 模型 → 跑 Simulink → 回收 CarSim 侧 CSV」，**判据按 T4 约定**：MATLAB 子进程 teardown 可能返回 `-1073740940`（`0xC0000374` 堆损坏，MathWorks 侧已知问题），因此以 `CSV 行数>0 且通道数>0` 为成功判据；本次 `fail 0`，未出现崩溃码。耗时 115 s，主要是 MATLAB 编译；建议文档里标明「首次 ~2 分钟，后续模型复用会更快」。观察项：测试日志里 `channels=undefined`（e2e 脚本取值路径与 payload 字段不一致），CSV 实际 674 列，不影响结论。

## 五、S4 界面与动画

### 5.1 启 GUI（真实桌面，从零状态）

```powershell
Get-Process CarSim_64,VsVisualizer | Stop-Process -Force   # 先清干净，验证「从零启动」
node artifacts/verify-t5/s4b-open.mjs
```

```jsonc
// carsim_gui_status（before）1959 ms：browser.running=false count=0
// carsim_open_gui（waitForWindowMs=60000）2367 ms
{ "ok": true, "pid": 18828, "reused": false, "windowSeen": true,
  "datadir": "C:\\Users\\luozh\\Desktop\\carsim_data",
  "args": ["-nolicensepopup", "-p", "C:\\Users\\luozh\\Desktop\\carsim_data"] }
// carsim_gui_status 1624 ms
{ "processes": [ { "name": "cslm" }, { "name": "VsVisualizer", "pid": 24900 },
                 { "name": "CarSim_64", "pid": 18828, "datadir": "C:\\Users\\luozh\\Desktop\\carsim_data" } ] }
```

截图：`artifacts/verify-t5/s4-01-carsim-gui.png`（2892×1556）。标题栏 `[carsim_data] CarSim Run Control: { ** Quick Start Guide Example } TankTurnSGMW`，左侧 Run Control 树、右侧 Shown/Simulation 预览，**数据库确实是 carsim_data**（标题前缀与 `datadir` 字段互相印证）。

判读：`-p` 指定的数据目录生效，窗口在 2.4 s 内出现（`windowSeen=true`），`reused=false` 说明是全新进程而非复用队友遗留实例。窗口是 `CVIRTLVDChild` 自绘，accessibility 只暴露标题栏按钮，后续动作必须用坐标——这一点已写进 T8 报告的坑位清单。

### 5.2 动画回放（DISPLAY ON）

```powershell
node artifacts/verify-t5/s4d-animate.mjs --run Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9
```

```jsonc
{ "ok": true, "runId": "Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9", "pid": 19184, "reused": false,
  "parPath": "artifacts\\anim\\Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9\\animator.par",
  "edits": [ { "line": 28, "from": "DATASET ...\\Results\\Run_coretest_mxm4hffjbu08\\LastRun.vs",
               "to": "DATASET ...\\Results\\Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9\\LastRun.vs" },
             { "line": 29, "from": "PARSFILE ...\\Runs\\Run_coretest_mxm4hffjbu08.par",
               "to": "PARSFILE ...\\Runs\\Run_4c3cbae4-7fad-4943-a86d-cd2d786358b9.par" },
             { "line": 32, "from": "DISPLAY OFF", "to": "DISPLAY ON" } ] }
```

回放帧进度（同一窗口两次截图的状态栏）：

```
artifacts/verify-t5/s4-02a-vs-t0.png        → 0.00000/60.0
artifacts/verify-t5/s4-02b-vs-t6.65519.png  → 6.65519/60.0
```

判读：模板第 32 行的 `DISPLAY OFF` 被改成 `DISPLAY ON`（界面可见时必须是 ON，这是 T8 定下的规则），DATASET/PARSFILE 被重指到目标 run；按播放键后时间从 0.00000 前进到 6.65519，**动画确实在跑**。3D 视口本身是 DirectX 表面，截图 API 抓不到内容（白底），所以进度证据取状态栏文本；T8 报告用同样方法记录过 `3.76973/6.3 → 6.27322/6.3`。

负例（缺 `.vsb` 的 run）：

```
carsim_animate { runId: "Run_moose_fwd50_50", display: "on" }
→ 10 ms，isError=true，CARSIM_PRECONDITION，
  message 含「缺 LastRun.vsb（只有 .vs 时 CarSim 报 ".vsb file is empty or does not exist"）」
```

判读：前置条件快速失败（10 ms 而不是等 10 s 让 GUI 报错），`detail.missing` 非空，hint 提示可 `skipPreconditions:true` 强行回放。

### 5.3 界面内触发 Run + watch 实时捡回

```powershell
node artifacts/verify-t5/s4c-watch.mjs
```

```jsonc
// A 客户端先挂 carsim_watch_results { sinceMs: 60000, timeoutMs: 90000, stableMs: 1500, pollMs: 400 }
// B 客户端 800 ms 后：set_params(SPEED 40, TSTOP 2 → Run_qa_watch) 20 ms → build 6 ms → run 602 ms(exitCode 0)
{ "ok": true, "scanned": 574, "elapsedMs": 2736,
  "runs": [ { "runId": "Run_qa_watch", "status": { "finished": true, "stopReason": "Stop time reached" },
              "csv": "...\\Results\\Run_qa_watch\\LastRun.csv" } ] }
```

判读：`watch_results` 不是轮询目录名，而是等 CSV 稳定（`stableMs`）且 `requireCsv` 满足后才返回，因此不会读到半截 CSV；本次在 2.7 s 内捡回别人的新 run（`scanned=574` 是 Results 下的目录规模）。

## 六、S5 负例、并发与协议韧性

```powershell
node artifacts/verify-t5/s5-negative.mjs      # 5841 ms
node artifacts/verify-t5/s5b-concurrency.mjs  # 2298 ms
```

| 用例 | 耗时 | 返回 |
|---|---|---|
| `read_results` 未知 run | 9 ms | `CARSIM_NOT_FOUND`「CSV 不存在：…\Results\Run_does_not_exist\LastRun.csv」+ detail |
| `run` 未知 run | 269 ms | `CARSIM_NOT_FOUND`「run … 的 par 不存在」 |
| 未声明字段 `parPath` | 1 ms | `CARSIM_ARG_INVALID`「Unrecognized key: "parPath"」 |
| `mode: "turbo"` | 1 ms | `CARSIM_ARG_INVALID` expected one of headless/browser-license/interactive |
| `maxRows: 0` | 0 ms | `CARSIM_ARG_INVALID` Too small: expected >=1 |
| `waitForWindowMs: 90000` | 1 ms | `CARSIM_ARG_INVALID` Too big: expected <=60000 |
| 往 stdin 写坏 JSON + 未知方法 + 无 id 通知 | — | **pid 不变，`carsim_status` 仍 ok（1691 ms）** |

并发互斥（干净复跑，两个客户端同时跑同一 DATADIR）：

```jsonc
{ "prepare": { "ms": 24, "changes": [ SPEED_TARGET_CONSTANT 50→45, TSTOP 10→6 ] },
  "build": { "ms": 6, "lineCount": 22 },
  "results": [
    { "ms": 741, "ok": true,  "exitCode": 0, "durationMs": 458 },
    { "ms": 15,  "ok": false, "code": "CARSIM_BUSY",
      "occupants": [{ "slot": 0, "pid": 15720, "runId": "Run_qa_long2", "tool": "carsim_run", "stale": false }] } ],
  "afterBusy": { "ms": 721, "ok": true, "exitCode": 0 },
  "read": { "ms": 29, "totalRows": 241, "time": [0, 3, 6], "stats": { "Vx": { "max": 45 } } } }
```

`list_datasets`（同一脚本内）：

| 调用 | 耗时 | 结果 |
|---|---|---|
| `{ kind: "Vehicle", limit: 3 }` | 65 ms | total=255，返回 3 条 `Vehicles\Assembly\...`，kind 均为 `Vehicle` |
| `{ filter: "qa_t5" }` | 390 ms | total=3380（扫描总数），命中 1 条 `Run_qa_t5.par` |
| `{ root: "Results" }` | 1212 ms | 落盘 `reports/carsim_list_datasets_*.json`：count=200、total=4128，首 3 条 kind=`Other` |
| `{ limit: 0 }` | 1 ms | `CARSIM_ARG_INVALID`（1..2000，全量请留空） |

判读：并发语义正确——**恰好一个成功、另一个 15 ms 拿到 `CARSIM_BUSY` 且 occupants 带 pid/runId/tool 文件路径**，失败方进程不退出；`afterBusy` 证明锁已释放、无死锁。协议层对坏 JSON/未知方法只看作单条请求错误，服务器不崩。`list_datasets` 显式传 `root: "Results"` 时会扫 4 千多个 run 目录并落盘，建议文档补一句「不要在生产里对 Results 做递归列举」。

## 七、S6 中文路径专项

```powershell
"CARSIM_MCP_WORK_DIR=[$env:CARSIM_MCP_WORK_DIR]"     # => []（未设置）
$w="$env:LOCALAPPDATA\carsim-mcp"; Get-ChildItem $w
# => C:\Users\luozh\AppData\Local\carsim-mcp\runs\{Run_qa_t5, Run_qa_long2, Run_qa_watch, ...}（25+ 个派生目录）
(Get-ChildItem $w -Recurse | Where-Object { $_.FullName -match '[^\x00-\x7F]' } | Measure-Object).Count
# => 0
Get-ChildItem "$env:LOCALAPPDATA\CarsimMCP\locks" -Recurse    # => 空（无 .lock 残留）
```

判读：中文项目路径（`01-车辆仿真与工程\AI\CarsimMCP`）没有进入 CarSim 侧文件系统——`CARSIM_MCP_WORK_DIR` 未设置时默认落到纯 ASCII 的 `%LOCALAPPDATA%\carsim-mcp`，派生 run 的 par、override、simfile 副本都在那里，递归扫描非 ASCII 文件名为 0；锁目录在任务结束后为空。

反证（引自 gui-dev，本次未复跑，`artifacts/gui-verify/REPORT.md`）：L47「VS Visualizer `-vsrap` 命令行里的非 ASCII 路径会被抹成 `_`」；L52 证据行 `7: ... Command Line: "...\VsVisualizer.exe" -vsrap C:\Users\luozh\Desktop\01-_______\AI\CarsimMCP\...\test2.vsrap ...`；L54 `23: (Error): VSRAP Creation Failed: Error reading input Parsfile.`；L58「只有 `-vsrap` 模式按 ANSI 解析命令行」；L60 暂存策略。我本次复跑了 `s4d-animate` 的播放路径（非 `-vsrap`），animator.par 位于中文目录且正常回放，与「只有 vsrap 命令行受 ANSI 影响」的判断一致。

## 八、门禁

```powershell
node --test          # 后台运行，22.3 s
```

```
ℹ tests 318   ℹ pass 313   ℹ fail 0   ℹ cancelled 0   ℹ skipped 5   ℹ duration_ms 22328.9
EXIT=0
```

其中两条与 T6 报告相关的用例已由 mcp-dev 修好并留在套件里：

```
✔ R2：外层 deadline = 内层预算 + grace，不再与内层同值抢答 (7050 ms)
✔ R6：刚创建但还没写完的空槽文件不会被当成残留抢走 (22 ms)
✔ GUI 端到端：open_gui(reused) → animate(DISPLAY ON) → watch_results → gui_status (8231 ms)
﹣ 联合仿真端到端… (skipped：默认需要 CARSIM_E2E=1，本节第五段单独跑通)
```

## 九、我复跑失败的项（如实记录）

1. **GUI 内 "Run Now" 点不动（未验证成功）。** 在 CarSim 主窗口用坐标点击 `Duplicate` 能弹出复制对话框并成功落盘 `Runs\Run_be8b4f77-a02c-4369-acfe-701f442b76d1.par`（1:13:10），标题变 `TankTurnSGMW #1`；但随后两次点击 "Run Now"（`(1258,265)`、`(1170,248)`）都没有产生 `Results\Run_be8b4f77-*` 目录，也没有弹出任何对话框。判断：**方法问题而非产品缺陷**（CVIRTLVDChild 自绘，按钮命中区可能不在文字上），"界面里跑一次再由 watch_results 捡回"只能改用「命令式 run + watch」验证（已通过，见 5.3）。若要补上这一条，需要人工点一次 GUI 运行，或抓窗口内的控件矩形。
2. **VS Visualizer 的 3D 视口抓不到图。** 窗口截图只有标题栏、菜单、状态栏，视口是白底（DirectX 表面，屏幕捕获 API 读不到）。不是失败，属采集限制；改以状态栏的 `当前时间/总时长` 作为回放进度证据。
3. **从「已派生 run」再派生会失败（缺陷，非环境问题）。** `carsim_set_params { runId: "Run_qa_t5", target: "procedure" }` → 12 ms `CARSIM_NOT_FOUND`「找不到 target=procedure 的 PARSFILE include」。根因：派生时 `Run_qa_t5.par` 第 53 行被改写成绝对路径 `PARSFILE C:\Users\luozh\AppData\Local\carsim-mcp\runs\Run_qa_t5\overrides\Proc_moose_fwd50_50.par`（基准第 53 行是 `PARSFILE Procedures\Proc_moose_fwd50_50.par`），而 `src/mcp/tools/params.mjs` 的 `resolveTargetFile` 只认 `Procedures\` 前缀的相对 include。副作用：派生 run 依赖 `%LOCALAPPDATA%` 下的 override 文件，清理工作目录或换机器后该 Run 失效。复现：先 `set_params(Run_moose_fwd50_50 → Run_qa_t5, procedure)`，再对 `Run_qa_t5` 做任意 procedure 派生。上报为 **R23**。
4. **历史红项（已修）。** 本会话早段 `node --test` 曾为 316/309/2 红，红的是 R2（外层 deadline 与内层同值抢答）；mcp-dev 修复后本次复跑 318/313/0 fail。仅作时间线条目，不是当前缺陷。

## 十、交付判定

| 判定 | 结论 | 依据 |
|---|---|---|
| 1) 任意 MCP 客户端 initialize/tools/list 并真实驱动一次无 GUI 仿真（改参数→跑→读 CSV 通道值） | **达成** | S1（16 工具、握手 4.7 s）+ S2（`Vx[0]=45`，CSV 121 行，`exitCode 0`，`rtime 0.0393721`） |
| 2) 一条 MCP 工具调用或一条命令完成 CarSim+Simulink 联合仿真并回收结果 | **达成** | S3：`CARSIM_E2E=1 node --test test/mcp/cosim-e2e.mjs` 单条命令，115 s，`blockPath=carsim_cosim_e2e/Mux6`，rows=80，CSV 81 行/674 列 |
| 3) `node --test` 全绿 + `docs/VERIFICATION.md` 有真实运行证据 | **达成** | 门禁 318/313/0 fail/5 skip，exit 0；本报告全部为本次实测数字并附命令与产物路径 |
| 4) 中文 README + DSH 注册步骤可照做即用 | **部分核对** | `docs/USAGE.md`（35,239 B）、`docs/REGISTER.md`（11,882 B）、`docs/EXAMPLES.md`（10,765 B）已落盘（文档成员 t7 交付）；本次只核对存在与体量，未逐条照做注册步骤（不在 t5 范围） |

## 十一、未解决项清单

| 编号 | 位置 | 问题 | 状态 |
|---|---|---|---|
| R1 | `src/mcp/tools/run.mjs` 原 351 行 | 用 `<DATADIR>\simfile.sim` 顶替根 simfile | **已修**（`S2 wroteRoot=false`，代码改为纯 sandbox） |
| R2 | `src/mcp/dispatch.mjs` | 外层 deadline 与内层同值 | **已修**（grace + 用例通过） |
| R3 | `src/core/results.mjs:194-200` | `channels:null` 只回 Time | **已修**（回前 32 数值列 + warning） |
| R4 | `src/mcp/server.mjs` | `tools/call` 缺 name 报 -32603 | **已修**（现为 `CARSIM_ARG_INVALID`「tools/call 缺少 name」） |
| R5 | `src/mcp/tools/run.mjs` | `keepBrowser` 死参数 | **已修**（全仓已无该字段） |
| R6 | `src/mcp/locks.mjs` | 空槽文件被误判残留 | **已修**（用例通过） |
| R7–R22 | 见 `docs/REVIEW.md` | 低危项（diff 格式、gui 字段、sweep 提示、路径前缀校验等） | 未处理，不影响本次验收 |
| **R23** | `src/mcp/tools/params.mjs` `resolveTargetFile` + 派生产物第 53 行 | 派生 run 的 `PARSFILE` 写成绝对路径，导致二次派生 `CARSIM_NOT_FOUND`，且 run 依赖 `%LOCALAPPDATA%` | **新发现，待修**：建议派生时保持 `Procedures\` 相对引用，或在解析时接受绝对路径 include |
| **R24** | `docs/TOOL_SPEC.md` §12 | `waitForWindowMs` 实际上限 60000，文档未写 | 待补文档 |
| **R25** | `src/gui/*` | 「界面内点 Run Now 触发运行」未验证成功（见第九节） | 待人工确认或换触发方式 |

## 十二、证据索引

```
artifacts/verify-t5/s2-headless.mjs / s2-headless.out.json      S2 脚本与原始输出
artifacts/verify-t5/s4-gui.mjs / s4b-open.mjs / s4c-watch.mjs / s4d-animate.mjs   S4 脚本
artifacts/verify-t5/s4-01-carsim-gui.png                        CarSim 主窗口（carsim_data）
artifacts/verify-t5/s4-02a-vs-t0.png / s4-02b-vs-t6.65519.png   动画回放 0.00000 → 6.65519
artifacts/verify-t5/s5-negative.mjs / s5b-concurrency.mjs       S5 脚本
artifacts/verify-t5/s3-cosim-e2e.out.txt                        S3 完整测试输出（115 s）
artifacts/verify-t5/r4-noname.mjs                               R4 复现脚本（现已修复）
artifacts/verify-t5/logs/mcp-server.log                         独立日志（不与队友共享）
artifacts/cosim/Run_moose_fwd50_50/Results/LastRun.csv          联合仿真回收的 CSV（81 行/674 列）
```
