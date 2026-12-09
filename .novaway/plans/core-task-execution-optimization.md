# NovaWay 核心任务执行底座优化提升方案

- 版本：v1.0
- 日期：2026-12-05
- 状态：实施中（阶段 0 基线排查与早期缺陷修复；安装版子代理 Forbidden 根因尚未确认，未达到验收门槛）
- 适用范围：NovaWay 会话执行核心、上下文与压缩、工具与子代理、验证与交付、桌面/安装版可靠性

## 1. 摘要

NovaWay 已具备会话循环、工具调用、上下文溢出处理、自动压缩、停止钩子、工作流策略、任务/子代理和验证机制。下一阶段的主要问题不是缺少更多自然语言指令，而是需要让任务执行具备统一、持久化、可观测、可恢复、可验收的生命周期语义。

近期出现的症状包括：任务只输出“我将开始……”便结束、压缩后执行中断、界面任务进度与实际轮次不匹配、子代理调用失败或主会话无法看到具体故障、开发版与安装版行为不一致。这些症状可能分属模型结束判定、消息归属、工具执行、恢复或打包环境，不能只通过一条提示词推断根因。

另有一个需单列处理的生产环境回归：同一网关/模型配置下，`bun dev:desktop` 可以成功发起子代理请求，但安装版子代理失败，界面错误为 `Forbidden: request was blocked by a gateway or proxy. You may not have permission to access this resource`. 这说明当前优先怀疑打包态与开发态在子代理请求路径上的差异（例如 endpoint/path、鉴权头、代理转发、模型/provider 继承、环境变量、请求体或资源配置），不能先假设网关整体不可用；主会话成功也不能证明子代理实际发出的请求完全相同。此项列为独立 P0/P1 根因排查与发布阻断验收。

本方案建议建立“任务执行协议（Task Execution Protocol）”：每轮具有独立 turn ID、状态机、结束原因、验证证据与恢复点；运行事件持久化并由界面订阅；恢复时以结构化状态及工作区事实为准；验证结果决定交付状态；所有自动重试都有预算、幂等策略和可审计原因。

核心原则：

1. 模型的 `stop` 是模型停止生成，不自动等于任务完成。
2. 计划、待办、工具事件、验证与最终状态必须严格归属当前 `sessionID + turnID`。
3. 恢复不能依赖界面仍存活或上下文摘要完整；服务重启后也能识别未完成/中断轮次。
4. “完成”必须有与任务类型相适配的证据；“部分完成、阻塞、取消、未验证”是合法终态。
5. 可靠性优先于无边界重试；任何自动续跑均应有限次、可解释、可取消。

## 1.1 当前实施记录（2026-12-05）

已开始处理任务执行异常，并将安装版子代理 Forbidden 纳入同一优化计划的发布阻断项。当前已完成的代码改进改善错误可见性、稳定 workflow turn 归属与一类任务回复兜底，并继续实现 Todo 按 turn 隔离，**不等于安装版子代理根因已修复**：

- `TaskTool.runTask` 现在检查子会话 assistant 的结构化 API 错误；失败会作为工具错误回传主任务，不再仅返回空文本。对 API 错误附带 provider/model、HTTP 状态、已脱敏 endpoint（去除 query/fragment）及白名单 request ID，以便区分安装态配置漂移；不写入凭证。
- HTML 格式的 401/403 响应会显示可读的网关/代理拒绝摘要；错误元数据中 URL 会去掉 query/fragment，避免将 URL 凭证参数写入元数据。
- 修复短计划式回复的检测条件，并添加一次性补答逻辑测试。它只是保险丝，不是一般性的任务完成判定。
- 定向回归已通过：workflow turn anchor、prompt 兜底、子代理 403 错误回传和错误脱敏测试 4 pass；`git diff --check` 无空白错误。一次 `packages/novaway` typecheck 因 Windows `VirtualAlloc` / `errno=1455` 内存不足而崩溃（非 TypeScript 诊断），设置 `GOMAXPROCS=2` 的重试仍未及时结束；检查时系统可用内存约 285 MB，故为避免继续挤压用户环境而中止。随后在系统内存恢复后以 `GOMAXPROCS=4 bun run typecheck` 通过（仅覆盖 `packages/novaway`）；在 turn anchor 改动后，曾遇到当前未提交的 `src/tool/edit.ts` 的 `Effect.Success` 临时类型错误；重新验证时该问题已消失，最新 `GOMAXPROCS=4 bun run typecheck` 通过。

### 安装版子代理故障当前结论

2026-12-07 安装版取证：截图的请求 ID `a6615ff2b87e7eb9-LAX` 与本地保存的 verification 子会话 403 一致。父、子会话都使用 `builtin/gpt-6.2-sol`，安装版实际调用的主机和 `/v1` 基础路径与当前仓库 `.env.local` 中的开发配置一致。403 是站点 Web Application Firewall 的 HTML 拒绝页，不是模型 API 的 JSON 错误。这个请求在模型服务前被拒，解释了网关应用日志里没有对应请求的现象。历史日志也记录过主会话收到此类 403，不能把站点拦截简单归因于子代理继承。

