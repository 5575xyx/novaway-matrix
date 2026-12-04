# NovaWay 移动端 API 就绪度盘点

> 关联方案：[`mobile-app-and-wechat-miniprogram-plan.md`](./mobile-app-and-wechat-miniprogram-plan.md)  
> 状态：代码库静态盘点，待 API owner / 安全评审确认  
> 日期：2026-12-01

## 1. 结论

当前 NovaWay 后端已具备移动工作闭环的**大部分业务 API**：项目和会话列表、创建会话、发送消息、读取消息、实时事件、权限请求与回复、文件读取、Git 状态和 diff 均有现成路由；`packages/sdk/js` 提供从 OpenAPI 生成的客户端。

因此，第一阶段不是重写 Agent API，而是：

1. 选择和验证移动端应该依赖的会话 API（现有 session API 与 v2 session API 并存，且均标注为实验性表面）。
2. 补上设备配对/独立设备授权，不能把现有 Basic Auth 共用密码直接交给移动端。
3. 定义可恢复的事件同步和任务提交幂等性；现有事件流不能先验视为具备回放保证。
4. 将移动客户端能访问的操作收敛到最小权限集合，避免直接授予完整桌面 API 能力。
5. 为局域网 TLS、主机身份验证、微信公网域名/Relay分别验证可行性。

**初步判断：** HTTP 业务能力成熟度为“可复用但需收敛”；移动身份、安全授权和公网连接成熟度为“需新增”；实时事件恢复与幂等提交为“需验证并大概率补充”。

## 2. 代码库证据范围

本盘点主要查阅：

- `packages/novaway/src/server/routes/instance/httpapi/groups/`
- `packages/novaway/src/server/routes/instance/httpapi/middleware/authorization.ts`
- `packages/novaway/src/server/auth.ts`
- `packages/novaway/src/server/server.ts`
- `packages/sdk/openapi.json`
- `packages/sdk/js/src/v2/client.ts`

本文件是静态代码盘点，不替代运行时 API 测试、真机网络验证、安全审计或 OpenAPI 完整解析。

## 3. 现有 API 能力映射

| 移动能力          | 现有路由/操作                                                                                | 判断                   | 工作项                                                                   |
| ----------------- | -------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| 服务健康          | `GET /global/health`                                                                         | 可复用                 | 补充主机可用状态/版本兼容策略；不将健康检查等同于配对                    |
| 项目列表          | `GET /project`、`GET /project/current`                                                       | 可复用                 | 需限制为已授权项目；当前 workspace/directory 路由语义需要客户端适配      |
| 会话列表          | `GET /session`；另有 v2 `GET /api/session`                                                   | 需选型                 | 评估分页、排序、消息模型和兼容策略；不让客户端混用两套会话协议           |
| 会话详情/消息历史 | `GET /session/:sessionID`、`GET /session/:sessionID/message`；v2 有 context 路由             | 可复用但需裁剪         | 确认列表分页、历史游标、附件/大型 tool payload 的响应体积                |
| 创建会话          | `POST /session`                                                                              | 可复用                 | 明确移动端创建所需默认值及项目路由参数                                   |
| 发送任务          | `POST /session/:sessionID/message`；`prompt_async`；v2 `POST /api/session/:sessionID/prompt` | 需选型                 | 选一条移动主路径；定义服务端接受回执和幂等键，验证超时重试               |
| 实时执行事件      | `GET /event`（SSE）；另有 global event                                                       | 可复用但恢复能力待验证 | 确认事件过滤、游标、重放、断线补拉和多 workspace 订阅行为                |
| 权限待办          | `GET /permission`、`POST /permission/:requestID/reply`                                       | 可复用                 | 确认回复的单次性、过期行为、请求详情充分性和设备审计                     |
| 会话级权限        | session permission route；v2 有 saved permission 查询                                        | 需限制                 | MVP 只开放一次性批准/拒绝，不将永久规则管理暴露给手机                    |
| 计划/文档审批     | session plan approval、document review 路由                                                  | 可复用候选             | 确认产品是否纳入移动 MVP、流程状态与超时语义                             |
| 代码改动          | `GET /:sessionID/diff`；`GET /vcs/status`、`GET /vcs/diff`                                   | 可复用                 | 确认移动端只读；增加分页/大小限制或摘要策略                              |
| 文件预览          | `GET /file/content`                                                                          | 可复用但需白名单       | 限定目录、大小、MIME/二进制预览，避免小程序直接访问任意本地路径          |
| 设备配对/管理     | 未发现移动设备配对和令牌管理 API                                                             | 缺失                   | 新增短时配对 challenge、主机确认、设备列表/撤销、令牌轮换                |
| 用户/账号绑定     | 未发现 NovaWay 移动账号身份 API；`packages/identity` 当前仅有品牌图标资源                    | 缺失/待盘点            | Relay / 小程序生产版前决定账号体系、微信身份绑定和主机归属模型           |
| 外网接入          | 未发现面向移动设备的 Relay 注册/路由协议                                                     | 缺失                   | 若用户离开局域网仍需工作，新增 Relay 主机连接、设备路由和在线状态        |
| 推送注册          | 未发现移动推送设备 token / subscription API                                                  | 缺失                   | 依发布平台新增 APNs/FCM 或小程序订阅消息流程；推送只触发拉取，不承载授权 |

