# NovaWay 子代理运行时重构方案

日期：2026-12-07
状态：设计提案，尚未改动子代理生产实现

## 结论先行

不建议把子代理整体改成独立 CLI/子进程，也不建议为了和竞品“长得一样”重写会话存储。NovaWay 已有正确的基础：子代理使用独立 child session、继承父模型（除非显式覆写）、共享 provider/LLM 调用路径，并具备后台任务、团队协作、fork 与 worktree 等能力。

建议重构的是**子代理运行时边界和请求可观测性**：把目前分散在 `tool/task.ts`、`session/agent-step.ts`、`session/prompt.ts` 中的派发/执行/结果归并，收敛为一个明确的 `SubagentRun` 协议；将任务语义（agent、模型、上下文、工具、权限、隔离、预算）作为显式配置；在真实网络请求前后记录不含密钥和提示词正文的阶段与诊断信息。

这能消除路径分叉、让 dev/prod 与主/子请求更容易证明等价；但**不能单凭架构重构承诺解决 Render/Cloudflare 403**。当前受控探针显示相同子代理请求只改 `x-session-affinity` 为父/子会话 ID 时都得到 403，所以还需用同一失败请求的脱敏结构对照 OpenCode 成功请求，并按 Ray ID 查边缘规则。

## 现状与问题

- `src/tool/task.ts` 处理模型调用的 `task` 工具：新建/续用 child session、fork、前台/后台、团队 assignment、worktree 与取消。
- `src/session/agent-step.ts` 提供程序化 `RunAgent` 闭包，供 orchestrator/workflow/arena/computer/skill 等调用；它创建 child session 并调用 `ops.prompt`。它与自然语言 `task` 有共同不变量，但入口控制流不同，不能为了“单一入口”抹平背景任务、fork、团队派发等差异。
- `src/session/prompt.ts` 在主 prompt 循环中构造并运行 agent，负责 system/context、工具、模型、权限以及 verification 特例。
- `src/session/llm.ts` 承担共享模型流。子代理并非单独的 provider endpoint；当前子请求与主请求差异主要来自独立会话上下文、agent/profile、工具集和模型生成的消息。
- 当前已有相当多正确能力，但“派发成功”“模型请求已送达”“工具执行中”“子会话完成”“结果已回传”容易被上层当成同一个完成状态；两个入口在模型解析、错误与结果语义上的共同部分需要集中，而入口特有的调度逻辑应继续分层。

## 竞品可借鉴点

- **Claude Code**：新子代理默认使用独立上下文；fork 是显式的上下文复制选项；代理可定义独立提示词和工具访问，父会话最终收到摘要。这适合减少主上下文噪音，并让上下文继承成为有意选择，而不是隐式副作用。
- **OpenAI Agents API multi-agent**：要求任务边界清晰、适合并行，主代理负责协调和合并，并可配置并发上限；共享可变文件的并发编辑需要协调，而不是盲目 fan-out。Codex app 强调多代理并行和在线程中审阅变更；因此 NovaWay 也应把结果审阅和合并责任留在主代理。
- **OpenCode**：agent profile 把 mode、模型、提示词、权限和可见性放在一起；subagent 在独立 child session 中运行、后台回传报告，agent 的权限规则限制可调用的子代理。
- **Qoder**：subagent 可定义工具集、权限、模型、轮数/时长上限和 worktree 隔离；建议先从只读工具开始，并在调用、隔离工作区和结果方面保持显式。

共同点不是“所有请求采用同一段 prompt”，而是：**独立上下文 + 显式能力配置 + 有界调度 + 明确结果/生命周期 + 可验证隔离**。

## 目标设计

### 1. 统一的运行规格

增加一个内部 `SubagentRunSpec`（名称可调整），作为所有子代理入口的规范化输入：

