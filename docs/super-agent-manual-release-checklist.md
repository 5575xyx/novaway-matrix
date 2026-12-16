# Super-Agent 人工发布抽样清单

> 本清单是 SA-G12 的人工证据模板。自动化测试结果不能替代以下人工签名和观察记录。

## 抽样环境

- 日期：
- 操作者：
- 版本 / 工作树：
- 浏览器与版本：
- backend / UI 隔离端口：
- 数据库与 workspace：

## 必须人工观察并记录

- [ ] 创建 Run、编辑 Goal 和 Acceptance Criteria。
- [ ] 创建危险操作 Approval，确认未批准前不能执行。
- [ ] 批准后继续执行，并观察 Timeline / Task Graph / Event 顺序。
- [ ] 暂停、刷新、恢复，确认 checkpoint 和状态一致。
- [ ] 断开网络后刷新，恢复网络后确认状态可恢复。
- [ ] 关闭并重新启动 test-owned backend，确认 Run、Graph、Evidence、Verification 和 mutation history 保留。
- [ ] 观察一个 parallel Agent 成功、一个失败，确认 parent 不会伪造 completed。
- [ ] 禁用第三方 Agent 插件，确认后续调用被阻断并进入安全状态。
- [ ] 观察失败 Verification → Repair → 新 Evidence → 新 Verification → completed 全链路。
- [ ] 确认页面、事件和日志中没有 token、secret 或未脱敏凭证。
- [ ] 确认人工批准、插件 disable、cancel 和 backend stop 后没有残留 timer、listener 或 child process。

- [ ] 分别使用供应商 Judge 和 Agent 验证器，记录模型、结论和不可用时的处理结果。

## 证据

在干净的候选源码目录下进入 `packages/novaway`，将记录保存到 `.artifacts/sa-g12-manual-release.json`。旧位置可用 `SA_G12_RECORD` 指定。证据存入 `.artifacts/`，路径相对包目录。每项的 `evidence` 数组列出文件路径，顶层 `evidenceSha256` 以相同路径为键，值为该文件的 SHA-256。签名前用 `Get-FileHash -Algorithm SHA256` 核对文件，复核者核对现场记录与候选版本后再签署。执行 `bun run gate:sa-g12` 检查材料。脚本无法鉴别手写签名或证明截图来自该版本。

- 截图 / 录屏路径：
- Event / Run ID：
- Evidence ID：
- Verification ID：
- 观察到的问题：
- 回滚结果：

## 正式桌面包发布

1. 选择 prod，留空两个运行 ID，触发 `publish-desktop`。保留运行 ID 和源码 commit。下载该次运行的全部 `desktop-*` 工件，在 `packages/desktop/dist` 下按各自工件名解压，保留目录层级。候选工件保存 14 天。
2. 在同一 commit 的干净工作区核对安装包。记录的 `buildRun` 使用字符串形式的运行 ID，`version` 与工作流输入完全相同。填写 `environment.platform`、`model`、`protocol`、`databaseVersion` 四个环境字段。`releaseCandidate.binary` 指向实际观察的安装包，例如 `../desktop/dist/desktop-0/novaway-desktop-win-x64.exe`。在顶层 `assetSha256` 中以文件名为键登记所有 `novaway-desktop-*` 文件的 SHA-256，包括更新辅助文件。摘要只能证明文件一致，另行记录各平台实测范围。
3. 在 `packages/novaway/.artifacts/review` 中放置 `record.json` 与脱敏证据。记录中的证据路径以 `.artifacts/review/` 开头。仅对允许仓库读者查看和长期保留的脱敏材料，可在独立材料分支的 `desktop-review/` 下提交该目录内容，使用材料提交 SHA 触发 `desktop-review` 工作流。也可以由同仓库已有验收流程上传 `sa-g12-review` 工件，确保工件根目录有 `record.json`。
4. 在原 commit 上再次选择 prod，填入相同版本、候选运行 ID 和验收材料运行 ID。流程复用原包，核对更新清单和验收材料后才修改 Release。工件过期需重新构建并复核。

## 签名

- 操作者结论：`pass` / `fail` / `needs_review`
- 操作者签名：
- 复核者签名：
- 复核日期：

未填写签名和真实观察记录前，SA-G12 必须保持未通过，不能以自动化测试代替。
