# NovaWay Desktop 生产就绪度审查

**审查日期：2026-12-12**  
**范围：** Desktop 用户可触达功能及其依赖的 `packages/app`、`packages/desktop`、`packages/novaway`、`packages/core`；不审查 TUI。  
**方法：** 源码与发版 workflow 静态审查、既有测试/验收文档审查，以及两条真实发布门禁在隔离临时目录中运行。本报告区分已证实风险与尚缺生产证据；不是三平台实机、真实账户/模型或外部服务的完整验收。

## 结论

NovaWay Desktop 功能面广，已有大量自动化测试，也实现了 sidecar 重启、迁移校验、SQL 危险操作确认等保护。但**当前证据不足以宣称已达到公开下载级生产就绪（L3），更不足以宣称商业 GA（L4）**。较适合定位为受控内部试用，需明确签名、凭据、插件和失败恢复方面的限制。

### 已确认的生产阻塞/高风险

1. **正式验收门禁失败，且未接入 Desktop 发布工作流。** 在隔离环境执行 `bun run gate:sa-g12`，缺少真实发行候选的人工验收记录而失败；`bun run gate:release --require-review` 的 G1–G5、G7 通过，但 G6 因缺少真实 pass 样本及人工复核失败。`.github/workflows/publish-desktop.yml` 未调用这两条 gate。自动化/模拟模型测试不代表目标发行包与真实模型的人工验收。
2. **代码签名、公证不是发版硬门槛。** `.github/workflows/publish-desktop.yml` 将 Windows 未签名列为 warning；`packages/desktop/electron-builder.config.ts` 签名失败仍继续打包，macOS 签名/公证依证书配置而选用。公开分发首启、Defender/Gatekeeper 信任无法稳定保证。
3. **更新安全和回滚承诺不足。** 同一 builder config 设置 `verifyUpdateCodeSignature: false`；`packages/desktop/src/main/updater.ts` 设置 `allowDowngrade = true`。没有发现生产发版门禁绑定的灰度、坏版本自动回滚、连续启动失败恢复演练。允许降级不是自动等于漏洞，但不构成受控回滚保证。
4. **Provider 凭据静态保护不足。** `packages/novaway/src/auth/index.ts` 将 OAuth/API key 存入 `auth.json`，写入时请求 `0600` 文件权限，但没有使用 OS Keychain/Windows Credential Manager。复制用户数据/备份或同用户恶意进程的威胁模型下，保护不够。
5. **第三方插件没有 OS 进程隔离。** `packages/novaway/src/plugin/runtime/activation.ts` 通过动态 `import()` 在宿主进程加载 contribution。权限/capability 管理不等同于 OS 安全沙箱；若可安装运行第三方不可信代码，不能承诺强隔离。市场验收文档要求真实 Office ZIP，但 `test/plugin/office-marketplace.test.ts` 在未提供 archive/URL 时会 skip；市场 UI 生命周期测试不替代真实发布包验收。
6. **外部平台发布超时后重试可能重复发文。** `packages/desktop/src/main/platform/publish/runner.ts` 在点击发布后未观察到平台成功提示时返回 `failed`，并要求用户后台核实；`packages/app/src/pages/pulse/publish-types.ts` 又把所有 `failed`/`cancelled` 账号列为可重试。结果未知时再试仍可能重复造成外部副作用。
7. **定时任务交付采用 at-most-once 倾向，存在丢任务窗口。** `packages/novaway/src/cron/service.ts` 先标记触发/删除一次性任务并持久化，再异步 fork prompt 交付。若进程在两者之间退出，该次任务会丢；代码注释也明确选择避免重复而接受漏重试。