- `parentSessionID`、任务说明、稳定的 `agentID`/profile；
- 模型策略：`inherit`（默认）或显式覆盖，解析后记录最终 provider/model；
- 上下文策略：`fresh`（默认）或 `fork`；fresh 只带必要任务简报/文件引用，不带父会话全文；fork 仅用于确实需要共享前缀的任务；
- 工具 profile 与权限上限：子代理规则可以进一步限制父权限，绝不能扩展父会话最终权限；
- 执行模式：foreground/background，与上下文策略正交；
- workspace 策略：shared、read-only 或 worktree；
- `maxTurns`、超时、并发预算、取消信号；
- 结果契约：简报、结论、证据/路径、未完成项、失败类别。

`task` 工具和 workflow/verification 只负责生成这个规格及其特有参数，公共运行时统一负责创建/恢复会话、模型调用、生命周期、取消、终态和结果回传。

### 2. 子代理执行生命周期

对外采用单一、可恢复状态机：

`created → queued → preparing → requesting → running ↔ waiting → completed | failed | cancelled`

每次状态变更带 `runID`、`attemptID`、`parentSessionID`、`childSessionID` 和单调序号。API/UI 只把 `completed` 当成功；创建 child、工具 `task` 返回、普通父会话继续回答均不得伪装为子代理完成。

重试采用错误分类：

- 本地准备错误：不重试，给出配置/权限说明；
- 连接重置/明确暂态 5xx：有限次、有退避的安全重试；
- 401/403、HTML 边缘拦截：默认不重试，保留 request/Ray ID；
- 工具拒绝/用户待审批：进入 waiting/failed 的明确状态；
- 取消/超时：终态并确保中断底层流和后台 fiber。

### 3. 可观测的统一 provider 路径

主代理与子代理继续复用 `session/llm.ts`，但把 provider request 构造与运行身份显式化。每次请求记录安全摘要：运行阶段、构建版本、provider/model、endpoint host/path（去掉 query/credentials）、会话关联 ID、消息角色数、工具名/数量、请求字节数、响应状态、耗时、重试次数、`request-id`/`cf-ray` 和错误分类。

不得记录 API key、Authorization、完整 prompt、用户文件内容或完整模型请求体。需要做请求差异调查时，使用仅本机的临时 echo/mock 网关或显式脱敏导出，禁止把密钥写入日志。

### 4. 结构化结果回传

子代理完成时返回稳定结构，而不是让父代理猜测 child transcript：

- `status`、`summary`；
- `findings[]`（结论 + 文件/证据引用）；
- `artifacts[]`（路径、diff/worktree 标识）；
- `limitations[]`、`nextActions[]`；
- 用量与运行时间。

父代理只接收最终报告和少量关键事件；完整工具过程保留在 child session 中供用户检查。

### 5. 能力 Profile 与安全

先内置最小 profile：`Explore`（只读）、`Plan`（只读/计划）、`Build`（可编辑）、`Review`（只读审查）、`Verify`（只读验收）。每个 profile 声明系统提示、模型策略、允许工具、可否再派发、最大轮数/时长和输出格式。模型继承默认不变。

权限合成采用“父会话有效权限 ∩ profile 权限 ∩ 用户/实例安全策略”；明确拒绝优先，子代理不能通过配置或模型选择绕过父级权限挡位。写任务多个 worker 仅在声明不重叠的文件范围内共享工作树；否则用 worktree 或串行执行，合并前由主代理检查 diff。

## 分阶段实施

### 阶段 0：补齐诊断和基线（优先）

1. 为单次子请求生成关联 ID，并记录请求摘要与错误阶段，不采集正文/密钥。
2. 用 mock gateway 固化主请求和子请求的 wire-level 特征（协议字段、头名、角色数、工具 schema 摘要、SDK/UA），保证测试可重放。
3. 将现有 Render Ray ID 对应请求与 OpenCode 成功请求做脱敏对照；先判定 403 是 edge rule、频率/速率策略还是请求结构，再决定兼容性改动。
4. 建立真实 child session 到父会话收到成功结果的 E2E 门槛，dev 与 app.asar 都跑相同合成任务。

### 阶段 1：统一执行核心（低风险）

