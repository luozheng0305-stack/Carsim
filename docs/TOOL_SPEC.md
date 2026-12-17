# CarsimMCP 工具契约（TOOL_SPEC）

- 版本：v1.2（2026-12-15，**对齐实现**：新增 `carsim_publish_run`（§19）；`carsim_open_gui` 补 `showRunId`/`showName`）
- 文档负责人：architect（reviewer 按本文逐条核对实现，mcp-dev 按本文注册 schema）
- 上游设计：[`docs/DESIGN.md`](./DESIGN.md)（路径常量、错误码来源、并发与隔离、mode 语义）
- **工具总数：17**（12 headless + 5 GUI）
- v1.1 变更摘要：错误码补 `CARSIM_PRECONDITION`（共 15）；`read_results.channels` 明确为**数组**并补 `channelsTruncated`；`animate`/`export_animation` 补 `skipPreconditions`；删掉实现中不存在的 `signal`/`keepBrowser` 入参；`build_cosim_model.blockPath` 校正为 `Mux6`；`get_params` 补 `entries` 别名说明
- v1.2 变更摘要：新增 §19 `carsim_publish_run`（把派生 run 发布成 CarSim 库里可见的 Run Control 数据集，Agent 分类）；§12 `carsim_open_gui` 新增可选 `showRunId`/`showName`（发布 → 写 gui.state 指向新数据集 → 打开浏览器；CarSim 在跑时返回 `CARSIM_BUSY`）

| # | 工具 | 族 | 写入 | 归属模块 | MCP 文件 |
|---|---|---|---|---|---|
| 1 | `carsim_status` | headless | 否 | core/config | `tools/status.mjs` |
| 2 | `carsim_list_datasets` | headless | 否 | core/datasets | `tools/datasets.mjs` |
| 3 | `carsim_read_par` | headless | 否 | core/par | `tools/par.mjs` |
| 4 | `carsim_get_params` | headless | 否 | core/par | `tools/params.mjs` |
| 5 | `carsim_set_params` | headless | 是 | core/derive | `tools/params.mjs` |
| 6 | `carsim_build_simfile` | headless | 是 | core/simfile | `tools/simfile.mjs` |
| 7 | `carsim_run` | headless | 是 | core/solver | `tools/run.mjs` |
| 8 | `carsim_read_results` | headless | 否 | core/results | `tools/results.mjs` |
| 9 | `carsim_run_sweep` | headless | 是 | core/sweep | `tools/sweep.mjs` |
| 10 | `carsim_build_cosim_model` | headless | 是 | cosim/build | `tools/cosim.mjs` |
| 11 | `carsim_run_cosim` | headless | 是 | cosim/run | `tools/cosim.mjs` |
| 12 | `carsim_open_gui` | GUI | 否 | gui/browser | `tools/gui.mjs` |
| 13 | `carsim_animate` | GUI | 是 | gui/animator | `tools/gui.mjs` |
| 14 | `carsim_watch_results` | GUI | 否 | gui/watch | `tools/gui.mjs` |
| 15 | `carsim_export_animation` | GUI | 是 | gui/animator | `tools/gui.mjs` |
| 16 | `carsim_gui_status` | GUI | 否 | gui/procs | `tools/gui.mjs` |
| 17 | `carsim_publish_run` | headless | 是 | core/library | `tools/publish.mjs` |