尚未拿到防火墙侧命中的具体规则，也未在已安装版本上验证放行成功。客户端应识别此类非重试错误、保留请求 ID 和去 query 的端点，不记录完整请求或拦截页，不静默换模型或路由。下一步由网关维护者按 Ray ID 和 UTC 时间查询防火墙事件；如果确认误报，在服务端复核规则或使用正式授权的 API 入口。然后在同一配置下对主会话与 verification 子会话做安装版 smoke。开发配置地址相同不等于已验证开发版此次请求成功，或已排除所有构建差异。

### Todo/turn 归属基线审计

基线审计确认原实现存在结构性归属缺口：`TodoTable` 以 `(session_id, position)` 为主键，行上没有 `turn_id`；`Todo.Service` 的 `update/get/add/updateSingle/remove` 均只按 `sessionID` 查询或覆盖；`session.todo` API 和 app `session_todo` 缓存也只按 session 取值。与此同时，`workflow/policy.ts` 已有 turn 状态。审计还发现 prompt 循环会追加合成 user 消息并在下一次循环重新取“最后一条 user”；若直接用 `lastUser.id` 当 turn ID，内部合成续跑提示会被误认成新 turn，可能重置路由/预算状态。现已改为以最新含非合成用户内容的消息作为稳定 turn anchor，并在每次循环中沿用该 anchor；新到达的真实用户消息会自然切换 anchor。覆盖合成续跑消息的单测已通过。`SessionTodo` 已添加 scope 列并以 `(session_id, scope_id, position)` 为主键；普通 Todo 按稳定 turn anchor 隔离，goal Todo 保持跨轮持久；旧无 goal 数据保留在 legacy scope，不自动复制到新轮。工具上下文、session.todo 查询、更新事件（含 reset/turnID）、SDK/OpenAPI 和前端迟到事件过滤已同步调整。定向回归：Todo 15 pass、prompt/子代理相关 6 pass、App reducer 26 pass，App typecheck 通过。`packages/novaway` typecheck 曾长时间无输出，进程随后结束但没有可读结果，最终状态仍待重跑确认。

迁移不能只给 Todo 增加可空列：读写 API、更新事件 schema、SDK/OpenAPI、工具调用上下文、前端当前 turn 的确定与缓存 key、历史 Todo 的归档/清理语义必须一起调整。实施决策为以 loop 固定的稳定 turn anchor ID 作为 turn key；旧行设置 legacy 语义，不将旧进行中任务自动复制到新轮。迁移已新增，重建 Todo 表并保留历史数据；正式验收前仍需核对旧库迁移兼容性与重复 position 的数据风险，并完成 Novaway typecheck。
当前目标文件及测试文件有本地修改；工作区另有大量与本计划无关的用户文件，实施期间必须保留且不纳入本任务改动。

## 2. 背景与当前基础

### 2.1 已有能力（代码盘点）

- `packages/novaway/src/session/prompt.ts`：主执行循环，已处理工具调用续环、模型输出长度截断续跑、连续压缩保护、Stop hook/verification gate 限次、裸文本提问拦截，以及本地未提交的“纯计划式回复一次补答”逻辑。
- `packages/novaway/src/session/processor.ts`：消费模型流、工具调用和 finish 事件，持久化 assistant/tool 状态。
- `packages/novaway/src/session/compaction.ts`：上下文选择、压缩、近期内容保留、压缩摘要、最近读写文件补充及压缩失败重试。
- `packages/novaway/src/session/tool-budget.ts`：可选地裁剪发送给模型的旧工具结果；默认预算为无限，避免默认丢弃有用上下文。
- `packages/novaway/src/session/run-state.ts`：运行器、会话 busy/idle、取消和后台任务取消。
- `packages/novaway/src/workflow/policy.ts` 与 `policy.sql.ts`：已有按会话保存的 turn ID、路由、phase、verification/delivery 状态和事件表。
- `packages/novaway/src/session/prompt.ts` 集成子任务、团队 mailbox、工作流门禁、目标执行和学习/记忆等能力。

### 2.2 主要缺口

1. 会话运行状态（busy/idle）与任务生命周期语义尚未统一：idle 无法说明完成、失败、取消还是等待用户。
2. 已有 workflow policy 有 turn ID/event，但需要审计其与消息、工具、Todo、前端订阅、恢复及多轮并发之间的关联是否始终一致；它不能未经核验就被视为完整执行账本。
3. 模型正常 stop 的后处理不等于任务完成验证；“有无实质交付”的启发式检查只能是低置信度补救，不应成为通用完成裁判。
4. 自动恢复点及进程重启后的恢复路径需要有系统级保证，不能只靠用户重新点击继续或依赖聊天压缩摘要。
5. 子代理派发、请求发出、模型选择、鉴权、工具执行、结果回传要贯穿同一可观察的因果链；特别要修复开发版成功而安装版返回网关/代理 Forbidden 的差异。
6. 开发态通过不代表安装包通过；实际 bundle、资源、路径、IPC、数据库迁移与配置环境需要单独的生产构建测试。
7. 错误、finish reason、压缩原因、验证结果等信息需形成统一、脱敏的诊断事件和可查询的指标。