1. 建立共享 `SubagentRun` 核心，集中模型候选解析、模型请求执行/错误分类、结果提取与诊断；两种入口通过适配层调用，保留各自的 fork/background/team/worktree 语义。
2. 把父子 ID、权限快照、最终模型和取消信号作为明确的运行上下文；第一阶段不改默认 prompt/context 行为。
3. 用现有 Session/BackgroundJob/Team 作为状态事实来源，补齐其阶段映射与终态集成测试；审计确认缺少持久化状态后才增表。

### 阶段 2：Profile 与结果契约

1. 配置层支持 profile 的工具、模型、prompt、预算和隔离策略。
2. 默认新会话上下文；保留现有 fork 为显式高级能力。
3. 以结构化报告回传，旧 transcript 回传保留一个兼容周期。

### 阶段 3：并发与隔离

1. 添加全局/每个 parent 的并发上限和可观测排队。
2. 对写入型并行任务自动要求 worktree 或文件范围声明；无冲突证据前默认串行写入。
3. 增加 resume 与进程重启恢复、幂等结果归并。

## 验收标准

- 每次派发都有可见、可追踪、可取消的 `runID`；child 终态与 parent 收到报告一致。
- 父模型默认情况下，子会话 `providerID/modelID` 与父会话所选值完全一致；覆写有明确来源记录。
- 子代理与主代理使用同一 provider transport 构造路径；请求错误含安全诊断及可联系网关维护者的 request/Ray ID。
- 单测覆盖模型继承、权限交集、上下文 fresh/fork、终态幂等、重试分类、取消/超时、隔离策略。
- mock gateway E2E 覆盖 200、HTML 403、JSON 403、429、5xx、断流；403 不被错误重试。
- dev 和生产 `app.asar` 都执行相同只读合成 child task，且验收条件必须是 child 成功并把结果写回 parent。
- Render 真实网关 smoke 成功并通过其边缘日志/Ray ID 确认，不以普通主会话成功或 task tool 返回成功替代。

## 当前明确不做

- 不重新实现 provider SDK 或把子代理请求改成单独 endpoint/独立网络栈。
- 不默认复制父会话全文；不把所有子请求都改成 parent affinity（现有实验不支持这种修复）。
- 不对所有 403 自动重试，不伪装其他客户端 User-Agent 或尝试绕过 WAF。
- 不在未测量前把所有子代理改成多进程；保持桌面/服务端的统一运行路径。
- 不在阶段 0 前大规模重写会话表、团队表和 UI。

## 参考资料

- Anthropic Claude Code，Create custom subagents：https://code.claude.com/docs/en/sub-agents
- OpenAI Agents API，Multi-agent：https://developers.openai.com/api/docs/guides/agents-api/multi-agent
- OpenAI Codex app，独立线程与 worktree：https://openai.com/index/introducing-the-codex-app/
- OpenCode，Agents：https://opencode.ai/docs/agents/
- OpenCode，Tools：https://opencode.ai/docs/tools/
- Qoder CLI，Subagent：https://docs.qoder.com/cli/subagent
- Qoder CLI，Parallel tasks：https://docs.qoder.com/cli/parallel-tasks

## 实施记录

### 2026-12-07 — 阶段 0 起步