> 「写入=是」仅指会创建 `artifacts/**`、`DATADIR\Runs\<runId>.par`、`Results\<runId>\` 等**新增**文件；除 §5 明确的覆盖场景外，不修改任何既有数据集。

---

## 0. 通用约定（所有工具共享）

### 0.1 调用与返回信封

- 传输：MCP stdio（JSON-RPC 2.0），`initialize` → `tools/list` → `tools/call`。
- 每个工具返回 `content: [{type:'text', text}]`，`text` 是 **JSON 字符串**（便于客户端结构化解析），顶层恒有 `ok`。
- 失败：`isError: true`，`text` 解析后为 `{ok:false, code, message, hint, detail?}`；`code` 取值见 DESIGN §6.2，**不得新造**。
- 成功：`isError: false`，`text` 解析后为 `{ok:true, ...业务字段}`。
- 单条返回序列化后超过 **48 KB** 或行数超过 `maxRows`：改为落盘 + `{ok:true, truncated:true, artifactPath, rows, channels, preview}`。

### 0.2 参数命名与默认值

| 约定 | 说明 |
|---|---|
| `datadir` | 可选；所有工具都自动接受（`defineTool` 统一注入，`src/mcp/tools/common.mjs:31`）。缺省走 `CARSIM_DATA_DIR` 或 `C:\Users\luozh\Desktop\carsim_data`；显式传入时 `dispatch` 用 `{dataDir: datadir}` **重建 cfg**（`src/mcp/dispatch.mjs:107`），对本次调用全局生效（core 只吃 `cfg.dataDir`，不单独收 `datadir`） |
| `runId` | `^Run_[A-Za-z0-9_.-]{1,76}$`；含 `..`、路径分隔符直接 `CARSIM_ARG_INVALID` |
| `runId` 与 `parPath` | 互斥；都缺或都给 → `CARSIM_ARG_INVALID`（`carsim_run` 允许两者都缺，则用 `DATADIR\simfile.sim`） |
| 路径 | 绝对路径原样用；相对路径先按 `DATADIR` 解析，再按项目根解析；仍不存在 → `CARSIM_NOT_FOUND` |
| 时间 | 全部毫秒整数；`sinceMs`/`timeoutMs`/`stableMs`/`pollMs` |
| 数值解析 | 返回里同时给 `value`（原字符串）与 `numericValue`（`Number()` 成功时，否则 `null`） |
| 布尔 | 严格 boolean，不接受 `"true"` 字符串（zod `z.boolean()`） |
| 未列出的字段 | zod `.strict()` 拒绝 → `CARSIM_ARG_INVALID`（自动生成 hint：未知键名） |

### 0.3 超时总表（默认值，均可参数覆盖）

| 工具 | 默认超时 | 说明 |
|---|---|---|
| `carsim_run` | 600 000 | 单次求解 |
| `carsim_run_sweep` | 600 000 / 点 | 总时长 = 点数 × 并发决定 |
| `carsim_watch_results` | 300 000 | 等 GUI 触发 |
| `carsim_export_animation` | 300 000 | VSRAP 导出 |
| `carsim_build_cosim_model` | 600 000 | MATLAB 建模型+编译 |
| `carsim_run_cosim` | 900 000 | 联合仿真 |
| 其余 | 30 000 | 纯 IO/解析 |

### 0.4 错误码速查（完整定义见 DESIGN §6.2）

`CARSIM_ARG_INVALID` `CARSIM_NOT_FOUND` `CARSIM_NOT_READY` `CARSIM_BUSY` `CARSIM_PARSE_ERROR`
`CARSIM_LICENSE` `CARSIM_RUN_FAILED` `CARSIM_TIMEOUT` `CARSIM_CANCELLED` `CARSIM_IO`
`CARSIM_GUI_FAILED` `CARSIM_MATLAB_FAILED` `CARSIM_UNSUPPORTED` `CARSIM_INTERNAL` `CARSIM_PRECONDITION`

### 0.5 每条断言都可直接变成测试

下文每工具「断言」一行即 `node --test` 里的一条用例；真实数据路径固定为：

```text
DATADIR   = C:\Users\luozh\Desktop\carsim_data
BASE_RUN  = Run_moose_fwd50_50
BASE_PAR  = <DATADIR>\Runs\Run_moose_fwd50_50.par
END_PAR   = <DATADIR>\Results\Run_moose_fwd50_50\LastRun_end.par
POSIX_TPL = <DATADIR>\Runs\animator.par
```

---

## 1. `carsim_status`

**用途**：一次性回答「这套东西现在能不能用」。所有后续工具出问题先看它。

### 输入

```jsonc
{
  "verbose": false        // 可选，true 时附带各可执行文件版本/存在性细节
}
```

### 返回

```jsonc
{
  "ok": true,
  "product": { "id": "CarSim", "version": "2022.1",
               "progDir": "C:\\Program Files (x86)\\CarSim2022.1_Prog",
               "dataDir": "C:\\Users\\luozh\\Desktop\\carsim_data",
               "dataDirExists": true },
  "bins": { "solver": {"path": "...VS_SolverWrapper_CLI_64.exe", "exists": true},
            "browser": {...}, "visualizer": {...}, "licenseManager": {...}, "matlab": {...} },
  "license": { "browserRunning": false, "browserPids": [], "licenseManagerRunning": false,
               "advice": "headless 可直接跑；失败时用 mode:\"browser-license\" 或 cslm.exe -min" },
  "gui": { "srcGuiAvailable": true, "visualizerAvailable": true },
  "cosim": { "matlabAvailable": true, "matlabExe": "...", "sfuncDir": "...",
             "solverSfExists": true, "mexExists": true },
  "com": { "registered": true, "note": "..." },
  "tools": 17,
  "server": { "pid": 1234, "startedAt": 1760000000000, "uptimeMs": 1000,
              "sourceNewestMtimeMs": 1760000000000, "sourceNewestFile": "src\\mcp\\tools\\run.mjs",
              "codeStale": false, "note": "..." },
  "warnings": []
}
```

- 依赖探测（进程、MATLAB、注册表）失败**不抛错**，写进 `warnings` 并给 `false`/`null`。只有 `progDir` 或 `dataDir` 不存在才 `CARSIM_NOT_FOUND`。
- `com.registered` 来自 `reg query HKCR\CarSim.Application`；`com.registered` 为 false 时 note 提示执行 `CarSim.exe /RegServer`。
- `server.codeStale === true` 表示 MCP 服务器进程启动后 `src/` 下有源码改动：该长进程跑的是旧代码，需重启 DSH / 重连 MCP 才生效（`warnings` 也会提示）。

### 错误码

`CARSIM_NOT_FOUND`（PROG 或 DATADIR 缺失）、`CARSIM_INTERNAL`。

### 断言

`status()` 返回 `product.version === "2022.1"`、`tools === 16`、`bins.solver.exists === true`。

---

## 2. `carsim_list_datasets`

**用途**：枚举可用的 Run Control / Vehicle / Procedure / Road 数据集，给 Agent 找「基线 run」。

### 输入

```jsonc
{
  "root": "",                       // 相对 DATADIR 的子目录，默认全库白名单扫描
  "kind": "Run",                    // "Run"|"Vehicle"|"Procedure"|"Road"|"Other"|null
                                    // 注：kind 由 MCP 层映射为 DATADIR 下的目录/ext 白名单，
                                    //     core listDatasets 无 kind 入参（只认 root/ext/recursive）
  "filter": "moose",                // 子串（忽略大小写），同时匹配 name / relPath / fullName（par 头 `#FullDataName`，读前 4KB）
  "recursive": true,                // Run 目录只扫一层
  "limit": 200                      // 1..2000
}
```

白名单顶层目录：`Runs Vehicles Procedures Roads Suspensions Tires Powertrain Brakes Steering Control Engine_Mounts Aerodynamics Sensors_Traffic Payloads Hitches`。**默认不扫** `Results/`（数百目录）。

> ⚠️ **不要在生产循环里对 `Results` 递归列举**：显式 `root:"Results"` 会把 4000+ 个 `Run_*` 目录全量递归（实测 1212 ms、`total` 达 4128，返回按 `limit` 截断、超 48 KB 再落 artifact）。要定位基线 run，用 `kind:"Run"` 或带 `filter`（如 `filter:"moose"`）——两者都只扫 `Runs\` 一层。

### 返回

```jsonc
{
  "ok": true, "count": 1, "total": 572, "truncated": false,
  // count === datasets.length；datasets 即 core listDatasets 的 rows（MCP 层只做改名+计数）
  "datasets": [{ "name": "Run_moose_fwd50_50",
                 "path": "C:\\...\\carsim_data\\Runs\\Run_moose_fwd50_50.par",
                 "relPath": "Runs\\Run_moose_fwd50_50.par",
                 "fullName": "CarSim Run Control`EV Moose fwd50_50`AI Auto Simulation",
                 "kind": "Run", "dir": "C:\\...\\carsim_data\\Runs",
                 "size": 2298, "mtimeMs": 1740000000000 }]
}
```

### 错误码

`CARSIM_ARG_INVALID`、`CARSIM_NOT_FOUND`（`root` 不存在）、`CARSIM_IO`。

### 断言

`listDatasets({kind:"Run", filter:"moose"})` 至少 1 条，且 `name` 全部匹配 `^Run_`、`size > 0`。

---

## 3. `carsim_read_par`

**用途**：把 par / simfile 读成结构化行，供 Agent「看原始长什么样」，也可用于诊断（`includes[].exists`）。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50",    // 与 path 互斥
  "path": null,                      // 任意 .par / simfile.sim
  "format": "auto",                  // "auto"|"par"|"simfile"
  "includeIncludes": true,           // 解析 PARSFILE 相对路径 → 绝对 + 是否存在
  "limit": 500                       // 最多返回多少条 entry
}
```

### 返回

```jsonc
{
  "ok": true,
  "path": "C:\\...\\Runs\\Run_moose_fwd50_50.par",
  "format": "par",
  "lineCount": 87, "eol": "\r\n", "hasBom": false,
  "entries": [{ "name": "tstep", "value": "0.0005", "lineNo": 6,
                "kind": "entry", "raw": "tstep 0.0005" }],
  "includes": [{ "rel": "Procedures\\Proc_moose_fwd50_50.par",
                 "abs": "C:\\...\\Procedures\\Proc_moose_fwd50_50.par", "exists": true }],
  "macros": {},                      // format==="simfile" 时给出 $(NAME)$ → 值
  "identity": { "category": "AI Auto Simulation", "title": "EV Moose fwd50_50",
                "fullName": "CarSim Run Control`EV Moose fwd50_50`AI Auto Simulation" },
  "truncated": false
}
```

`kind` 取值：`entry | include | macro | directive | comment | blank`。注释行**不进** `entries`（避免 200 KB `end.par` 全是说明），但 `lineCount` 计全量。

### 错误码

`CARSIM_ARG_INVALID`（两个都给/都不给）、`CARSIM_NOT_FOUND`、`CARSIM_PARSE_ERROR`（含行号）、`CARSIM_IO`。

### 断言

`readParFile(simfile)` 返回 `format === "simfile"`、`macros["OUTPUT_FILE_PREFIX"]` 以 `\LastRun` 结尾、`lineCount === 22`。

---

## 4. `carsim_get_params`

