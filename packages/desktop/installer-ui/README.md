# NovaWay Windows 安装器

## 交互样稿

直接用浏览器打开 `preview.html`（离线，不需要启动 NovaWay 或本地服务）。底部可切换安装、升级、卸载及浅色／深色。开始操作后，窗口外的控制条可以预览进度、完成和失败状态。样稿中的版本、路径和进度是演示值；不会修改系统，也不会启动应用。

## 正式窗口

`setup-window.xaml` 和 `SetupWindow.cs` 是按样稿实现的 Windows 原生窗口，带自定义标题栏、步骤栏和浅色／深色配色。`SetupEngine.cs` 启动后台安装引擎、等待实际退出状态并检查安装或卸载结果。运行中显示不定长进度，不把样稿中的百分比用于真实安装。

首次安装默认浅色。覆盖安装、应用内升级及卸载读取当前 Windows 用户在同一发布渠道上最后实际使用的 NovaWay 深浅色；未记录时使用浅色。应用在启动和切换深浅色时将当前模式写入用户数据目录下的 `installer-theme`，不修改 Windows 的主题设置。原生窗口继续尊重 Windows 高对比度无障碍设置。

「完成后打开 NovaWay」在安装前选择。勾选后，安装器验证成功便打开应用，无需再点「完成」。如果 Windows 无法启动程序，完成页会说明安装已成功，并提示手动打开。

打包时 `build.ps1` 用 Windows 自带的 .NET Framework 编译器生成宿主，嵌入 setup.exe 及 uninstaller。首次安装和交互卸载通过新窗口；应用内升级直接进入进度，静默调用不显示窗口。Windows 的目录选择器和管理员授权仍由系统提供。相关验证清单见 [`resources/installer/README.md`](../resources/installer/README.md)。
