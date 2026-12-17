/**
 * test/gui/all.mjs — GUI 单测聚合入口。
 *
 * 为什么需要它：Node 24 的 `node --test <dir>` 把位置参数当 glob/文件处理，不再自动展开目录，
 * 于是 `node --test test/gui` 会报 "Cannot find module ...test\gui"。
 * 这里用 test/gui/package.json 的 "main" 指向本文件，使目录参数被解析成这个入口，
 * 从而让 `node --test test/gui` 真的能跑完整套 GUI 单测。
 *
 * 注意：本文件名故意不匹配单测后缀，所以按文件通配（test/gui 下的 .test.mjs）执行时
 * 不会重复跑同一批用例。
 */

import './animator.test.mjs';
import './browser.test.mjs';
import './procs.test.mjs';
import './watch.test.mjs';