- 保留已有子代理网关错误分类改动：明确 WAF HTML 403 不自动重试、不保存拦截页正文，错误保留 Ray/request ID 和清理后的 endpoint。
- LLM 每次请求新增本地 correlation `requestID`，并只记录 root/child、parent/child session ID、model/provider、protocol/SDK、清理后的 endpoint、消息角色计数、工具名/数量和 system 段数；不记录 prompt、工具 schema 内容或密钥。
- 2026-12-07 用户安装版对照确认：安装版添加直连模型后，子代理可以成功；故现象不是安装版子代理执行器普遍失效，而是走用户自建网关路径时失败。后续优先对照 gateway 与直连请求的安全协议摘要/请求形状，不将改动误扩成全局重写，也不把直连成功当作网关已修复。
- 新增 `session/subagent-run.ts` 作为共享子代理核心：集中模型候选优先级、请求准备/执行阶段诊断、assistant API 错误的统一失败语义及最后 assistant 文本提取；`task` 与程序化 `RunAgent` 两入口仍保留各自编排策略。之前 `makeRunAgent` 遇到 prompt 返回 assistant error 时可能只回传空文本，现在统一失败并包含安全诊断；idle/finish 清理仍由外层保证。
- `makeRunAgent` 测试新增模型解析断言：调用方默认模型、Agent profile 模型、显式模型覆盖的优先级；新增 assistant error 必须失败、成员状态仍回到 idle 的回归。
- 共享核心将开始日志延迟到 Effect 实际执行时；准备失败、请求失败和取消分别记录带阶段标签的运行元数据，失败日志不输出原始错误正文；错误诊断 endpoint 只保留 origin/path，剥离 query 和凭据。程序化 RunAgent 将父级 runID 传入共享诊断上下文。
- 已执行 `packages/novaway` 类型检查：通过（最近一次调整后再次通过）。
- `agent-step.test.ts` + `subagent-run.test.ts` + `task.test.ts`：30 pass；`orchestrator.test.ts`：32 pass；workflow 测试：41 pass；prompt 中 firewall 错误及父子请求合同：2 pass。`subagent-run` 测试确认 endpoint query token 与 prompt 不出现在诊断中，并验证最后 assistant 文本提取。
- oxlint 1.60.0 解析现有 `.oxlintrc.json` 时报告 `options.typeAware` 配置位置不兼容；未修改仓库配置，改用临时等价配置定向检查 `subagent-run.ts` 及其单测，0 warning / 0 error。`git diff --check` 对 novaway 变更路径通过（仅有 Git 的 CRLF 提示）。
- 本轮 `prompt.test.ts` 全量：80 pass / 13 skip / 1 fail；唯一失败是既有 goal lease heartbeat 计时断言。隔离重跑该用例通过；变更相关的 firewall 和父子请求合同用例均通过。

**进行中，未完成**：阶段 0 的本地安全请求摘要和错误路径测试、阶段 1 共享执行包装层第一片已实现。mock gateway 已覆盖父/子请求 endpoint、模型和结果回传这一基础合同；LLM 运行日志新增 protocol/SDK、脱敏 endpoint、消息角色数及工具名，可协助安装版比较，但还没有对实际请求头/工具 schema 做脱敏 wire-level 快照；dev/生产 app.asar child-task E2E 仍待建立。当前没有 OpenCode 成功请求的脱敏抓包或 Render 边缘日志，不能据此宣称修复 Render 403。阶段 1 仍需统一取消/终态、权限快照和结构化结果契约；完整 prompt 回归存在一个隔离可通过的已知计时失败，完整仓库 lint 仍受现有 oxlint 配置兼容性影响（定向 lint 已用临时配置通过）。阶段 2/3 尚未实施；在持久化状态前先审计现有 Session/BackgroundJob/Team 状态来源。现有 `harness-tasks.json` / `harness-progress.txt` 工作区状态此前已有未提交变更，本轮不覆盖。

- 2026-12-07 安全性补强：LLM onError 不再把 AI SDK 的原始错误事件写入日志（对象可能包含完整请求/响应、提示词、工具 schema、凭据或 WAF 页面）；仅记录错误分类、HTTP 状态、可重试标记、request/Ray ID 与剥离查询参数后的 endpoint。非 API 错误只记录错误类型。直连成功仍只用于缩小问题范围，不代表网关链路已修复。
- 本次回归验证：packages/novaway un typecheck 通过； est/session/llm.test.ts 与 est/session/subagent-run.test.ts 共 18 项通过；相关文件 git diff --check 通过（仅 LF/CRLF 提示）。生产安装包与真实 Render 网关尚未做端到端复测。

- 2026-12-07 进一步缩小子代理/主会话的线级差异：代码会给所有请求发送 x-session-affinity，但仅子会话额外发送非标准 x-parent-session-id；仓库内没有该头的接收方，provider SDK 会把它转发到用户网关/代理。已停止向外部模型网关发送此内部关联头，父子关联仍由本地日志中的 parentSessionID 保留；session affinity 与 User-Agent 不变。Mock gateway 回归现检查 child 请求仍带 affinity、但不带 parent header，且子结果可回传父会话。类型检查通过，定向 E2E 通过（1 项，约 12.5 秒）。这是经代码差异发现的兼容性风险修复，仍需用用户 Render 网关/生产安装包验证是否为实际根因。

