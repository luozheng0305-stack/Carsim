# empty-root fixture

`CARSIM_MCP_MODULE_ROOT` 指到这里时，`src/core`、`src/cosim`、`src/gui` 全都不存在，
用于验证适配层把「模块未就绪」转成结构化 `CARSIM_NOT_READY`，而不是让进程崩溃。