> 路由以代码中的 `HttpApiEndpoint` 和 `SessionPaths` 为准。实际路径可能经过服务端 mount prefix、workspace/directory query 或兼容重写；实施前应从运行中的 OpenAPI 与端到端测试确认完整 URL。

## 4. 需要尽早解决的 API 设计问题

### 4.1 两套会话协议并存

仓库同时存在传统 session API（`/session/...`）和 HTTP 路径为 `/api/session...` 的 v2 路由。需要区分：`@novaway/sdk/v2/client` 是 SDK 生成代码的入口，不代表 `client.session.*` 请求走服务端 `/api/session`；真正的服务端 v2 路由通常在 `client.v2.session.*` 下。

从 `packages/app/src` 的调用看，桌面 UI 目前主要使用 `client.session.list/get/messages/create/promptAsync/abort` 等传统 session 操作；直接调用 `client.v2.*` 的搜索结果主要是 provider 路由。现有 app 的 `@novaway/sdk/v2/client` 是客户端 SDK 的模块路径，不能据此认定桌面会话迁移到服务端 v2 API。

**阶段性建议：**原生 App 局域网 MVP 优先复用桌面已验证的传统 `session` API，减少首次交付的行为差异；但不要把所有旧 API 原样承诺为长期公共契约。阶段 0 需逐项确认消息分页、会话列表容量、停止/审批行为，再决定是否以移动 facade 稳定封装或迁移到服务端 v2。服务端 v2 的游标分页有吸引力，但须先验证它覆盖移动闭环需要的历史消息、状态、权限和差异接口。

- 把消息 schema、状态/错误语义、分页游标及附件格式写入移动契约测试。
- 若后续选择服务端 v2，确认其覆盖项目列表、权限审批、停止任务和 diff 的完整度；缺口须明确复用或新增，不允许临时混用后形成双协议依赖。
- 正式发布前定义 API 稳定性和版本兼容承诺；实验性命名不应成为商店版客户端的无版本依赖。

### 4.2 实时流不是可靠消息队列

`GET /event` 已有 SSE 路由，SDK OpenAPI 中也有 `event.subscribe`。已检查 `handlers/event.ts`：SSE 编码器的 `id` 字段明确为 `undefined`；连接时发送 `server.connected`，并有心跳事件，但没有看到按 SSE `Last-Event-ID` 回放的实现。它是实时通知流，不是可靠消息队列；客户端必须在连接/重连后用 REST 快照和历史消息校准状态。

