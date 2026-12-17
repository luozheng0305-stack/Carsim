# 示例清单（怎么跑、看到什么算成功）

所有示例都用**绝对路径 + 引号**，先固定工作目录：

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"
```

| # | 路径 | 干什么 | 耗时 | 需要 GUI |
|---|---|---|---|---|
| 1 | `examples\cosim-hello\run_cosim.mjs` | CarSim↔Simulink 联合仿真一条命令跑通（建模型 + 跑 + 回结果） | 首次 3–10 min，之后 1–2 min | 否 |
| 2 | `test\mcp\handshake.mjs` | MCP 协议握手验收：17 工具（t23 起）、`carsim_status`、错误路径 | ~4 s | 否 |
| 3 | `test\mcp\cosim-e2e.mjs` | 联合仿真端到端断言（走 MCP 层，真实 MATLAB） | 5–10 min | 否 |
| 4 | `test\mcp\gui-e2e.mjs` | 界面/动画端到端（真桌面，复用已开的 CarSim） | ~30 s | 是 |
| 5 | `artifacts\gui-verify\preflight-smoke.mjs` | 动画前置校验：好 run 放行、坏 run 秒级拦下 | < 1 s | 否 |
| 6 | `artifacts\gui-verify\export-e2e.mjs` | 真实导出 `.vsrap`（ASCII 暂存 + 产物/日志判据） | ~11 s | 是（拉起 Visualizer） |
| 7 | 本文件 §7「自己写脚本」 | 用 `src/index.js` 的 `callTool` 直接调工具，不过 stdio | — | 否 |
| 8 | 本文件 §9「发布到界面」 | 改参数跑一次 → `publish_run` → `open_gui({showRunId})` | ~3 s + 首次索引 30–60 s | 是 |

单个 MCP 工具的最小用法（改参数跑一次 + 读通道）见 [`USAGE.md`](./USAGE.md) §1；
注册到客户端见 [`REGISTER.md`](./REGISTER.md)。

---

## 1. `examples\cosim-hello\run_cosim.mjs` —— 一键联合仿真

**做什么**（源码里的三步）：

1. `buildModel()` 生成/复用 `models\carsim_cosim.slx`：
   `In1..In6 → Mux(6) → CarSim S-Function → Demux(28) → Terminator ×28`，定步长 0.001；
2. `runCosim()` 派生 IO 通道数据集与 `simfile.sim`，把任务暂存到
   `%LOCALAPPDATA%\CarsimMCP\stage\cosim_example_run`，调 MATLAB 子进程 `sim()`；
3. 从 CarSim 自己写的 `LastRun.csv` 回读，打印 `rows / channels / samples`，并把结果镜像回
   `artifacts\cosim\cosim_example_run\`。

**怎么跑**：

```powershell
# 默认 stopTime 0.5 s
node examples\cosim-hello\run_cosim.mjs

# 指定时长 + 强制重建模型
node examples\cosim-hello\run_cosim.mjs --stop 1 --rebuild
```

**期望输出**（形状固定；数字是 `--stop 1` 的合理值，机器不同会略有差异）：

```
[1/2] 构建模型 …
  ok=true model=C:\...\CarsimMCP\models\carsim_cosim.slx
  block=carsim_cosim/Mux6 ports=6进/28出 fixedStep=0.001 reused=false
[2/2] 运行联合仿真（stopTime=1s）…
  ok=true status=completed verdict=success
  rows=41 channels=674 t0=0 t1=1 rtime=null
  samples: Vx=49.9079 Vy=0.0000 AVz=-0.0000 Ay=0.0000 Beta=0.0000 Steer_SW=0.0000 Time=1.0000
  csv=C:\...\artifacts\cosim\cosim_example_run\Results\LastRun.csv
  carsim log=C:\...\artifacts\cosim\cosim_example_run\Results\LastRun_log.txt
  matlab exit=-1073740940 (teardown 崩溃码 -1073740940 属已知可容错路径)
  wall=98.3s jobDir=C:\Users\luozh\AppData\Local\CarsimMCP\stage\cosim_example_run
  warning: 工作目录含非 ASCII 字符，已自动暂存到 ASCII 根…

