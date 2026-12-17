/**
 * R23：从已派生（override include 为绝对路径）的 run 再派生 procedure。
 * 链式派生必须落在新 run 自己的 overrides（纯 ASCII），并留下 # derived-from 注释。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { deriveRun } from '../../src/core/derive.mjs';
import { getEntries, listIncludes, parsePar, serializePar } from '../../src/core/par.mjs';
import { readUtf8, runParPath } from '../../src/core/paths.mjs';
import { BASE_RUN, cleanupRun, makeTempDataDir, makeTestRunId } from './helpers.mjs';

const ASCII = /^[\x20-\x7e]+$/u;
const OVERRIDES_RE = /[\\/]runs[\\/]Run_[^\\/]+[\\/]overrides[\\/]/u;

// 所有派生写入都落在临时 DATADIR（junction 镜像只读子目录），绝不写用户数据目录
const TEMP = await makeTempDataDir('r23');
const cfg = TEMP.cfg;
test.after(async () => {
  await TEMP.cleanup();
});

/** 派生一次，返回新 runId 与回读后的 par doc */
async function deriveOnce(tag, baseRunId, opts) {
  const runId = makeTestRunId(tag);
  const r = await deriveRun(cfg, { baseRunId, newRunId: runId, ...opts });
  const parText = await readUtf8(runParPath(cfg, runId));
  const doc = parsePar(parText, { name: 'x.par' });
  return { runId, r, doc, parText };
}

const includeOf = (doc, needle) =>
  listIncludes(doc).find((inc) => String(inc.rel).toLowerCase().includes(needle.toLowerCase())) || null;

