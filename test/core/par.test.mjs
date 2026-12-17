import assert from 'node:assert/strict';
import test from 'node:test';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { resolveConfig } from '../../src/config.mjs';
import {
  cloneDoc,
  getDatasetIdentity,
  getEntries,
  getMacros,
  listIncludes,
  parsePar,
  readParFile,
  replaceInclude,
  replaceMacros,
  serializePar,
  setParam,
  writeParFile,
} from '../../src/core/par.mjs';

const cfg = resolveConfig({});
const FIXTURE_DIR = path.join(import.meta.dirname, '..', 'fixtures');
// 精确内容断言只对 repo 内 fixture 做；DATADIR 下的 par 会被 CarSim GUI/新 run 重写。
const RUN_PAR = path.join(FIXTURE_DIR, 'run.moose.par');
const ANIM_PAR = path.join(cfg.dataDir, 'Runs', 'animator.par');
const END_PAR = path.join(cfg.dataDir, 'Results', 'Run_moose_fwd50_50', 'LastRun_end.par');

test('fixture run par：parse → serialize 逐字节相等（保留注释/顺序/宏/CRLF）', async () => {
  const original = await fsp.readFile(RUN_PAR, 'utf8');
  const doc = parsePar(original, { name: RUN_PAR });
  assert.equal(doc.format, 'par');
  assert.equal(doc.eol, '\r\n');
  assert.equal(doc.hasBom, false);
  assert.equal(doc.lineCount, 87);
  assert.equal(serializePar(doc), original);
  assert.equal((await readParFile(RUN_PAR)).lineCount, 87);
});

test('真实 animator par 与 LastRun_end.par：只做 round-trip 性质断言', async (t) => {
  let checked = 0;
  for (const file of [ANIM_PAR, END_PAR]) {
    const original = await fsp.readFile(file, 'utf8').catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (original === null) continue;
    const doc = parsePar(original, { name: file });
    assert.equal(serializePar(doc), original, `${path.basename(file)} 回写不一致`);
    checked += 1;
  }
  if (checked === 0) return t.skip('本机没有 animator.par / LastRun_end.par');
});

test('# 注释行不参与键值匹配，但原文保留；键匹配大小写不敏感', async () => {
  const doc = await readParFile(RUN_PAR);
  assert.equal(getEntries(doc, '#FullDataName').total, 0);
  assert.ok(doc.lines.some((l) => l.kind === 'comment' && l.raw.startsWith('#FullDataName')));
  assert.equal(getEntries(doc, 'tstep').entries[0].value, '0.0005');
  assert.equal(getEntries(doc, 'TSTEP').total, 1);
  assert.equal(getEntries(doc, 'TSTEP', { ci: false }).total, 0);
});

test('PARSFILE 首行是 directive（无值），其余是 include 且相对路径原样保留', async () => {
  const doc = await readParFile(RUN_PAR);
  assert.equal(doc.lines[0].kind, 'directive');
  assert.equal(doc.lines[0].keyword, 'PARSFILE');
  assert.equal(doc.lines[0].value, '');
  const includes = listIncludes(doc);
  assert.ok(includes.length >= 3, `include 数 ${includes.length}`);
  const proc = includes.find((i) => i.rel.startsWith('Procedures\\'));
  assert.ok(proc);
  assert.equal(proc.lineNo, 53);
  assert.match(proc.rel, /^Procedures\\Proc_moose_fwd50_50\.par$/u);
});

test('setParam 只改值、保留 ; unit ! doc 后缀，且不改原 doc', async () => {
  const doc = await readParFile(RUN_PAR);
  const res = setParam(doc, 'tstep', '0.001');
  assert.equal(res.change.lineNo, 5);
  assert.equal(res.change.from, '0.0005');
  assert.equal(res.change.to, '0.001');
  assert.match(res.doc.lines[4].raw, /^tstep\s+0\.001/u);
  assert.equal(doc.lines[4].value, '0.0005');
  assert.equal(res.doc.lineCount, doc.lineCount);
  // 带 unit/doc 的行：只换值，后缀原样
  const end = await readParFile(END_PAR);
  const r2 = setParam(end, 'TSTEP', '0.002');
  assert.match(r2.doc.lines[r2.change.lineNo - 1].raw, /^TSTEP\s+0\.002\s+; s ! Time step for numerical integration/u);
});

test('不存在的键追加到 END 之前，END 仍是最后一个非空行', async () => {
  const doc = await readParFile(RUN_PAR);
  const res = setParam(doc, 'TSTOP', '3');
  const nonEmpty = res.doc.lines.filter((l) => l.raw !== '');
  assert.equal(nonEmpty.at(-1).keyword, 'END');
  const idx = res.doc.lines.findIndex((l) => l.keyword === 'TSTOP');
  assert.equal(res.doc.lines[idx].value, '3');
  assert.ok(idx < res.doc.lines.length - 1);
});