**用途**：按名/模式取参数。`source:"end"` 是**参数名发现索引**（含单位与说明），改参数前先用它查。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50",
  "path": null,
  "source": "run",                   // "run" | "end" | "simfile"
  "names": ["TSTEP", "SPEED*"],      // 空数组 = 全部（受 limit 限制）
  "match": "exact",                  // "exact"|"contains"|"glob"
  "ci": true,
  "includeDoc": true,                // end.par 的 ! 说明
  "limit": 200
}
```

### 返回

```jsonc
{
  "ok": true, "source": "end", "path": "C:\\...\\LastRun_end.par",
  "count": 1, "total": 537, "truncated": false,
  "params": [{ "name": "TSTEP", "value": "0.0005", "numericValue": 0.0005,
               "unit": "s", "doc": "Time step for numerical integration [L]",
               "lineNo": 79, "duplicateOf": null }]
}
```

- `end.par` 同键多次出现：全部返回，后续条目标 `duplicateOf: <首条 lineNo>`。
- `simfile` 源把 `SET_MACRO` 拆成 `{name:"$(OUTPUT_PATH)$", value:"..."}`，宏名保留 `$()`。
- **`entries` 是遗留别名**：实现同时返回 `params` 与 `entries`（内容相同，`src/mcp/tools/params.mjs:145`，R8 未合并）。**以 `params` 为准**，`entries` 仅保证旧脚本不炸。

### 错误码

`CARSIM_ARG_INVALID`、`CARSIM_NOT_FOUND`、`CARSIM_PARSE_ERROR`。

### 断言

`getParams({runId:BASE_RUN, source:"end", names:["TSTEP"]})` 返回 1 条，`numericValue === 0.0005`、`unit === "s"`；`names:["SPEED*"], match:"glob", source:"end"` 至少命中 `SPEED_TARGET_CONSTANT` 或 `SPEED*` 之一。

---

## 5. `carsim_set_params`

**用途**：改参数并**派生**一个新 run（不动 base）。这是「改参数→跑→读数值」的前半步。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50",
  "parPath": null,
  "target": "procedure",             // "run"|"procedure"|"vehicle"|"file"
  "set": { "SPEED_TARGET_CONSTANT": 30, "TSTOP": 8 },
  "newRunId": null,                   // 默认 Run_<base>_mcp001
  "suffix": null,                     // 也可给 "spd30" → Run_<base>_spd30
  "allowStructural": false,           // 允许改 PARSFILE/MODEL_LAYOUT 等结构键
  "dryRun": false                      // true 只算 diff，不落盘
}
```

- `target:"procedure"` → 取 run par 里第一条 `PARSFILE Procedures\...`；`"vehicle"` → 第一条 `PARSFILE Vehicles\...`；`"file"` 必须同时给 `parPath`。
- 修改在 `artifacts\runs\<newRunId>\overrides\` 的副本上进行；run par 的 include 行改写为绝对路径后写入 `DATADIR\Runs\<newRunId>.par`。
- 保留注释、空行、`; 单位 ! 说明`、原换行风格。`#`/`*`/`!` 开头行不参与匹配。
- 结构键（`PARSFILE` `MODEL_LAYOUT` `PRODUCT_NAME` `SIMFILE` `END`）默认拒绝。

### 返回

```jsonc
{
  "ok": true, "runId": "Run_moose_fwd50_50_mcp001",
  "parPath": "C:\\...\\Runs\\Run_moose_fwd50_50_mcp001.par",
  "overrides": ["C:\\...\\artifacts\\runs\\Run_moose_fwd50_50_mcp001\\overrides\\Proc_moose_fwd50_50.par"],
  "changes": [{ "target": "procedure", "name": "SPEED_TARGET_CONSTANT",
                "from": "50", "to": "30", "lineNo": 26 }],
  "provenancePath": "C:\\...\\artifacts\\runs\\...\\provenance.json",
  "diff": "-SPEED_TARGET_CONSTANT 50\n+SPEED_TARGET_CONSTANT 30\n",
  "dryRun": false
}
```

### 错误码

`CARSIM_ARG_INVALID`（键名非法/结构键/`target:"file"` 缺 `parPath`/`set` 为空）、`CARSIM_NOT_FOUND`、`CARSIM_PARSE_ERROR`（回读校验失败）、`CARSIM_IO`、`CARSIM_BUSY`（目标 runId 已存在且被占用）。

### 断言

对 `BASE_RUN` 执行 `target:"procedure"`, `set:{SPEED_TARGET_CONSTANT:30}`：派生文件里该值为 `30`，**base 的 procedure 文件 hash 不变**，`changes[0].from === "50"`。

---

## 6. `carsim_build_simfile`

**用途**：为一次 run（或联合仿真）生成 22 行 simfile；默认落在 artifacts，不污染 DATADIR 根。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50_mcp001",
  "parPath": null,
  "outputPath": null,                 // 默认 artifacts\sim\<runId>\simfile.sim
  "writeRootSimfile": false,          // true → 同时原子写 <DATADIR>\simfile.sim（占独占槽）
  "extModelStep": 0.001,
  "portsIn": [1, 6],
  "portsOut": [1, 28],
  "vehicleCode": "i_i",
  "productVer": "2022.1"
}
```

### 返回

```jsonc
{
  "ok": true, "runId": "Run_...", "simfilePath": "C:\\...\\artifacts\\sim\\Run_...\\simfile.sim",
  "lineCount": 22, "wroteRoot": false,
  "textPreview": "SIMFILE\nSET_MACRO $(ROOT_FILE_NAME)$ Run_...\n...",
  "warnings": []
}
```

### 错误码

`CARSIM_ARG_INVALID`（`portsIn/Out` 非 `[1,N]`、`extModelStep<=0`）、`CARSIM_NOT_FOUND`（run par 不存在）、`CARSIM_IO`、`CARSIM_BUSY`（`writeRootSimfile` 抢占失败）。

### 断言

生成的文本行数 22、含 `PORTS_IMP 1,6` 与 `PORTS_EXP 1,28`、`INPUT` 行含 runId、`OUTPUT_FILE_PREFIX` 行以 `\Results\<runId>\LastRun` 结尾。

---

## 7. `carsim_run`

**用途**：跑一次仿真。三种 `mode` 语义见 DESIGN §5，返回统一信封（DESIGN §6.3）。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50_mcp001",
  "parPath": null,                       // 都不给 → 用 <DATADIR>\simfile.sim
  "mode": "headless",                    // "headless"|"browser-license"|"interactive"
  "set": null,                            // 便捷：等价于先 set_params 再跑（headless/browser-license）
  "target": "procedure",                 // set 生效目标，同 carsim_set_params
  "newRunId": null,
  "timeoutMs": 600000,
  "licenseWaitMs": 8000,                 // browser-license：交给 ensureBrowserForLicense 的 waitMs
  "interactiveDriver": "watch",          // "watch"（默认，人点 Run + watchResults）|"com"（COM 自动发布→清索引→Run→StartAnimator）。"com" 仅在 mode:"interactive" 合法
  "interactiveTimeoutMs": 300000,        // mode=interactive 等待结果/出动画的时长（com 分支轮询 Results\<新数据集id>\LastRun_log.txt）
  "purgeOnSuccess": false                // true 时仅在能证明 Results\<runId> 由本次调用新建才删
}
```

> **入参边界**：`signal` 不在 schema 里（由 `ctx.signal` 注入，`z.object(shape).strict()` 会拒绝客户端显式传）。没有 `keepBrowser` 入参——`browser-license` 结束后浏览器保持运行，下次调用幂等复用（`ensureBrowserForLicense`）。

### 返回

见 DESIGN §6.3（`ok/runId/runDir/mode/driver/parPath/simfilePath/exitCode/timedOut/durationMs/status/artifacts/licenseSuspected/logTail/warnings`）。补充：

