# 三栏工作台性能回归

## 复现方式

在 `packages/app` 目录下使用 PowerShell，指定一个空闲端口。交互用例模拟会话、文件和终端接口，使用 Chromium 和生产前端。以下命令会构建前端，在独立端口运行预览。

```powershell
$env:PLAYWRIGHT_INTERACTION_FIXTURES_ONLY = "1"
$env:PLAYWRIGHT_PRODUCTION = "1"
$env:PLAYWRIGHT_PORT = "45884"
$env:PLAYWRIGHT_WORKERS = "1"
bun run test:e2e:local
```

单独运行多窗口持续测试时，用环境变量指定秒数。默认未设置时，常规回归只用一个页面跑四次切换。

```powershell
$env:NOVAWAY_SOAK_SECONDS = "240"
bun run test:e2e:local --grep "large sidebar stays"
Remove-Item Env:NOVAWAY_SOAK_SECONDS
```

## 观察项

- 多窗口用例创建三个独立浏览器上下文，窗口宽度为 1280 和 1440 像素。每个上下文收到额外 5000 条模拟任务，其中 4500 条是展开的子任务。应用会裁剪根任务。测试要求列表超过 370 个分块，每块最多 12 行。
- 每次循环都滚到列表另一端并切换文件，检查目标分块已挂载、编辑器内容正确、挂载的任务行少于 90 行。每 50 轮通过 CDP 请求垃圾回收，然后采样 JavaScript 堆和页面元素数。结束时每个窗口相对基线的堆增量须小于 24 MiB，元素增量须小于 500，且没有未捕获的页面错误。
- 长会话用例装入 400 轮对话，默认 CPU 降速 4 倍。查看日志中的 `long-session-streaming`、`long-session-bottom-gap` 和 `rich-markdown-stable-decorations`，分别检查帧间隔、底部跟随和流式更新时已有代码块的重复处理次数。

## 本轮实测

| 场景 | 结果 |
| --- | --- |
| 约 250 条任务的首屏 | 挂载任务行从 251 降到 24，DOM 元素从约 4477 降到 1547 |
| 首屏 JavaScript | 资源解码后大小从约 3497 KiB 降到 2437 KiB。文件图标在首次使用时按需加载 |
| 三窗口持续 240 秒 | 每窗 396 个分块，完成 686 次切换。回收后堆由 38–39 MiB 增至 45 MiB，元素数由 2179 增至 2206 |
| 400 轮流式对话 | 一次采样中帧间隔 P95 为 16.8 ms，末尾距离为 0 px |
| 工具运行期间继续输出代码 | 同一浏览器进程连续跑 10 次。每次更新 6 次，原有 12 个代码块均未重新处理，首个代码块保持挂载 |

数据来自本机浏览器和模拟接口。堆采样不包含 Electron 主进程、GPU、原生终端进程或外部网页进程。四分钟的增量不能用于推断全天内存走势。首屏大小按首屏就绪时已加载的脚本计算，不能当作完整安装包大小。
