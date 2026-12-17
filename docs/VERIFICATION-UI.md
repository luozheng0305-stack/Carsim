# T25 验收报告：界面可见的 Agent 数据集（carsim_publish_run + carsim_open_gui showRunId）

- 验收日期：2026-12-15（15:20–15:35 +08:00）
- 环境：CarSim 2022.1（`C:\Program Files (x86)\CarSim2022.1_Prog`），DATADIR `C:\Users\luozh\Desktop\carsim_data`，Node.js v24.17.0，Windows
- 基线 run：`Run_lead_accept_mass_mcp001`（workDir 内有 M_SU 1300 的 SprMass override）
- 结论：**通过**。真实 MCP 客户端调用 `carsim_publish_run` 发布出 3 个新 par 文件（48/48 项内容校验通过，源文件哈希全不变），`carsim_open_gui({showRunId})` 让 CarSim 打开并显示 `{ Agent } Agent Run_lead_accept_mass_mcp001` 运行控制屏（截图确认），GUI 在跑时 `open_gui(showRunId)` 返回结构化 `CARSIM_BUSY`，全量 `node --test` 431 tests / 424 pass / 0 fail / 7 skip，handshake 11 项断言（17 工具）。

| # | 验收项 | 结论 | 证据 |
|---|---|---|---|
| 1 | 真实 MCP 客户端调 `carsim_publish_run({runId})` 并记录返回 JSON | 通过 | `artifacts/verify-t25/out/publish-result.json` |
| 2 | par 文件校验（FullDataName / PARSFILE 相对 / DataSet·FileID·BlueLink 一致 / M_SU 1300 落为新 SprMass 文件） | 通过 48/48 | 同上，`checks` 数组 |
| 3 | 开 GUI 后界面可见：标题含 `{ Agent }` 与 `Agent <runId>`、运行控制屏可见；成功后关闭 | 通过 | `artifacts/verify-t25/screenshot-runcontrol-agent.png`、`artifacts/verify-t25/out/open-gui-result.json` |
| 4 | 负例：GUI 在跑时 `open_gui({showRunId})` → `CARSIM_BUSY` | 通过 | `artifacts/verify-t25/out/busy-result.json` |
| 5 | 回归：`node --test` 全量、handshake（17 工具） | 通过 | `artifacts/verify-t25/out/full-test.txt` |
| 6 | 审查 t21 / t22 / t23 代码（只读库文件、幂等、BlueLink、备份路径、行尾、错误码、schema） | 完成，1 high / 1 medium / 5 low（无 blocker） | 见 §7 |

---

## 1. publish 调用与返回

`node artifacts/verify-t25/e2e-publish.mjs`（`test/mcp/_stdio.mjs` 的 `startServer`，真实 stdio 行协议；第 2 次运行 exit 0）：

- `checks=48 pass=48 fail=0`，`totalMs=652`
- 第 2 次发布同一 `runId`（默认名）命中幂等：`3 ms`，`sameId=true`，无写盘
- 返回（节选，完整见 `publish-result.json`）：

```json
{
  "ok": true,
  "name": "Agent Run_lead_accept_mass_mcp001",
  "runDataset": {
    "id": "Run_808003e1-916d-48ed-9d50-6321cf7e053e",
    "path": "C:\\Users\\luozh\\Desktop\\carsim_data\\Runs\\Run_808003e1-916d-48ed-9d50-6321cf7e053e.par",
    "dataSet": "Agent Run_lead_accept_mass_mcp001"
  },
  "datasets": [
    {
      "id": "Vehicle_15b3d244-cb5c-4542-965b-7be264e855ce",
      "relPath": "Vehicles\\Assembly\\Vehicle_15b3d244-cb5c-4542-965b-7be264e855ce.par",
      "library": "Vehicle: Assembly",
      "category": "B-Class",
      "dataSet": "B-Class, Hbk: Electric FWD, Regen Brk [Agent Run_lead_accept_mass_mcp001]",
      "original": "C:\\Users\\luozh\\Desktop\\carsim_data\\Vehicles\\Assembly\\Vehicle_fwdmoose-0000-0000-0000-000000000000.par"
    },
    {
      "id": "SprMass_f7611b37-3a1f-40bc-a6bf-876fa6d501de",
      "relPath": "Vehicles\\Sprung_Mass\\SprMass_f7611b37-3a1f-40bc-a6bf-876fa6d501de.par",
      "library": "Vehicle: Sprung Mass",
      "dataSet": "B-Class, Hatchback w/Hybrid Powertrain [Agent Run_lead_accept_mass_mcp001]"
    }
  ],
  "warnings": []
}
```