- `mode:"interactive"` 额外给 `requestedPar` 与 `detectedRunId`，并在 `warnings` 里说明是否匹配。
- `mode:"interactive"` + `interactiveDriver:"com"`：`driver:"com"`；`runId` 是发布后的新数据集 id（`Results\<新id>\`），另给 `sourceRunId`（原 run）、`published:{name,datasetId,relPath,library,category}`、`com:{scriptPath,stdoutTail}`、`animationTriggered:true`、`animation:{ok,pid,reused,windowSeen,windowTitle,parPath,launchParPath}`（成功后自动调 `playAnimation` 起独立 VS Visualizer 常驻回放；失败为 `{ok:false,code,message}` + warning，不推翻已完成的仿真）；`warnings` 会提示「已发布为数据集」「首次打开会重建数据库索引约 30–60 秒」「已用独立 VS Visualizer 常驻回放动画」。COM 运行中 CarSim 在跑会得到 `CARSIM_BUSY`；COM 返回后最多等 `interactiveTimeoutMs` 轮询新结果日志，超时 `CARSIM_TIMEOUT`（detail 带 `published`/`com`/`status`）。COM 脚本失败（`ERR_*` / 非零 / 超时）→ `CARSIM_GUI_FAILED`。
- `artifacts:{csv,vs,log,endPar}`：**只报实际存在的文件**，不存在给 `null`（`existingResultArtifacts`）；CSV 缺失时 `warnings` 会说明 run par 的 `OPT_VS_FILETYPE`（2 = 32 位 VS 只有 `.vs/.vsb`，4 = CSV）并给派生副本的做法。
- `status`：`{stopTime, stopReason, rtime, readTime}`，来自日志解析；缺失字段为 `null`。
- `logTail`：日志最后 20 行（每行 ≤ 400 字符）。
- **未展开的库存 run par 前置检查**：`parPath`/`runId` 指向的 run par 含 `symbol_push|symbol_add`、缺 `MODEL_LAYOUT` 与 `PRODUCT_NAME` 且带 `CarSim Run Control`/`#VEHICLECODE` 时，直接抛 `CARSIM_PRECONDITION`（不跑求解器）。`detail:{parPath,runId,unexpanded:true,expandedParAvailable,expandedParPath}`，`hint` 指路：若 `Results\<runId>\Run_all.par` 已存在 → 直接 `carsim_run({parPath:"...\\Run_all.par",mode:"headless"})`；否则先 `interactiveDriver:"com"`（或 `publish_run`+`open_gui` 点 Run）让 CarSim 展开。原因是 CLI 直接跑未展开 par 会在 T=0 报 `vs_set_units`（`L_RELAX_X_TABLE` 未识别）或 `OPT_SPEED_OBJ`。

### 错误码

`CARSIM_BUSY`（槽位满，附占用者 pid/runId；com 分支另含「CarSim 正在运行」）、`CARSIM_LICENSE`、`CARSIM_RUN_FAILED`、`CARSIM_TIMEOUT`、`CARSIM_CANCELLED`、`CARSIM_NOT_FOUND`、`CARSIM_PARSE_ERROR`、`CARSIM_ARG_INVALID`、`CARSIM_PRECONDITION`（未展开 run par）、`CARSIM_GUI_FAILED`（interactive/browser-license 拉起失败、COM 驱动失败）。

### 断言

`mode:"headless"` 跑 `BASE_RUN`：`exitCode === 0`、`artifacts.csv` 存在、`status.stopTime === 10`、`status.rtime > 0`、`durationMs > 1000`。未展开 stock run par → `CARSIM_PRECONDITION`。`headless` + `interactiveDriver:"com"` → `CARSIM_ARG_INVALID`。

---

## 8. `carsim_read_results`