移动端应采用：

1. REST 拉取初始快照和消息历史。
2. SSE/WebSocket 只用于低延迟更新。
3. 新增稳定事件游标及补拉机制，或明确通过快照全量重同步来恢复；不能假设现有 SSE 可重放。
4. 权限列表和会话状态可重新查询，不能仅凭某条瞬时事件决定 UI 最终状态。

**验证任务：**检查 Bus/Sync 事件字段、SSE 响应头、代理超时和服务端重连行为；增加自动化用例覆盖断线、重复事件、游标过期及多 workspace 过滤。若首版采用快照全量重同步而非持久事件游标，需测量会话和历史消息增长后的延迟与流量。

### 4.3 任务提交需要幂等语义

现有 `prompt` / `prompt_async` / v2 `prompt` 提供了提交路径，但静态 schema 未显示移动幂等键契约。手机网络超时可能发生在服务端已接收任务之后。建议新增或明确：

- `Idempotency-Key` 或 payload `clientRequestID`，作用域为设备 + workspace + session。
- 首次请求返回 `requestID`、服务端接受状态和对应 message/session ID。
- 相同 key、相同 payload 返回同一结果；相同 key、不同 payload 明确冲突。
- 客户端在收到确定回执前标记“提交结果未知”，查询状态后再决定是否重试。

这项能力应作为移动端公网发布门禁，而非客户端自行防重复的 UI 约定。

### 4.4 权限审批的移动安全边界

已有全局 `/permission` 列表和回复路由，以及 session-level permission reply。实施前需确定唯一的移动审批入口，并确认：

- 返回数据包含足够的人类可读上下文（操作、资源、会话、请求时间、有效期、影响范围）。
- 回复接口原子地完成一次审批；重复回复返回明确的已处理状态，不重复触发操作。
- 设备撤销或审批过期后，旧客户端不能继续批准。
- App / 小程序 MVP 不提供“永久允许”规则编辑。

## 5. 认证与安全现状

### 5.1 当前机制

`packages/novaway/src/server/auth.ts` 使用 `NOVAWAY_SERVER_USERNAME` / `NOVAWAY_SERVER_PASSWORD` 配置用户名密码。Authorization middleware 在服务端配置了密码时验证 Basic credentials；未配置密码时会放行。HTTP/WebSocket 等原始 router middleware 也有相应的凭证验证路径，部分能力使用短时 ticket。

这是一种服务级访问门禁，不是移动设备身份系统：

- 没有用户、设备、主机之间的授权关系。
- 没有单设备撤销和权限范围控制。
- 共享密码难以安全地发放给多个客户端，泄露后撤销范围过大。
- query `auth_token` 等兼容路径须确认是否会进入访问日志、代理日志或分析记录。
- Basic Auth 不应作为公网 Relay 到主机的唯一身份验证机制。

### 5.2 建议的最小新增面

MVP 至少需要主机签发的设备身份：

1. `pairing challenge`：短时、一次性、与目标主机绑定；二维码不含长期凭证。
2. `pairing confirm`：主机端本地确认设备名称/平台和请求权限。
3. `device token`：随机、可撤销、可轮换；每台设备独立；服务端只保存安全摘要（具体实现安全评审决定）。
4. `device list / revoke`：在主机端列出已配对设备并立即撤销连接。
5. `scope`：首版限制为选定主机、工作区/目录及移动必要 API；不因移动登录默认开放 Settings、Provider、PTY、文件写入等全量桌面能力。
6. `audit`：配对、撤销、任务提交、权限审批和远程连接记录操作元数据，不记录密钥或完整消息正文。

## 6. 移动端首发 API 子集建议

### 6.1 只读与状态

- health / host status。
- 授权项目列表、当前 project/location。
- 会话列表、会话信息、按游标读取历史消息。
- 待处理权限列表、审批详情。
- 会话 diff / VCS 状态 / 只读文件预览（设置响应大小上限）。
- 事件订阅和事件游标恢复。