test('第 5 个参数 createIfMissing:false 时抛 NOT_FOUND，结构键默认拒绝', async () => {
  const doc = await readParFile(RUN_PAR);
  assert.throws(() => setParam(doc, 'NO_SUCH_KEY', '1', { createIfMissing: false }), (e) => e.code === 'CARSIM_NOT_FOUND');
  for (const key of ['PARSFILE', 'MODEL_LAYOUT', 'END']) {
    assert.throws(() => setParam(doc, key, 'x'), (e) => e.code === 'CARSIM_ARG_INVALID', `${key} 应被拒绝`);
  }
  assert.throws(() => setParam(doc, 'tstep', 'a\nb'), (e) => e.code === 'CARSIM_ARG_INVALID');
});

test('getEntries 支持 all/limit/截断标记', async () => {
  const doc = await readParFile(RUN_PAR);
  const sp = getEntries(doc, 'symbol_push');
  assert.ok(sp.total >= 3, `symbol_push 只有 ${sp.total} 条`);
  const limited = getEntries(doc, 'symbol_push', { limit: 2 });
  assert.equal(limited.entries.length, 2);
  assert.equal(limited.truncated, true);
  assert.equal(limited.total, sp.total);
  const first = getEntries(doc, 'symbol_push', { all: false });
  assert.equal(first.entries.length, 1);
  assert.equal(first.truncated, false);
});

test('getMacros 返回 $(NAME)$ → value，replaceMacros 可链式展开', async () => {
  const text = ['SIMFILE', 'SET_MACRO $(A)$ $(B)$Results\\Run_x\\LastRun', 'SET_MACRO $(B)$ C:\\base\\', 'END', ''].join('\r\n');
  const doc = parsePar(text, { name: 'x.sim' });
  const macros = getMacros(doc);
  assert.deepEqual(macros, { '$(A)$': '$(B)$Results\\Run_x\\LastRun', '$(B)$': 'C:\\base\\' });
  // replaceMacros 一次性递归展开所有已知宏
  assert.equal(replaceMacros('$(A)$', macros), 'C:\\base\\Results\\Run_x\\LastRun');
});

test('replaceInclude 按子串/正则匹配并返回新 doc，原 doc 不变', async () => {
  const doc = await readParFile(RUN_PAR);
  const res = replaceInclude(doc, 'Procedures\\', 'C:\\ascii\\Proc_copy.par');
  assert.ok(res.change, '应命中 Procedures include');
  assert.equal(res.change.to, 'C:\\ascii\\Proc_copy.par');
  const line = res.doc.lines[res.change.lineNo - 1];
  assert.equal(line.value, 'C:\\ascii\\Proc_copy.par');
  assert.equal(res.doc.lineCount, doc.lineCount);
  assert.equal(doc.lines[52].value.startsWith('Procedures\\'), true);
  assert.equal(replaceInclude(doc, 'NOT_EXIST\\', 'x').change, null);
});

test('getDatasetIdentity 读 CATEGORY / DATASET_TITLE / #FullDataName', async () => {
  const doc = await readParFile(END_PAR);
  const id = getDatasetIdentity(doc);
  assert.ok(id.title || id.category || id.fullName, `identity 为空：${JSON.stringify(id)}`);
  const run = await readParFile(RUN_PAR);
  const id2 = getDatasetIdentity(run);
  assert.match(id2.fullName ?? '', /CarSim Run Control|Moose/u);
});

test('BOM 与 LF 文件读写保持原编码/EOL', () => {
  const text = '\ufeffPARSFILE\r\nMODEL_LAYOUT i_i\r\ntstep 0.1\r\nEND\r\n';
  const doc = parsePar(text, { name: 'bom.par' });
  assert.equal(doc.hasBom, true);
  assert.equal(serializePar(doc), text);
  const lf = parsePar('PARSFILE\nMODEL_LAYOUT i_i\nEND\n', { name: 'lf.par' });
  assert.equal(lf.eol, '\n');
  assert.equal(serializePar(lf), 'PARSFILE\nMODEL_LAYOUT i_i\nEND\n');
});

test('writeParFile 落盘后可原样读回（中文目录）', async () => {
  const dir = await fsp.mkdtemp(path.join(cfg.artifactsDir, 'test-par-中文-'));
  try {
    const doc = await readParFile(RUN_PAR);
    const out = path.join(dir, '副本.par');
    await writeParFile(out, doc);
    const back = await readParFile(out);
    assert.equal(serializePar(back), serializePar(doc));
    assert.equal(back.lineCount, 87);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('cloneDoc 深拷贝后修改互不影响', async () => {
  const doc = await readParFile(RUN_PAR);
  const copy = setParam(cloneDoc(doc), 'tstep', '0.01').doc;
  assert.equal(getEntries(doc, 'tstep').entries[0].value, '0.0005');
  assert.equal(getEntries(copy, 'tstep').entries[0].value, '0.01');
});
