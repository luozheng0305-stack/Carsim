/**
 * 测试用最小 stdio JSON-RPC 客户端（不依赖 @modelcontextprotocol/sdk）。
 *
 * MCP stdio 帧格式：**换行分隔的 JSON**（SDK 的 ReadBuffer 按 `\n` 切分，
 * 见 @modelcontextprotocol/sdk/dist/esm/shared/stdio.js serializeMessage）。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.resolve(HERE, '../..');
export const SERVER_ENTRY = path.join(PROJECT_ROOT, 'bin', 'carsim-mcp.mjs');

const DEFAULT_TIMEOUT = 30_000;

function encode(message) {
  return Buffer.from(`${JSON.stringify(message)}\n`, 'utf8');
}

/**
 * 启动服务器子进程。
 * @param {{env?:Record<string,string>,args?:string[],cwd?:string}} [options]
 */
export function startServer(options = {}) {
  const child = spawn(process.execPath, [SERVER_ENTRY, ...(options.args || [])], {
    cwd: options.cwd || PROJECT_ROOT,
    env: {
      ...process.env,
      CARSIM_MCP_ARTIFACTS:
        process.env.CARSIM_MCP_ARTIFACTS || path.join(PROJECT_ROOT, 'artifacts'),
      ...(options.env || {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let buffer = Buffer.alloc(0);
  let nextId = 1;
  let closed = false;
  const pending = new Map();
  const stderrChunks = [];
  const notifications = [];

  const settleAll = (error) => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };

  child.stderr.on('data', (chunk) => {
    stderrChunks.push(chunk.toString('utf8'));
  });

  child.on('exit', (code, signal) => {
    closed = true;
    settleAll(
      Object.assign(new Error(`服务器进程已退出（code=${code}, signal=${signal}）`), {
        code: 'SERVER_EXITED',
        stderr: stderrChunks.join(''),
      }),
    );
  });

  child.on('error', (error) => {
    settleAll(error);
  });

  function handleMessage(message) {
    if (message && typeof message.id !== 'undefined' && message.id !== null) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(Object.assign(new Error(message.error.message), message.error));
      else entry.resolve(message.result);
      return;
    }
    notifications.push(message);
  }

  function drain() {
    for (;;) {
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      const lineText = buffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
      buffer = buffer.subarray(newline + 1);
      if (!lineText.trim()) continue;
      try {
        handleMessage(JSON.parse(lineText));
      } catch (error) {
        settleAll(Object.assign(new Error(`响应不是合法 JSON：${error.message}`), { body: lineText }));
        return;
      }
    }
  }

  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    drain();
  });

  /** 发一条 JSON-RPC 请求并等待响应。 */
  function request(method, params = {}, { timeoutMs = DEFAULT_TIMEOUT } = {}) {
    if (closed) return Promise.reject(new Error('服务器进程已关闭'));
    const id = nextId++;
    const message = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Object.assign(new Error(`请求超时：${method}`), { code: 'TIMEOUT', method }));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(encode(message));
    });
  }

  /** 发一条通知（无 id）。 */
  function notify(method, params = {}) {
    if (closed) return;
    child.stdin.write(encode({ jsonrpc: '2.0', method, params }));
  }

  async function initialize(clientInfo = { name: 'carsim-handshake', version: '0.0.0' }) {
    const result = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo,
    });
    notify('notifications/initialized', {});
    return result;
  }

  async function close() {
    if (closed) return;
    child.stdin.end();
    const done = new Promise((resolve) => child.once('exit', resolve));
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, 3000);
    await done;
    clearTimeout(timer);
  }

  return {
    child,
    request,
    notify,
    initialize,
    close,
    notifications,
    stderr: () => stderrChunks.join(''),
    get pid() {
      return child.pid;
    },
  };
}

/** 从 tools/call 结果里取出 JSON 载荷。 */
export function parseToolResult(result) {
  if (!result || !Array.isArray(result.content) || result.content.length === 0) {
    throw new Error(`工具结果缺少 content：${JSON.stringify(result).slice(0, 400)}`);
  }
  const text = result.content.find((item) => item.type === 'text')?.text;
  if (typeof text !== 'string') throw new Error('工具结果缺少 text 内容');
  return JSON.parse(text);
}