- 幂等清单：`%LOCALAPPDATA%\carsim-mcp\runs\Run_lead_accept_mass_mcp001\published.json`（2439 B，`version 1`，`entries` 按 name 键；副本 `artifacts/verify-t25/out/manifest-published.json`）。
- 发布产物（均为新 uuid 文件，`LastWriteTime 15:20:34`）：

| 文件 | 大小 |
|---|---|
| `Runs\Run_808003e1-916d-48ed-9d50-6321cf7e053e.par` | 2499 B |
| `Vehicles\Assembly\Vehicle_15b3d244-cb5c-4542-965b-7be264e855ce.par` | 4770 B |
| `Vehicles\Sprung_Mass\SprMass_f7611b37-3a1f-40bc-a6bf-876fa6d501de.par` | 1087 B |

## 2. 发布文件校验（48 项，`e2e-publish.mjs` 内断言）

每项均通过，关键点：

- 3 个文件都存在；run par `#FullDataName` = `CarSim Run Control\`Agent Run_lead_accept_mass_mcp001\`Agent`，`#DataSet` / `#Category: Agent` / `#Library` / `#FileID` / `id_run` / `DATASET_TITLE` / `CATEGORY` / `Title` 与返回对象一致。
- 三个文件内 **无绝对 PARSFILE**、无 `appdata` / workDir 泄漏（文本扫描）。
- `#FileID` / `#DataSet` / `#Library` / `#Category` / `#FullDataName` 与 MCP 返回对象逐一相等。
- `#BlueLink` 的 `FileID == PARSFILE stem`：run 3/3、Vehicle 14/14、SprMass 0（首个 BlueLink 两侧一致）。
- Vehicle 的 BlueLink 指向新 SprMass（相对路径 `Vehicles\Sprung_Mass\SprMass_f7611b37-3a1f-40bc-a6bf-876fa6d501de.par`，`#BlueLink0` 用新 fileId）。
- `SprMass` 新文件含 `M_SU 1300`（override 生效）；原 DATADIR 里的 SprMass 不是 1300，且未被改。
- **源文件只读**：5 个源文件哈希不变——`Run_lead_accept_mass_mcp001.par`、workDir 的 Vehicle/SprMass override、`simfile.sim`（`8e7ab06c…`）、`Runs\animator.par`（`9a8b2467…`）。
- stderr 仅 306 B 正常日志，stdout 无污染（MCP 客户端解析正常）。

## 3. GUI 打开（open_gui showRunId）

`node artifacts/verify-t25/e2e-open-gui.mjs`（上一节发布产物已在库中 → 幂等复用）：

- `isError=false`，`call ms=2801`
- `pid=12816`，`reused=false`，`args=["-nolicensepopup","-p","C:\\Users\\luozh\\Desktop\\carsim_data"]`
- `windowSeen=true`，`indexRebuildExpected=true`，`warnings=["首次打开会重建数据库索引，约 30–60 秒"]`
- `published` 与上节一致（同 id / 同 datasets）
- CarSim 日志：`Could not load dataset index cache` → `Indexed whole database in 34.22s` → `Loaded last screen in 0`
- 进程标题 `CarSim - [carsim_data]`；**前台窗口标题**：`[carsim_data] CarSim Run Control; { Agent } Agent Run_lead_accept_mass_mcp001`
- 截图（`screen_view` 捕获）：`artifacts/verify-t25/screenshot-runcontrol-agent.png`（501,647 B）。运行控制屏可见：Math Model 下拉显示 `B-Class, Hbk: Electric FWD, Regen Brk [Agent`（GUI 下拉截断显示）、Procedure `Moose FWD @ 50 km/h (Mu 0.50)`、左树 `CarSim Run Control: Agent Run_lead_accept…` / Animator / Vehicle: Assembly。
- `gui.state` 写入 `LastDS CarSim Run Control\`Run_808003e1-916d-48ed-9d50-6321cf7e053e\`` 与 `LastScreen CarSim Run Control`；备份 `%LOCALAPPDATA%\carsim-mcp\backup\gui.state.bak-20261215-152409`（17595 B，mtime 保留 `14:12:42`）。
- 关闭：`taskkill /PID 12816 /T /F`；之后 `CarSim_64` 无存活（VsVisualizer 19964 为其他成员 15:35 启动，非本次；cslm 18192 为许可管理器，原本存在）。