## 3. 目标与非目标

### 3.1 目标

- 任何任务终止都可回答：当前轮次发生了什么、为什么结束、做了哪些操作、哪些未完成、是否验证、能否继续。
- 刷新窗口/重启服务后，前端仍能显示当前 turn 的真实状态与最后进展。
- 防止跨轮待办、事件和验证结果污染当前任务。
- 对短暂、可重试故障进行安全恢复；对不可重试错误给出可操作原因。
- 长任务压缩上下文后保留足够的执行状态，继续工作而不是仅总结历史。
- 支持按任务风险选择验证强度，并确保最终陈述不超出证据。
- 在开发、打包和安装环境建立一致性回归。

### 3.2 非目标

- 不追求所有任务都自动运行到“成功”；需要用户决策、安全审批或外部依赖时应暂停并说明。
- 不以额外的通用 LLM 裁判请求判断每轮是否“真的完成”。此类调用增加成本/延迟且判断不稳定。
- 不照搬任一竞品全部实现；只借鉴可验证的工程模式，并以 NovaWay 现有架构与用户体验为准。
- 不在本方案阶段调整模型供应商、默认模型或付费策略。

## 4. 设计原则与参考产品经验

Claude Code 官方资料描述了“收集上下文—采取行动—验证”的 agent loop，并将工具、Skills、Hooks 和子代理作为不同扩展层；Qoder CLI 文档提供 Plan、Goal、Workflow 等模式，并强调计划后持续执行；OpenAI 的多代理指南建议只对独立、边界清楚的工作使用子代理，主代理负责协调与整合。NovaWay 应吸收的共性是“执行机制结构化、边界明确、状态持续可见”，而不是复制 UI 名称或无限自动化。

- 确定性机制（状态转换、权限、取消、重试预算、验证入口）由宿主实现，不交给提示词猜测。
- 模型负责理解目标、选择工具、分析结果和生成交付；宿主负责保存事实、约束副作用并判定流程状态。
- Skills/项目指令提供按需知识；hooks 负责生命周期检查；子代理处理边界明确的独立工作；主会话对结果负责。
- 计划应是可更新的执行状态，而不是仅存在于模型文本或历史 Todo 中的 UI 装饰。

## 5. 核心方案：任务执行协议（TEP）

### 5.1 身份模型

每个用户请求创建唯一 `turnID`（建议沿用已有 workflow turn ID，避免重复造 ID），并为一次执行生命周期保留唯一 `runID` 或 `attemptID`。定义：

- `sessionID`：对话容器。
- `turnID`：用户请求/用户确认所对应的业务轮次；新的用户消息开启新 turn。
- `runID`：一次实际执行尝试；暂停恢复可以是同一 turn 的新 run。
- `parentRunID`：重试/恢复与原 run 的关系。
- `messageID`、`toolCallID`、`jobID`、`childSessionID`：关联具体执行产物。

所有事件必须带 `sessionID + turnID + runID`。不允许用“最近一条 assistant/Todo”作为当前任务归属的隐式推断。

### 5.2 生命周期状态

建议将执行状态与对话 busy/idle 分开：

`queued → running → waiting_for_tool → running → verifying → completed`

可发生的暂停/终态：

- `waiting_for_user`：需要 question 或审批；不是失败，也不是完成。
- `blocked`：明确的外部/权限/环境阻塞，保存原因与恢复条件。
- `failed`：不可自动恢复的请求、处理或工具失败。
- `interrupted`：用户取消、进程关闭或意外中断；可恢复性需单独标识。
- `partial`：有部分成果但未达到目标或验证条件。
- `completed`：满足任务类型的完成条件，且最终交付已持久化。

`busy/idle` 仍可作为瞬时 UI 运行指示，但不得代替上述业务终态。状态转换应由宿主服务验证合法性并写事件；重复事件须幂等。

### 5.3 结束原因（Finish/Exit taxonomy）

统一结束原因枚举，最少包括：

- `model_stop`、`tool_calls_pending`、`length_limit`、`provider_error`、`tool_error`、`permission_denied`
- `question_requested`、`approval_requested`、`verification_failed`、`verification_unavailable`
- `context_compaction`、`compaction_failed`、`budget_exhausted`、`max_steps`
- `user_cancelled`、`process_interrupted`、`timeout`、`internal_error`

每个结束事件记录 `finishReason`（供应商原始值）、`exitReason`（NovaWay 标准值）、`lastCompletedStep`、未完成工具数、验证状态、是否可恢复。供应商原始 finish 必须保留，不能被标准化覆盖。

### 5.4 事件账本与可观察性

