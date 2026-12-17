/** 测试桩：core/par.mjs —— 够 MCP 适配层（read_par / get_params / set_params）跑通。 */
import fs from 'node:fs';
import path from 'node:path';

export function detectFormat(file) {
  const value = String(file || '').toLowerCase();
  if (value.endsWith('.sim')) return 'simfile';
  return 'par';
}

export function readParFile(file, text) {
  const content = typeof text === 'string' ? text : fs.readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/).map((line, index) => ({ no: index + 1, text: line }));
  return { format: detectFormat(file), lines, eol: '\r\n', hasBom: false };
}

export function countLines(text) {
  return String(text ?? '').split(/\r?\n/).length;
}

export function getEntries() {
  return [
    { name: 'TSTOP', value: '10', lineNo: 3, kind: 'entry', raw: 'TSTOP 10' },
    { name: 'TSTEP', value: '0.0005', lineNo: 4, kind: 'entry', raw: 'TSTEP 0.0005' },
    { name: 'PARSFILE', value: 'Procedures\\Proc_A.par', lineNo: 9, kind: 'include', raw: 'PARSFILE Procedures\\Proc_A.par' },
  ];
}

export function getParam(doc, name) {
  return getEntries(doc).find((entry) => entry.name === name) ?? null;
}

export function getDatasetIdentity() {
  return { category: 'RunControl', title: 'stub dataset' };
}

export async function deriveRun(cfg, options = {}) {
  const runId = options.newRunId || options.runId || 'Run_stub_derived';
  const parPath = path.join(cfg.dataDir, 'Runs', `${runId}.par`);
  return { runId, parPath, overrides: { dir: path.dirname(parPath) }, provenancePath: null, edits: [] };
}
