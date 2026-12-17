/**
 * 日志：只写 stderr（可选再落 artifacts/logs），**永不写 stdout**。
 * stdout 是 MCP stdio 协议的专用信道，任何一行非 JSON-RPC 内容都会破坏握手。
 */
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOG_DIR = process.env.CARSIM_MCP_LOG_DIR || path.join(PROJECT_ROOT, 'artifacts', 'logs');
const LOG_FILE = process.env.CARSIM_MCP_LOG_FILE || path.join(LOG_DIR, 'mcp-server.log');
const MIN_LEVEL = String(process.env.CARSIM_MCP_LOG_LEVEL || 'info').toLowerCase();
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

let fileReady = null;
let fileDisabled = process.env.CARSIM_MCP_LOG_FILE === '0' || process.env.CARSIM_MCP_LOG_TO_FILE === '0';

function enabled(level) {
  return (LEVELS[level] || 20) >= (LEVELS[MIN_LEVEL] ?? 20);
}

function writeFileLine(line) {
  if (fileDisabled) return;
  if (!fileReady) {
    fileReady = mkdir(LOG_DIR, { recursive: true }).catch(() => {
      fileDisabled = true;
    });
  }
  fileReady
    .then(() => appendFile(LOG_FILE, line + '\n', 'utf8'))
    .catch(() => {
      fileDisabled = true;
    });
}

function emit(level, msg, extra) {
  if (!enabled(level)) return;
  const base = `[carsim-mcp] ${new Date().toISOString()} ${level.toUpperCase()} ${msg}`;
  let line = base;
  if (extra !== undefined) {
    let tail;
    try {
      tail = typeof extra === 'string' ? extra : JSON.stringify(extra);
    } catch {
      tail = String(extra);
    }
    line = `${base} ${tail}`;
  }
  // 只走 stderr：stdout 留给 JSON-RPC。
  process.stderr.write(line + '\n');
  writeFileLine(line);
}

export const log = {
  debug: (msg, extra) => emit('debug', msg, extra),
  info: (msg, extra) => emit('info', msg, extra),
  warn: (msg, extra) => emit('warn', msg, extra),
  error: (msg, extra) => emit('error', msg, extra),
  /** 绑定工具名，方便定位「哪次调用产生的日志」。 */
  tool(toolName) {
    return {
      debug: (msg, extra) => emit('debug', `[${toolName}] ${msg}`, extra),
      info: (msg, extra) => emit('info', `[${toolName}] ${msg}`, extra),
      warn: (msg, extra) => emit('warn', `[${toolName}] ${msg}`, extra),
      error: (msg, extra) => emit('error', `[${toolName}] ${msg}`, extra),
    };
  },
};

export const LOG_PATHS = Object.freeze({ dir: LOG_DIR, file: LOG_FILE });
