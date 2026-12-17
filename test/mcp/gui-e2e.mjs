/**
 * GUI 端到端验收（真桌面，不 mock）：carsim_open_gui → carsim_animate → carsim_watch_results → carsim_gui_status。
 *
 * 设计约束：
 * - 桌面已有 CarSim_64 在跑时必须走 reused:true 分支，**不允许重复拉起**；没有浏览器进程就整条 skip。
 * - 断言 animator par **不含 `DISPLAY OFF`**（界面可见必须 DISPLAY ON）。
 * - 动画窗口由本测试拉起且非复用时，测试结束 taskkill 掉，避免残留窗口。
 * - src/gui 未就绪（CARSIM_NOT_READY）时 skip，不阻塞 `node --test test/mcp`。
 */
/**
 * GUI 验收**故意**使用真实 `CARSIM_DATA_DIR`：要复用桌面上已经打开的 CarSim 实例，
 * 并核对 `carsim_gui_status` 从命令行解析出的 `-p <datadir>` 是否就是用户库。
 *
 * 写入边界（t20 口径）：
 * - **本测试自己的写**：只有 `artifacts\anim\<runId>\animator.par`（项目内 artifacts，可删）
 *   与临时目录；不写用户 DATADIR 的 Runs/Results。
 * - **CarSim 自己的写（外部行为，不算测试写）**：VS Browser 启动/退出时会重写
 *   `Runs\animator.par`、Preferences 等；这是 CarSim 进程的行为，MCP 侧只读它。
 *   t20 的 hash 守护（simfile.sim / Runs\animator.par）只在**不启动 GUI** 的套件里成立；
 *   本用例若在桌面已开 CarSim 时运行，animator.par 的 mtime/sha 变化应归因于 CarSim 自身。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { RUN_ID_RE } from '../../src/mcp/paths.mjs';
import { PROJECT_ROOT, startServer, parseToolResult } from './_stdio.mjs';

const DATADIR = process.env.CARSIM_DATA_DIR || 'C:\\Users\\luozh\\Desktop\\carsim_data';
const GUI_INDEX = path.join(PROJECT_ROOT, 'src', 'gui', 'index.mjs');

async function guiNotReadyReason() {
  if (!fs.existsSync(GUI_INDEX)) return 'src/gui/index.mjs 不存在（CARSIM_NOT_READY）';
  try {
    await import(pathToFileURL(GUI_INDEX).href);
    return null;
  } catch (error) {
    return `src/gui 导入失败（CARSIM_NOT_READY）：${error?.message || error}`;
  }
}

/**
 * 找「动画数据齐全」的 run：需要 LastRun.vs **且** LastRun.vsb
 * （gui.animator 的前置检查要求 vsb；只有 .vs 时 CarSim 报 ".vsb file is empty or does not exist"）。
 * 按 vs 的 mtime 倒序返回候选，供 animate 在个别 run 数据不全时换下一个。
 */