建立/扩展持久化事件账本，至少支持：`run.started`、`phase.changed`、`tool.started/completed/failed`、`compaction.started/completed/failed`、`verification.started/completed`、`run.paused/resumed/finished`。

要求：

- 所有事件可按 turn 查询，按创建顺序重放；写入与状态更新尽量处于同一事务/一致性边界。
- 事件是可观察进度事实；提示文本不是事件事实。
- 支持前端重连后按 cursor/序号补齐缺失事件，再切换实时订阅，避免刷新才恢复。
- 日志记录结构化元数据：provider/model 标识、finish、步数、工具名与状态、估算 tokens、压缩次数、耗时、验证结果、重试原因；绝不写 API key、授权头、完整 prompt/用户正文或完整工具输出。
- 诊断包应可导出并可脱敏，供用户报告“任务停止”时定位。

## 6. 子系统优化设计

### 6.1 执行循环与恢复

- 将 `prompt.ts` 主循环中分散的终止/续跑决策整理成明确决策表或小型纯函数（如 `nextAction`）：执行工具、继续模型、压缩、请求用户、验证、终止或恢复。
- 保留每轮明确的循环预算：最大模型步数、最大输出续跑次数、最大空回复补答次数、最大连续压缩次数、工具重试预算、总耗时/令牌预算。预算耗尽必须产生明确终态与说明。
- 仅对可判定为瞬时错误（连接重置、429/可重试 5xx 等）按 provider retry-after/backoff 策略重试；参数错误、认证失败、权限拒绝、工具副作用不确定等禁止盲目重试。
- 工具副作用工具应支持幂等键或执行状态核查；恢复时不能重复执行已完成的写入、删除、提交、部署等动作。
- 中断后从最后一个已持久化检查点恢复，先校验仍在运行的工具/后台 job 状态，再决定继续或要求用户介入。
- 空计划回复补答只作为短期、低置信度保险丝：限定语言/长度/格式，最多一次；记录触发指标，设置关闭开关，并通过测试校准误报率。后续应由执行状态和验证证据替代宽泛文本分类。

### 6.2 上下文与压缩

压缩输入和摘要必须围绕执行状态组织：

1. 原始用户目标、用户明确约束、审批与决策。
2. 已完成项及其证据（文件/工具调用/命令结果）。
3. 未完成项、当前步骤、阻塞原因、下一步动作。
4. 当前 turn/run ID、工作目录/worktree、模型与权限模式。
5. 测试/验证命令、退出码和剩余失败。
6. 重要文件事实、尚待重新读取确认的内容。

压缩规则：

- 完成项不可凭模型摘要制造；引用持久化工具/验证事件。
- 未完成任务不得被总结成完成；“不确定”需保留不确定。
- 压缩后核对当前工作区状态（例如 git diff/status、工具 job 状态）；需要事实时重新读取文件，不依赖旧摘要。
- 保留最近一段原文、重要决策和未完成工具调用；压缩失败必须进入可见 blocked/failed 状态，不应静默清空或结束。
- 继续维持当前不默认裁剪工具输出的策略，除非以评测证明预算裁剪不会破坏任务成功率。
- 增加压缩质量评测集：随机抽取长任务，将压缩前后关键事实、待办和最终结果进行断言/人工评分。

### 6.3 计划与进度

- Todo/任务计划必须写入 turn 级主键；新 turn 默认不继承旧 turn 的进行中任务，除非用户明确继续旧任务。
- 计划项具备 `pending/running/completed/blocked`、依据事件、更新时间和责任主体（主会话/子代理）。
- 计划变化应通过工具或宿主状态更新持久化，模型文本“接下来我会……”不算进度。
- UI 显示当前运行阶段、正在执行的工具、最近完成项、验证阶段和等待原因；压缩活动用轻量状态指示，不在对话正文展示内部压缩摘要。
- 前端刷新时读取当前 turn snapshot + event cursor；先回放缺口，再订阅实时事件，防止闪烁和旧轮次数据串入。

### 6.4 验证与完成判定

按任务类型选择验收策略：

- 问答/分析：结果内容存在，必要时引用可靠来源或明确不确定性。
- 文档：目标文件存在、结构符合要求、引用/链接检查（适用时）。
- 代码变更：至少检查 diff/格式或 lint；根据包的项目规则跑 typecheck/test/build；变更风险越大，验证越强。
- 高风险操作：需要用户确认与执行后状态核验，不允许模型自证完成。

验证记录至少包含命令/验证器、开始结束时间、退出码、摘要和关联 turn/run。无法执行验证时设置 `unverified` 并说明原因。最终答复模板依据实际状态区分：已完成、部分完成、阻塞、失败、已取消、未验证；禁止把计划或工具启动等同于成功。

不建议每次 `model_stop` 都发起另一个 LLM judge。可优先使用确定性判据、任务特定验证器与已有验证门禁；需要模型评估时仅作补充证据，并保持“模型判断≠客观验证”的标签。

### 6.5 工具与子代理可靠性

