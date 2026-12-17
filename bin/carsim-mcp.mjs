#!/usr/bin/env node
/**
 * carsim-mcp 入口（stdio）。
 *
 * stdout 是 JSON-RPC 唯一通道：这里把 console.log/info/warn/debug 全部改道 stderr，
 * 并在发生未捕获异常时只记录、不退出（退出会把 MCP 客户端挂死）。
 */
import { log } from '../src/mcp/log.mjs';

const stringify = (value) => {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

const toStderr = (...args) => {
  try {
    process.stderr.write(`${args.map(stringify).join(' ')}\n`);
  } catch {
    /* stderr 也可能被关闭，忽略 */
  }
};

// 禁止任何库往 stdout 打日志。
console.log = toStderr;
console.info = toStderr;
console.warn = toStderr;
console.debug = toStderr;

process.on('uncaughtException', (err) => {
  log.error(`uncaughtException: ${err?.stack || err}`);
});
process.on('unhandledRejection', (reason) => {
  log.error(`unhandledRejection: ${reason?.stack || reason}`);
});
process.on('warning', (warning) => {
  log.warn(`${warning?.name || 'Warning'}: ${warning?.message || warning}`);
});

const argv = process.argv.slice(2);
if (argv.includes('--version') || argv.includes('-v')) {
  process.stdout.write('carsim-mcp 0.1.0\n');
  process.exit(0);
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write(
    [
      'carsim-mcp — CarSim 2022.1 MCP 服务器（stdio）',
      '',
      '用法: node bin/carsim-mcp.mjs',
      '',
      '环境变量:',
      '  CARSIM_PROG_DIR        CarSim 程序目录',
      '  CARSIM_DATA_DIR        CarSim 可写数据库目录',
      '  CARSIM_MCP_ARTIFACTS   产物根目录（默认 <项目>/artifacts）',
      '  CARSIM_MATLAB_EXE      MATLAB 可执行文件',
      '  CARSIM_MCP_DISABLE_GUI 1 = 禁用 GUI 工具族',
      '',
      '协议: MCP over stdio（stdout 只走 JSON-RPC，日志走 stderr）',
      '',
    ].join('\n'),
  );
  process.exit(0);
}

const { startStdio } = await import('../src/mcp/server.mjs');
startStdio().catch((err) => {
  log.error(`启动失败：${err?.stack || err}`);
  process.exitCode = 1;
});