成功：CarsimMCP\models\carsim_cosim.slx 跑出 41 行 × 674 列。
```

**判成功**：末行以 `成功：` 开头，`ok=true`，`rows = stopTime/0.025 + 1`（默认 `iprint 25`），
`channels = 674`（CarSim 全量通道，不是 29——29 是 Simulink 端口数，已被故意接 Terminator）。

**退出码**：`0` 成功 / `1` 失败（脚本 `process.exit(r.ok ? 0 : 1)`）。

**注意**：`samples` 里的 `Vy/AVz/Ay/Beta` 在开环直行工况下是 1e-17 量级（就是 0），
这不是没跑起来——看 `Vx≈50`（km/h）就知道求解器在动。

**实测（`--stop 0.2`）**：`rows=9 channels=674 t1=0.2 wall=67.2s`，
`Vx` 从 50 降到 49.9079（0.2 s 内自然减速）。

---

## 2. `test\mcp\handshake.mjs` —— 协议握手验收

**做什么**：不依赖 MCP SDK，手写 JSON-RPC：`initialize` → `tools/list` → `tools/call`，
外加 4 个错误路径（未知工具、未声明参数、`interactiveDriver:"com"`、错误后仍存活）。

```powershell
node test\mcp\handshake.mjs
```

**实测输出**（原文，耗时 3762 ms）：

```
carsim-mcp stdio 握手验收
  ✓ initialize 返回 serverInfo.carsim-mcp
  · protocolVersion=2024-11-05 server=carsim-mcp@0.1.0
  ✓ tools/list 返回 16 个工具
  ✓ 工具名集合与 docs/TOOL_SPEC.md 完全一致
  ✓ 每个工具都有 description 与 object 型 inputSchema
  · tools=16（carsim_status,carsim_list_datasets,...,carsim_gui_status）
  ✓ tools/call carsim_status 成功
  ✓ status.ok=true 且 tools===16 且 version=2022.1
  · progDir=C:\Program Files (x86)\CarSim2022.1_Prog
  · dataDir=C:\Users\luozh\Desktop\carsim_data（存在=true）
  ✓ 未知工具返回 isError + CARSIM_ARG_INVALID
  ✓ 未知工具走结构化结果而非 JSON-RPC error / 空回复
  ✓ 未声明参数被拒绝（CARSIM_ARG_INVALID）
  ✓ carsim_run interactiveDriver:"com" → CARSIM_UNSUPPORTED
  ✓ 错误之后服务器仍然存活（status 可再调用）

握手验收通过：11 项断言，耗时 3762 ms
```

> 上面是 **2026-12-14 t5 快照**（当时 16 个工具）。2026-12-15 t23 新增 `carsim_publish_run` 后
> 重跑同一脚本（3283 ms）：`✓ tools/list 返回 17 个工具`、`· tools=17（…,carsim_gui_status,carsim_publish_run）`
> （`carsim_publish_run` 排在末尾）、`✓ status.ok=true 且 tools===17`；断言条数仍是 11。

失败时抛 `AssertionError` 并退出码 1；`node --test test/mcp` 里也会把它当用例跑一遍。

---

## 3. `test\mcp\cosim-e2e.mjs` —— 联合仿真端到端（走 MCP 层）

**做什么**：`carsim_build_cosim_model` → `carsim_run_cosim` → 断言模型落盘、
`samples` 非空且有限、CSV 可回收。

**三重门禁**（看源码注释，别以为是坏了）：

1. `src\cosim\index.mjs` 不存在 → **skip**（未交付时自动让路）；
2. 未设 `CARSIM_E2E=1` → **skip**（真实 MATLAB 编译 5–10 分钟，不能拖累默认测试）；
3. 设了 `CARSIM_E2E=1` 却失败 → **fail**（真故障必须暴露，不许 skip 掩盖）。

```powershell
# 默认：skip（安全）
node test\mcp\cosim-e2e.mjs