**用途**：从 `LastRun.csv` 取通道数值 + 统计。默认降采样，避免 2.9 MB 撑爆响应。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50",
  "csvPath": null,
  "channels": ["Time", "AAx", "Vx"],
  "match": "exact",                 // "exact"|"contains"|"glob"
  "maxRows": 500,                   // 降采样后最多 500 行
  "stride": null,                   // 显式步长，优先于 maxRows
  "timeRange": [0, 10],             // 秒
  "stats": true,
  "includeColumns": false           // true 时追加 columns:{channels,count,csvPath}
}
```

### 返回

```jsonc
{
  "ok": true, "runId": "Run_moose_fwd50_50",
  "csvPath": "C:\\...\\Results\\Run_moose_fwd50_50\\LastRun.csv",
  "totalRows": 401, "rows": 401, "stride": 1,
  "channels": ["Time", "AAx"],
  "time": [0, 0.025, 0.05],
  "data": { "AAx": [-1.8e-17, 0.001, 0.002] },
  "stats": { "AAx": { "min": -0.5, "max": 0.7, "mean": 0.01, "last": 0.2, "rms": 0.12 } },
  "warnings": [], "truncated": false,
  "channelsTruncated": false         // true = 因省略 channels 只回了前 32 个数值列
}
```

- 未找到的通道不报错，列入 `warnings`（`unknown channel: Vx`），并在 `channels` 里省略。
- `stats` 用**全量行**计算，与降采样无关（`data.rows` 可小于 `totalRows`）。
- **`channels` 是数组（选中的列名），不是列数**；`data` 的键与它一一对应。
- **省略 `channels` 是有意的上下文保护**：默认只回 `Time` + 前 32 个数值列（共 33 个名字），同时 `channelsTruncated:true` 并在 `warnings` 追加
  `channels omitted: returned first 32 of N numeric columns; pass channels to select`（`src/core/results.mjs:186-203,319-325`）。
  这是设计取舍（该 CSV 有 674 列，全回会淹没上下文），不是缺陷；要看全部列名用 `includeColumns:true`。
- `includeColumns:true` 时 MCP 追加 `columns: {channels: string[], count: number, csvPath: string}`（`listChannels`，`src/core/results.mjs:85-96`）——想要「一共多少列」看 `columns.count`。
- 超 48 KB：落 `artifacts\reports\results_<runId>_<ts>.json`，返回 `artifactPath + preview(5 行)`。

### 错误码

`CARSIM_NOT_FOUND`（run/csv 缺失）、`CARSIM_PARSE_ERROR`（表头/数值畸形，附行号列号）、`CARSIM_ARG_INVALID`、`CARSIM_IO`。

### 断言

`readResults({runId:BASE_RUN, channels:["AAx"], maxRows:100})`：`rows === 100`、`data.AAx.length === 100`、全部 `Number.isFinite`、`stats.min <= stats.mean <= stats.max`。

---

## 9. `carsim_run_sweep`

**用途**：参数扫描。每点派生独立 run，按槽位并发（受 `maxParallelRuns` 限制）。

### 输入

```jsonc
{
  "baseRunId": "Run_moose_fwd50_50",
  "baseParPath": null,
  "target": "procedure",
  "points": [ { "SPEED_TARGET_CONSTANT": 30 }, { "SPEED_TARGET_CONSTANT": 50 } ],
  "concurrency": 1,                  // 1..maxParallelRuns(默认4)
  "mode": "headless",
  "timeoutMs": 600000,
  "prefix": "spd",                   // runId = Run_<base>_spd_p1
  "readResults": { "channels": ["AAx"], "maxRows": 50 },  // 可选：每点顺带抽值
                                    // 注：samples 由 MCP 层对每个成功点调用 carsim_read_results 得到；
                                    //     core runSweep 不跨层采样（无 readResults 入参）
  "datadir": null                   // 可选：显式覆盖数据库（dispatch 重建 cfg）
}
```

- `points` 至少 1 个、最多 50 个；每点 `set` 非空。
- 每点独立派生 par/输出目录；base 不变。
- 单点失败不影响其他点（`points[i].ok=false` + `error{code,message}`），只有全部失败时顶层 `ok` 仍为 `true`（部分失败是正常结果）；参数非法才顶层报错。

### 返回

```jsonc
{
  "ok": true, "total": 2, "succeeded": 2, "failed": 0, "durationMs": 41234,
  "points": [{
    "index": 0, "runId": "Run_..._spd_p1", "params": {"SPEED_TARGET_CONSTANT": 30},
    "ok": true, "durationMs": 19800,
    "status": {"stopTime": 8, "stopReason": "Stop time reached", "rtime": 0.05},
    "samples": { "AAx": {"min": -0.3, "max": 0.4, "mean": 0.01} }
    // 注：samples 由 MCP 层对每个成功点调 carsim_read_results 聚合；run_sweep 底层不采样
  }]
}
```

### 错误码

`CARSIM_ARG_INVALID`、`CARSIM_NOT_FOUND`、`CARSIM_BUSY`（并发 > 可用槽位且队列超时）、`CARSIM_CANCELLED`。

### 断言

2 点（30 / 50 km/h）→ `succeeded === 2`、两点 `runId` 不同、`samples.AAx.mean` 不相等（证明参数真的生效）。

---

## 10. `carsim_build_cosim_model`

**用途**：一键生成/更新 `Solver_SF` 联合仿真模型（6 进 28 出、固定步长 0.001）。

### 输入

```jsonc
{
  "modelName": "carsim_cosim",
  "modelPath": null,                   // 默认 models\<modelName>.slx
  "runId": "Run_moose_fwd50_50",       // 与 simfilePath 二选一；用它则自动建 simfile
  "simfilePath": null,
  "stopTime": 10,
  "fixedStep": 0.001,
  "inputNames": null,                   // 默认 u01..u06
  "outputNames": null,                  // 默认 y01..y28
  "rebuild": false,                     // true → 重建（丢弃既有改动）
  "openModel": false,
  "timeoutMs": 600000,
  "datadir": null
}
```

### 返回

```jsonc
{
  "ok": true, "modelPath": "C:\\...\\models\\carsim_cosim.slx",
  "simfilePath": "C:\\...\\artifacts\\sim\\Run_...\\simfile.sim",
  "blockPath": "carsim_cosim/Mux6",
  "ports": { "in": 6, "out": 28 },
  "solver": { "type": "FixedStepDiscrete", "fixedStep": 0.001, "stopTime": 10 },
  "matlabLogTail": ["... 'build' complete"],
  "warnings": []
}
```

- `ports` 来源：构建脚本运行期 `get_param(block,'CompiledPortWidths')`；若拿不到（未编译）则回退解析 simfile `PORTS_*`，并加 warning `ports-from-simfile`。
- `blockPath` 是**模型内被写 `SIMFILE` 参数的那只块**：模型结构为 `In1..In6 → Mux6 → CarSim S-Function → Demux28`，`SIMFILE` 挂在 `Mux6` 上，故返回 `"<modelName>/Mux6"`（`src/cosim/build.mjs:56,107`）。
- 已存在且 `rebuild:false`：只 `set_param` 差异项（`SIMFILE`、`StopTime`、`FixedStep`、Solver），不重建、不删块。
- 模型 `PreLoadFcn` 必须 `addpath(<SFUN_DIR>)`，否则 `vs_sf` mex 解析失败。

### 错误码

`CARSIM_NOT_READY`（`matlab.exe`/`Solver_SF.slx`/`vs_sf.mexw64` 缺失）、`CARSIM_MATLAB_FAILED`（附 `matlabLogTail`）、`CARSIM_TIMEOUT`、`CARSIM_ARG_INVALID`、`CARSIM_NOT_FOUND`。

### 断言

`buildModel({runId:BASE_RUN, stopTime:5})`：`modelPath` 以 `.slx` 结尾且文件存在、`solver.fixedStep === 0.001`、`ports.in === 6 && ports.out === 28`（若为 warning 回退，断言 `warnings` 含 `ports-from-simfile`）。

---

## 11. `carsim_run_cosim`

**用途**：跑一次联合仿真并回收 28 通道 CSV。

### 输入

```jsonc
{
  "modelPath": null,                    // 默认 models\carsim_cosim.slx
  "modelName": "carsim_cosim",
  "runId": "Run_moose_fwd50_50",        // 需要重建/换 simfile 时给
  "simfilePath": null,
  "stopTime": 10,
  "fixedStep": 0.001,
  "timeoutMs": 900000,
  "datadir": null
}
```

### 返回

```jsonc
{
  "ok": true, "jobId": "20261213-190500-ab12",
  "modelPath": "C:\\...\\models\\carsim_cosim.slx",
  "csvPath": "C:\\...\\artifacts\\cosim\\20261213-190500-ab12\\cosim_carsim_cosim_20261213190510.csv",
  "rows": 10001, "channels": ["Time","y01","...","y28"],
  "t0": 0, "t1": 10,
  "matlabExitCode": 0,
  "logPath": "C:\\...\\artifacts\\cosim\\...\\matlab.log",
  "logTail": ["... Simulation complete"],
  "warnings": []
}
```

- `rows ≈ stopTime/fixedStep + 1`（可允许 ±1）；`channels` 是**从结果 CSV 表头读出的数组**（`Time + y01..y28`，`length === 29`），不是计数；不返回 `channelNames`。
- `logTail` 是 `matlab.log` 的最后若干行（失败时用它定位 `Simulink:Parameters:InvParamSetting` 之类）。
- 列名冲突/缺列 → `warnings`，不静默改名。

### 错误码

`CARSIM_NOT_READY`、`CARSIM_MATLAB_FAILED`（含 `matlabLogTail`；常见：`vs_sf` 未找到、许可、`simfile` 路径里中文未转义）、`CARSIM_TIMEOUT`、`CARSIM_NOT_FOUND`、`CARSIM_ARG_INVALID`。

### 断言

`runCosim({runId:BASE_RUN, stopTime:2})`：`rows > 1`、`channels.length === 29`、`t1 - t0` 在 `[1.9, 2.1]`、`csvPath` 存在且首行以 `Time,` 开头。

---

## 12. `carsim_open_gui`

**用途**：打开（或复用）VS Browser。GUI 族的基础设施；也是 `mode:"browser-license"` 的底层。

### 输入

```jsonc
{
  "datadir": null,
  "minimized": false,
  "noLicensePopup": true,
  "waitForWindowMs": 0,              // 0..60000；超出上限被 zod 拒绝为 CARSIM_ARG_INVALID，不静默截断
  "focus": false,                     // true 时尝试前置已有窗口
  "showRunId": null,                  // 可选；给了就先把该 run 发布成 CarSim 库里的 Agent 数据集，并让 CarSim 打开时直接显示它
  "showName": null                    // 可选，仅与 showRunId 一起用；ASCII 可打印（1..160，非全空白，不含反引号）
}
```

### 返回

```jsonc
{
  "ok": true, "pid": 41788, "reused": false,
  "args": ["-p", "C:\\Users\\luozh\\Desktop\\carsim_data", "-nolicensepopup"],
  "datadir": "C:\\Users\\luozh\\Desktop\\carsim_data",
  // 注：datadir 为入参回显（echo），非新值；缺省时取 cfg.datadir
  "windowSeen": false, "startedAt": 1765600000000
  // 仅在给了 showRunId 时追加：
  // "showRunId": "Run_xxx",
  // "published": { "runDataset": { "id": "...", "path": "...", "relPath": "...", "library": "CarSim Run Control",
  //                                "category": "Agent", "dataSet": "...", "fileId": "..." },
  //                "datasets": [ ... ], "warnings": [ ... ] },
  // "indexRebuildExpected": true,
  // "warnings": [ ... ]   // published.warnings + prepareGuiForDataset 的 warnings（如「首次打开会重建索引」）
}
```

- 幂等：已存在 `CarSim_64.exe` 且 `CommandLine` 含 `-p <normalizeDatadir(datadir)>` → `reused:true`，返回既有 pid，不新增进程。
- 立即返回（`detached + unref`）；`waitForWindowMs` 只影响 `windowSeen`，超时不算错误。
- `waitForWindowMs` 取值 **0..60000**（`z.number().int().min(0).max(60000)`，`src/mcp/tools/gui.mjs:37`）：传更大值会被 schema 拒绝为 `CARSIM_ARG_INVALID`，**不会夹紧**——同族工具里只有本工具有这个参数，`carsim_animate` / `carsim_watch_results` 不接受它。
- **不占 DATADIR 运行槽**。
- `showRunId` 模式（t23）——顺序固定，任一步失败即停，不启动浏览器：
  1. `assertRunId(showRunId)`；`showName` 不能单独给（`CARSIM_ARG_INVALID`）。
  2. `isBrowserRunning(cfg)`：CarSim 正在运行 → `CARSIM_BUSY`（`detail:{pid,showRunId,datadir}`，hint「请先关闭 CarSim 窗口再重试」）。运行期间 gui.state 会被 CarSim 退出时覆盖，所以必须关掉再发布。
  3. `publishRunToLibrary(cfg, showRunId, showName ? {name:showName} : {})`（§19；`name` 省略时默认 `Agent <runId>`；同名幂等）。
  4. `prepareGuiForDataset(cfg, {runDatasetId: published.runDataset.id})`：写 `Configuration\gui.state`（先备份 `.bak`，若 CarSim 在跑再拦一次）并把索引缓存标记为需要重建。
  5. 原 `launchBrowser` 流程；返回体追加 `showRunId`、`published:{runDataset,datasets,warnings}`、`indexRebuildExpected:true`、`warnings`。
- 没给 `showRunId`：行为与 v1.1 完全一致（不探测是否在跑、不发布、不写 gui.state、返回体不追加上述字段）。

### 错误码

`CARSIM_NOT_FOUND`（datadir 不存在 / showRunId 对应的 run 或数据集不存在）、`CARSIM_NOT_READY`（`CarSim_64.exe` 缺失 / core 或 gui 模块未就绪）、`CARSIM_GUI_FAILED`（spawn 失败/PowerShell 查询失败）、`CARSIM_BUSY`（showRunId 模式下 CarSim 正在运行，`detail.pid`）、`CARSIM_ARG_INVALID`（showRunId 不合法 / showName 单独给 / showName 含非 ASCII 可打印字符、反引号或全空白）。

### 断言

连续调两次（同 datadir，不带 showRunId）：第二次 `reused === true` 且 `pid` 与第一次相同；`args` 含 `-p`。带 `showRunId` 且 CarSim 在跑：`isError:true`、`code:CARSIM_BUSY`、`detail.pid` 为运行中 pid、不发布不启动；不在跑：返回 `published.runDataset.id` 与 `showRunId`、`indexRebuildExpected === true`，且新数据集文件落在 `DATADIR\Runs\`。

---

## 13. `carsim_animate`

**用途**：为某次运行生成**专属** animator par 并拉起可视化器。界面可见，不占运行槽。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50",
  "vsFile": null,                    // 与 runId 互斥；默认 <Results>\<runId>\LastRun.vs
  "display": "on",                   // "on"|"off"；on 时强制 DISPLAY ON（模板是 OFF）
  "fullscreen": false,
  "windowSize": [1280, 720],         // → -res 1280 720
  "configName": null,                // → -c "配置名"
  "instanceName": null,              // → -i 名（窗口标题 "VS Visualizer - 名"）
  "runSlot": 0,                      // par 内 set_run_slot
  "parPath": null,                   // 默认 artifacts\anim\<runId>\animator.par
  "skipPreconditions": false         // true：跳过 .vsb/roadAni 前置检查，只看车体轨迹
}
```