### 6.2 写操作

首版仅开放：

- 新建/继续会话。
- 发送文本任务（幂等）。
- 停止当前任务。
- 对明确展示的单次权限请求批准/拒绝。
- 若产品确认纳入，再支持 plan/document review 的显式回复。

首版不开放：任意文件写入、shell/PTY、全局设置、模型供应商密钥管理、永久权限规则变更、升级/销毁实例和数据库管理。

## 7. 对既有计划的执行顺序细化

| 顺序 | 工作包                                                                             | 依赖                                   | 产出 / 出口条件                                    |
| ---- | ---------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------- |
| A0   | API 调用链盘点：桌面端实际调用、session 与 v2 对照、事件/SSE handler 和认证入口    | 无                                     | 选定唯一移动协议；列清复用/扩展/弃用 API           |
| A1   | 客户端 runtime spike：Expo、Taro、OpenAPI SDK、SSE/WSS、secure storage、局域网 TLS | A0 可并行                              | 真机通过配对、会话读取、提交消息、收事件和断线恢复 |
| A2   | 安全架构决策：设备 token、配对 challenge、主机确认、审计和撤销                     | A0                                     | 威胁模型评审通过；定义请求/响应 schema             |
| A3   | 移动 API 最小子集 + 契约测试 + 幂等提交/事件补拉                                   | A0、A2                                 | API 集成测试覆盖双发、撤销、过期和重连             |
| A4   | 原生 App 局域网 MVP                                                                | A1、A3                                 | 内测端到端流程通过                                 |
| A5   | Relay / 账号绑定 / 推送                                                            | A2、A3；云运维评审                     | 家庭 NAT 外网远程闭环通过；无主机入站端口          |
| A6   | 微信小程序正式客户端                                                               | 微信合规与域名、A5（个人电脑远程场景） | 真实微信客户端完成登录、任务、审批和通知验收       |

## 8. 需要补充的验证，不应在静态盘点中假设

- 传统 `/session` 与 `/api/session` 哪套已被桌面生产 UI 作为默认路径使用。
- 事件 handler 的 SSE 重放、事件过滤和连接保活行为；生成 SDK 是否适配目标移动 runtime。
- `/permission` 和 session-level permission 回复是否为同一权威状态/事件流程。
- `directory` / `workspace` 路由参数是否会将本地绝对路径暴露给不应看到它的移动用户。
- App 的 LAN HTTPS 证书引导/信任流程，及 iOS 本地网络权限提示和 Android 网络安全限制。
- 微信正式版请求合法域名、登录绑定和订阅消息的实际规则；用开发工具调试成功不代表线上成立。
- Agent 处理中的会话在主机休眠、服务重启、网络断开时的真实生命周期和恢复行为。

## 9. 盘点后的建议

运行时、设备配对和客户端授权的下一阶段方案见 [`mobile-runtime-and-pairing-adr.md`](./mobile-runtime-and-pairing-adr.md)。

A0 的代码静态盘点已确认：桌面 UI 主要调用 `client.session.*`；`handlers/event.ts` 没有 SSE `id` 回放。下一步是完成 A1/A2 的真机验证和配对安全设计：

1. 用真实 Expo / Taro runtime 和真机验证网络、SDK、事件、证书/配对体验；静态检查不能替代平台验证。
2. 产出 device pairing/token/authorization sequence diagram 和 API schemas，经过安全评审后再实现 A3。
3. 明确移动产品的发布门禁：LAN 内测、Relay 公测、微信小程序正式版分别验收。

推荐的短期技术决策：**现有业务 handler 优先复用；先新增设备身份、安全边界、幂等提交和事件恢复；Relay 独立于 Agent 核心，绝不通过公开现有 Basic Auth 服务来代替 Relay。**