## 4. 负例：GUI 在跑时 open_gui(showRunId)

`node artifacts/verify-t25/e2e-busy.mjs`（CarSim pid 12816 在跑）：

- `ms=1042`，`isError=true`
- 结构化结果：`{"ok":false,"code":"CARSIM_BUSY","message":"CarSim 正在运行（pid 12816）：运行期间修改 gui.state 无效（退出时会被覆盖）","hint":"请先关闭 CarSim 窗口再重试","detail":{"pid":12816,"showRunId":"Run_lead_accept_mass_mcp001","datadir":"C:\\Users\\luozh\\Desktop\\carsim_data"},"tool":"carsim_open_gui"}`
- 副作用检查：manifest 未变（`unchanged=true`），未写入 `Agent busy probe`（`hasBusyName=false`）；`carsim_gui_status` 返回 `browser={"running":true,"count":1,"datadirs":["C:\\Users\\luozh\\Desktop\\carsim_data"]}`。

## 5. 回归

- `node test/mcp/handshake.mjs`：11 项断言全过，**17 个工具**（与 `docs/TOOL_SPEC.md` 一致），`protocolVersion=2024-11-05`，`server=carsim-mcp@0.1.0`；含 `carsim_status` 成功、未知工具 `CARSIM_ARG_INVALID`、未声明参数拒绝、`interactiveDriver:"com"` → `CARSIM_UNSUPPORTED`、错误后服务器存活；耗时 3728 ms。
- `node --test`：`tests 431 / pass 424 / fail 0 / cancelled 0 / skipped 7 / todo 0`，`duration_ms 30304`，exit 0（`artifacts/verify-t25/out/full-test.txt`）。

## 6. 跑前跑后 DATADIR 关键文件哈希

| 文件 | 跑前 | 跑后 | 结论 |
|---|---|---|---|
| `simfile.sim` | `8E7AB06C5BCB3D5A…` | `8E7AB06C5BCB3D5A…` | 不变 |
| `Runs\animator.par` | `9A8B246787E5D72D…` | `9A8B246787E5D72D…` | 不变 |
| `Configuration\gui.state` | `B507BB65FC616ED0…` | `945ACB0DE26DD4EB…` | 预期变更（`open_gui showRunId` 写入 LastDS；原始已备份） |

`Configuration\index.cache` 在本机不存在（CarSim 重建索引后也不落盘），`invalidateIndexCache` 返回 `moved:false`，因此无 index.cache 备份；备份目录只有本次的 `gui.state.bak-20261215-152409`。

---

## 7. 审查 findings（t21 / t22 / t23 + 相关基座）

无 blocker。以下按严重度排列，`file:line` 为当前源码位置。

### F1 [high] `datadir` 覆盖在 `open_gui`（含 showRunId）与 GUI 类 run 路径被忽略

- 位置：`src/gui/browser.mjs:169`（`const datadir = resolveDatadir(opts)`）、`src/gui/procs.mjs:150-152`（`resolveDatadir` 只认 `opts.datadir` / env / `DEFAULT_DATADIR`）、`src/config.mjs:130-151`（cfg 字段是 `dataDir`，无 `datadir`）、`src/mcp/tools/gui.mjs:61`（`isBrowserRunning(ctx.cfg)` 无 datadir 过滤）、`src/gui/browser.mjs:182`。
- 问题：`defineTool` 把 `datadir` 注入参数并落到 `ctx.cfg.dataDir`，`publishRunToLibrary` 与 `prepareGuiForDataset`（`state.mjs:53-59` 的 `resolveDataDir` 同时认 `opts.datadir` 与 `opts.dataDir`）都用的是目标库，但 `launchBrowser(cfg)`/`isBrowserRunning(cfg)` 走 `resolveDatadir(opts)` 读不到 `cfg.dataDir` → 回落到默认 `C:\Users\luozh\Desktop\carsim_data`。实测（`artifacts/verify-t25/out/probe-datadir.mjs`）：

```
cfg.dataDir: C:\tmp\other_db | cfg.datadir: undefined
resolveDatadir(cfg): C:\Users\luozh\Desktop\carsim_data
```

