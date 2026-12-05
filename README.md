<p align="center">
  <img src="packages/desktop/icons/novaway-icon.svg" alt="NovaWay Matrix" width="112">
</p>

<h1 align="center">NovaWay Matrix</h1>

<p align="center"><strong>把 AI 从对话框带进真实工作流。</strong></p>
<p align="center">中文优先的 AI 工作台：理解项目、协作执行，并把结果交付为代码与办公产物。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/xymt-novaway"><img alt="npm" src="https://img.shields.io/npm/v/xymt-novaway?style=flat-square&label=xymt-novaway"></a>
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
  <img alt="platform" src="https://img.shields.io/badge/platform-win--x64%20%7C%20mac--arm64%2Fx64%20%7C%20linux--x64-lightgrey?style=flat-square">
</p>

<p align="center"><b>简体中文</b> | <a href="README.en.md">English</a></p>

---

## NovaWay 的优势

### 从理解到交付，在一个工作台完成

NovaWay 不止回答问题：它可以在授权范围内读取和修改项目文件、执行命令、运行测试，并结合 Git 工具查看改动、暂存与提交。计划模式适合先探索和制定方案，执行模式则用于推进具体任务；关键操作由权限设置把关。

### 终端与桌面，沿用同一套工作方式

通过终端 TUI 或 Electron 桌面应用使用 NovaWay。终端内提供文件、会话信息、Git、数据库等工作面板；桌面端提供图形化会话与产物预览。你可以按工作习惯选择入口，不必把项目上下文拆散到多个工具里。

### 多 Agent 协作复杂任务

面对较大的目标，可以先拆分为带状态和依赖的任务，再调用不同 Agent 协作推进，并查看执行进展与结果。适合代码探索、实现与办公内容准备等可拆解工作；重要结果仍可由你检查和确认。

### 中文体验与灵活模型接入

界面和常见操作以中文呈现，内置多个模型提供商配置，也支持兼容接口。按任务和偏好选择模型，并在应用中配置凭据；具体模型可用性取决于对应服务和账号权限。

### 不局限于代码

除代码与项目维护外，NovaWay 也支持文档整理、表格分析、PPT 等办公任务，并可预览多种生成结果。Skills、插件、MCP 与 LSP 等扩展机制，则让工作能力可以随项目需要组合。

## 快速开始

安装 CLI 并启动：

```bash
npm install -g xymt-novaway
novaway
```

首次启动后配置模型与 API Key，再进入项目目录，让 NovaWay 协助理解代码、制定计划或执行任务。支持 Windows x64、macOS（Apple Silicon / Intel）和 Linux x64；CLI 安装需要 Node.js 18 或更高版本。

也可使用 pnpm、Yarn 或 Bun 安装。国内网络安装说明见[安装文档](docs/pnpm-install.md)及项目发布页。

## 示例

在项目目录启动后，可以从清晰、可检查的任务开始：

```text
先阅读这个项目的结构，说明主要模块和测试命令，不要修改文件。

检查最近改动，找出可能的问题；先给出计划，确认后再修复并运行相关测试。

把这份 CSV 的关键趋势整理成一页结论，并生成可继续编辑的表格或演示文稿。
```

## 了解更多

- [桌面端与开发文档](packages/desktop/README.md)
- [知识库功能](packages/novaway/docs/knowledge-base.md)
- [通道集成](docs/channels.md)
- [从源码构建](docs/pnpm-install.md)
- [Windows 安装提示](docs/windows-defender.md)

## License

[MIT](./LICENSE)
