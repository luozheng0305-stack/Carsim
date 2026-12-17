# 把 carsim-mcp 注册进 MCP 客户端（DSH / Claude Desktop / mcporter）

读者：已经能在这台机器上跑通 CarSim 的人。目标是让 Agent 通过 MCP 直接调用 17 个
`carsim_*` 工具。全流程 4 步：**备份 → 改配置 → 校验 → 重启并验证**。

- 项目根（下文记作 `<PROJECT>`）：
  `C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP`
- 入口脚本：`<PROJECT>\bin\carsim-mcp.mjs`（stdio，`stdout` 只走 JSON-RPC，日志走 `stderr`）
- Node：`C:\Program Files\nodejs\node.exe`（v24.17.0）。**在 DSH 配置里写绝对路径更稳**，
  图形界面启动的进程未必继承你的 `PATH`。

---

## 1. DSH（Desktop，profile `desktop`）

### 1.1 目标文件

```
C:\Users\luozh\.dsh\profiles\desktop\cordis.patch.yml
```

这是该 profile 的 **patch 层**：一个顶层 YAML 数组，在 bundle 层之后应用。数组元素可以是
`- id: <插件 id>` 覆盖项，也可以是 `- insert:` 追加项。**只要追加一个 insert 块，别动已有条目。**

账号名不同的机器：把 `C:\Users\luozh` 换成 `%USERPROFILE%` 展开后的实际值
（`$env:USERPROFILE`）。

### 1.2 备份

```powershell
$p = "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"
Copy-Item $p "$p.bak-carsim-$(Get-Date -Format yyyyMMdd-HHmmss)"
```

### 1.3 追加片段

在文件**末尾**追加下面**任一**写法（缩进必须一致：`- insert:` 顶格，子项 4 空格）。

#### 写法 A：最小 4 行（推荐，本机直接可用）

`config` 里只写 `serverName` / `transport` / `command` / `args`——**不需要任何 `CARSIM_*` 环境变量**，
服务器启动时自己探测路径（`src/config.mjs` 的 `resolveConfig()`，本机未设任何变量时的真实输出）：

```yaml
- insert:
    - id: mcp-carsim
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: carsim
        transport: stdio
        command: 'C:\Program Files\nodejs\node.exe'
        args:
          - 'C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP\bin\carsim-mcp.mjs'
```

自动探测结果（2026-12-14 实测，未设任何 `CARSIM_*`）：

| 字段 | 值 |
|---|---|
| `progDir` | `C:\Program Files (x86)\CarSim2022.1_Prog` |
| `dataDir` | `C:\Users\luozh\Desktop\carsim_data` |
| `solverExe` | `…\Programs\VS_SolverWrapper_CLI_64.exe` |
| `browserExe` | `…\CarSim_64.exe` |
| `visualizerExe` | `…\Programs\VsVisualizer\VsVisualizer64\VsVisualizer.exe` |
| `sfuncDir` | `…\Programs\solvers\Matlab` |
| `matlabExe` | `C:\Program Files\MATLAB\R2023b\bin\matlab.exe` |
| `workDir` | `C:\Users\luozh\AppData\Local\carsim-mcp` |
| `lockDir` | `C:\Users\luozh\AppData\Local\CarsimMCP\locks` |
| 其余 | `maxParallelRuns 1`、`runTimeoutMs 600000`、`watchTimeoutMs 300000`、`watchStableMs 1500`、`licenseWaitMs 8000`、`guiDisabled false` |

#### 写法 B：显式冻结（换机 / 装在别的路径 / CI 时用）

把探测结果写死进 `env`，环境变量优先于探测：

```yaml
# CarSim 2022.1 MCP server. Tools reach the model as mcp__carsim__<tool>.
# failOnStartupError=false so a missing CarSim install cannot block harness startup.
- insert:
    - id: mcp-carsim
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: carsim
        transport: stdio
        command: 'C:\Program Files\nodejs\node.exe'
        args:
          - 'C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP\bin\carsim-mcp.mjs'
        env:
          CARSIM_PROG_DIR: 'C:\Program Files (x86)\CarSim2022.1_Prog'
          CARSIM_DATA_DIR: 'C:\Users\luozh\Desktop\carsim_data'
          CARSIM_MATLAB_EXE: 'C:\Program Files\MATLAB\R2023b\bin\matlab.exe'
        # 联合仿真单次最长 900 s（首次含 MATLAB 编译），默认 60 s 会被调用方先掐断。
        toolCallTimeoutMs: 900000
        failOnStartupError: false
```