# 真跑（请预留 10 分钟，并在跑之前确认没有别的求解器在跑）
$env:CARSIM_E2E = "1"
node test\mcp\cosim-e2e.mjs
Remove-Item Env:\CARSIM_E2E
```

选基线逻辑：优先 `Run_moose_fwd50_50`（稳定基线），否则取 `Runs\` 里最新的 `Run_*.par`。

---

## 4. `test\mcp\gui-e2e.mjs` —— 界面/动画端到端（真桌面）

**做什么**：`carsim_open_gui`（已开则断言 `reused:true`，**不重复拉起**）→ `carsim_animate`
（断言生成的 animator par **不含 `DISPLAY OFF`**）→ `carsim_watch_results` → `carsim_gui_status`。
测试自己拉起的动画窗口会在结束时 `taskkill` 掉。

**前置条件**：桌面已有一个 `CarSim_64.exe` 在跑；`Results\` 里至少有一个
`LastRun.vs` 与 `LastRun.vsb` 都齐全的 run。否则整条 **skip**（这是设计，不是失败）。

**为什么这条用例要传 `requireCsv:false`**：`carsim_watch_results` 的 `requireCsv`
默认是 `true`，但**在 VS Browser 里手点的 Run 默认不写 `LastRun.csv`**（这些 run par 的
`OPT_VS_FILETYPE` 是 2 = 32 位 VS 二进制；4 才写 CSV），只有 `.vs` / `.vsb`。拿默认值去等界面 run，只会一直等到
`CARSIM_TIMEOUT`。另外 CarSim 用 par 名做 `Results\` 目录名，**同一个 par 再点一次是原地
重写同一目录、不产生新目录**，所以界面侧用例要用 `includeExisting:true` + `sinceMs` 时间窗。

```powershell
node test\mcp\gui-e2e.mjs
# 或强制要求真机（CI 里区分「跳过」与「通过」）
$env:CARSIM_GUI_E2E = "1"; node test\mcp\gui-e2e.mjs; Remove-Item Env:\CARSIM_GUI_E2E
```

实测参考（`artifacts\gui-verify\REPORT.md`）：CarSim 开窗 4.1 s（标题
`[carsim_data] CarSim Run Control`，2900×1560）；E-Class 动画逐帧前进
（时间轴 `3.76973/6.3` → `6.27322/6.3`）。

**关于「让 Agent 自己点界面」**：Run Now 所在窗口是 Qt 自绘，UIA 控件数为 0，
键盘加速器（Enter / F5 / Ctrl+R / Ctrl+Enter）实测全部无效，只有坐标点击能触发——
本机 2900×1560 下是 `(1553,366)`，窗口一移动或换分辨率就失效。因此界面用例只当兜底，
自动化请走 `carsim_run`（无 GUI 求解器）+ `carsim_animate`（只读回放），见
[`USAGE.md`](./USAGE.md) §4.6。

---

## 5. `artifacts\gui-verify\*.mjs` —— 前置校验与导出复现

这两个脚本是 T8 的真机验证脚本，保留下来当「可复现证据」：

```powershell
# 前置校验：好 run 放行（6 ms）、坏 run 秒级拦下（3–4 ms）
node artifacts\gui-verify\preflight-smoke.mjs
```

期望输出（三种 case，原文）：

```json
{"case":"好 run（E-Class）","ok":true,"vsb":"...\\LastRun.vsb","roadAni":[{"file":"Road_c76ab0d9-....ani","exists":true}],"elapsedMs":6}
{"case":"坏 run（只有 .vs）","ok":false,"code":"CARSIM_PRECONDITION","message":"...缺 LastRun.vsb...","elapsedMs":3}
{"case":"坏 run（缺 road .ani）","ok":false,"code":"CARSIM_PRECONDITION","message":"...缺路面动画文件...","elapsedMs":4}
```

```powershell
# 真实导出 .vsrap（自动 ASCII 暂存 + 拷回）
node artifacts\gui-verify\export-e2e.mjs
# → ok:true bytes:16764753 staged:true copiedBack:true（实测 10.4 s）
```

---

## 6. 全部单测

```powershell
# 仓库级（含 cosim/gui，未设 E2E 开关时真实用例自动 skip）
node --test

# 分族（推荐日常用这个，读数更直观）
node --test test\mcp
node --test "test/core/**/*.test.mjs"
node --test test\gui