#### 安装版子代理 Forbidden 专项（必须纳入本轮修复）

对比开发版 `bun dev:desktop` 与已打包安装版从子代理派发到网关响应的完整请求链。以脱敏 HAR/结构化诊断和可复现 mock 网关为准，不记录 API key/token。至少逐项对比：

1. 子代理选用的 provider/model/variant、base URL 与 API 路径；确认没有意外使用默认模型、空 endpoint、过期的模型注册或错误的模型别名。
2. 主会话与子代理的凭证解析来源和优先级（仅记“配置项/环境变量/内置网关凭证”等来源标识）；确认打包环境没有丢失必要配置或读取不同 profile。
3. HTTP method、请求 URL/path、Authorization 与其他必需 headers 的存在性/格式、组织/项目路由头、请求体字段和模型能力参数；对敏感值只比较 hash/布尔状态。
4. Electron main/renderer/utility process 的代理、证书、网络权限、环境变量继承、IPC 转发和请求发起进程；确认子代理请求没有绕开主会话使用的代理客户端或鉴权注入器。
5. 打包产物中的 provider adapter、模型元数据、动态依赖、asar/unpacked 资源、配置 schema 和迁移是否与开发态一致；检查生产构建 tree-shaking/条件导出差异。
6. 网关返回的 HTTP status、稳定错误 code、request/correlation ID、响应阶段与脱敏响应摘要。区分网关策略拒绝、鉴权/路由错误与客户端请求不一致，不把所有 Forbidden 统一显示为“检查权限”。

修复应优先让主会话和子代理共用同一套 provider/model/credential/request builder 与 transport；若因隔离而不能共享实例，则共享确定性的请求构造/鉴权解析接口，并保留最小权限。禁止通过硬编码 token、关闭网关校验、降级 TLS 或无条件放宽权限“修好”问题。若网关策略确实不允许子代理访问，应展示网关 request ID 与可操作的权限说明，并让主任务以结构化失败结果安全收尾。

**专项验收**：同一配置、同一模型及 mock gateway 下，开发版和 packaged 安装版对子代理产生等价的 endpoint、鉴权状态、请求体关键字段与结果处理；成功、401/403、429、5xx、超时、代理断连都能被正确分类和回传主会话。随后用用户实际网关执行受控 smoke，确认安装版收到成功响应；如仍为 403，凭 request ID 在网关侧确认策略原因。该 smoke 不执行有副作用的工具。

子代理生命周期需覆盖：`dispatch_requested → request_sent → accepted/running → completed/failed/cancelled/timed_out`。每个阶段保留 provider/model、child session、请求关联 ID、错误分类、耗时和结果摘要。

- 在真正发起网关请求之前，主会话应能区分“尚未派发”与“网关拒绝/连接失败”。
- 显式记录继承的 provider/model/variant/credential source（credential 只记录来源类型或是否存在，不记录秘密）。
- 子代理失败要作为结构化结果反馈主代理；主代理可选择安全降级或向用户说明，不得把失败伪装成没有结果。
- 子代理输出独立上下文，返回有界摘要与证据链接；主上下文不灌入全部子代理过程。
- 写文件类并行子代理默认使用隔离 worktree/冲突域；共享工作目录仅用于只读调查或经过明确协调的场景。
- 取消主任务时，取消其子会话和后台 job，并等待/确认清理结果。

### 6.6 权限、安全和副作用边界

- 将权限检查放在宿主工具执行层，不依赖提示词遵循。
- 为只读、可逆写入、不可逆副作用分类；审批策略按工具能力及工作区信任配置。
- 子代理继承不高于主任务的权限；外部网页、MCP、仓库文件内容始终是不可信数据。
- 高风险动作使用沙箱/worktree、路径边界、网络控制和显式审批；审计日志应保留决策依据。
- 恢复前对不确定副作用做状态核查，确保重试不造成重复删除/部署/提交。

### 6.7 开发版与生产安装版一致性

构建并运行最小生产态回归，覆盖：

- 新建任务→模型请求→工具调用→结束/验证。
- 长任务上下文压缩→状态恢复→继续执行。
- 子代理派发与失败呈现。
- 刷新窗口/重新连接后进度还原。
- 取消/继续、权限拒绝、模型错误与网关断连。
- 资源路径、内置文件、IPC、数据库 schema/migrations、环境变量、asar/外置资源。

对关键行为同时运行开发态与打包态，比较事件序列和最终状态，不以视觉相似作为唯一验收。

## 7. 数据结构建议

优先复用现有 `session_workflow_policy` / `session_workflow_event`，先做 schema 与调用链审计，再决定扩表，避免重复账本。建议评估新增 `session_run` 表：

- `run_id`（主键）、`session_id`、`turn_id`、`parent_run_id`
- `status`、`exit_reason`、`provider_id`、`model_id`、`started_at`、`updated_at`、`finished_at`
- `last_step`、`step_count`、`retry_count`、`compaction_count`
- `verification_status`、`resumable`、`error_code`、脱敏 `error_summary`
- `revision`（并发乐观锁）