> 写法 B 的两个额外键（`toolCallTimeoutMs` / `failOnStartupError`）也可以加到写法 A 上：
> 前者只影响**客户端等多久**，后者只影响**启动失败是否阻塞 harness**，都与路径探测无关。
> 只跑无界面仿真时可省略 `toolCallTimeoutMs`；要跑 `carsim_run_cosim` 就必须加，否则默认 60 s 先超时。

逐项说明：

| 键 | 值 | 为什么 |
|---|---|---|
| `serverName` | `carsim` | 工具名 = `mcp__carsim__<tool>`；必须匹配 `^[A-Za-z0-9_-]{1,32}$` 且在作用域内唯一 |
| `transport` | `stdio` | 本服务器是 stdio 模式（不是 HTTP） |
| `command` | `C:\Program Files\nodejs\node.exe` | 绝对路径，避免 GUI 进程 PATH 里没有 node |
| `args[0]` | `<PROJECT>\bin\carsim-mcp.mjs` | 单引号包住含中文的路径；YAML 里不要用双引号包中文+反斜杠的组合 |
| `env` | 3 个 `CARSIM_*`（仅写法 B） | **可省略**：不写就自动探测（见上表）；写上便于换机器/CI 统一 |
| `toolCallTimeoutMs` | `900000` | 默认 60000 ms；`carsim_run_cosim` 需要 5–15 分钟 |
| `failOnStartupError` | `false` | CarSim 没装/退出时不让整个 harness 起不来 |

补充事实：

- 该客户端真正支持的 stdio 键只有 `serverName`、`transport`、`command`、`args`、`env`、
  `cwd`、`toolCallTimeoutMs`、`failOnStartupError`。写别的键会被 schema 拒绝。
- 子进程环境会清掉匹配 `/KEY|PASSWORD|SECRET|TOKEN/i` 的变量与全部 `DSH_*`，其余继承。
  `CARSIM_*` 不在清洗名单里，所以 `env` 里给的变量能透传到服务器。
- 一个 profile 里**同一个 `serverName` 只能出现一次**。重复会出现两个 `mcp__carsim__*`
  命名空间，工具调用随机落到其中一个。

### 1.4 校验 YAML（不启动 DSH 也能查）

profile 目录自带一个校验脚本，用它确认 patch 能被解析、新条目出现在 insert 块里：

```powershell
Set-Location "$env:USERPROFILE\.dsh\profiles\desktop"
node .\_validate_patch.cjs
```

期望输出形如（数字随你机器上已有条目变化）：

```
parser: yaml
entries: 14
insert blocks: 4
  - mcp-matlab          | @deepseek-ai/dsh-mcp-client | serverName: matlab
  - mcp-winmcp          | @deepseek-ai/dsh-mcp-client | serverName: winmcp
  - mcp-agent-desktop   | @deepseek-ai/dsh-mcp-client | serverName: agent-desktop
  - mcp-carsim          | @deepseek-ai/dsh-mcp-client | serverName: carsim
```

硬判据有三条：`parser: yaml`、`insert blocks` 比改之前多 1、最后一行出现
`mcp-carsim | @deepseek-ai/dsh-mcp-client | serverName: carsim`。
`parser` 不是 `yaml` 或报 `YAMLException` → 回滚备份重来（多半是缩进错位或中文没加引号）。

> 上面这段片段的解析结果已在 **patch 副本** 上实测过（未改动真实 profile）：
> `entries: 14` / `insert blocks: 4` / `- mcp-carsim | @deepseek-ai/dsh-mcp-client | serverName: carsim`
> / 解析出的键恰好 `serverName,transport,command,args,env,toolCallTimeoutMs,failOnStartupError`
> / `toolCallTimeoutMs: 900000`。也就是说照抄写法 B 不会触发 schema 错误。
> **写法 A**（最小 4 行）解析出的键是 `serverName,transport,command,args`，同样合法——
> 这四个是必填/基础键，`env`、`toolCallTimeoutMs`、`failOnStartupError` 都是可选的。

