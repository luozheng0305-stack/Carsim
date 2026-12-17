# T6 代码审查报告：MCP 协议正确性 / 契约一致性 / 安全健壮性 / 可用性

- 审查人：reviewer（team carsim-mcp，task t6，attempt `e6fe58da-b4a5-46ba-b911-9c680b237c32`）
- 审查时间：2026-12-13 22:05 – 23:35（Asia/Shanghai）
- 审查对象：`src/mcp/**`、`src/index.js`、`bin/carsim-mcp.mjs`、`package.json`，契约基线 `docs/TOOL_SPEC.md`（v1.0，869 行 / 33,686 B，2026-12-13 23:02）
- 只读审查：未修改他人代码；本报告为唯一写入文件。为取证真实跑了一次 headless 仿真，产物 `C:\Users\luozh\Desktop\carsim_data\Runs\Run_review_t6.par` + `Results\Run_review_t6\`，保留作为证据。

> **状态注（2026-12-15，t23 后追加）**：本报告是 t6 快照（当时 16 个工具），文中计数保留原样。
> 2026-12-15 t23 新增 `carsim_publish_run`（headless 写入类，TOOL_SPEC §19）与 `carsim_open_gui`
> 的 `showRunId`/`showName`，当前共 **17** 个工具；E1/E7 的协议结论仍成立（重跑 handshake：
> 17 工具、11 断言、3283 ms）。R1–R22 的修复状态见 `docs/USAGE.md` §5。
## 0. 结论

**verdict = pass（blocker 0）**，按任务约定「无 blocker 才判通过」。

| 严重度 | 数量 | 含义 |
|---|---|---|
| blocker | 0 | 没有阻断验收路径的问题：客户端能 initialize/tools/list，能用真实调用驱动一次 CarSim 无 GUI 仿真并读回通道数值 |
| high | 2 | 应在收尾前修：R1（顶替 DATADIR 根 simfile 属无效动作且污染共享状态）、R2（外层 deadline 与内部超时同值，锁提前释放） |
| medium | 7 | 契约/健壮性缺口，不阻断主流程（R3–R9） |
| low | 13 | 文档漂移、可用性、日志噪声（R10–R22） |

**审查时点的仓库级测试状态（重要）**：`node --test` 在 23:28 为 tests 278 / pass 269 / fail 4 / skip 5，4 个失败全在 `test/cosim/**`（`collectCosimResults`、`parseSelftestOutput`、`mirrorJobArtifacts`）。同一 20 分钟窗口内测试数从 239 涨到 278、失败集合换了一轮（22:57 曾是 `test/core/simfile.test.mjs` 失败，23:01 单跑自愈），`src/core/params.mjs` mtime 23:18、`test/core/params.test.mjs` 23:09 —— 属队友**正在写入**的模块，不是本审查对象（`src/mcp`）的缺陷。MCP 层自身的 `node --test "test/mcp/*.test.mjs"` 为 **30/30 全绿**，握手脚本 11/11 通过。建议 captain 在 cosim 组收尾后重跑一次全量作为最终门禁。

## 1. 审查方法与实测证据

全部命令在项目根 `C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP` 执行（中文路径 + 空格路径均正常）。

| # | 命令 / 调用 | 结果 |
|---|---|---|
| E1 | `node test/mcp/handshake.mjs` | 11 项断言全过，5029 ms；`protocolVersion=2024-11-05`、`serverInfo={name:"carsim-mcp",version:"0.1.0"}`、`tools=16`（顺序与 TOOL_SPEC §0 表一致）；`carsim_status` ok、`product.version=2022.1`、dataDir 存在；未知工具与未声明参数 → `isError:true` + `CARSIM_ARG_INVALID`；`interactiveDriver:"com"` → `CARSIM_UNSUPPORTED`；错误之后 status 仍可用 |
| E2 | `node --test "test/mcp/*.test.mjs"` | tests 30 / pass 30 / fail 0，4326.94 ms |
| E3 | `callTool('carsim_run',{runId:'Run_moose_fwd50_50',newRunId:'Run_review_t6',set:{tstep:0.001},timeoutMs:240000})` | `isError:false`，墙钟 680 ms、`durationMs:622`、`exitCode:0`、`status.stopReason:"Stop time reached"`、`rtime:0.0191434`、`logTail` 有 "Computational time ratio"；派生 par 第 5 行 `tstep 0.001`（base 为 `0.0005`），`LastRun.csv` 202 行（201 数据行，符合 10 s / 0.001 s / iprint 50）；`simfilePath` 指向 `artifacts\sim\Run_review_t6\simfile.sim`（正确，不是 DATADIR 根） |
| E4 | `callTool('carsim_read_results',{runId:'Run_review_t6',channels:['Time','Vx','Ay'],maxRows:3})` | `totalRows:201`、`rows:3`、`stride:100`、`time:[0,5,10]`、`Vx:[50,36.02899301381,26.37266884727]`、`Ay:[1.921665464022e-24,-0.4653704139808,-0.2347429521403]`、`stats.Vx={min:24.06964497904,max:50,mean:36.13042731079}`；`truncated:true`（行数抽样标记） |
| E5 | `callTool('carsim_read_results',{runId:'Run_review_t6'})`（不给 channels） | 实际只回 `channels:1`（仅 Time）、`rows:201`、无 warning → 见 R3 |
| E6 | `callTool('carsim_set_params',{runId:'Run_moose_fwd50_50',target:'run',set:{tstep:0.002},dryRun:true})` | `changes[0]={name:"tstep",from:"0.0005",to:"0.002",lineNo:5}`、`diff:"tstep: 0.0005 -> 0.002"` → 见 R10 |
| E7 | stdio 探针：写入一行 `not-json-at-all` 后继续 `tools/list` | 服务器存活，仍返回 16 个工具（SDK 丢弃坏行，未污染 stdout） |
| E8 | `tools/call` 缺 `name` / `arguments` 传字符串 | JSON-RPC `-32603`，`message` 是 Zod issues **数组**（非字符串）→ 见 R4 |
| E9 | 未注册方法 `bogus/method` | JSON-RPC `-32601`（正确）；随后 `carsim_status` 仍 ok |
| E10 | 跑完后读 `<DATADIR>\simfile.sim` | 仍为 `ROOT_FILE_NAME Run_moose_fwd50_50` / `INPUT ...Run_moose_fwd50_50.par`（还原成功） → 但 R1 的副作用与误报告警成立 |

stdout 纯净性：`bin/carsim-mcp.mjs:27-31` 把 `console.log/info/warn/debug` 全部改道 stderr，`src/mcp/log.mjs` 只写 stderr（+ 可选 `artifacts\logs\mcp-server.log`），E1/E7 的逐行 JSON 解析零失败。

## 2. Findings

### 2.1 high

#### R1 · high · `src/mcp/tools/run.mjs:351`（相关 `:44-48`、`:346-348`、`:354`；对照 `src/core/solver.mjs:206-219`）
**问题**：`carsim_run` 在调求解器前把本次 simfile 顶替到 `<DATADIR>\simfile.sim`：
```js
const staged = stageRootSimfile(cfg, simfilePath, runId, warnings);   // run.mjs:351
res = await solver.runSolver(cfg, { simfilePath: staged.simfilePath, runId, timeoutMs, signal: ctx.signal }); // :354
```

<!-- status-note: t18 -->
> **状态（2026-12-14 t18 已执行：函数与选项均已删除）**——上面 `:47` 的 `stageRootSimfile(...)` 调用与
> `src/core/solver.mjs` 的 `stageRoot` 选项均已从代码中移除，现存只有 `solver.mjs:177` 一行说明注释。

但 core 侧 `const sandbox = opts.sandbox !== false && !opts.stageRoot;`（`solver.mjs:211`）默认成立，`cwd` 被设为沙箱根（`:214-216`），求解器读的是**沙箱根里的 simfile.sim**；`src/core/sandbox.mjs` 也没有「junction 失败就退回 DATADIR cwd」的分支。因此这次顶替对求解器**毫无作用**，只带来三个副作用（2026-12-14 t18 已执行：`stageRootSimfile` 函数与 `runSolver` 的 `stageRoot` 选项均已删除，下文的 `opts.stageRoot` 已不存在）：
1. 违反 TOOL_SPEC §6「默认落 artifacts，**不污染 DATADIR 根**」，也与同包 `carsim_build_simfile` 自己的描述矛盾（`src/mcp/tools/simfile.mjs:33`）；
2. 每次 headless run 都往 `warnings` 里塞一条假信息（E3 实测）：`"求解器只读 cwd\\simfile.sim：已临时顶替 DATADIR 根 simfile.sim，跑完自动还原。"` —— Agent 会据此以为根 simfile 被改过；
3. 写共享状态 + 备份/还原窗口：进程被强杀（`taskkill /T /F`、OOM、Ctrl-C 两次）时根 simfile 会停留在**本次 run** 的内容，之后任何走「DATADIR 根 simfile」的路径（GUI 手跑、`carsim_run` 不传 runId 的分支）都会拿到别人的 run。
**修复建议**：删掉 `stageRootSimfile` 调用与函数（`run.mjs:44-83`），直接 `solver.runSolver(cfg, { simfilePath, ... })`；`stageRoot` 只保留给 `build_simfile writeRootSimfile:true` 那种显式语义。若确要支持 `stageRoot`，让 `carsim_run` 通过参数显式选择并保留互斥锁。
（2026-12-14 t18 已执行：函数与选项均已删除）

#### R2 · high · `src/mcp/dispatch.mjs:116-127` + `:145-153`（同值来源：`run.mjs:182` / `:350`；`gui.mjs:168` / `:175`；`gui.mjs:207` / `:244`；`src/core/solver.mjs:236-239`）
**问题**：外层 deadline 与工具内部子进程超时取**同一个数**：
```js
const deadlineMs = opts.timeoutMs ?? (typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined) ?? tool.timeoutMs; // dispatch.mjs:116-119
```
- `carsim_run`：外层 = `tool.timeoutMs` 600000（`run.mjs:182`），内层 = `args.timeoutMs ?? cfg.runTimeoutMs ?? 600000`（`run.mjs:350`）；
- `carsim_watch_results` / `carsim_export_animation`：外层 300000（`gui.mjs:168`/`:207`），内层 `args.timeoutMs ?? 300000`（`gui.mjs:175`/`:244`）。

外层计时器先启动，因此**必然先触发**：调用方拿到的是通用的 `CARSIM_TIMEOUT`（`deadline.mjs`，只带 `{tool,timeoutMs}`），而工具精心准备好的 `detail:{runId,artifacts,logTail,parPath,simfilePath}`（`run.mjs:383-388`）全部丢失。更糟的是 `finally` 立刻释放 DATADIR 锁（`dispatch.mjs:145-153`），而 `solver.mjs:236-239` 的 `void killTree(child.pid)` **没有被 await**，下一个 run 可能在求解器还没退干净时拿到槽位（与 `CARSIM_BUSY` 的设计意图相悖）。
**修复建议**：`deadlineMs = innerTimeout + grace`（≥ 5000 ms），或让工具不设内层 timer、只依赖 `ctx.signal`；若保留内层 timer，则在 `runSolver` 返回前 `await killTree(...)`，确保进程树退出后才释放锁。

### 2.2 medium

#### R3 · medium · `src/mcp/tools/results.mjs:56`（+ `src/core/results.mjs:186`）
**问题**：TOOL_SPEC §8 写 `"channels": null // null=所有通道`，实现两层都退化成只要 `Time`：`channels: args.channels || undefined` → core `:186` `: ['Time']`。E5 实测 201 行只回 1 个通道，且**没有 warning**。Agent 按 spec 省略 channels 会以为「这车只有 Time 一条曲线」。
**修复建议**：core 层把「未指定」判为全列（`header.slice(1)`），并在 `warnings` 里注明通道数与 `includeColumns` 用法；MCP 层保持透传。

#### R4 · medium · `src/mcp/server.mjs:70-79`
**问题**：覆盖 `CallToolRequestSchema` 后，请求体仍先被 SDK 用严格 schema 校验，`tools/call` 缺 `name` 或 `arguments` 非对象时返回 JSON-RPC **-32603**（内部错误）且 `message` 是 Zod issues 数组（E8 实测）。这违反包内不变量「`tools/call` 的失败一律落在 result 信封（`isError:true` + `CARSIM_ARG_INVALID`）」，也违反 JSON-RPC 语义（参数错误应为 -32602，且 message 必须是字符串）。部分客户端会把数组 message 直接渲染成 `[object Object]`。
**修复建议**：用宽松 schema 注册（`z.object({name:z.string().optional(), arguments:z.record(z.any()).optional()})`）后在 handler 内校验，返回 `isError:true` + `CARSIM_ARG_INVALID`；或至少 ± 把错误映射为 `-32602` + 字符串 message。

#### R5 · medium · `src/mcp/tools/run.mjs:172`
**问题**：`keepBrowser: z.boolean().nullish()` 声明在 schema 里，handler 全文**从未读取**（`grep keepBrowser` 只命中声明行）。TOOL_SPEC §7 明确承诺「mode=browser-license 结束后是否保留浏览器」。Agent 传 `keepBrowser:true` 会被静默忽略 —— 参数存在但无效，比不声明更危险（Agent 会以为浏览器还开着）。
**修复建议**：实现（browser-license 结束时按开关决定是否 `closeBrowser`），或先从 schema/文档删除。

#### R6 · medium · `src/mcp/locks.mjs:142-166`（+ `:56-62`、`:66-67`、`:177-181`）
**问题**：`openSync(file,'wx')` 成功后到 `writeSync` 之间有窗口，另一进程在 `:145 readSlot(file)` 读到**空文件** → `readSlot` 的 `JSON.parse` 抛错返回 `null`（`:56-62`）→ `isStale(null)` 因 `if (!info || typeof info !== 'object') return true`（`:66-67`）判定「陈旧」→ `unlinkSync` 删掉**活锁** → 两个进程各持一槽同时跑求解器。DATADIR 级互斥在这种竞态下失效。
**修复建议**：先写临时文件 `<file>.<pid>.tmp` 再 `link`/`rename` 成 `.lock`（原子完成），或 `isStale` 对「空文件且 mtime < 5 s」返回 `false`（视为正要写入）。

#### R7 · medium · `src/mcp/tools/run.mjs:369-376` + `:402-412`
**问题**：`Results\<runId>` 不存在时用 `newestRunDir(cfg, started)`（`:105-116`，判据 `mtime >= sinceMs-2000`）认领「最新目录」，可能认到**别人**的产物（如人工 GUI 跑的 run），并把它的 `artifacts` 当本次结果返回；紧接着 `purgeOnSuccess===true` 会对该目录 `rmSync(...,{recursive:true,force:true})`（`:402-407`），**删掉不是本次产生的结果**。守卫条件只有 `args.set || args.newRunId`。
**修复建议**：`newestRunDir` 要求目录 mtime ∈ `[started, now]` **且** 对应 `Runs\<runId>.par` 的 mtime 同样新（或干脆只在本进程有 `newRunId` 时兜底）；`purgeOnSuccess` 只允许删本次 `newRunId` 明确对应的目录。

#### R8 · medium · `src/mcp/tools/params.mjs:144-145`
**问题**：`return { ..., params, entries: params, }` —— 同一数组序列化两遍，响应体积翻倍（宽表 + `limit:200` 时轻易顶到 48 KB 落盘阈值），而 TOOL_SPEC §4 只定义 `params`。客户端还可能以为 `entries` 是「全量、params 是截断后的」而误用。
**修复建议**：删 `entries`，或让 `entries` 承载真正的全量（`entries`=matched 全量 + `params`=截断）并在 spec 里写明。

#### R9 · medium · `src/mcp/tools/cosim.mjs:78`
**问题**：`ports: res?.ports || { in: 6, out: 28 }` —— `CompiledPortWidths` 取不到时凭空补 6/28，而 TOOL_SPEC §10 要求此时「回退 simfile PORTS_* **并加 warning `ports-from-simfile`**」。该 warning 没有产生，调用方无法区分「编译期真值」与「硬编码兜底」。
**修复建议**：兜底时从 simfile 解析 `PORTS_IMP/PORTS_EXP` 并 push `ports-from-simfile` warning；两者都拿不到则报 `CARSIM_NOT_READY`（联合仿真对端口敏感，宁失败勿伪装）。

### 2.3 low

| ID | file:line | 问题 | 修复建议 |
|---|---|---|---|
| R10 | `src/mcp/tools/params.mjs:249` | `dryRun` 的 `diff` 是 `tstep: 0.0005 -> 0.002`（E6 实测），TOOL_SPEC §5 期望 `-SPEED_TARGET_CONSTANT 50\n+SPEED_TARGET_CONSTANT 30` 形式；非 dryRun 走 `result.diff`（core 生成），两种格式又不一致 | 统一由 core 的 diff 生成器输出（`-`/`+` 行），MCP 层不再自拼 |
| R11 | `src/mcp/tools/gui.mjs:59` | `datadir: args.datadir ?? null`，TOOL_SPEC §12 说「入参回显，缺省时取 `cfg.datadir`」；同时又多出一个未文档化的 `effectiveDatadir` 字段 | 返回 `datadir: args.datadir ?? cfg.dataDir`，删除或补文档 `effectiveDatadir` |
| R12 | `src/mcp/tools/gui.mjs:292` | 默认 `ps = { available:true, exe:'powershell.exe' }`，TOOL_SPEC §16 示例为 `"exe":"pwsh"`；实际探测结果会覆盖，但缺省值/regex 不一致易误导 | 文档与实现取其一（推荐探测后回填真实 exe） |
| R13 | `src/mcp/tools/gui.mjs:90-96`、`:210-215` | `animate`/`export_animation` 同时给 `runId`+`vsFile` 不报 `ARG_INVALID`（spec §13 声明互斥），而是静默优先 `vsFile`（`:115-124`、`:235-238`） | 顶部加 `requireExactlyOne(args,['runId','vsFile'], ...)`，与 spec 对齐 |
| R14 | `src/mcp/tools/sweep.mjs:15` vs `:36` | `pointEdits` 的错误提示教用户写 `{"set":{...}}`，但 schema 是 `z.array(recordSchema)`（扁平对象）且 `.strict()`，`{set:{...}}` 必被拒 → 提示与实现自相矛盾，`:64` 的 `{set: pointEdits(...)}` 说明内部才用 `set` 包装 | 提示改为 `{"SPEED_TARGET_CONSTANT":30}`；或 schema 接受 `{set:{...}}` 双形态 |
| R15 | `src/mcp/modules.mjs:27` | `if (!abs.startsWith(root))` 前缀比较：`C:\...\CarsimMCP-evil` 能通过；Windows 大小写差异也可能误判越界 | 用 `path.relative(root, abs)` 且不以 `..` 开头 + `toLowerCase()` 比较 |
| R16 | `src/mcp/artifacts.mjs:18-23` | `sanitize` 只保留 `[A-Za-z0-9_.-]`，中文 runId（如 `Run_横向控制`）全部折叠成 `Run____`，仅靠毫秒时间戳区分；`preview`/`note` 又提示用户去 `artifactPath` 找，跨语言名易混淆 | 保留 `\u4e00-\u9fff`，或统一改用 `runId` 的 hash 前缀 |
| R17 | `src/mcp/dispatch.mjs:140` | 日志 `artifact=${out.artifactPath}`：当 `truncated` 由「行数抽样」触发而**无** `artifactPath` 时打印 `artifact=undefined`（E4/E5 的 stderr 实证） | 仅当 `out.artifactPath` 存在时拼接该段 |
| R18 | `src/mcp/tools/results.mjs:84-86` | `includeColumns:true` 返回 `columns: {channels:[...], count, csvPath}`（对象），TOOL_SPEC §8 措辞是「列名清单」；按数组消费的客户端会拿到对象 | 文档写清对象结构，或返回 `columns: string[]` + 另给 `columnCount` |
| R19 | `src/mcp/tools/run.mjs:428` | `overrides: derived.overrides \|\| []`：`target:"run"` 时 core 恒为 `[]`（真正改动在 `derived.changes`/`diff`）；E3 明明改了 `tstep`，信封里却看不出改了什么 | 信封增加 `changes`（或 `diff` 摘要），或在 `overrides` 里同时列出被改的行 |
| R20 | `docs/TOOL_SPEC.md:376`、`:466`、`:518`、`:565` vs `:836` | 四个输入示例里写了 `"signal": null`，而 §17 断言 `assert.ok(!t.inputSchema.signal, ...)`；实现正确（schema 无 signal），文档自相矛盾 | 从输入块删除 `signal`，在 §0.2 说明「取消由客户端 signal 注入，不进 schema」 |
| R21 | `docs/TOOL_SPEC.md:276`、`:368` vs `src/mcp/tools/params.mjs:151`/`:260`、`run.mjs:271` | 示例值 `"target": "procedure"` 会被读作默认值，实现默认 `'run'`（`run.mjs:199` 还会为此发 warning） | 文档写明「默认 `run`」，或实现改为默认 `procedure` |
| R22 | `src/mcp/tools/params.mjs:153-158`、`src/mcp/tools/gui.mjs:196-238` | `target:"file"` / `outFile` / `read_par path` 接受任意绝对路径，无 DATADIR 约束（可读写 `C:\Windows\...`） | 属设计取舍；建议在 description 注明「接受任意绝对路径」，并对 `outFile` 的父目录做存在性/可写 check |

### 2.4 通过项（抽样，均有证据）

- **工具集合与命名**：16 个工具、名称与顺序与 TOOL_SPEC §0 表一致（E1）；`TOOL_COUNT` 与 `carsim_status.tools` 同源（test 断言通过）。
- **inputSchema 合法性**：16 个 schema 均 `type:"object"`、`additionalProperties:false`、无 `signal`；`required` 只有 `carsim_run_sweep.points` 与 `carsim_export_animation.outFile`；`carsim_run.mode`/`animate.display`/`get_params.source` 均为 `z.enum`（§17 要求）。
- **错误码集合**：`src/mcp/errors.mjs` 的 14 个 `CARSIM_*` 与 TOOL_SPEC §0.4 完全一致，每个码都有 `hint`。
- **协议生命周期**：`initialize` 返回 `capabilities.tools={listChanged:false}` 与 `serverInfo`；坏 JSON 行、未知方法、业务失败都不影响后续请求（E7–E9）。
- **真实运行链路**：改参数（`tstep 0.0005→0.001`）→ 跑（622 ms，`exitCode 0`）→ 读（201 行、`Vx`/`Ay` 数值与 stats）全通（E3/E4）。
- **48 KB 落盘机制**：`result.mjs` 的 `spillPayload` + `dispatch` 兜底两层截断齐全，单测覆盖；`preview/summary` 白名单键设计合理。
- **子进程清理**：solver / matlab 超时与 abort 都走 `killTree`（`taskkill /T /F`），MATLAB 轮询目录超时也会 kill。
- **流式读 CSV**：`core/results.mjs` 用 `readline` 逐行解析 + `sampleIndices` 抽样，2.9 MB CSV 不整文件入内存；`stats` 走全量行而非抽样行。

## 3. 覆盖与未覆盖

已覆盖：协议层（stdio、initialize、tools/list、tools/call、通知忽略、坏输入）、工具层（16 个工具的 schema 与 handler 主体）、核心层的 solver/sandbox/results/derive/simfile 与 MCP 的交互面、锁与产物落盘、真实 headless 运行。

未覆盖（留给对应 owner 的验收）：
- GUI 工具的真实窗口/动画路径（VS Browser、VS Visualizer、vsrap 导出）——由 T8 的 `artifacts/gui-verify/REPORT.md` 证据背书，本审查只看了代码契约；
- `carsim_run_sweep` 并发（`concurrency>1`）与 `maxParallelRuns` 的实际互斥行为（需多进程实测）；
- `carsim_run_cosim` 端到端（该模块当时正在开发、单测红）；
- `carsim_watch_results` 长时间轮询的内存增长。

## 4. 给 captain 的建议（按优先级）

1. 修 R1、R2 —— 两者都在 `carsim_run` 的关键路径上：一个是无效且污染共享 DATADIR 的动作 + 误导性 warning，一个是超时边界上锁提前释放。改动量都很小（删 30 行 / 加 grace 与 `await killTree`）。
2. R3（`channels:null` 语义）优先于其他 medium：它直接让「读通道数值」这个主验收路径静默返回不全的数据。
3. R5（`keepBrowser` 死参数）、R9（cosim 端口兜底）属「承诺了但没做」类缺陷，建议在各自模块收尾时一并处理。
4. 其余 low 多为文档漂移（R10/R20/R21）与可用性（R11/R18/R19），可在文档定稿轮集中清理。
5. cosim 组收尾后重跑 `node --test`；本报告的 pass 不含对 `test/cosim/**` 现有红项的豁免。