事件表用递增序号或稳定 ID + cursor，保证订阅/补发顺序。工具事件关联 tool call ID，验证记录可独立表或统一事件 payload。所有新增字段需迁移、兼容旧会话，并定义旧记录的未知状态映射；不允许把历史 idle 一律回填 completed。

## 8. 实施路线图

### 阶段 0：基线与根因归档（约 1 个迭代）

- 选取真实的“提前结束/压缩后停止/旧 Todo 串轮”复现样本，记录脱敏事件序列。
- 将安装版子代理 Forbidden 作为独立 P0 根因案例：分别在 dev 与 packaged 捕获脱敏请求特征与网关 request ID。
- 审计 workflow policy、SessionStatus、Todo、run state、message parent、tool call、UI SSE/WS 订阅及桌面 IPC 的 turn 归属。
- 建立任务成功率、异常终止率、补答触发率、压缩恢复率、子代理请求发出率基线。
- 定义状态迁移表、exit taxonomy 和敏感数据清单。

**退出门槛**：可从一个复现会话回答“哪一步停、谁发出终止、前端为何如此呈现”。

### 阶段 1：结束原因与诊断（高优先级）

- 所有正常终止、异常、取消、预算耗尽、等待用户路径统一写 exit event。
- 增加脱敏日志、面向支持排查的诊断导出。
- 补 provider finish 与 NovaWay exit reason 的对照测试。

**退出门槛**：模拟每种主要终止原因，事件和最终状态唯一且可解释；无秘密/完整正文泄露。

### 阶段 2：turn/run 级事件与前端恢复（高优先级）

- 统一 turn ID 来源，贯穿 Todo、工具、子任务、验证、状态事件。
- 建立 snapshot + cursor/event replay，刷新后无旧任务进度污染且无事件缺口。
- UI 清楚区分运行中、等待用户、验证、完成、失败、部分完成和中断。

**退出门槛**：刷新、断网重连、窗口重开后状态与事件账本一致；并发新旧 turn 不互相覆盖。

### 阶段 3：恢复与压缩可靠性

- 设计 checkpoint 与幂等恢复协议。
- 压缩摘要采用结构化执行状态，并在压缩后读取权威状态校准。
- 注入压缩失败、进程中断、工具执行中断等故障，验证不丢任务、不重复副作用。

**退出门槛**：故障注入回归通过，压缩后剩余任务和权限状态均可恢复。

### 阶段 4：子代理和工具执行链（含安装版 Forbidden 修复）

- 增加派发/请求/运行/结果/错误阶段事件。
- 优先完成开发态与安装态子代理请求差异对比，修复截图所示网关/代理 Forbidden；其根因需用请求对比和网关 request ID 证据确认，不预设具体原因。
- 分类重试策略，完善 child cancellation、超时、模型/认证诊断。
- 写入冲突时采用隔离 worktree 或明确串行化。

**退出门槛**：网关无请求、网关拒绝、工具异常、超时、子会话取消均能准确呈现；主会话可拿到可操作结果；packaged 安装版的子代理成功路径与开发版等价，并通过用户实际网关受控 smoke。

### 阶段 5：完成验证与安装版质量门禁

- 建立基于变更类型的验证策略与报告。
- 将开发态/打包态关键流程纳入 CI 或发布前 smoke。
- 将误报、漏报、耗时、成本纳入质量看板。

**退出门槛**：最终“完成”状态与验证证据一致；生产安装包关键路径测试通过。

## 9. 质量指标（初始建议）

需先建立基线，再设目标；以下是候选指标，不应在无基线时承诺具体提升比例：

- **无故终止率**：用户请求后无交付、无等待原因、无明确错误的终止占比。
- **任务完成率**：按任务类别分别计算满足验收标准的比例。
- **恢复成功率**：可恢复故障中无需重新发起完整任务而恢复的比例。
- **压缩保持率**：压缩后仍能正确完成关键约束与剩余任务的比例。
- **事件完整率**：前端可还原的执行事件与后端账本事件一致比例。
- **错误可诊断率**：故障记录包含分类、阶段、可恢复性和安全摘要的比例。
- **子代理请求送达率**：已派发任务中实际发出网关请求并取得终态的比例。
- **重试安全率**：自动恢复未导致重复副作用或越权的比例。
- **桌面一致性**：dev 与 packaged smoke 的关键行为一致率。
- **成本与延迟**：平均模型步数、压缩请求数、恢复成本、P50/P95 首工具耗时与任务时长。

## 10. 测试策略

### 单元测试

- 状态机合法/非法迁移、并发 revision 冲突、终态不可被旧事件覆盖。
- finish taxonomy 映射、重试资格、退避与上限。
- turn ID 隔离、Todo 查询过滤、事件排序/cursor。
- 压缩摘要结构与状态事实一致性。
- 空计划补答检测：中英文纯承诺命中；完整答复、真实问题、工具调用、合法简短答复不触发；最多一次。