### 1.5 重启并验证

`cordis.patch.yml` 只在启动时读取。

1. **完全退出 DSH**（窗口关掉不够，托盘图标右键退出；或任务管理器结束 `DeepSeek Harness` 进程）。
2. 重新启动 DSH，进入 `desktop` profile。
3. 让 Agent 调一次 `mcp__carsim__carsim_status`。期望返回（节选）：

```json
{ "ok": true,
  "product": { "id": "CarSim", "version": "2022.1",
               "progDir": "C:\\Program Files (x86)\\CarSim2022.1_Prog",
               "dataDir": "C:\\Users\\luozh\\Desktop\\carsim_data", "dataDirExists": true },
  "bins": { "solver": { "exists": true }, "browser": { "exists": true },
            "visualizer": { "exists": true }, "matlab": { "exists": true } },
  "tools": 16,
  "locks": { "slots": 0, "occupants": [] } }
```

看到 `tools: 16` 且 `bins.solver.exists:true` 就是接通了。
再调 `mcp__carsim__carsim_read_results` `{runId:"Run_moose_fwd50_50", channels:["Vx"], maxRows:1}`
能拿到数值，说明数据目录与解析链路都通。

### 1.6 DSH 侧排错

| 症状 | 原因 | 处置 |
|---|---|---|
| 看不到任何 `mcp__carsim__*` 工具 | patch 未生效 / 未重启 / YAML 解析失败 | 回到 1.4 校验；确认已完全退出再启动 |
| 工具在，但一调就 `MCP server 'carsim' failed to start` | `command` 路径错、node 不存在 | 手工执行 `"C:\Program Files\nodejs\node.exe" "<PROJECT>\bin\carsim-mcp.mjs" --version`，应打印 `carsim-mcp 0.1.0` |
| 工具在，调用返回 `CARSIM_NOT_READY` | CarSim 程序目录错（比如只装了 Data，没装 Prog） | 查 `carsim_status.product.progDir`，改 `CARSIM_PROG_DIR` |
| `carsim_run_cosim` 报超时但 MATLAB 还在跑 | `toolCallTimeoutMs` 用了默认 60000 | 改成 `900000` 并重启 |
| 中文 `args` 路径被截断 | YAML 双引号 + 反斜杠转义问题 | 用单引号（如片段所示），或改用 `/` 分隔 |
| DSH 启动变慢/卡住 | 某条 insert 写坏（如 `name` 拼错） | `failOnStartupError: false` 只能兜住服务器启动失败，兜不住 schema 错误；回滚备份 |
| 数据/批处理工具正常，`carsim_open_gui`/`carsim_animate` 报 `CARSIM_GUI_FAILED` | MCP 进程跑在没有交互桌面的会话里（服务、计划任务、Session 0、远程无桌面） | 这 5 个界面工具依赖已登录的桌面会话；在交互式终端里启动 DSH 即可，纯批处理场景只调前 11 个工具 |
| `carsim_watch_results` 一直等到 `CARSIM_TIMEOUT` | 界面里点的 Run 默认不写 `LastRun.csv`，而 `requireCsv` 默认 `true` | 传 `"requireCsv": false`，并配 `"includeExisting": true` + `"sinceMs"`（详见 USAGE §4.3） |

---

## 2. Claude Desktop

配置文件（不存在就新建；本机当前未安装 Claude Desktop，路径按官方约定）：

```
%APPDATA%\Claude\claude_desktop_config.json
```

```json
{
  "mcpServers": {
    "carsim": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\bin\\carsim-mcp.mjs"
      ],
      "env": {
        "CARSIM_PROG_DIR": "C:\\Program Files (x86)\\CarSim2022.1_Prog",
        "CARSIM_DATA_DIR": "C:\\Users\\luozh\\Desktop\\carsim_data",
        "CARSIM_MATLAB_EXE": "C:\\Program Files\\MATLAB\\R2023b\\bin\\matlab.exe"
      }
    }
  }
}
```

JSON 里反斜杠必须双写；中文不需要转义（保持 UTF-8 无 BOM 保存）。
存盘后**从托盘完全退出 Claude Desktop 再启动**，工具会出现在工具列表里（名字同样是
`carsim__*` 或 `mcp__carsim__*`，取决于客户端展示方式）。

