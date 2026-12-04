# NovaWay Desktop

The NovaWay Desktop app, built with Electron.

## Development

```bash
bun install
bun dev
```

## Build

Run the `build` script to build the app's JS assets, then `package` to
bundle the assets as an application. The resulting app will be in `dist/`.

```bash
bun run build && bun run package
```

### Windows 运行数据位置

Windows 安装版首次运行时，如果没有旧版用户数据或显式目录环境变量，默认在安装目录旁的 `<安装目录名> Data` 下创建独立存储目录，按发布渠道和 Windows 用户区分。此目录包含核心服务数据、配置、缓存、状态、日志、临时文件和 Electron 用户数据。请将程序安装在拥有适当访问权限的本地目录；不要把数据目录放在其他用户可访问的共享位置。

AppData 中仍保留体积很小的目录记录和安装器主题文件。已有用户数据不会自动迁移；首次无法写入安装盘时会提示并沿用用户目录。已记录的目录不可访问时，应用会提示检查磁盘，不会静默创建空白资料。之后改变程序安装位置不会自动搬移已经使用的数据。开发版和其他平台不受此默认策略影响。

已有 Windows 用户可以打开「设置 → 数据管理 → 一键迁移」，选择目标位置并确认重启。迁移不复制整个系统临时目录，也不会删除原数据。请先关闭共享该数据目录的 NovaWay CLI 进程；指定了自定义 XDG / NovaWay 数据环境变量的环境暂不提供此入口。迁移后请先确认会话、配置和浏览器登录正常，再决定是否清理旧文件；AppData 下的小型 `storage-root` 记录需要保留。

Windows 交互安装界面的「运行数据位置」可为全新安装选择独立、可写的本地空文件夹，不选择则沿用安装盘旁的数据目录。已有安装或用户数据不会因安装器操作而改址；请通过「一键迁移」调整。静默安装不显示此选项。
