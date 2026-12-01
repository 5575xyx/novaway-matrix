# Orca Android 模拟器实现分析与 NovaWay 接入建议

> 关联计划：[`mobile-app-and-wechat-miniprogram-plan.md`](./mobile-app-and-wechat-miniprogram-plan.md)  
> 盘点日期：2026-12-01  
> Orca 仓库：<https://github.com/stablyai/orca>  
> 本次阅读版本：`c0b73c99d6ce01fc958cdd75702dfebe568db5a2`

### NovaWay 当前集成进度

NovaWay 桌面端已实现 Orca 风格 Android 模拟器右侧面板：SDK/ADB/AVD 发现和 SDK 路径设置、AVD 启动并等待 boot complete、APK 安装和应用启动、触摸/拖动手势/按键/文本输入、旋转方向、应用权限控制、UIAutomator 无障碍树和 logcat；实时画面使用 Scrcpy v2.4 H.264 server + ADB forward + Electron IPC 帧流 + Renderer WebCodecs 解码，触摸/手势/按键/文本优先走 Scrcpy 控制通道，未连接时回退 ADB。设置页提供启用开关、SDK/设备/AVD 可用性、SDK 目标目录选择；右侧面板的模拟器入口仅在功能启用、ADB/Emulator 组件可用且至少已有一个 AVD 时显示；找到 Android SDK Command-line Tools 后，可在用户明确同意许可并选择包后可动态读取 SDK Manager 当前可用的 Android 平台与受限的 Google APIs/Play Store 系统镜像 package，不再锁定固定 API 版本；显示安装日志并支持取消，还可用已安装系统镜像创建 Pixel AVD。安装时优先发现可用的系统 Java 或 Android Studio 捆绑 JBR，以免 sdkmanager 因 NovaWay 进程未继承 Studio 的 JAVA_HOME 而启动失败。首次安装 Command-line Tools 仍由用户通过 Android Studio SDK Manager 完成，NovaWay 不静默下载整套工具链。Agent ADB 测试技能已作为 NovaWay 内置技能随应用打包，默认启用，并在「扩展 → 已安装 → 内置扩展」中提供开关；无需用户手动安装技能或联网下载插件包。Scrcpy server 首次打开实时画面时从 Genymobile 官方 release 下载到 userData 并缓存（不随安装包预置）；关闭面板时释放 Scrcpy 子进程、socket 和 ADB forward。代码衍生自 Orca MIT 的帧协议解析、stream session、server args 和控制消息，已保留 `packages/desktop/third-party-notices/ORCA-MIT.txt`；Scrcpy 下载及许可信息见同目录 `SCRCPY.md`。目前缺少具备 Android SDK/AVD 的环境，SDK 下载、AVD 创建启动、H.264/触控仍待真机实测；Windows sdkmanager/avdmanager `.bat` 的实际运行行为也需设备验证。

---

## 1. 结论先行

Orca 的“手机模拟器”不是自己实现或捆绑了一台 Android。它是在桌面主进程中**发现并控制用户本机 Android SDK / ADB / AVD**，再把设备画面和控制能力接入 Orca 的 renderer、RPC、CLI 和 Agent 工具：

```text
Android Studio / Android SDK（用户安装）
  ├── emulator：列出/启动用户创建的 AVD
  └── adb：发现设备、安装 APK、启动 App、输入事件、权限、无障碍树、logcat
        └── Orca main/runtime：设备后端 + 生命周期 + Scrcpy H.264/控制流
              ├── Orca renderer：模拟器面板、屏幕交互
              └── Orca CLI / Agent：list、attach、tap、type、install、launch、ax、logcat
```

**NovaWay 可以照此模式接入，但不需要先复刻 Orca 的全部实时视频系统。** 最快可用路径是：安装 Android Studio / SDK / AVD 后，先用 `adb` 自动完成“安装 APK—启动—截图—无障碍检查—logcat”；之后再决定是否实现桌面内实时模拟器面板和 Scrcpy streaming。

当前开发环境没有检测到 `adb` / Expo / Taro 工程；用户截图里的 Orca 设置也显示 Android SDK 未安装。因此**现在的阻塞是 Android SDK/AVD 环境，而不是 NovaWay 客户端代码**。

## 2. Orca 具体实现方式

### 2.1 SDK 与 AVD 发现

Orca 主进程在 host 上寻找 Android SDK：

