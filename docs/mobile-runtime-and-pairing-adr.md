# 移动端运行时验证与设备配对 ADR（草案）

> 关联文档：
>
> - [`mobile-app-and-wechat-miniprogram-plan.md`](./mobile-app-and-wechat-miniprogram-plan.md)
> - [`mobile-api-readiness-audit.md`](./mobile-api-readiness-audit.md)
>
> 状态：方案建议 / 尚待真机验证与安全评审  
> 日期：2026-12-01

## 1. 目标

为下一阶段 A1/A2 提供可执行的技术决策基线：

- 判断现有 OpenAPI SDK 能否被 React Native 与微信小程序直接使用。
- 定义客户端与服务端之间的传输抽象，避免客户端绑定桌面 UI 或 Node 服务代码。
- 定义局域网配对和未来 Relay 的信任边界。
- 给出开始实现客户端工程前必须通过的验证门禁。

本文是基于仓库源代码的静态预研，不代表 Expo/Taro 真机兼容性已通过验证，也不包含密码学实现代码。

## 2. SDK 运行时静态检查

检查范围：`packages/sdk/js/src/v2/client.ts`、生成的 `gen/client/*`、`gen/core/serverSentEvents.gen.ts` 和 error interceptor。

### 已观察到的事实

- `createNovawayClient` 的 HTTP 客户端依赖 Fetch API 对象：`fetch`、`Request`、`Response`、`Headers`、`AbortSignal`。
- 客户端 SDK 子路径直接使用的源码未发现 `node:` 内置模块导入；但根包另有 server 导出和 `cross-spawn` 依赖，客户端 bundler 必须导入明确的 client 子路径，不能从包根导入完整服务端入口。
- workspace routing 会将 `directory` / `workspace` 编码进请求参数；其兼容重写会读写 `Request` body 并调用 `arrayBuffer()`，需验证目标 runtime 的 Request 实现。
- 生成 SSE 客户端使用 `ReadableStream`、`TextDecoderStream`、AbortSignal 和自定义 fetch。移动端/小程序的流式支持必须单独验证；不能假定“支持 fetch”就等于支持此 SSE 实现。
- 现有 SDK 支持 Basic Auth 配置，但没有移动设备配对身份、设备 token 生命周期或细粒度移动权限。

### 本地 Smoke 结果

在 Bun 1.3.14 中通过 mock `fetch` 调用生成 SDK，确认 `session.list` 会生成 `GET /session?directory=...`，`session.promptAsync` 会生成 `POST /session/:id/prompt_async?directory=...` 并正确序列化 JSON body。这只验证了 SDK 在当前 Bun runtime 的请求构造，不验证 Expo、iOS/Android 真机、微信运行时、真实服务端语义或流式恢复。

当前开发环境未检测到已安装的 Expo/Taro workspace、Android `adb` 或 Apple `xcrun` 工具，因此本轮无法执行 Expo/Taro 真机 Spike。不能把上述 Bun smoke 记为移动兼容性通过。

### 平台初步判断

| 平台                | 可直接复用部分                                     | 预期适配/验证                                                                                                                                          |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| React Native / Expo | 生成的 HTTP operation/type、纯 TS API 层有复用价值 | 真机验证 Request/Response、AbortController、文件上传/下载、SSE stream；安全存储使用系统 Keychain/Keystore 插件；有差异时注入 fetch adapter             |
| 微信小程序 / Taro   | OpenAPI 类型、序列化/纯业务逻辑、请求模型可复用    | 小程序 `wx.request` 生命周期与标准 Fetch/ReadableStream 不等价；准备 `MobileHttpTransport` adapter。优先验证 `wx.connectSocket` 的事件通信和前后台恢复 |
| Node / 桌面 Web     | 当前 SDK 已使用                                    | 作为行为参考，不可替代 iOS、Android 微信真机验证                                                                                                       |

### 推荐代码边界

不要在客户端直接使用由桌面页面封装出的 Solid store、Electron bridge 或 `packages/novaway` 服务端模块。共享层建议拆为：

```text
packages/mobile-shared
  ├── generated API types / DTO
  ├── MobileHttpTransport interface
  ├── SessionRepository / PermissionRepository
  ├── connection + event reconciliation state machine
  └── idempotency / error mapping

packages/mobile       # React Native / Expo UI + native capabilities
packages/miniprogram   # Taro UI + wx.request / wx.connectSocket adapters
```

共享业务代码通过平台注入 transport；文件安全存储、扫码、通知、Socket、后台恢复等平台能力不可硬塞入共享层。