### 前置检查

起进程前查 `Results\<runId>\`：`LastRun.vs`（必需）、`LastRun.vsb`、`LastRun_all.par`（必需）与 `roadAni` 状态（`src/gui/animator.mjs` 的 `checkAnimationData`，checks 为 `vs` / `vsb` / `all-par`）。
缺 `.vsb` / `LastRun_all.par` / 路面动画数据时返回 `CARSIM_PRECONDITION`，`detail = { runId, missing:["LastRun.vsb"], roadAni:false, checks:[...] }`，hint 提示「到 CarSim 界面把该 run 跑一次以生成动画数据，或显式传 `skipPreconditions:true`」。
`skipPreconditions:true` 是**显式逃生口**：跳过检查继续生成 par 并起进程，缺失项转入 `warnings`。

### 返回

```jsonc
{
  "ok": true, "runId": "Run_moose_fwd50_50",
  "parPath": "C:\\...\\artifacts\\anim\\Run_moose_fwd50_50\\animator.par",
  "vsFile": "C:\\...\\Results\\Run_moose_fwd50_50\\LastRun.vs",
  "pid": 42310, "reused": false,
  "args": ["-res", "1280", "720", "C:\\...\\animator.par"],
  "edits": [{ "line": 28, "from": "DATASET ...LastRun.vs", "to": "DATASET ...\\Run_...\\LastRun.vs" },
            { "line": 32, "from": "DISPLAY OFF", "to": "DISPLAY ON" }]
}
```

生成规则（硬性）：

1. 读仓库内置模板 `assets\animator.template.par`（33 行，vendored 默认；仅其缺失才回落 `<DATADIR>\Runs\animator.par`），**不修改模板**。
2. `DATASET` 行 → 目标 `.vs` 绝对路径；`PARSFILE` 行 → 目标 `Results\<runId>\LastRun_all.par` 绝对路径（展开版，含车轮参考帧动态通道；指向 `Runs\<runId>.par` 时车轮停在车底不动，2026-12-15 实测）。
3. `set_run_slot` → `runSlot`。
4. `DISPLAY OFF` → `DISPLAY ON`（`display:"on"`）；`display:"off"` 时保留/写 `DISPLAY OFF`。
   若实测可视化器不认 `DISPLAY ON`（模板只有 `OFF`），则**删除该行**并把断言改为「不含 `DISPLAY OFF`」；两种实现都必须在测试里固定下来，禁止保留 `DISPLAY OFF` 起界面。
5. `search_path_append` / `SEARCH_PATH_ALIAS_PREPEND` 若含旧 DATADIR/PROG 前缀，替换为新前缀；其余原样。
6. 起进程：`VsVisualizer64.exe [-c <配置>] [-fs 1] [-i <名>] [-res w h] "<par>"`，`detached + unref`，立即返回。
7. 同 par 已有可视化器在跑 → `reused:true`，不再起新进程。

### 错误码

`CARSIM_ARG_INVALID`（runId 与 vsFile 都给/都给空、windowSize 非法）、`CARSIM_NOT_FOUND`（vs/par/模板缺失）、`CARSIM_PARSE_ERROR`（模板结构不符：无 DATASET 行）、`CARSIM_PRECONDITION`（缺 `.vsb`/roadAni，可用 `skipPreconditions:true` 绕过）、`CARSIM_GUI_FAILED`（spawn 失败）。

### 断言

`buildAnimatorPar({runId:BASE_RUN, display:"on"})`：输出**不含** `DISPLAY OFF`（含 `DISPLAY ON` 或该行已删除，二选一由实现固定）、`DATASET ` 行以 `\Run_moose_fwd50_50\LastRun.vs` 结尾；模板文件 mtime 不变。

---

## 14. `carsim_watch_results`

**用途**：捡起「人在界面里点的 Run」。Agent 与人的协作接口。

### 输入

```jsonc
{
  "datadir": null,                    // 可选：显式覆盖数据库（dispatch:107 用 {dataDir} 重建 cfg，全局生效）
  "sinceMs": 0,                       // 只看最近多久内创建的目录；0 = 调用开始后新出现的
  "includeExisting": false,           // true → 已存在且完整的也返回
  "timeoutMs": 300000,
  "stableMs": 1500,
  "pollMs": 500,
  "requireCsv": true,
  "maxRuns": 3
}
```

### 返回

```jsonc
{
  "ok": true, "scanned": 412, "waitedMs": 23500,
  "runs": [{
    "runId": "Run_EV Moose fwd50_50",  // 可能是带空格的 GUI 命名，原样返回
    "createdAt": 1765600012345,
    "status": { "stopTime": 10, "stopReason": "Stop time reached", "rtime": 0.0504, "readTime": 0.12 },
    "artifacts": { "csv": "...", "vs": "...", "log": "...", "endPar": "..." }
  }]
}
```

完成判定（全部满足才收）：

- `LastRun_log.txt` 存在且命中 `/Run stopped at t =|Stop time reached|Computational time ratio/`；
- `requireCsv` 时 `LastRun.csv` 存在且 `size > 0`；
- `LastRun.csv` 的 size 在 `stableMs` 内不变；
- 目录创建时间满足 `sinceMs`/`includeExisting` 条件。

超时且无完整 run → `CARSIM_TIMEOUT`，`detail.candidates` 给「已出现但未完成」的目录 + 缺失条件（`missing: ["log-not-finished"]`）。

### 错误码

`CARSIM_TIMEOUT`、`CARSIM_NOT_FOUND`（`Results` 目录不存在）、`CARSIM_ARG_INVALID`、`CARSIM_CANCELLED`。

### 断言

指向一个临时 fixture 的 `Results`（含预置 `Run_test_1` 完整目录）：`includeExisting:true, sinceMs:600000` → 返回 1 条、`runs[0].runId === "Run_test_1"`、`status.stopTime === 10`；空目录 → `CARSIM_TIMEOUT` 且 `detail.candidates` 为数组。

---

## 15. `carsim_export_animation`

**用途**：把一次运行导出成自包含 VSRAP 动画包（可离线分发/交付）。

### 输入

```jsonc
{
  "runId": "Run_moose_fwd50_50",
  "outFile": "C:\\...\\artifacts\\anim\\Run_moose_fwd50_50\\run.vsrap",
  "overwrite": false,
  "timeoutMs": 300000,
  "vsFile": null,
  "skipPreconditions": false         // true：跳过 .vsb 前置检查，直接导出
}
```

### 返回

```jsonc
{
  "ok": true, "outFile": "C:\\...\\run.vsrap", "bytes": 5233100, "exitCode": 0,
  "parPath": "C:\\...\\artifacts\\anim\\Run_moose_fwd50_50\\animator_export.par",
  "warnings": []
}
```

- 内部用 `display:"off"` 生成 `animator_export.par`，再 `VsVisualizer64.exe -vsrap "<outFile>" [-vsrapoverwrite] "<par>"`，**等进程退出**。
- 校验 `outFile` 存在且 `bytes > 0`；`overwrite:false` 且文件已存在 → `CARSIM_IO`（hint：置 overwrite:true）。
- 扩展名非 `.vsrap` → 仅 `warnings`，不阻止。

### 错误码

`CARSIM_NOT_FOUND`（run/vs 缺失）、`CARSIM_PRECONDITION`（缺 `.vsb`/roadAni，`skipPreconditions:true` 可绕过）、`CARSIM_IO`、`CARSIM_GUI_FAILED`（非 0 退出或未产出文件）、`CARSIM_TIMEOUT`。

### 断言

对 `BASE_RUN` 导出：`bytes > 0` 且 `fs.statSync(outFile).size === bytes`；重复调用且 `overwrite:false` → `CARSIM_IO`。

---

## 16. `carsim_gui_status`

**用途**：回答「界面还活着吗」。诊断用，无副作用。

### 输入

```jsonc
{ "verbose": false }        // true 时附完整 CommandLine 与窗口标题
```

### 返回

```jsonc
{
  "ok": true,
  "processes": [{ "name": "CarSim_64.exe", "pid": 41788,
                  "datadir": "C:\\Users\\luozh\\Desktop\\carsim_data",
                  "commandLine": "\"C:\\...\\CarSim_64.exe\" -p ... -min",
                  "windowTitle": "CarSim 2022.1", "startedAt": 1765600000000 }],
  "windows": [{ "pid": 42310, "title": "VS Visualizer" }],
  "browser": { "running": true, "count": 1, "datadirs": ["C:\\...\\carsim_data"] },
  "visualizer": { "running": true, "count": 1 },
  "licenseManager": { "running": false },
  "ps": { "available": true, "exe": "powershell.exe" }
}
```

- 查询方式：PowerShell `Get-CimInstance Win32_Process` + `Get-Process ... MainWindowTitle`，**一次调用拿全部**，UTF-8 JSON 输出，失败不抛栈。
- 无进程时 `ok:true`、`running:false`、数组为空。

### 错误码

`CARSIM_GUI_FAILED`（PowerShell 不可用或输出非 JSON；`detail.stderr`）。

### 断言

无 CarSim 进程时：`ok === true`、`browser.running === false`、`Array.isArray(processes) === true`。

---

## 17. schema 与实现的一致性检查（mcp-dev 必做）

```js
// test/mcp/tools.test.mjs
import { TOOLS, TOOL_COUNT } from '../../src/mcp/tools/index.mjs';
assert.equal(TOOL_COUNT, 17);
assert.deepEqual(TOOLS.map(t => t.name).sort(), EXPECTED_NAMES.sort());  // EXPECTED_NAMES 抄本文 §0 表格
for (const t of TOOLS) {
  assert.ok(t.description.length > 40, `${t.name} description 太短`);
  assert.ok(t.inputSchema && typeof t.inputSchema === 'object');
  assert.ok(!t.inputSchema.signal, 'signal 不得进 schema（由 ctx 注入）');
}
```

额外的契约点（reviewer 会查）：

1. 每个工具 `description` 含「什么时候用」与「写入什么」两句。
2. `carsim_run` 的 `mode`、`carsim_animate` 的 `display`、`carsim_get_params` 的 `source` 必须是 `z.enum`（禁 `z.string()`）。
3. 所有 `runId` 走同一 `z.string().regex(RUN_ID_RE)`。
4. GUI 工具（12–16）必须容忍 `src/gui` 缺失 → 返回 `CARSIM_NOT_READY` + `hint:"先完成 gui-dev 任务或设置 CARSIM_MCP_DISABLE_GUI=1"`。
5. `carsim_status.tools` 与 `TOOL_COUNT` 同源（不得硬编码字面量 17）。
6. `carsim_publish_run.runId` 为必填（不随 `optionalRunId` 放宽），`name` 与 `carsim_open_gui.showName` 共用同一 ASCII 约束（`publishNameSchema`）。

---

## 18. 客户端注册（参考片段，完整步骤见 `docs/INSTALL_MCP.md`）

```jsonc
// DSH / 任意 stdio MCP 客户端
{
  "mcpServers": {
    "carsim": {
      "command": "node",
      "args": ["C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\bin\\carsim-mcp.mjs"],
      "env": {
        "CARSIM_PROG_DIR": "C:\\Program Files (x86)\\CarSim2022.1_Prog",
        "CARSIM_DATA_DIR": "C:\\Users\\luozh\\Desktop\\carsim_data",
        "CARSIM_MCP_ARTIFACTS": "C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\artifacts"
      }
    }
  }
}
```

验证：`initialize` → `tools/list`（应得 17 个）→ `carsim_status` → `carsim_run`（headless，基线 run）→ `carsim_read_results`。

---

## 19. `carsim_publish_run`

**用途**：把派生 run 发布成 CarSim 库（`DATADIR\Runs\`）里**界面可见**的 Run Control 数据集（Category=Agent），以及该 run 依赖的 workDir 参数副本（Vehicle/Procedure/Road 等递归发布）。什么时候用：Agent 改完参数跑完或跑前，想让结果在 CarSim 界面 Data Libraries 里直接打开/对比；或给 `carsim_open_gui(showRunId)` 铺路。写入：新 Run Control 为 `DATADIR\Runs\Run_<uuid>.par`（`id = "Run_" + crypto.randomUUID()`，不覆盖原数据集），依赖副本递归写到各自原目录下的 `<原前缀>_<uuid>.par`（`<prefix>` 只用于依赖目录，不用于新 Run Control 的 id）；幂等清单为 `cfg.workDir\runs\<runId>\published.json`（默认 `%LOCALAPPDATA%\carsim-mcp\runs\<runId>\published.json`，**不在** `artifacts\`；已发布过同名则幂等返回旧结果）。实现见 `src/core/library.mjs` 的 `publishRunToLibrary` / `publishUnderLock`。归属 core/library（`publishRunToLibrary`），MCP 侧是薄适配。

### 输入

```jsonc
{
  "runId": "Run_xxx",      // 必填，^Run_[A-Za-z0-9_.-]{1,76}$
  "name": "Agent 50 km/h", // 可选；ASCII 可打印 1..160，非全空白，不含反引号；省略默认 "Agent <runId>"
  "datadir": null          // 可选；覆盖 cfg.datadir
}
```

- `name` 同名幂等键：同 `name` 已发布且文件仍在 → 直接返回旧结果、不写盘。
- 幂等清单位置：`cfg.workDir\runs\<runId>\published.json`（默认 `workDir = %LOCALAPPDATA%\carsim-mcp`），**不是** `artifacts` 目录。
- 并发：同一 `runId` 的发布由 `runs\<runId>\publish.lock` 发布级互斥锁串行化（拿锁后重读清单再判幂等），同名并发不会产出重复数据集。
- 不在 `signal` 之类的字段里做文章（取消走 MCP 请求取消 / `timeoutMs` 注入）；不接受未知字段（zod strict → `CARSIM_ARG_INVALID`）。

### 返回

```jsonc
{
  "ok": true,
  "name": "Agent 50 km/h",
  "runDataset": { "id": "Run_<uuid>", "path": "C:\\...\\Runs\\Run_<uuid>.par",
                   "relPath": "Runs\\Run_<uuid>.par", "library": "CarSim Run Control",
                   "category": "Agent", "dataSet": "Agent 50 km/h", "fileId": "Run_<uuid>" },
  "datasets": [ { "...同 runDataset 结构...", "sourceOverride": "路径或 null", "original": "原数据集 id 或 null" } ],
  "warnings": []           // 如「PARSFILE 指向数据库外的绝对路径，未改写」等，不阻断发布
}
```

- 返回体与 core `publishRunToLibrary` 的返回**同构**；MCP 只做 `{ok:true, name, runDataset, datasets, warnings}` 的显式挑选后透传（`datasets` 缺省补 `[]`，`warnings` 缺省补 `[]`）。
- `runDataset.id` 的取值是 `Run_<uuid>`（`publishUnderLock` 里 `runIdNew = \`Run_${crypto.randomUUID()}\``），与 `runDataset.fileId` 相同；`dataSet` 即入参 `name`。实测形如 `Run_808003e1-916d-48ed-9d50-6321cf7e053e`。
- 原 run 文件与其依赖的原始数据集**一个字节都不改**（新 id 写新文件）。
- 发布后的 `runDataset.id` 直接可作为 `carsim_open_gui(showRunId)` 的等价物用（`open_gui` 内部就是先 publish 再 prepareGui）。