# 真机开关
$env:CARSIM_E2E = "1"      # 联合仿真端到端
$env:CARSIM_GUI_E2E = "1"  # 界面/动画真机
```

**别这么写**：`node --test test/core` —— Node 会把整个目录当成 1 个用例，报出来的
`tests/pass` 数字虚高且失去意义，必须用 glob。

默认口径实测（本机，未设 `CARSIM_E2E` / `CARSIM_GUI_E2E`）：

| 命令 | 结果 | 耗时 |
|---|---|---|
| `node --test "test/core/**/*.test.mjs"` | 85 tests / 85 pass / 0 fail | 15,693 ms |
| `node --test test\mcp` | 35 tests / 34 pass / **1 skip** / 0 fail | 28,968 ms |
| `node --test test\gui` | 79 tests / 78 pass / **1 skip** / 0 fail | 23,353 ms |
| `node --test`（全量） | 374 tests / 369 pass / **5 skip** / 0 fail | 34,362 ms |

跳过的都是需要真机的用例（`CARSIM_E2E=1` / `CARSIM_GUI_E2E=1` 才跑）——**skip 不等于失败**。
设了开关后的耗时量级：`CARSIM_E2E=1` 时 mcp 族约 110 s（35/35 pass、0 skip）。

**别拿旧报告的数字对账**：`docs/VERIFICATION.md` 第八节记录的是 t5 那一轮的快照

```
ℹ tests 318   ℹ pass 313   ℹ fail 0   ℹ skipped 5   ℹ duration_ms 22328.9
EXIT=0
```

（318 是因为在 t5 之后套件又加了用例；**两轮都是 fail 0 / skip 5**，这才是判据）。
耗时随机器负载波动，上面 mcp/gui 两族比早期测得的 18 s / 9 s 慢，属正常。

同一份报告里各示例脚本的真实耗时（可用来判断「该不该等」）：

| 脚本 | 报告中的耗时 | 出处 |
|---|---|---|
| `test/mcp/handshake.mjs` | 3623 ms（另一次 4734 ms） | VERIFICATION §二（S1） |
| `artifacts/verify-t5/s2-headless.mjs` | 2266 ms（run 1517 ms） | §三（S2） |
| `$env:CARSIM_E2E='1'; node --test test/mcp/cosim-e2e.mjs` | 115,137 ms | §四（S3） |
| `artifacts/verify-t5/s4b-open.mjs` / `s4d-animate.mjs` | 2367 ms / 934 ms | §五（S4） |
| `artifacts/verify-t5/s5-negative.mjs` / `s5b-concurrency.mjs` | 5841 ms / 2298 ms | §六（S5） |

脚本全清单与原始输出路径见 VERIFICATION 第十二节「证据索引」。

---

## 7. 自己写脚本（不走 stdio）

`src\index.js` 导出了公共 API，最省事的入口是 `callTool(name, args)`，返回的就是 MCP
客户端看到的 `{content:[{type:"text",text}], isError}`：

```js
// scripts\my-check.mjs  —— 放在项目内任意位置，路径按层级调整
import { callTool } from '../src/index.js';

const r = await callTool('carsim_read_results', {
  runId: 'Run_moose_fwd50_50',
  channels: ['Vx', 'AAx'],
  stats: true,
  maxRows: 1,
});
const payload = JSON.parse(r.content[0].text);
console.log(r.isError, payload.stats.Vx.mean);
```

```powershell
node scripts\my-check.mjs
# → false 36.06xxxx
```

也可以直接用 `runTool(name, args)`（拿原始 payload，不包 MCP 信封），或起一个 stdio 服务器：

```js
import { startStdio } from '../src/index.js';
await startStdio();          // 之后 stdout 只属于 JSON-RPC，别再用 console.log
```

其它导出：`TOOLS` / `TOOL_COUNT` / `TOOLS_BY_NAME`（工具表）、`CODES` / `CarSimError`
（错误码常量；`src/core/errors.mjs` **14 键**、`src/mcp/errors.mjs` **15 键**、`src/gui/procs.mjs`
的 `GUI_CODES` **10 键**，联合仿真没有单独码，路径非 ASCII 报 `CARSIM_ARG_INVALID`）、
`loadConfig` / `fallbackResolveConfig`（配置）、`listOccupants`（槽位占用者）。
联合仿真用 `src\cosim\index.mjs` 的 `buildModel` / `runCosim`，
具体调用形式照抄 `examples\cosim-hello\run_cosim.mjs`。

---

## 8. 清理示例产物

示例会在磁盘上留东西（示例跑多了会让 `Results\` 迅速膨胀）：

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"

# 示例的联合仿真镜像（安全，随时可重建）
Remove-Item -Recurse -Force artifacts\cosim\cosim_example_run
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\CarsimMCP\stage\cosim_example_run"

# 手工派生出来的一次性 run（确认没别人在用再删）
Remove-Item "C:\Users\luozh\Desktop\carsim_data\Runs\Run_docs_sample.par"
Remove-Item -Recurse -Force "C:\Users\luozh\Desktop\carsim_data\Results\Run_docs_sample"
```

保留：`artifacts\gui-verify\`（真机证据）、`models\carsim_cosim.slx`（模型，删了下次要重编 5–10 分钟）。

---

## 9. 发布 run 到 CarSim 界面（`carsim_publish_run` + `open_gui showRunId`）

**做什么**：把一次派生 run 变成 CarSim 数据集树里能直接打开的新数据集（Category=`Agent`），
然后用 `open_gui({showRunId})` 让界面**直接显示它**——改过的参数看得见、能自己点 Run Math Model。

**前提**：CarSim 未在运行（在跑会返回 `CARSIM_BUSY`，先关窗口）。

新建 `scripts\publish-demo.mjs`：

```js
import { runTool } from '../src/index.js';

