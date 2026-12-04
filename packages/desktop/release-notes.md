## 本次更新

### 全新 Windows 安装器

- **首次安装、覆盖升级和卸载统一使用 NovaWay 自己的窗口**，不再显示旧的 NSIS 向导。界面沿用 NovaWay 的图标、配色和布局。首次安装默认浅色，后续升级使用 NovaWay 上次实际显示的深浅色。
- **安装选项集中在一页**。可选择安装位置，在「更多选项」中设置仅当前用户或所有用户，以及是否创建桌面快捷方式。安装完成后可选择打开 NovaWay。
- **升级和失败状态更清楚**。应用内升级直接进入进度页，沿用现有安装位置和范围。没有准确总进度时，只显示正在执行的操作，不显示模拟百分比。操作失败时会显示原因并提供重试入口。
- 安装器继续支持静默安装和卸载，静默操作不会打开窗口。安装过程中仍由 Windows 处理必要的管理员授权。

---

## English

### Redesigned Windows installer

- **Fresh installs, in-place upgrades, and uninstalls now use NovaWay's own window** instead of the old NSIS wizard. The interface follows NovaWay's design. First-time setup uses light mode, and upgrades use the last light or dark mode shown in NovaWay.
- **Installation options are on a single page**. Choose a destination, then use More options to select the installation scope and whether to create a desktop shortcut. You can choose to open NovaWay when setup finishes.
- **Clearer upgrade and error states**. In-app updates go directly to the progress screen and keep the existing installation location and scope. When overall progress cannot be measured, the installer describes the current operation without showing an estimated percentage. If setup fails, it explains what went wrong and offers a retry.
- Silent installation and uninstallation still run without opening a window. Windows continues to handle administrator approval when required.
