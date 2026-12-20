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

## 文件审查与长会话回归

在 `packages/ui` 下运行 `bun script/bench-session-diff.ts`。脚本先重复读取同一个补丁 1,500 次，再读取 1,200 个不同的补丁，每个含 300 行上下文。前后两次堆采样都让出事件循环并触发垃圾回收。比较版本时使用相同脚本、独立 Bun 进程，交替运行三轮取中位数。

| 本机 Bun 基准 | 修改前 | 限制缓存并提前复用解析结果后 |
| --- | ---: | ---: |
| 重复读取总耗时 | 169.7 ms | 0.7 ms |
| 不同补丁读取完毕后的 JS 堆增量 | 55.1 MiB | 6.3 MiB |

文件审查最多保留 128 个最近使用的补丁，补丁文本总量最多为 4,194,304 个 UTF-16 码元。单个补丁超过预算时仍可查看，但跳过缓存。解析对象也会占用内存，文本预算不能直接换算成进程内存上限。

长会话测试至少采集 60 帧，并持续到最后一段文字进入 DOM。默认 4 倍降速下要求帧间隔 P95 小于 50 ms，最大帧间隔和最长主线程任务都小于 100 ms，最后一段从注入到 DOM 更新小于 150 ms。本次记录 101 帧，P95 为 16.7 ms，最大间隔 16.8 ms，最后一段耗时 27.2 ms。该指标不包含网络传输和 GPU 显示时间。

## 终端与主进程

在 `packages/app` 下运行 `bun test --preload ./happydom.ts ./src/addons/serialize.test.ts ./src/utils/terminal-writer.test.ts ./src/utils/dev-server-detect.test.ts`。在 `packages/desktop` 下运行 `bun test ./src/main`。

- 使用 Ghostty WASM、120 列、35 行、10,000 行回滚区，写入 4,000 行绿色 BUILD 标记和普通编译日志。在同一缓冲区交替调用旧版和新版序列化器五轮，中位耗时由 134.2 ms 降到 59.8 ms。每轮生成的 280,026 个 UTF-16 码元逐一相同。长历史保存仍是同步操作，不能据此推断界面能在一帧内完成切换。
- 后续版本在终端断开并排空待写数据后分段保存。在 `packages/app` 运行 `bun --preload ./happydom.ts script/bench-terminal-snapshot.ts`，每轮对比同一份历史的同步和分段结果。五轮同步耗时中位数为 59.6 ms，分段总耗时中位数为 55.4 ms，每轮最长片段的中位数为 5.2 ms。每 16 行检查一次 4 ms 时间预算，机器负载和垃圾回收可能使片段超过预算。脚本只测序列化，未计入存储写入、终端重连和绘制。
- 交互测试 `terminal keeps its running connection` 先验证分屏与合并时不重连，再新建终端并切回原标签，核对 WebSocket 重连游标与已接收的 4,000 行输出长度相同。终端关闭、工作区清理和旧快照晚到由 `terminal-snapshots.test.ts` 与 `terminal-writer.test.ts` 覆盖。
- 连续报告 50,000 段日志，每 100 段中包含一次相同的本地服务地址。三轮地址检测中位耗时由 210.9 ms 降到 11.9 ms，每轮只报告一次地址。该项只测地址识别。
- Windows 端口查询在一次扫描期间共享结果。实机同时请求 8 次，共触发 1 次扫描，约 2.86 秒后返回。WSL 转换的并发与失败重试覆盖使用模拟执行器。

## 三栏工作台实测

| 场景 | 结果 |
| --- | --- |
| 约 250 条任务的首屏 | 挂载任务行从 251 降到 24，DOM 元素从约 4477 降到 1547 |
| 首屏 JavaScript | 资源解码后大小从约 3497 KiB 降到 2437 KiB。文件图标在首次使用时按需加载 |
| 三窗口持续 240 秒 | 每窗 396 个分块，完成 686 次切换。回收后堆由 38–39 MiB 增至 45 MiB，元素数由 2179 增至 2206 |
| 400 轮流式对话 | 一次采样中帧间隔 P95 为 16.8 ms，末尾距离为 0 px |
| 工具运行期间继续输出代码 | 同一浏览器进程连续跑 10 次。每次更新 6 次，原有 12 个代码块均未重新处理，首个代码块保持挂载 |

数据来自本机浏览器和模拟接口。堆采样不包含 Electron 主进程、GPU、原生终端进程或外部网页进程。四分钟的增量不能用于推断全天内存走势。首屏大小按首屏就绪时已加载的脚本计算，不能当作完整安装包大小。