后果：传 `datadir` 调 `carsim_open_gui({showRunId, datadir: X})` 时，数据集发布进 X，gui.state 也写 X，但 GUI 用默认库启动 → 界面看不到刚发布的数据集；`isBrowserRunning(ctx.cfg)` 也失去按库过滤（任意 CarSim 进程都判为占槽）。同样影响 `carsim_run({mode:'browser-license'|'interactive', datadir})`（`src/mcp/tools/run.mjs:154,260`）。单库环境（本机）不触发。
- 修复：统一两处解析。① `src/gui/procs.mjs:150-152` `resolveDatadir` 增加 `opts.dataDir` 优先（`opts.datadir || opts.dataDir || env || DEFAULT`）；② `src/gui/state.mjs:57-59` 复用 `resolveDatadir`（当前 `resolveDataDir` 是第二份实现且都硬编码了默认路径）；③ `src/mcp/tools/gui.mjs:61` 改为 `isBrowserRunning({...ctx.cfg, datadir: ctx.cfg.dataDir})`；④ 加单测：`cfg` 带 `dataDir` 覆盖时 launchBrowser/isBrowserRunning/resolveDataDir 三者一致。

### F2 [medium] publish 并发无互斥，同名发布可能写入重复数据集

- 位置：`src/mcp/tools/publish.mjs:25`（`locks:false`）、`src/core/library.mjs:461`（reuse 检查）、`:505`（逐文件写）、`:519`（manifest 读改写）。
- 问题：publish 不占锁，manifest 为「读→检查 entries[name]→写文件→写回」的读改写序列。两个并发 `carsim_publish_run`（同 runId+name）都会通过 reuse 检查、各自分配新 uuid 并写文件，后写 manifest 覆盖前者 → 库中残留两组同名 `Agent …` 数据集（一组不在 manifest 中，成为孤儿）。文件本身不互相覆盖（uuid 文件名）。
- 修复：在 workDir 的 `runs/<runId>/` 下放一个 publish 级锁（`open(..., 'wx')`，带陈旧锁回收）或复用 datadir 锁；或在写前用 `fs.open(manifestPath, 'r+')` 做冲突检测并在写失败时回滚。

### F3 [low] 发布部分失败无回滚

- 位置：`src/core/library.mjs:505`（循环 `atomicWriteFile`）、`:519`（`writeJson` manifest）。
- 问题：若第 k 个文件写失败或 manifest 写失败，前面已写入 DATADIR 的新文件不会删除 → 库树留下无 manifest 的孤儿数据集；下次同名再发布又会分配新 uuid。
- 修复：写阶段包在 `try/catch` 中，失败时删除本次已成功写出的新文件（全部是新建 uuid 文件，可安全 unlink）；或在 manifest 中先记 pending 再写文件。

### F4 [low] 幂等只在「同 runId + 同 name」范围

- 位置：`src/core/library.mjs:457`（manifest 路径含 runId）、`:208`（reuseEntry）。
- 问题：两个不同 runId 用同一个 `name` 会各发布一套同名数据集（库中出现重名）；而同一个 runId 在参数再次改动后再用同名发布会命中旧 manifest，返回旧结果（界面还是旧数据），文档未说明 `name` 需随参数改动。
- 修复：`warnings` 里提示或用 readme 说明；可选加 `force`/`overwrite` 参数（或在 manifest 记录 override 文件哈希，命中但内容变化时警告）。

### F5 [low] 文档与实现漂移（§19）

- 位置：`docs/TOOL_SPEC.md:937` 示例 `"id": "Run_moose_fwd50_50_<uuid>"`；实现 `library.mjs` 的 `runDataset.id = runIdNew = "Run_<uuid>"`（本次实测 `Run_808003e1-916d-48ed-9d50-6321cf7e053e`）。
- 位置：`docs/TOOL_SPEC.md:951` 提到「core 侧的合法命名冲突（如目标 name 与原数据集撞名且原文件存在）」——`library.mjs` 并没有该冲突检查（name 仅拼进 DataSet 文本）。
- 修复：文档示例改为 `Run_<uuid>`，删掉或落实「命名冲突」描述；§19 补一句 manifest 位置 `workDir\runs\<runId>\published.json`。

### F6 [low] 硬编码本机默认 DATADIR 有两份实现

- 位置：`src/gui/procs.mjs:28`（`DEFAULT_DATADIR = 'C:\Users\luozh\Desktop\carsim_data'`）、`src/gui/state.mjs:59`（同样字面量）。
- 问题：换机器/换数据目录时两处各自回落；且 `state.resolveDataDir` 认 `dataDir` 而 `procs.resolveDatadir` 不认（即 F1）。
- 修复：`state.mjs` 复用 `procs.mjs` 的 `resolveDatadir`/`DEFAULT_DATADIR`，或提到 `src/config.mjs` 统一。