### 集成测试

- provider stop/length/error、tool call 与 tool result 的完整循环。
- 工具执行成功/失败/权限拒绝/超时/取消。
- 压缩成功、压缩自身 overflow、压缩失败、中断后恢复。
- question/审批等待及用户答复后恢复。
- 子代理从派发到主会话结果回传的成功/失败/取消全路径。
- packaged 与 dev 的子代理请求对照：验证 endpoint、鉴权状态、请求体与 transport 等价；mock gateway 覆盖 403 分类及 correlation ID 展示。
- event snapshot + replay + live subscription，无丢失、重复可去重。

### E2E/生产态测试

- 从 UI 发起真实 mock 任务，观察阶段、工具调用、验证和最终状态。
- 刷新/断线/恢复期间检查事件游标、进度和当前 turn。
- 安装包执行模型 mock、工具、压缩、子代理及错误路径。
- 真实网关只用于受控 smoke，禁止执行真实删除、部署等高副作用操作。

### 故障注入

测试进程在模型响应中途退出、工具执行后结果写入前退出、压缩完成但事件未广播、事件广播后 UI 断线、子代理结果回传前取消等边界，验证幂等与恢复。

## 11. 风险与缓解

| 风险                                  | 影响                   | 缓解                                                            |
| ------------------------------------- | ---------------------- | --------------------------------------------------------------- |
| 新状态账本与既有 workflow policy 重复 | 数据不一致、复杂度增加 | 阶段 0 先审计，能扩展现有表则不新建第二权威源                   |
| 事件写入增加延迟/存储                 | 执行变慢               | 批量/精简 payload、索引与保留策略，正文与工具输出不重复存入事件 |
| 启发式完成检测误报                    | 合法回答被额外续跑     | 仅作一次性保险丝、灰度/开关、严格限制、测试和指标监控           |
| 自动恢复重复副作用                    | 数据损坏               | 幂等键、工具状态核查、审批和隔离环境                            |
| 前后端 schema 迁移不兼容              | 旧会话异常             | 可选字段、版本化迁移、旧记录 unknown 状态处理                   |
| 为追求完成率而过度执行                | 用户失去控制           | 明确等待用户状态、预算上限、安全策略优先                        |
| 只看成功样本造成虚假提升              | 指标失真               | 保留失败/取消样本，按任务类别分层评测                           |

## 12. 评审决策项

实施前需在评审中确认：

1. 现有 `session_workflow_event` 是否作为执行事件账本的扩展基础，还是需独立 run/event 表？建议优先复用并避免双重真相。
2. 取消、阻塞、等待用户、部分完成是否作为明确终态/暂停态纳入 UI 与 SDK？建议纳入。
3. 哪些任务类型要求最低验证（例如编码修改默认至少 diff review + 可用的快速检查）？
4. 自动恢复的总耗时、最大请求数和成本上限如何按用户配置/模型预算确定？
5. 生产安装版 E2E 是否作为正式发布阻断门禁？建议关键路径必须通过。

## 13. 当前代码落点映射

| 领域                 | 首要落点                                                   | 评审重点                            |
| -------------------- | ---------------------------------------------------------- | ----------------------------------- |
| 主循环与 exit reason | `packages/novaway/src/session/prompt.ts`                   | 收敛续跑/终止决策；所有出口写终态   |
| 流与工具处理         | `packages/novaway/src/session/processor.ts`                | tool/finish/error 事件因果链与幂等  |
| 压缩                 | `packages/novaway/src/session/compaction.ts`               | 摘要事实、待办恢复、压缩失败状态    |
| 运行/取消            | `packages/novaway/src/session/run-state.ts`                | busy/idle 与 durable run 状态分离   |
| 工作流状态/事件      | `packages/novaway/src/workflow/policy.ts`、`policy.sql.ts` | 复用 turn ID、事件和 revision       |
| Todo/任务归属        | `packages/novaway/src/session/todo.ts` 及 app 状态消费     | 强制 turn 级过滤                    |
| 子代理/mailbox       | `packages/novaway/src/team/mailbox.ts`、任务派发路径       | 从派发到网关与结果回传的关联 ID     |
| UI 事件恢复          | `packages/app/src` 对应 session event/状态消费者           | snapshot、cursor、replay 与实时订阅 |
| 安装态回归           | `packages/desktop` + `packages/app/e2e`                    | packaged runtime 的端到端一致性     |

## 14. 参考资料

以下资料用于提取公开工作模式，不代表 NovaWay 与这些产品内部实现完全相同；具体产品能力可能持续更新。

- Anthropic, “How Claude Code works”：https://code.claude.com/docs/en/how-claude-code-works（工具循环、上下文、会话恢复与权限）
- Anthropic, “Compaction overview”：https://platform.claude.com/docs/en/build-with-claude/compaction
- Qoder CLI, “How Task Execution Works”：https://docs.qoder.com/cli/how-it-works
- Qoder CLI, “Choose a Working Mode”：https://docs.qoder.com/cli/working-modes
- OpenAI, “Multi-agent”：https://developers.openai.com/api/docs/guides/agents-api/multi-agent