const runId = 'Run_publish_demo';

// 1) 改参数跑一次（headless，不写 DATADIR 根）
const r = await runTool('carsim_run', {
  runId: 'Run_moose_fwd50_50', newRunId: runId,
  target: 'procedure', set: { SPEED_TARGET_CONSTANT: 45 }, mode: 'headless',
});
console.log('run ok=', r.ok, 'exitCode=', r.exitCode);

// 2) 发布成界面可见的数据集（name 可省，默认 "Agent <runId>"）
const pub = await runTool('carsim_publish_run', { runId, name: 'Agent 45 km/h' });
console.log('publish ok=', pub.ok, 'id=', pub.runDataset.id,
            'datasets=', pub.datasets.length, 'warnings=', pub.warnings.length);

// 3) 打开界面并直接显示它（内部会幂等再 publish 一次）
if (pub.ok) {
  const gui = await runTool('carsim_open_gui', { showRunId: runId, waitForWindowMs: 15000 });
  console.log('gui pid=', gui.pid, 'reused=', gui.reused,
              'indexRebuildExpected=', gui.indexRebuildExpected);
}
```

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"
node scripts\publish-demo.mjs
```

**实测输出**（2026-12-15 用 `Run_pub_probe` 同参数跑出；前两行是真实值，第三行是预期形状，pid 每次不同）：

```
run ok= true exitCode= 0
publish ok= true id= Run_f73c169b-98cc-4689-b83f-beb71d27f39b datasets= 1 warnings= 0
gui pid= <新 pid> reused= false indexRebuildExpected= true
```

- 新数据集落 `C:\Users\luozh\Desktop\carsim_data\Runs\Run_<uuid>.par`，改过的 Procedure 副本落
  `…\carsim_data\Procedures\Proc_<uuid>.par`；**原 `Runs\Run_moose_fwd50_50.par` 与
  `Procedures\Proc_moose_fwd50_50.par` 一个字节不改**。
- `datasets` 只列需要发布的 override 副本：元素比 `runDataset` 多 `sourceOverride`（workDir 里的
  副本）与 `original`（DATADIR 原文件绝对路径）。
- 界面里：标题（实测前台窗口文本）是
  `[carsim_data] CarSim Run Control; { Agent } Agent Run_docs_sample`——方括号是 DATADIR 目录名，
  `{ }` 里是 Category，后面是 DataSet 名（不传 `name` 就是 `Agent <runId>`）；停在 Run Control 屏，
  `Vehicle: Assembly` / `Vehicle: Sprung Mass` 里能看到改过的值。
- 首次打开会重建数据库索引（`open_gui` 返回的 `warnings` 里写着「约 30–60 秒」；实测发布后约 40 s
  窗口出现并已显示该数据集）。CarSim 的 `Log\log.txt` 这次是 0 字节，没有可对照的日志行。
- 幂等：同一个 `name` 再 publish → 返回同一个 id、不写盘；**换个 `name` 会再发一份**；清单在
  `%LOCALAPPDATA%\carsim-mcp\runs\<runId>\published.json`。

**失败时**：`CARSIM_BUSY`（CarSim 在跑，关掉重试）、`CARSIM_ARG_INVALID`（`name` 非 ASCII/含反引号/
超 160 字符，或 runId 不匹配 `^Run_[A-Za-z0-9_.-]{1,76}$`）、`CARSIM_NOT_FOUND`（run 或数据集缺失）。
失败不启动浏览器、不写任何文件。

**清掉这次发布**（先关 CarSim，否则删了它还会重建索引缓存）：

```powershell
Remove-Item "C:\Users\luozh\Desktop\carsim_data\Runs\Run_f73c169b-98cc-4689-b83f-beb71d27f39b.par"
Remove-Item "C:\Users\luozh\Desktop\carsim_data\Procedures\Proc_74b8488f-504a-411e-8571-c85e0b53b715.par"
Remove-Item "$env:LOCALAPPDATA\carsim-mcp\runs\Run_publish_demo\published.json"
```

（用自己的 id 替换命令里的 uuid；`Results\Run_publish_demo` 与 `Runs\Run_publish_demo.par` 按 §8 的
办法删。）

<!-- 数字来源：docs/VERIFICATION.md S1–S6，2026-12-14 实测（门禁行另注当前仓库复测值） -->