function listRunsWithAnimation(limit = 6) {
  const resultsDir = path.join(DATADIR, 'Results');
  if (!fs.existsSync(resultsDir)) return [];
  const rows = [];
  for (const name of fs.readdirSync(resultsDir)) {
    // Results 里可能有别的成员/别的任务留下的备份目录（如 _t11_prev_*），不是合法 runId，跳过。
    if (!RUN_ID_RE.test(name)) continue;
    const vs = path.join(resultsDir, name, 'LastRun.vs');
    const vsb = path.join(resultsDir, name, 'LastRun.vsb');
    if (!fs.existsSync(vs) || !fs.existsSync(vsb)) continue;
    rows.push({ runId: name, vs, vsb, mtime: fs.statSync(vs).mtimeMs });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  return rows.slice(0, limit);
}

const notReady = await guiNotReadyReason();
const candidates = listRunsWithAnimation(6);

test(
  'GUI 端到端：open_gui(reused) → animate(DISPLAY ON) → watch_results → gui_status',
  {
    skip:
      notReady ||
      (candidates.length === 0 ? `DATADIR 下没有同时具备 LastRun.vs/vsb 的 run：${DATADIR}` : undefined),
    timeout: 240000,
  },
  async (t) => {
    // dispatch.test 会临时改 process.env（MODULE_ROOT 指向桩模块）；本测试与它并发，
    // 必须显式清掉这些变量，保证服务器子进程加载真实 src/gui。
    const srv = startServer({ env: { CARSIM_MCP_MODULE_ROOT: '', CARSIM_MCP_DISABLE_GUI: '0' } });
    const startedVisualizer = [];
    try {
      await srv.initialize();

      // ---- 0) 先看桌面状态：没有浏览器进程就跳过，绝不重复拉起 ----
      const status0 = parseToolResult(
        await srv.request('tools/call', { name: 'carsim_gui_status', arguments: {} }, { timeoutMs: 30000 }),
      );
      assert.equal(status0.ok, true, 'gui_status 应成功');
      if (!status0.browser?.running) {
        t.skip('桌面上没有运行中的 CarSim_64（避免重复拉起），GUI e2e 跳过');
        return;
      }
      const browserPids = (status0.processes || [])
        .filter((p) => /CarSim_64\.exe/i.test(p.name || ''))
        .map((p) => p.pid);
      assert.ok(browserPids.length > 0, `应能列出 CarSim_64 进程，实际 ${JSON.stringify(status0.processes)}`);

      // ---- 1) open_gui：复用已有实例 ----
      const open = parseToolResult(
        await srv.request(
          'tools/call',
          { name: 'carsim_open_gui', arguments: { datadir: DATADIR } },
          { timeoutMs: 60000 },
        ),
      );
      assert.equal(open.ok, true, JSON.stringify(open));
      assert.equal(open.reused, true, '桌面已有 CarSim_64，必须 reused:true');
      assert.ok(Number.isInteger(open.pid) && open.pid > 0, `pid 应有效，实际 ${open.pid}`);
      assert.ok(browserPids.includes(open.pid), `reused pid 应命中已有进程：${open.pid} vs ${browserPids.join(',')}`);

      // ---- 2) animate：生成并播放 animator.par ----
      // gui.animator 有前置检查（vsb / road .ani 等），个别 run 数据不全时顺延到下一个候选。
      let anim = null;
      let sample = null;
      const skippedRuns = [];
      for (const cand of candidates) {
        const res = parseToolResult(
          await srv.request(
            'tools/call',
            { name: 'carsim_animate', arguments: { runId: cand.runId, display: 'on' } },
            { timeoutMs: 120000 },
          ),
        );
        if (res.ok) {
          anim = res;
          sample = cand;
          break;
        }
        if (res.code === 'CARSIM_PRECONDITION' || res.code === 'CARSIM_NOT_FOUND') {
          skippedRuns.push(`${cand.runId}:${res.code}`);
          continue;
        }
        // 共享模板 Runs\animator.par 会被 CarSim（VS Browser 启动/运行）自己重写成 9–10 行残片，
        // 这不是 MCP 侧缺陷；gui-dev 的内置 vendored 模板落地前，只能把这个外部前置条件当跳过处理。
        if (res.code === 'CARSIM_PARSE_ERROR' && /缺少 DATASET/u.test(String(res.message))) {
          t.skip(
            `共享动画模板被 CarSim 自身重写成 ${res.detail?.lines ?? '?'} 行残片（缺 DATASET）；` +
              'vendored 模板交付前跳过 GUI 端到端。',
          );
          return;
        }
        assert.fail(`animate 失败且不是可跳过的前置条件：${JSON.stringify(res).slice(0, 600)}`);
      }
      assert.ok(sample, `候选 run 全部数据不全：${skippedRuns.join(', ')}`);
      assert.ok(Number.isInteger(anim.pid) && anim.pid > 0, `visualizer pid 应有效，实际 ${anim.pid}`);
      assert.ok(fs.existsSync(anim.parPath), `animator par 应落盘：${anim.parPath}`);
      const parText = fs.readFileSync(anim.parPath, 'utf8');
      assert.ok(!/DISPLAY\s+OFF/i.test(parText), 'animator par 不允许含 DISPLAY OFF');
      assert.match(parText, /DISPLAY\s+ON/i);
      assert.ok(parText.includes(sample.runId) || parText.includes(sample.vs), 'par 应引用本次 run 的 vs');
      if (!anim.reused) startedVisualizer.push(anim.pid);

      // ---- 2b) 前置条件反向断言：故意缺 .vsb 的 run 必须在 1 s 内结构化失败，不能等 CarSim 弹窗 ----
      const knownNoVsb = path.join(DATADIR, 'Results', 'Run_moose_fwd50_50', 'LastRun.vsb');
      if (!fs.existsSync(knownNoVsb)) {
        const t0 = Date.now();
        const pre = parseToolResult(
          await srv.request(
            'tools/call',
            { name: 'carsim_animate', arguments: { runId: 'Run_moose_fwd50_50', display: 'on' } },
            { timeoutMs: 30000 },
          ),
        );
        const elapsed = Date.now() - t0;
        assert.equal(pre.ok, false, `缺 .vsb 的 run 必须失败：${JSON.stringify(pre).slice(0, 400)}`);
        assert.equal(pre.code, 'CARSIM_PRECONDITION', `错误码应原样透传，实际 ${pre.code}`);
        assert.ok(
          Array.isArray(pre.detail?.missing) && pre.detail.missing.length > 0,
          `detail.missing 应非空：${JSON.stringify(pre.detail).slice(0, 300)}`,
        );
        assert.ok(elapsed < 1000, `前置检查应在 1 s 内返回，实际 ${elapsed} ms（疑似被 CarSim 弹窗拖住）`);
        t.diagnostic(`✓ 前置条件快速失败：${elapsed} ms，missing=${pre.detail.missing.length} 项`);
      } else {
        t.diagnostic('Run_moose_fwd50_50 已有 .vsb，跳过 CARSIM_PRECONDITION 反向断言');
      }

      // ---- 3) watch_results：includeExisting 立刻拿已有完成 run ----
      const watch = parseToolResult(
        await srv.request(
          'tools/call',
          {
            name: 'carsim_watch_results',
            arguments: { includeExisting: true, maxRuns: 2, timeoutMs: 20000, stableMs: 500, pollMs: 300 },
          },
          { timeoutMs: 90000 },
        ),
      );
      assert.equal(watch.ok, true, JSON.stringify(watch).slice(0, 400));
      assert.ok(Array.isArray(watch.runs), 'runs 应为数组');
      assert.ok(watch.scanned > 0, 'watcher 应扫描到 Results 目录');
      for (const run of watch.runs) {
        assert.equal(typeof run.runId, 'string');
        assert.ok(run.artifacts && typeof run.artifacts.csv === 'string');
      }

      // ---- 4) gui_status：进程表与 DATADIR 解析 ----
      const status1 = parseToolResult(
        await srv.request('tools/call', { name: 'carsim_gui_status', arguments: { verbose: true } }, { timeoutMs: 30000 }),
      );
      assert.equal(status1.ok, true);
      assert.ok(Array.isArray(status1.processes) && status1.processes.length > 0);
      assert.equal(status1.browser.running, true);
      assert.ok(
        status1.browser.datadirs.some((d) => path.resolve(d).toLowerCase() === path.resolve(DATADIR).toLowerCase()),
        `browser.datadirs 应含 ${DATADIR}，实际 ${JSON.stringify(status1.browser.datadirs)}`,
      );
      const carSim = status1.processes.find((p) => /CarSim_64\.exe/i.test(p.name || ''));
      assert.ok(carSim && carSim.pid > 0 && carSim.windowTitle, 'gui_status 应给出窗口标题');
      assert.equal(path.resolve(carSim.datadir).toLowerCase(), path.resolve(DATADIR).toLowerCase());

      // 证据留档：断言通过后把关键数值打印出来，方便贴进 VERIFICATION
      t.diagnostic(
        `open_gui pid=${open.pid} reused=${open.reused} | animate pid=${anim.pid} par=${anim.parPath} | ` +
          `watch scanned=${watch.scanned} runs=${watch.runs.length} | browser=${status1.browser.count}`,
      );
    } finally {
      await srv.close();
      for (const pid of startedVisualizer) {
        try {
          execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } catch {
          /* 可视化器可能已自行退出 */
        }
      }
    }
  },
);