> Claude Desktop 没有 DSH 的 `toolCallTimeoutMs` 概念，长任务要么缩短 `stopTime`，
> 要么改用脚本调用（见 §4）。

---

## 3. mcporter / 其它 stdio 客户端

任何「命令 + 参数 + 环境变量」的 stdio 客户端都按同一张表填：

| 字段 | 值 |
|---|---|
| 命令 | `C:\Program Files\nodejs\node.exe` |
| 参数 | `C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP\bin\carsim-mcp.mjs` |
| 工作目录 | `C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP`（可选，脚本按自身位置解析项目根） |
| 环境变量 | `CARSIM_*`（见手册 §0.2） |

mcporter 风格配置（`~/.mcporter/config.json` 或项目内 `mcporter.json`）：

```json
{
  "servers": {
    "carsim": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\luozh\\Desktop\\01-车辆仿真与工程\\AI\\CarsimMCP\\bin\\carsim-mcp.mjs"],
      "env": {
        "CARSIM_PROG_DIR": "C:\\Program Files (x86)\\CarSim2022.1_Prog",
        "CARSIM_DATA_DIR": "C:\\Users\\luozh\\Desktop\\carsim_data"
      }
    }
  }
}
```

命令行冒烟（不需要任何客户端，直接喂 JSON-RPC）：

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"
@(
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}'
  '{"jsonrpc":"2.0","method":"notifications/initialized"}'
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
) -join "`n" | node bin\carsim-mcp.mjs
```

期望输出（stdout 恰好两行 JSON，实测）：

```json
{"result":{"protocolVersion":"2024-11-05","capabilities":{"tools":{"listChanged":true}},"serverInfo":{"name":"carsim-mcp","version":"0.1.0"},"instructions":"CarSim 2022.1 本地 MCP：..."},"jsonrpc":"2.0","id":1}
{"result":{"tools":[{"name":"carsim_status", ... }]},"jsonrpc":"2.0","id":2}
```

判据：第 1 行含 `"serverInfo":{"name":"carsim-mcp","version":"0.1.0"}`，第 2 行
`result.tools` 数组长度 **17**（2026-12-15 t23 起；旧版本为 16）。stderr 还会有一条启动日志（不进协议通道）：

```
[carsim-mcp] 2026-12-13T17:01:07.493Z INFO carsim-mcp v0.1.0 已就绪：17 个工具；日志=<PROJECT>\artifacts\logs\mcp-server.log
```

管道关闭（stdin EOF）后进程自动退出。

---

## 4. 不装客户端也能用（脚本通道）

三个工具都能绕过 MCP 直接调，适合 CI 或长任务：

```powershell
Set-Location "C:\Users\luozh\Desktop\01-车辆仿真与工程\AI\CarsimMCP"

# 联合仿真一条命令
node examples\cosim-hello\run_cosim.mjs --stop 1

# 协议握手（11 项断言）
node test\mcp\handshake.mjs

# 只跑 core 单测（快，不碰 CarSim）
node --test "test/core/**/*.test.mjs"
```

注意：**不要**写成 `node --test test/core`——Node 会把整个目录当 1 个用例，读数虚高。

---

## 5. 卸载 / 回滚

```powershell
$p = "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"
# 1) 从 patch 里删掉整个 `- insert:` 块（从该行到文件末尾那段），或直接还原备份：
Copy-Item "$p.bak-carsim-<时间戳>" $p -Force
# 2) 完全退出并重启 DSH
```

服务器本身无全局安装、无注册表写入、无服务；删掉项目目录即彻底移除。
它在磁盘上留下的东西只有：

- `C:\Users\luozh\Desktop\carsim_data\Runs\Run_<runId>.par`、`Results\Run_<runId>\`（真实运行产物）
- `<PROJECT>\artifacts\`（simfile、动画 par、matlab 日志、report）
- `%LOCALAPPDATA%\CarsimMCP\`（槽位锁、ASCII 暂存目录）

按需删 `artifacts\` 与 `%LOCALAPPDATA%\CarsimMCP\` 即可；`carsim_data` 里的 run 请自己挑着删。