- 优先读取 `ANDROID_HOME`、`ANDROID_SDK_ROOT`。
- 再检查各 OS 默认路径（Windows `%LOCALAPPDATA%\\Android\\Sdk`、macOS `~/Library/Android/sdk`、Linux `~/Android/Sdk`）。
- 要求 SDK 中存在 `platform-tools/adb`；若要启动 AVD，还需要 `emulator/emulator`。
- 若只有 PATH 上的独立 `adb`，可以列出/操作已连接设备，但不能枚举或启动 AVD。
- Orca 设置允许用户定位 SDK 文件夹、重新检查可用性；它不会替用户静默下载整套 Android Studio/系统镜像。

源码：

- [`android-sdk-discovery.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-sdk-discovery.ts)
- [`android-sdk-host-discovery.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-sdk-host-discovery.ts)
- [`MobileEmulatorAvailabilityDetails.tsx`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/renderer/src/components/settings/mobile/emulator/MobileEmulatorAvailabilityDetails.tsx)

### 2.2 设备发现与 AVD 启动

- `adb devices -l` 找已启动的 Android 模拟器和 USB 设备。
- `emulator -list-avds` 列出本机创建的虚拟设备。
- 将 running devices 与 shutdown AVD 合并成设备清单，并显示状态/类型。
- attach 到未启动 AVD 时，启动 `emulator -avd <name>`，轮询 ADB 注册、序列号及 `sys.boot_completed`，有启动超时和进程失败诊断。
- 对同一个正在启动的 AVD 做并发去重，避免同时拉起多个模拟器。

Orca 还提供 active device/session，并按 worktree 记录设备，使 CLI/Agent 知道当前该操作哪一台模拟器。这个 worktree scope 是 Orca 自己的多 workspace 产品能力，NovaWay 第一版可先用明确的 `--device` 参数，不必照搬复杂的 session registry。

源码：

- [`android-device-inventory.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-device-inventory.ts)
- [`android-avd-boot.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-avd-boot.ts)
- [`runtime-emulator-commands.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/runtime/emulator/runtime-emulator-commands.ts)

### 2.3 APK 安装、App 启动与测试控制

Orca 的 Android backend 基本通过参数数组调用 SDK 工具，不通过拼 shell 命令字符串：

- `adb install [-r] <apk>` 安装/覆盖安装 APK。
- `adb shell am start ...` 启动 package/activity。
- `adb shell input tap/swipe/text/keyevent` 控制触摸、手势、输入和系统按钮；活动 stream 存在时优先用 Scrcpy control socket。
- `adb shell pm grant/revoke` 操作运行时权限。
- `uiautomator dump` + 读取 XML，解析成 accessibility tree，Agent 可据此定位控件。
- `adb logcat -d` 读取最近日志；Orca 用 JSON 结构返回，便于 Agent 检查 crash/error。
- 对权限、安装和启动操作检查 stdout/stderr；不只相信退出码，因为 adb 某些错误可能仍返回 0。

源码：

- [`android-capability-operations.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-capability-operations.ts)
- [`android-device-input.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-device-input.ts)
- [`uiautomator-tree.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/uiautomator-tree.ts)

### 2.4 Orca 内的实时画面

Android 实时预览不是不断截图，而是使用 **Scrcpy server + H.264**：

1. Orca 将匹配版本的 Scrcpy server JAR 推到设备。
2. 通过 ADB 建立本机端口转发。
3. 启动设备侧 Scrcpy server，host Node 主进程读取 H.264 视频帧和控制通道。
4. 帧通过 Orca IPC 流到 renderer；renderer 解码并绘制到画布。
5. 点击/手势在有 stream 时通过 Scrcpy control socket 回传；没有 stream 时退化到 `adb shell input`。
6. 关闭面板/会话时释放 Scrcpy 进程、socket 和转发资源。

源码：