---

**安装产物对照**：实际运行的 Windows 安装版 0.4.3（直接读取 `app.asar`）与本地开发后端构建产物内嵌的网关地址和凭证均一致，也与当前 `.env.local` 的内嵌配置一致。比较仅输出是否相同，不记录凭证。这排除了这两个产物的构建期网关地址或内嵌凭证不同，但未验证实际出站请求等价。

**2026-12-07 隔离对照实测**：完整桌面实例未取得调试目标；用同一个 Electron utility-process 测试壳运行实际安装包 `app.asar` 内的后端，以及本次 `bun dev:desktop` 生成的开发后端。两边使用隔离档案、同一内置网关与模型、内容相同的合成文件，并派发只读 verification 子会话。未使用真实会话或输出凭证、正文。

| 后端                 | verification 实际请求                                                             | 响应                                           |
| -------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------- |
| Windows 安装版 0.4.3 | SSE，`system`/`user` 两条消息，1 个工具，18,770 字节，未设置 HTTP(S) 代理环境变量 | HTML 403，`a6619d15aa161876-LAX`，06:53:30 UTC |
| 本次开发构建         | SSE，`system`/`user` 两条消息，1 个工具，18,739 字节，未设置 HTTP(S) 代理环境变量 | HTML 403，`a6619ddf1ef33b32-LAX`，06:54:02 UTC |

两边均真实派发子会话，并在相同协议与相同工具数量下复现 403；这不否定日常开发版有成功案例，也不证明两边发送了逐字节相同的正文。另一次安装版后端测试中子会话 403 后主会话还能自行读取文件并回答，不能把主会话回答或后台任务的派发完成当作 verifier 成功。受控对照的父会话另收到了 HTTP 400，不将其归为同一错误。

**2026-12-07 指定模型复测**：按用户截图使用 `sensenova-6.8-flash-lite`，在相同隔离 utility-process 测试中分别对安装版与本次开发版派发只读 `verification`。两边子任务均记录继承模型为 `builtin/sensenova-6.8-flash-lite`，首个 verification 请求均是 SSE、1 个工具，分别约 18.8 KB，均收到 HTML 403：安装版 Ray `a661d01a99ea23d1-LAX`（07:28:20 UTC），开发版 Ray `a661d1895cc3885c-LAX`（07:29:18 UTC）。未设置 HTTP(S) 代理环境变量。模型继承正确；相同模型下两种桌面后端都能复现，仍不能据此单独归因于模型或 WAF 规则。

安装版之后出现两次同模型、3 工具、约 43.6/45.4 KB 的请求并返回 200，说明 403 并非每个请求都拒绝；但子会话中可见的 verification 响应仍是 403，未取得 verifier 成功回传证据。开发版本次的 verification 响应也是 403。父会话回答或后续请求成功，不作为子代理通过。

**根因调查补充（不等于修复）**：

- `TaskTool` 按父消息模型继承或显式团队模型选择子代理模型；指定 SenseNova 的两端 smoke 都证明选择/传递正确。子任务和主任务共用 `session/llm.ts` 的 OpenAI-compatible 流式路径，不存在单独的生产子代理 endpoint。
- 子请求额外携带 `x-parent-session-id`，所有会话携带 `x-session-affinity`。使用同模型、合成的普通请求分别测试不带、自带任一及同时带这两个 header，四次均为 HTTP 200。因此没有证据支持“某个自定义 header 单独导致 403”；这并不能排除 header 与真实 body/边缘规则组合触发。
- `session/llm.ts` 默认给 AI SDK `maxRetries: 0`，外层重试策略会重试可重试的传输/服务错误，但明确识别的 HTML WAF 403 被判为不可重试。不要把所有 403 改成自动重试：若确为策略拒绝，这会重复发送被拒请求。只有 Render 确认是暂态误报后，才考虑有上限的、带退避重试并保留 request ID 的修复。
- Render 官方说明其 Web Service 流量经过 Cloudflare 边缘，并提供无需用户配置的自动 DDoS 过滤；这解释“用户没配置防火墙却有 CF-Ray/边缘拦截”的可能性，但官方说明本身不足以认定具体 403 的 rule ID 或判定当前错误是 DDoS 规则。
- OpenCode 官方文档描述的子代理同样是独立 child session、继承父模型（若 agent 未指定），后台执行并回传 report；NovaWay 当前的模型继承/child session/background 模型与此一致。其它产品成功不能证明它们发出的 endpoint、请求体、头、网络路径或重试策略相同。
  **当前下一步**：优先用网关访问/边缘日志按上述 Ray ID 与 UTC 时间查拒绝和放行的请求，再对比请求结构或命中规则；可并行取得用户日常开发环境中一条真实 verification 成功记录作参照。继续以安装版 verification 子会话成功并向父会话回传为验收，不把普通主会话成功当作修复。