const derivedComments = (doc) => doc.lines.filter((l) => l.kind === 'comment' && /^#\s*derived-from/u.test(l.raw));

test('R23 链式派生 procedure：X → Y 都成功，Y 的 include 指向自己的 overrides 且纯 ASCII', { timeout: 120_000 }, async (t) => {
  const ids = [];
  t.after(async () => {
    for (const id of ids) await cleanupRun(id);
  });

  const X = await deriveOnce('r23x', BASE_RUN, { target: 'procedure', edits: { SPEED_TARGET_CONSTANT: 45 } });
  ids.push(X.runId);
  const xInc = includeOf(X.doc, 'overrides');
  assert.ok(xInc, 'X 的 procedure include 应已改写为 overrides 绝对路径');
  assert.ok(ASCII.test(xInc.rel), `X include 必须纯 ASCII，实际 ${xInc.rel}`);
  assert.ok(OVERRIDES_RE.test(xInc.rel), `X include 应落在 runs/<runId>/overrides，实际 ${xInc.rel}`);
  assert.ok(xInc.rel.includes(X.runId));

  const Y = await deriveOnce('r23y', X.runId, { target: 'procedure', edits: { SPEED_TARGET_CONSTANT: 40 } });
  ids.push(Y.runId);

  const yInc = includeOf(Y.doc, 'overrides');
  assert.ok(yInc, 'Y 的 procedure include 必须指向新副本；未命中说明链式派生仍失败');
  assert.ok(ASCII.test(yInc.rel), `Y include 必须纯 ASCII，实际 ${yInc.rel}`);
  assert.ok(OVERRIDES_RE.test(yInc.rel), `Y include 应在 overrides 下，实际 ${yInc.rel}`);
  assert.ok(yInc.rel.includes(Y.runId), `Y include 必须属于 ${Y.runId}，实际 ${yInc.rel}`);
  assert.ok(!yInc.rel.includes(X.runId), `Y include 不应仍指向 X（${X.runId}）`);
  assert.equal(path.isAbsolute(yInc.rel), true, 'include 应为绝对路径形态');

  // 回读校验：注释行不进 entries，序列化可往返
  const reparsed = parsePar(serializePar(Y.doc), { name: 'y.par' });
  assert.equal(reparsed.lines.length, Y.doc.lines.length);
  assert.deepEqual(reparsed.lines.map((l) => l.kind), Y.doc.lines.map((l) => l.kind));
  assert.equal(
    getEntries(Y.doc, 'SPEED_TARGET_CONSTANT', { all: true }).entries.length,
    0,
    'run par 本身不含 procedure 参数（参数在 override 副本里）',
  );

  // Y 的 override 副本内容取自 X 的副本，并带上 Y 的改动
  const copyDoc = parsePar(await readUtf8(yInc.rel), { name: 'copy.par' });
  assert.equal(getEntries(copyDoc, 'SPEED_TARGET_CONSTANT', { all: true }).entries[0].value, '40');
});

test('R23 派生 par 带 # derived-from 注释，逐层指向上游数据集名', { timeout: 120_000 }, async (t) => {
  const ids = [];
  t.after(async () => {
    for (const id of ids) await cleanupRun(id);
  });

  const X = await deriveOnce('r23c1', BASE_RUN, { target: 'procedure', edits: { SPEED_TARGET_CONSTANT: 44 } });
  ids.push(X.runId);
  const commentsX = derivedComments(X.doc);
  assert.equal(commentsX.length, 1, 'X 应有一条 derived-from 注释');
  assert.match(commentsX[0].raw, /Procedures[\\/]Proc_/u);
  assert.match(commentsX[0].raw, new RegExp(`\\(base ${BASE_RUN}\\)$`, 'u'));

  const Y = await deriveOnce('r23c2', X.runId, { target: 'procedure', edits: { SPEED_TARGET_CONSTANT: 43 } });
  ids.push(Y.runId);
  const commentsY = derivedComments(Y.doc);
  assert.equal(commentsY.length, 2, 'Y 应保留 X 与自己的 derived-from（回溯链）');
  assert.match(commentsY[0].raw, new RegExp(`\\(base ${X.runId}\\)$`, 'u'), '第一条是本层 Y 的来源');
  assert.match(commentsY[1].raw, new RegExp(`\\(base ${BASE_RUN}\\)$`, 'u'), '第二条是继承自 X 的来源');
  assert.match(commentsY[1].raw, /Procedures[\\/]Proc_/u, '注释应指向上游数据集名而不是 overrides 路径');
  assert.ok(!commentsY[1].raw.includes('overrides'), `注释不应含物理覆盖路径：${commentsY[1].raw}`);

  const incLine = Y.doc.lines.findIndex(
    (l) => l.kind === 'include' && String(l.value).toLowerCase().includes('overrides'),
  );
  const cmtLine = Y.doc.lines.findIndex((l) => l.raw === commentsY[0].raw);
  assert.equal(cmtLine, incLine + 1, '本层注释应紧跟在 include 行之后');
});

test('R23 include 指向的绝对路径文件被删 → CARSIM_NOT_FOUND 且点明缺失文件', { timeout: 120_000 }, async (t) => {
  const ids = [];
  t.after(async () => {
    for (const id of ids) await cleanupRun(id);
  });

  const X = await deriveOnce('r23m1', BASE_RUN, { target: 'procedure', edits: { SPEED_TARGET_CONSTANT: 46 } });
  ids.push(X.runId);
  const xInc = includeOf(X.doc, 'overrides');
  assert.ok(xInc);
  await fsp.rm(xInc.rel, { force: true });
  assert.equal(await fsp.access(xInc.rel).then(() => true, () => false), false);

  await assert.rejects(
    deriveRun(cfg, {
      baseRunId: X.runId,
      newRunId: makeTestRunId('r23m2'),
      target: 'procedure',
      edits: { SPEED_TARGET_CONSTANT: 40 },
    }),
    (e) => {
      assert.equal(e.code, 'CARSIM_NOT_FOUND');
      const detail = JSON.stringify(e.detail || {});
      assert.ok(e.message.includes(xInc.rel) || detail.includes(path.basename(xInc.rel)),
        `错误消息应点明缺失文件，实际：${e.message} / ${detail}`);
      return true;
    },
  );
});

test('R23 回归：target:"run" 链式派生无需 include，也能连续两次成功', { timeout: 120_000 }, async (t) => {
  const ids = [];
  t.after(async () => {
    for (const id of ids) await cleanupRun(id);
  });

  const A = await deriveOnce('r23r1', BASE_RUN, { target: 'run', edits: { iprint: 60 } });
  ids.push(A.runId);
  assert.equal(getEntries(A.doc, 'iprint', { all: true }).entries[0].value, '60');
  assert.equal(derivedComments(A.doc).length, 0, 'run 目标不加 derived-from 注释');

  const B = await deriveOnce('r23r2', A.runId, { target: 'run', edits: { iprint: 80 } });
  ids.push(B.runId);
  assert.equal(getEntries(B.doc, 'iprint', { all: true }).entries[0].value, '80');
  assert.equal(
    includeOf(B.doc, 'Procedures')?.rel,
    'Procedures\\Proc_moose_fwd50_50.par',
    'run 目标的 procedure include 应保持相对路径不变',
  );
});