- [`scrcpy-stream-session.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/scrcpy-stream-session.ts)
- [`android-stream-session-starter.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/emulator/android/android-stream-session-starter.ts)
- [`use-emulator-video-stream.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/renderer/src/components/emulator-pane/streaming/use-emulator-video-stream.ts)
- [`emulator-video-stream.ts`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/src/main/ipc/emulator/emulator-video-stream.ts)

Scrcpy 实时视频的实现和兼容维护量明显高于安装/启动/截图/无障碍树。NovaWay 应先验证 APK 自动化测试价值，再将视频面板列为可选增强。

### 2.5 设置与 Agent/CLI 接入

Orca 把能力拆成几个层次：

- 设置页：开关、Android SDK 可用性、下载 Android Studio 引导、定位 SDK 路径、设备列表和“打开时”的默认设备策略。
- Main/runtime：持有 Android backend、设置变更、SDK 发现、设备 session 与 RPC。
- Renderer：设备选择、手机框、实时预览、触控、错误/空状态。
- CLI：`emulator devices/list/attach/install/launch/tap/type/gesture/button/rotate/permissions/ax/logcat/kill/shutdown`，支持 `--json` 和明确设备选择。
- Agent：通过 Orca CLI skill 读取命令说明并操作；Agent 不直接调用 renderer 内部函数。

Android 专用技能说明：[`orca-emulator-android.md`](https://github.com/stablyai/orca/blob/c0b73c99d6ce01fc958cdd75702dfebe568db5a2/skill-guides/orca-emulator-android.md)。其中明确 Android backend 用 `adb`/Android SDK，可在 Windows/Linux/macOS 运行；iOS Simulator 则需要 macOS/Xcode。

## 3. 对 NovaWay 的直接启示

### 3.1 不要把它理解成“手机 App 模拟器”

这是**开发机上的 Android 测试执行器**：Android App 仍需由 NovaWay 移动客户端工程构建 APK；Orca/NovaWay 的桌面端负责把 APK 装进 AVD、操作和观测。它不会替代 Android Studio 的 SDK/system image，也不会让关机主机在云端跑 Agent。

### 3.2 最短可用路径：ADB 驱动的 Android smoke test

当前阶段建议不先做 Orca 式完整 UI。完成 Android SDK 环境后，在 NovaWay repo 中加一个可控脚本/测试命令，提供：

1. `doctor`：报告 `ANDROID_HOME` / `ANDROID_SDK_ROOT` / 默认 SDK 路径、`adb`、`emulator`、AVD/system image 是否可用。
2. `devices`：列出已启动设备及 AVD；没有设备则提示创建 Pixel AVD。
3. `start <avd>`：可选启动模拟器并等待 `sys.boot_completed=1`。
4. `install <apk> --device <serial>`、`launch <package>`。
5. `screenshot`：通过 `adb exec-out screencap -p` 保存一张 PNG 供 Playwright/Agent/人工查看。
6. `ax`：用 `uiautomator dump` 返回节点文本、resource-id、bounds、clickable 等可读结果。
7. `logcat`：读取并过滤 NovaWay App package 的日志。
8. `tap/type/swipe/back`：仅在需要端到端交互时提供，坐标统一按设备尺寸归一化。

首轮可通过普通命令脚本实现并在 CI/开发机运行，不必依赖桌面内嵌视频。错误诊断应保留命令、退出码、stderr 截断内容；执行使用 `spawn/execFile` 参数数组和超时，避免 shell 注入和命令挂死。

### 3.3 之后再做 NovaWay Desktop 模拟器面板

如果开发者希望像 Orca 一样在 NovaWay 桌面端看到屏幕并由 Agent 操作，建议增量实现：

- **M1** 设置中检测 SDK、配置 SDK 路径、AVD 列表、可用性诊断。
- **M2** Electron main 进程负责 ADB/AVD 生命周期；通过受限 IPC/RPC 向 renderer 暴露命令，不允许 renderer 直接执行任意 shell。
- **M3** 模拟器 pane 显示静态截图，支持设备选择、安装/启动测试包、ax/logcat。
- **M4** 加入实时 Scrcpy H.264 stream、触控回传、帧生命周期和并发 AVD 资源管理。
- **M5** 将有限命令暴露给 Agent 工具/CLI：设备和 package 参数必须显式绑定，写操作有超时/确认，输出使用结构化 JSON。

这与 NovaWay 已有 Electron 主进程 + SolidJS renderer 的结构相容，但不要把 Android SDK 调用放到 `packages/app` 的纯浏览器代码或 Agent sandbox 里。

## 4. 推荐测试闭环

### 原生 Android App（Expo/RN 或其他原生构建）

```text
Android Studio 安装 SDK + Emulator + system image
  → 创建 AVD（例如 Pixel，选定 API level）
  → 构建 debug APK
  → adb/emulator attach
  → install APK
  → launch
  → 截图 + UIAutomator + logcat
  → 检查登录/主机配对/会话/消息/断线恢复流程
```

验证移动客户端连接 NovaWay 服务时，优先让模拟器与服务端在同一台宿主或局域网，明确 Android 模拟器访问宿主机的地址映射（常见 AVD host alias 与真机 LAN 地址不同）；不能把 `localhost` 默认当作宿主服务地址。公网 Relay 测试应另建独立场景。

### 微信小程序

Android emulator 可帮助测试微信 Android 容器中的真机尺寸/Android 行为，但微信登录、开发者工具调试、订阅消息和线上域名/审核不能由普通 APK smoke 完全覆盖。小程序仍需微信开发者工具、合法域名配置和目标微信真机验收。

## 5. 本机当前阻塞与实际操作

本次对当前机器的检查结果：

- `orca` CLI 已安装，可从终端调用。
- `orca emulator devices --json` 返回空设备列表。
- 本机默认 Android SDK 路径未找到；用户截图中的 Orca 设置页也明确显示 Android SDK 未找到。
- NovaWay 仓库目前还没有 Android App / APK，所以在 Android SDK 和移动 App 构建产物准备好之前，还不能开始应用 UI 测试。

### 用 Orca 现成能力启动 Android 测试

Android Studio 安装 SDK、Emulator/system image 并在 Device Manager 创建 AVD 后，在 Orca 的「设置 → 手机模拟器」中刷新或定位 SDK 路径。之后可直接用 Orca CLI 控制，不必先在 NovaWay 重写模拟器功能：

```bash
orca emulator devices --json
orca emulator attach "<AVD 名称>" --json
orca emulator install "<APK 路径>" --reinstall --json
orca emulator launch "<Android applicationId>" --json
orca emulator ax --json
orca emulator logcat --lines 200 --json
```

`attach` 负责启动/激活设备并打开模拟器控制 session；Orca 桌面模拟器 pane 提供实时画面，CLI 提供安装、启动、输入、无障碍树和 logcat。`devices` 为空时先检查 SDK、`adb`、Emulator package、AVD/system image 与 Orca Settings 中的 SDK path。当前没有 NovaWay APK，等 Android 客户端工程产出 debug APK 后才能运行上述 install/launch 流程。

## 6. 对 NovaWay 移动计划的建议更新

- 增加“Android emulator automation”工作包，作为 Expo/RN 真机不足时的早期 Android 回归环境。
- 将 ADB smoke test 与“实现 Orca 式全功能模拟器 pane”拆成两个里程碑；前者成本低、对首个 APK 更有价值。
- 远程 NovaWay host 的 SDK 应在**实际拥有 Android SDK 和 AVD 的 host**上执行。如果开发工作区运行在 SSH/远程主机，需要把 device control RPC 路由到该主机，不要错误地从本地桌面进程调用本地 SDK。
- 默认不自动下载 Android Studio 或数 GB system image；提供明确的安装指引、定位 SDK、刷新和诊断。
- Orca 仓库标注 MIT；可以借鉴架构和命令行为。若直接复制具体实现文件，需保留 MIT copyright/license，并单独审查 Orca 对 Scrcpy server、视频解码和其他依赖的第三方许可/版本约束。优先实现 NovaWay 自己的薄 ADB runner，避免把整个 Orca emulator 子系统搬入仓库。

## 7. Orca 关键参考路径

- SDK 探测：`src/main/emulator/android/android-sdk-discovery.ts`
- Android backend：`src/main/emulator/backends/android-emulator-backend.ts`
- AVD 发现：`src/main/emulator/android/android-device-inventory.ts`
- AVD 冷启动：`src/main/emulator/android/android-avd-boot.ts`
- 安装/启动/权限/无障碍/logcat：`src/main/emulator/android/android-capability-operations.ts`
- Scrcpy stream：`src/main/emulator/android/scrcpy-stream-session.ts`
- Orca runtime RPC：`src/main/runtime/emulator/runtime-emulator-commands.ts`
- Settings UI：`src/renderer/src/components/settings/mobile/emulator/MobileEmulatorSettingsPane.tsx`
- Agent CLI 文档：`skill-guides/orca-emulator-android.md`

## 8. 推荐下一步

先解除当前 Android SDK 环境阻塞，再在 NovaWay 仓库做一个**不带 UI 的 ADB smoke prototype**：`doctor → devices → install → launch → screenshot → ax/logcat`。这会直接回答 Android App 能否构建、启动、连接 NovaWay 服务和通过 Agent 检查 UI；结果通过后，再决定是否做完整模拟器面板及 Scrcpy stream。