- 2026-12-07 诊断精度补强：LLM.run 的安全 trace 不再把 models.dev 的 model.api.url 一概当成请求 endpoint；优先使用配置中的 provider aseURL，再回退模型级选项和目录 URL，并命名为 configuredEndpoint。API 失败日志继续使用 SDK 报告的实际请求 URL。内置网关 fetch 日志也改成仅输出 origin/path，避免 query 中潜在凭证落日志。类型检查通过；firewall 403 与 child 请求合同 E2E 共 2 项通过。

- 2026-12-07 子代理请求合同测试再加强：Mock Gateway 现在会对任何携带 x-parent-session-id 的请求强制返回 403；子代理完整派发/结果回传测试仍通过，因此测试不只是检查 header 缺失，也模拟了该网关兼容性风险的实际失败模式。provider.options.baseURL 优先级已对齐 SDK 初始化逻辑，诊断字段明确叫 configuredEndpoint；失败时用 APICallError 的实际 URL。

- 2026-12-07 诊断关联性优化：本地 LLM trace 的随机 ID 改名为 llmTraceID，响应中的网关 request/Ray ID 使用 gatewayRequestID，避免响应字段覆盖本地 ID，使开始事件与失败事件可用同一 NovaWay ID 关联、外部网关 ID 单独对照。packages/novaway 类型检查通过；prompt.test.ts 与 subagent-run.test.ts 共 83 pass / 13 skip / 1 fail，唯一失败仍为 goal lease heartbeat 计时用例（此前记录过隔离可通过），子代理/403 合同相关用例通过。git diff --check 通过（只有 CRLF 提示）。未在本机找到安装版 novaway/log 日志目录，因此没有可供安全筛选的生产失败记录；真实 Render 网关和安装包仍需用户复测。

- 2026-12-07 子代理网络诊断措辞修正：此前 `proxy=not-in-env` 容易被误解为“未使用代理”，但它只表示没有设置 HTTP(S)\_PROXY 环境变量；现在改为 `httpProxyEnv=configured|not-configured`，并将四个环境变量的检测收敛到共享执行模块，避免 task 与程序化 RunAgent 两处漂移。新增环境值空白处理测试及错误文案合同断言。类型检查通过，agent-step/task/subagent-run 定向测试 31 pass，0 fail；diff check 通过（仅 CRLF 提示）。

- 2026-12-07 增加真实线级合同覆盖：父、子请求不再按数组下标假定对应关系，而是通过 `x-session-affinity` 对应父 session 与 task metadata 中的 child session；测试验证两者使用相同 gateway origin、授权头、content-type 和 User-Agent，模型/路径一致，同时各自的 affinity 绑定正确 session，并确认没有外发 `x-parent-session-id`。新增断言失败时只比较 boolean，避免把 API key 或 session ID 写进测试输出。类型检查通过；定向父子 gateway 合同测试 1 pass。该项是本地 mock wire-contract，不等价于 Render 或生产安装版验收。

- 2026-12-07 合同测试再精确化：父/子请求身份由 parent session ID 和 task metadata 的 child session ID 解析，不再依赖网络命中顺序；除同网关、相同授权头之外，明确要求授权头存在，并核对 content-type 与 User-Agent 一致、affinity 各自指向正确会话。所有比较避免打印敏感 header 值。定向测试 1 pass / 18 assertions，`packages/novaway` 类型检查通过。

- 2026-12-07 父子请求合同测试移除所有依赖 hit 顺序的子请求断言，统一通过会话 affinity 定位父/子请求；新增检查子请求 messages/tools 均以预期形态序列化、stream 设置与父请求一致、child affinity 精确匹配 metadata sessionId，并不携带内部 parent header。定向测试 1 pass / 21 assertions，类型检查通过。Mock 合同覆盖增加，但真实网关/安装包验收仍未完成。