8. **内置网关凭据会随客户端交付（取决于构建配置）。** [`publish-desktop.yml:142`](../.github/workflows/publish-desktop.yml#L142) 将发布 Secret 传给编译步骤，[`build-node.ts:167`](../packages/novaway/script/build-node.ts#L167) 将非空值作为字符串内联，[`provider.ts:1674`](../packages/novaway/src/provider/provider.ts#L1674) 把它用作内置网关凭据。这类客户端凭据不能视为保密。没有检查真实发行产物或 Secret；如果该值是共享、有计费或高权限凭据，应在公开发布前改为按用户发放短期、限额、可撤销的令牌，并评估已发行值是否需要轮换。
9. **数据库的 TLS 选项不等于验证对端。** [`postgres.ts:32`](../packages/novaway/src/database/drivers/postgres.ts#L32)、[`mysql.ts:35`](../packages/novaway/src/database/drivers/mysql.ts#L35) 启用 TLS 时配置 `rejectUnauthorized: false`，[`sqlserver.ts:41`](../packages/novaway/src/database/drivers/sqlserver.ts#L41) 配置 `trustServerCertificate: true`。生产库连接应默认验证服务端证书并允许配置受信任 CA；在此之前不建议将这些加密连接当作跨不可信网络的安全保证。另一个独立问题：[`database.tsx:918`](../packages/app/src/pages/database.tsx#L918) 的确认回调再次读取当前 SQL 和目标，而不是执行已确认的快照；翻页也按当前目标重发旧 SQL。应固定 SQL、连接和库，翻页只用于已确认的只读查询。这是静态路径发现，未在真实数据库复现。
10. **Windows 卸载默认清理旧配置目录。** [`installer.nsh:138`](../packages/desktop/resources/installer/installer.nsh#L138) 的普通卸载路径递归移除 `$APPDATA` 下对应 App ID 的目录；标准更新被排除。这不是“所有工作区和数据库都会被删除”，影响取决于存储位置和迁移状态；仍需在旧存储及自定义盘各测一次卸载、重装和恢复，并改为默认保留用户数据、清理前明确确认。

## 功能矩阵

| 功能域 | 评级 | 证据与差距 | 建议验收 |
|---|---|---|---|
| 安装、签名、更新、回退 | **不达标（已确认）** | workflow 签名失败可 warning 放行；更新签名验证关闭、可降级；无门禁化的回滚证据。 | 生产 channel 强制 Windows 签名/macOS 公证和更新完整性验证；干净机器上演练安装、升级、失败启动恢复、回退。 |
| 发行候选/真实使用验收 | **不达标（门禁失败）** | `gate:sa-g12` 缺记录；`gate:release --require-review` 缺 G6 记录；两者未接 Desktop 发布 workflow。 | 对确切 SHA-256 二进制完成真实人工验收和模型试点，独立复核，发布 workflow 校验构建号/记录匹配。 |
| 启动、sidecar、存储迁移 | **部分达标（正面证据）** | `packages/desktop/src/main/index.ts` 有 sidecar 退避重启/健康检查；`storage-migration.ts` 有 staging、复制校验、DB integrity check 和失败回滚，并有单测。无三平台正式安装包升级/断电演练证据。 | 目标安装包测旧版本迁移、中断、磁盘不足、恢复和数据一致性。 |
| 项目、会话、聊天、模型/工具/权限 | **证据不足（模型质量）** | App/服务有大量测试；`docs/creova-release-acceptance.md` 明确模拟模型不证明真实决策可靠，要求真实模型试点。本次人工门禁缺少该记录。 | 按发布模型/provider 建真实任务集，测成功率、越权、误报完成、成本和延迟，绑定构建和模型版本。 |
| 凭据与账户 | **不达标（已确认）** | `auth/index.ts` 文件存储并设置 `0600`，未见系统安全存储集成。 | OS credential store、旧凭据迁移/撤销/轮换、导出和日志脱敏验收。 |
| 插件、市场、MCP | **不达标（信任边界）/部分达标（功能）** | 宿主内动态导入；真实 Office archive 测试缺包时 skip；已有 browser lifecycle gate 只覆盖受控 UI 路径。 | 第三方代码独立进程/OS 隔离；对真实签名发布包运行安装、调用、停用、卸载 gate。否则明确仅允许可信来源。 |
| Office 文件编辑/导入导出 | **部分达标/证据不足** | 有多格式编辑器与 e2e，但一些用例是 fixture 页面/回调；`document-file.ts`、`tool/office-doc.ts` 对不支持结构走只读/拒绝写入。没有真实 Office 格式/版本保真矩阵。 | 用真实黄金文件测公式、批注、图片、字体、密码文档、损坏、冲突保存及往返保真；界面明确只读降级。 |
| 外部平台发布 | **不达标（重复副作用风险）** | 点击成功但确认提示超时标为 `failed`，而 failed 可以重试；平台网页结构/账号规则可变。 | 增加 `unknown/needs-confirmation` 终态，结果未知时禁重试，先人工核实；真实测试账号逐平台定期 smoke。 |
| 定时任务/自动化 | **部分达标（交付恢复）** | 先落盘“已触发”再执行，进程退出可漏任务；有 cron 测试但不等于崩溃恢复验证。 | 持久化 claim/ack 队列、幂等键、重启恢复/死信；或明示 at-most-once 语义。 |
| 数据库连接/SQL 工作台 | **生产库接入不达标** | 有危险 SQL 确认、可选只读断言和分页上限，但部分驱动关闭对端证书验证；参见上面的 SQL 目标绑定问题。参见 `app/src/pages/database.tsx`、`novaway/src/database/service.ts`；driver 对查询、事务、取消和版本兼容的行为不同，缺统一兼容矩阵证据。 | 对每种 DB/driver 版本测权限、超时、取消、大结果分页、断连恢复与只读一致性。 |
| 知识库/记忆/演进 | **证据不足（质量/规模）** | 有 `eval:memory`、关系/evolution 测试命令；没发现真实代表性质量基线及大规模性能阈值绑定 Desktop 发布。 | 定义召回、精度、陈旧信息、删除隔离指标；多工作区及 1k/10k/100k 文档规模测试纳入 CI。 |
| 诊断/崩溃后支持 | **部分达标/证据不足** | 有主进程日志与重启记录；未找到包含脱敏校验、体积限制、健康摘要的一键诊断包及其真实支持流程证据。 | 增加用户预览后导出的脱敏诊断包、崩溃提示和明确恢复指引。 |
| 语音、本地模型、Android 模拟器、浏览器/电脑控制 | **证据不足（设备兼容）** | 有对应运行逻辑、平台检测和部分测试；依赖 OS、麦克风、GPU/SDK/Java/ADB/浏览器等本机环境。无覆盖各平台/硬件的实机 smoke 记录。 | 建最低硬件/OS矩阵，测权限、下载中断、取消、热插拔、资源占用和失败降级。 |
| 性能、卡顿、资源占用 | **部分达标/证据不足** | 有专项渲染/交互/插件性能测试及此前大工作区列表优化验收；缺少完整发行构建上的长会话、低配设备、超大文件树/知识库长期内存与 CPU/GPU 阈值门禁。 | 对长会话、大工作区、插件组合、编辑器和知识库设量化预算并持续回归。 |
| Git / 工作树 / 编辑器 / PTY | **部分路径有证据** | 文件条件写现有测试覆盖外部并发改动拒绝覆盖；Git 面板、工作树、PTY 各有实现和专项用例。不是跨平台 shell、仓库冲突、子进程回收的发布验收。 | 验收大仓库、工作树清理、外部改文件、切库后终端隔离及退出回收。 |
| 远程连接 / 移动配对 | **证据不足，不作上线承诺** | `mobile-runtime-and-pairing-adr.md` 为方案；本轮没有把方案、远端连接配置或现有会话 API 等同于已验收的设备身份、撤销和重连。 | 如果作为 Desktop 发布能力，验收端到端设备认证、撤销、断连补同步、写入幂等。 |
| 通知 / 任务中心 / Arena / 应用设置 | **部分路径有证据** | 通知有持久化去重的浏览器 E2E、任务中心/Arena/设置有界面实现；未见整套桌面系统通知权限及从通知跳转恢复工作区、不同 provider 对比失败的同构建证据。 | 原生打包验证关闭窗口、睡眠唤醒、重复通知及跨工作区定位，覆盖对比场景的部分失败与取消。 |

## 已有的正面证据

- sidecar 有有限次数退避重启和健康检查；迁移使用 staging、副本校验、DB integrity check。
- SQL 工作台有写操作确认、只读校验和结果分页上限。
- 发布流程会等待平台成功状态，未确认时不会谎报成功，而会提示核查；问题是 UI 仍允许重试。
- App/Desktop 有广泛 unit/E2E；此前专项验证过大工作区任务列表、子任务懒加载、归档竞态和历史消息分页。只能证明这些具体路径，不代表其它功能域或所有发行平台。

- 补跑 Desktop 4 个定向测试文件（发布驱动、更新策略、条件写入、迁移）：**31 通过、0 失败**，不涉及真实平台发布、安装或更新服务。

## 验证范围与限制

- 工作树 `HEAD=a83d5f1b`，`origin/main=045ef385`；当前目录有大量既有改动和未跟踪文件，本次未回退或清理，也未将 dirty tree 冒充干净发行构建。
- 门禁在隔离临时目录中执行，没有发布、部署或访问真实用户账号/数据库。
- 本轮没有重跑全仓 typecheck/lint/所有测试/三平台打包；没有做三平台实机升级、真实模型试点、真实市场包安装、外部账号发布、Office 黄金文件、数据库灾难恢复或长时性能测试。
- `docs/production-readiness-gates.md` 是 2026-10-27 快照，只作为风险分级参考，不作为当前源码结论。
- 所以“证据不足”不代表功能已坏，也不能解释成已经达到生产级。

## 发布前优先级

### P0：公开发布前闭环

1. 签名、公证、更新完整性验证成为生产发版硬门禁，并检查实际 Release 产物。
2. 针对确切发布 SHA 完成 SA-G12 真实手测和独立复核；workflow 强制校验记录。
3. 为目标模型/provider 跑真实安全任务试点，完整完成人工 G6 复核；门禁按版本绑定。
4. 发布结果未知时禁止盲目重试，新增人工核实状态，避免重复副作用。
5. 明确插件信任政策；允许不可信插件则先有实际隔离，否则限制可信来源并明确告知用户。

6. 不下发共享高权限网关密钥；数据库驱动默认校验服务端证书，高危 SQL 确认绑定目标和文本。

### P1：扩大 Beta/GA 前

- 将凭据迁入 OS 安全存储；演练旧凭据迁移、撤销与脱敏。
- 将定时任务改成可恢复的持久化交付，或明示 at-most-once 限制。
- 做三平台旧版本升级/回退、备份恢复和故障注入演练。
- 补齐 Office、知识库、数据库 driver、语音/Android/浏览器能力的真实兼容/规模矩阵。
- 提供脱敏诊断包和崩溃后的可执行恢复/支持流程。
- 对长会话、大工作区和低配设备建立性能/内存门禁。

## 最终判断

**当前不是“功能都不能用”，而是若干主路径实现与测试较完善，但分发信任、凭据保护、插件安全边界、外部副作用恢复和真实发行验收未形成闭环。** 建议按受控内部试用定位；P0 完成后再评估公开 Beta，GA 还需补 P1、三平台实机演练和可执行的支持/恢复承诺。

## 2026-12-12 整改记录（以此节为准，前文保留为整改前快照）

- 外部发布已区分待核实结果并从重试列表排除；数据库写确认和分页已绑定原请求。仍需真实平台测试账号和测试数据库验收。
- Desktop 的 Node 服务构建不再内联共享网关 API Key。发布只传网关地址；需鉴权时配置运行时 `NOVAWAY_GATEWAY_API_KEY` 或本地 builtin Provider 凭据。不要把凭据写入地址。此项不改变独立 CLI 的构建策略。若以前的包包含共享凭据，需在服务端评估轮换；重新打包不会撤销旧凭据。
- PostgreSQL、MySQL 系列、SQL Server 开启 TLS 后验证证书，按配置 ID 和 TLS 选项隔离连接缓存。SSH 转发保留数据库原主机名。使用内部 CA 时应先让运行环境信任该 CA，并用与证书匹配的主机名连接；不自动回退到明文。尚未通过真实 DB/SSH 矩阵验收。
- Windows prod 需要仓库变量 `NOVAWAY_WINDOWS_PUBLISHER`（签名证书的发布者名称）以及 Azure OIDC 和 Trusted Signing 配置，见 `.github/workflows/publish-desktop.yml`；不允许自签兜底。macOS prod 必须配置 Apple 证书与公证凭据。正式渠道不再接受无法认领的本地安装包，不支持自动降级；需要紧急回退时应以更高版本重新发布已验证的代码。
- `publish-desktop.yml` 在所有矩阵任务通过后，集中校验清单中的版本、文件大小和 SHA-512，合并同平台不同架构，再先上传安装包后上传更新清单。独立的 `publish.yml` 并未改成相同的分阶段流程。此处为代码层整改，不能替代真实签名、公证、旧版升级与故障恢复演练。