### F7 [low] 新 Dataset 名较长，GUI 下拉截断显示

- 位置：`src/core/library.mjs:383`（`newDataSet = \`${meta.dataSet} [${state.name}]\``）。
- 现象：`B-Class, Hbk: Electric FWD, Regen Brk [Agent Run_lead_accept_mass_mcp001]` 在 CarSim 运行控制屏 Math Model 下拉中截断为 `… Regen Brk [Agent`（不影响打开与运行，仅显示）。建议文档提示 `name` 尽量短，或只把 `[Agent …]` 加在 `#DataSet` 而不加在 FullDataName 的父段上。

### F8 [low] index.cache 缺失时每次启动全库重建；被强杀后不落盘

- 位置：`src/gui/state.mjs`（invalidateIndexCache / prepareGuiForDataset）、`src/gui/browser.mjs`。
- 现象：本机 `Configuration\index.cache` 缺失，CarSim 启动 `Indexed whole database in 34.22s`；即使正常退出后该文件仍不存在（强杀/退出不写缓存），即每次首次打开都要等约 35 s。`open_gui` 已用 `warnings` + `indexRebuildExpected=true` 提示，属于 CarSim 行为而非 MCP 缺陷；文档可写明等待时间预期。

### 已核对无问题的点（t21/t22/t23）

- **publish 只读库文件**：48 项校验显示 5 个源文件哈希不变，仅新增 uuid 文件（F3 的失败路径除外）。
- **BlueLink 不误替**：只替换「被重写的绝对 PARSFILE 之后的第一个 `#BlueLink`」，并校验 FileID 与 PARSFILE stem 一致；实测 run 3/3、Vehicle 14/14 一致，相对 include 的 BlueLink 不动。
- **gui.state 行尾保留**：原文件 CRLF、17595 B，写入后仍 CRLF、同字节数；备份在 workDir `backup\` 下且保留原 mtime。
- **错误码映射**：`CARSIM_BUSY`（结构化 + hint）、`ARG_INVALID`（showName 单独给 / 非法 showRunId）、`NOT_FOUND`（缺失 run）均有测试与实测；`tool` 字段正确。
- **MCP schema 与实现一致**：17 工具；`carsim_publish_run` required `["runId"]`，`name` 与 `showName` 共用 `publishNameSchema`（可见 ASCII、≤160、不含反引号）；`carsim_open_gui` 暴露 `showRunId`/`showName`；`datadir` 由 `defineTool` 统一注入。

## 8. 复现命令与产物清单

```powershell
# 1) 发布 + 48 项文件校验（写真实 DATADIR 新文件，需保证无同名并发发布）
node artifacts/verify-t25/e2e-publish.mjs
# 2) open_gui(showRunId) 真开 GUI（会启动 CarSim，约 35 s 索引重建）→ 返回 pid 后自行截图确认
node artifacts/verify-t25/e2e-open-gui.mjs
# 3) 负例：需 CarSim 正在运行
node artifacts/verify-t25/e2e-busy.mjs
# 4) 回归
node test/mcp/handshake.mjs
node --test
# 5) F1 证据
node artifacts/verify-t25/out/probe-datadir.mjs
```

产物（`artifacts/verify-t25/`）：

- `e2e-publish.mjs` / `e2e-open-gui.mjs` / `e2e-busy.mjs`
- `screenshot-runcontrol-agent.png`（501,647 B）
- `out/publish-result.json`（48 项 checks）、`out/open-gui-result.json`、`out/busy-result.json`
- `out/manifest-published.json`、`out/full-test.txt`（完整中文测试输出）、`out/publish-log.txt`、`out/publish-run2.txt`、`out/open-gui-run1.txt`、`out/busy-run1.txt`、`out/src-hashes.json`、`out/probe-datadir.mjs`

## 9. 遗留说明

- 真实 DATADIR 现多出 3 个 `Agent` 发布文件（上表）与 `gui.state` 的最新 LastDS（原始已备份），未删除任何用户原文件。
- 本次未关闭其他成员的 `VsVisualizer`（pid 19964，15:35:05 由他人启动）；本次启动的 CarSim pid 12816 已关闭。
- t24（文档）尚未完成，本报告不涉及文档改动。