### 错误码

- `CARSIM_ARG_INVALID`：`runId` 缺失/不匹配正则；`name` 非 ASCII、含反引号、全空白、超过 160 字符；未知字段。
- `CARSIM_NOT_FOUND`：`datadir` 不存在；`runId` 对应的 `Runs\<runId>.par` 缺失；发布依赖的 workDir 参数文件找不到（直传 core 的 `detail`）。
- `CARSIM_IO`：发布目标文件已存在（提交前校验拒绝覆盖，重试发布即重新分配新 uuid）或写盘失败。
- `CARSIM_NOT_READY`：`src/core/library.mjs` 尚未交付或被禁用。
- 任何失败都是 `isError:true` + `{ok:false, code, message, hint, detail?}`，进程不崩；校验阶段失败不写任何文件（全部内容先在内存算好）；提交阶段任一步失败（含清单写）都会回滚删除本次新建的 uuid 文件。

### 已知限制

- **同一 `runId` + 同一 `name` 是幂等的**：第二次命中 `published.json` 里仍有效的条目，直接返回旧结果（同一个 `runDataset.id`）、不写盘。因此**改过参数后要换一个 `name` 再发布**，否则界面里看到的仍是旧的发布副本（实测：同一 run 用两个 name 会各建一个数据集）。
- **`name` 过长在 CarSim 界面下拉里会被截断**：`name` 会原样写进 `#DataSet`，在 GUI 数据选择下拉中显示长度有限，建议 `name` 保持简短（如 `Agent 50 km/h` 这类 ≤ 20 字符）。
- 不同 `runId` 使用同一个 `name` 会各发布一套同名数据集（库中会出现重名）。

### 断言

`carsim_publish_run({runId:"Run_moose_fwd50_50", name:"Agent 50 km/h"})` → `ok:true`、`runDataset.category === "Agent"`、`runDataset.id` 匹配 `^Run_[0-9a-f-]{36}$` 且等于 `runDataset.fileId`、新文件在 `DATADIR\Runs\`、原 `Runs\Run_moose_fwd50_50.par` 内容不变；同参数再调一次返回同一个 `runDataset.id`（幂等）。参数非法（如 `name:"中文名"`）→ `isError:true`、`code:"CARSIM_ARG_INVALID"`、不触达 core。`tools/list` 里该工具 `inputSchema.required` 恰为 `["runId"]`。