建议最小传输接口保持小而明确：

```ts
interface MobileHttpTransport {
  request(input: { method: string; path: string; query?: unknown; body?: unknown }): Promise<unknown>
}

interface MobileEventTransport {
  connect(input: { hostID: string; accessToken: string; onEvent: (event: unknown) => void }): () => void
}
```

最终具体类型需服从仓库 TypeScript、OpenAPI 和客户端 SDK 约定；以上仅表达架构边界。

## 3. A1 必做技术验证（Spike）

在新增正式 App / 小程序 workspace 前，先做小型可丢弃验证工程或最小分支，不急于实现全部 UI。

### Spike A：React Native / Expo

1. 真机 iOS 与 Android 连接测试服务 HTTPS endpoint。
2. 使用 `@novaway/sdk/v2/client` 子路径发起 session list、message history、prompt 请求。
3. 测试生成 SDK 的 `Request` body rewrite、AbortController 超时/取消。
4. 测试 SSE parser：前后台切换、网络切换、断线自动重连；确认 Expo runtime 是否提供 `TextDecoderStream` / 可替代实现。
5. 测试 QR 扫描结果验证、Keychain/Keystore token 存取和删除。
6. 验证 iOS 本地网络授权对话框、Android 明文 HTTP 限制与 LAN HTTPS 证书方案。

### Spike B：Taro / 微信小程序

1. 使用已配置的 HTTPS/WSS 合法域名，验证登录、API 请求和微信授权拒绝路径。
2. 验证 SDK 生成客户端能否注入 `wx.request` adapter；检查取消、上传、下载、超时和错误体解析。
3. 用真实 iOS/Android 微信客户端验证前台 `wx.connectSocket`，切后台/锁屏/网络切换后的断线行为和重连流程。
4. 测试订阅消息授权、任务完成通知跳转、通知点击后重新鉴权并读取状态。
5. 确认小程序 API 域名/业务域名配置、主体资质、账号绑定及审核要求；开发工具绕过域名校验的成功结果不算通过。

### Spike 出口标准

- 记录设备型号、系统版本、微信版本、运行时版本、服务端版本和网络类型。
- 证明关键 API 在真机可用，并能可靠处理超时、错误和重复提交。
- 对 SSE/WSS 明确选择，不写“后续再看”：若 SDK 流能力不足，明确采用独立移动事件 Socket 或定制 SSE adapter。
- 无法满足的运行时能力在正式工程开工前有明确替代方案和工作量。

## 4. A2 配对与授权决策

### 4.1 局域网配对流程建议

1. 主机用户在 NovaWay 桌面端/CLI 显式进入“添加移动设备”。
2. 主机创建短时、一次性 challenge，限定目标主机、有效期和允许的权限 scope。
3. QR 仅包含 challenge、主机连接提示和主机公钥/证书指纹等必要的身份校验材料；不含长期 access token、Basic password 或 Provider API Key。
4. 手机通过扫码解析连接目标，校验 HTTPS/TLS 端点与二维码中主机身份材料一致。
5. 手机提交配对申请；主机本地显示设备名、客户端种类和申请权限，由用户明确批准或拒绝。
6. 主机签发设备独立的随机凭证；App 安全存储，微信侧使用平台可用安全存储并采用较短有效期/刷新机制。
7. 主机侧列出已配对设备，支持立即撤销；撤销应使既有短连线/长连接都失效。

### 4.2 LAN TLS 风险与决策门

仅有 QR 短期码仍不足以防止连接到伪装主机。必须实现主机身份验证，并由安全评审选定可落地的证书/公钥验证办法。不得采用关闭 TLS 校验或允许任意自签证书的方案。

待验证/决策选项：

- 使用公网可验证的主机名和可信证书（一般家庭/局域网 host provisioning 成本待验证）。
- 首次配对通过可信外层通道校验主机证书公钥指纹，之后 pin 该公钥；需设计换证、主机恢复和 pin 撤销。
- 直接局域网模式第一阶段只作为开发/受控内测，正式 App 主推 Relay 的标准 HTTPS 域名，减少任意 IP 证书引导复杂度。

在阶段 0 做真实手机实验前，不选定自制 CA、信任任意证书或复杂自创加密协议。

### 4.3 Token 与权限建议

- 每个 device token 仅绑定一个主机和设备 ID，首版只允许最少的 session/project/event/permission API。
- 访问令牌尽量短期；刷新凭证存储服务端哈希，可单设备吊销、轮换，连接有闲置过期时间。
- Relay 只转发已授权主机/设备的请求；不能因用户登录 Relay 就自动访问用户所有主机。
- 授权请求应绑定用户、device ID、host ID、workspace/project、action 和 request ID。
- Basic Auth 仅保留给现有本地/开发场景；移动产品 token 不转换为或暴露共享 Basic password。
- Query string 中不得传长期 token；WebSocket 如平台不能自定义 Authorization header，应通过一次性短效 connect ticket 建连。

### 4.4 主机本地授权与安全降级

- App 首次局域网配对需用户在主机端确认；新设备默认只允许只读/会话交互范围，审批能力需单独明确授权。
- 对文件写入、终端、永久权限修改、模型密钥管理等桌面高风险能力，首版设备 scope 不开放。
- 配对服务关闭时，服务端不应接受新配对；已有设备可由主机端撤销。
- 主机更换账户/迁移数据/重置配置时，移动 token 清理或要求重新配对。

## 5. 实时通信决策建议

现有 SSE 已用于桌面事件，但没有服务端事件回放 ID。Spike 验证后按以下顺序决策：

1. 优先复用普通 REST API 和现有 SSE 做内测，采用重连后 REST 全量/增量对账。
2. 小程序若不能稳定消费标准 SSE，不要对每个平台做不透明的流式 hack；新增有认证和心跳的移动 WSS 事件通道，事件采用轻量通知 + REST 拉取权威状态。
3. 无论 SSE 还是 WSS，首版事件都不承载最终唯一状态；断线后以 session/messages/permission API 对账。
4. 若会话规模证明全量重同步不可接受，再增加持久事件游标和回放接口。不要在尚未测量前默认建设消息队列。

## 6. A1/A2 任务单与门禁

| 任务                                  | 责任角色（待指定）      | 交付物                                       | 验收门禁                          |
| ------------------------------------- | ----------------------- | -------------------------------------------- | --------------------------------- |
| 对照 app 实际 SDK 用法跑 API contract | API owner               | session/event/permission 调用矩阵            | 选定移动会话 API 和错误语义       |
| Expo 两平台 runtime spike             | Mobile owner            | 真机记录、最小请求 demo                      | SDK HTTP + 取消 + 恢复通过        |
| Taro 微信 runtime spike               | Mini Program owner      | 真机记录、域名和订阅验证                     | 请求和前后台 Socket 路径明确      |
| Pairing / token 威胁建模              | Security + Server owner | sequence diagram、scope、失效策略            | 证书校验、重放、撤销威胁有缓解    |
| OpenAPI/SDK 缺口设计                  | Server/API owner        | schema/API diff proposal                     | 不修改 Agent 内核、不泄露任意目录 |
| Release/network decision              | Product + Ops           | LAN preview / remote public release decision | Relay 服务责任和预算明确          |

## 7. 当前建议决策

1. **API**：短期复用桌面已使用的 `client.session.*` 和权限/项目/file/vcs 端点；禁止 UI 临时混用 `/api/session` v2 与旧 session 协议。
2. **Client SDK**：只从 SDK client 子路径导入；先验证 Expo Fetch/SSE，再决定薄 adapter；Taro 预期需要独立请求适配层。
3. **实时事件**：LAN 内测可用现有 SSE + REST 对账；生产小程序单独验证 WSS 方案，暂不宣称已有事件可靠回放。
4. **配对**：局域网配对 challenge + 主机侧确认 + 每设备短期可撤销 token；证书身份验证是硬门禁，不允许绕过 TLS。
5. **产品发布**：局域网 App 只给受控内测；公众远程版本须先过 Relay/身份/运维门禁；小程序生产版依赖合法 HTTPS/WSS 公网入口。

## 8. 进入实现前仍需回答的问题

- Expo 版本和原生插件组合能否满足目标 iOS/Android 最低版本及安全存储需求？
- 小程序能否在目标机型与微信版本稳定保持前台 Socket，断线恢复策略需要什么服务端 API？
- LAN HTTPS 证书如何以低摩擦、可撤销方式建立可信主机身份？若复杂度过高，是否将 LAN 仅作为内测？
- 是否接受公开移动版必须依赖 NovaWay 托管 Relay、主机联网并保持唤醒？
- 用户账号/微信 OpenID 映射由现有 NovaWay 服务、云服务还是第三方身份提供方负责？

建议先实施 spike 与威胁建模，不应在这些问题未验证前生成正式 Expo/Taro 产品工程或宣称设备配对安全设计已定稿。
