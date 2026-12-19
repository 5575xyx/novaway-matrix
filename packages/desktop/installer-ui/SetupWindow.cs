using System;
using System.ComponentModel;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Forms = System.Windows.Forms;

namespace NovaWay.Setup
{
    internal sealed class SetupWindow
    {
        private enum Stage { Options, Working, Done, Failed }
        private readonly SetupEngine engine;
        private readonly Window window;
        private readonly ImageSource logo;
        private bool machine;
        private int exitCode = 1;
        private System.Action launchOnFinish;
        private Stage stage;
        private string operation, initialPath, dataPath;
        private readonly bool chooseDataLocation;
        private TextBox PathBox { get { return Find<TextBox>("PathBox"); } }
        private Button Action { get { return Find<Button>("ActionButton"); } }
        private T Find<T>(string name) where T : FrameworkElement { return (T)window.FindName(name); }
        private static string T(string chinese, string english) { return SetupEngine.Text(chinese, english); }
        private void SetText(string name, string text) { Find<TextBlock>(name).Text = text; }
        private Brush BrushFor(string key) { return (Brush)window.Resources[key]; }
        private void Show(string name, bool show) { Find<FrameworkElement>(name).Visibility = show ? Visibility.Visible : Visibility.Collapsed; }

        [STAThread]
        private static int Main()
        {
            var engine = new SetupEngine();
            if (!engine.Ready) return 2;
            using (var gate = new Mutex(false, @"Local\NovaWaySetup-" + engine.Guid))
            {
                bool entered;
                try { entered = gate.WaitOne(0); }
                catch (AbandonedMutexException) { entered = true; }
                if (!entered)
                {
                    MessageBox.Show(T("已经有一个 NovaWay 安装窗口。", "NovaWay Setup is already open."), engine.Name);
                    return 2;
                }
                try
                {
                    var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
                    var ui = new SetupWindow(engine);
                    app.Run(ui.window);
                    return ui.exitCode;
                }
                catch (Exception ex)
                {
                    MessageBox.Show(T("无法打开安装界面。", "Could not open the setup window.") + "\n" + ex.Message, engine.Name);
                    return 2;
                }
                finally { gate.ReleaseMutex(); }
            }
        }

        private SetupWindow(SetupEngine engine)
        {
            this.engine = engine;
            var assembly = Assembly.GetExecutingAssembly();
            using (var stream = assembly.GetManifestResourceStream("setup-window.xaml"))
                window = (Window)XamlReader.Load(stream);
            using (var stream = assembly.GetManifestResourceStream("novaway-icon.png"))
                logo = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            SetTheme();
            window.Width = Math.Min(window.Width, SystemParameters.WorkArea.Width - 24);
            window.Icon = logo;
            Find<Image>("TitleIcon").Source = logo;
            Find<Image>("StageIcon").Source = logo;
            operation = engine.IsRemoval ? T("卸载", "Uninstall") : engine.IsUpdate ? T("升级", "Update") : T("安装", "Install");
            window.Title = operation + " " + engine.Name;
            SetText("WindowTitle", engine.IsRemoval ? T("卸载程序", "Uninstaller") : engine.IsUpdate ? T("升级程序", "Updater") : T("安装程序", "Installer"));
            SetText("Version", "Windows · v" + engine.Version);
            SetText("SetupHeading", window.Title);
            SetText("SetupDescription", engine.IsRemoval ? T("确认是否要从此电脑移除 NovaWay。", "Confirm whether to remove NovaWay from this PC.")
                : engine.IsUpdate ? T("新版本将安装到现有位置。", "The new version will use the existing installation folder.")
                : T("选择安装位置，然后开始使用你的 AI 工作空间。", "Choose an installation folder for your AI workspace."));
            Find<Label>("PathLabel").Content = T("安装位置", "Install location");
            Find<Button>("BrowseButton").Content = T("浏览…", "Browse…");
            Find<Expander>("MoreOptions").Header = T("更多选项", "More options");
            Find<RadioButton>("CurrentUser").Content = T("仅当前用户", "Only for me");
            Find<RadioButton>("AllUsers").Content = T("此电脑上的所有用户", "Everyone on this PC");
            SetText("ScopeHint", T("为所有用户安装时，Windows 可能会要求管理员确认。", "Windows may ask for administrator approval."));
            Find<CheckBox>("Shortcut").Content = T("创建桌面快捷方式", "Create a desktop shortcut");
            Find<CheckBox>("Shortcut").IsChecked = engine.CreateShortcut;
            Find<CheckBox>("LaunchApp").Content = T("完成后打开 NovaWay", "Open NovaWay after finishing");
            Find<CheckBox>("LaunchApp").IsChecked = true;
            Show("LaunchApp", !engine.IsRemoval && !engine.ForceRun);
            AutomationProperties.SetName(Find<Button>("CloseButton"), T("关闭", "Close"));
            Find<Button>("CancelButton").Content = T("取消", "Cancel");
            machine = engine.UseMachineByDefault;
            Find<RadioButton>(machine ? "AllUsers" : "CurrentUser").IsChecked = true;
            Find<RadioButton>("AllUsers").IsEnabled = engine.Scope != "user";
            Find<RadioButton>("CurrentUser").IsEnabled = engine.Scope != "all";
            initialPath = engine.Location(machine);
            PathBox.Text = engine.DirectoryHint == "" ? initialPath : engine.DirectoryHint;
            Show("ScopeHint", machine);
            Show("InstallOptions", !engine.IsUpdate && !engine.IsRemoval);
            chooseDataLocation = engine.CanChooseDataLocation();
            Show("DataOptions", chooseDataLocation);
            SetText("DataLabel", T("运行数据位置", "Runtime data location"));
            SetText("DataHint", T("默认跟随安装盘，与程序文件分开存放。也可以选择其他磁盘上的空文件夹。",
                "By default, data is kept alongside the installation, separately from program files. You can choose an empty folder on another drive."));
            Find<Button>("DataBrowse").Content = T("浏览…", "Browse…");
            Find<Button>("DataReset").Content = T("恢复默认", "Use default");
            RefreshDataLocation();
            ShowOptions(null);
            ConnectEvents();
        }

        private void ConnectEvents()
        {
            Find<Border>("Titlebar").MouseLeftButtonDown += (sender, e) => {
                if (e.ChangedButton == MouseButton.Left && e.ButtonState == MouseButtonState.Pressed) window.DragMove();
            };
            Find<Button>("CloseButton").Click += (sender, e) => window.Close();
            Find<Button>("CancelButton").Click += (sender, e) => {
                if (stage == Stage.Failed) ShowOptions(null);
                else window.Close();
            };
            window.Closing += (sender, e) => { if (stage == Stage.Working) e.Cancel = true; };
            window.PreviewKeyDown += (sender, e) => {
                if (e.Key == Key.Escape && stage != Stage.Working) { e.Handled = true; window.Close(); }
            };
            Find<RadioButton>("AllUsers").Checked += (sender, e) => SelectScope(true);
            Find<RadioButton>("CurrentUser").Checked += (sender, e) => SelectScope(false);
            PathBox.TextChanged += (sender, e) => {
                if (stage == Stage.Options) Action.IsEnabled = !String.IsNullOrWhiteSpace(PathBox.Text);
                RefreshDataLocation();
            };
            Find<Button>("BrowseButton").Click += (sender, e) => {
                using (var picker = new Forms.FolderBrowserDialog {
                    Description = T("选择 NovaWay 的安装位置", "Choose the install location for NovaWay"),
                    SelectedPath = PathBox.Text,
                })
                {
                    if (picker.ShowDialog(new FileDialogOwner(window)) != Forms.DialogResult.OK) return;
                    PathBox.Text = String.Equals(Path.GetFileName(picker.SelectedPath), engine.FolderName, StringComparison.OrdinalIgnoreCase)
                        ? picker.SelectedPath : Path.Combine(picker.SelectedPath, engine.FolderName);
                }
            };
            Find<Button>("DataBrowse").Click += (sender, e) => {
                using (var picker = new Forms.FolderBrowserDialog {
                    Description = T("选择存放 NovaWay 数据的空文件夹", "Choose an empty folder for NovaWay data"),
                    SelectedPath = dataPath ?? "",
                })
                {
                    if (picker.ShowDialog(new FileDialogOwner(window)) != Forms.DialogResult.OK) return;
                    dataPath = picker.SelectedPath;
                    RefreshDataLocation();
                }
            };
            Find<Button>("DataReset").Click += (sender, e) => { dataPath = null; RefreshDataLocation(); };
            Action.Click += async (sender, e) => {
                if (stage == Stage.Done)
                {
                    var launch = launchOnFinish;
                    launchOnFinish = null;
                    if (launch != null)
                    {
                        Action.Content = T("完成", "Done");
                        launch();
                    }
                    else window.Close();
                    return;
                }
                await Run();
            };
            // The running desktop updater already confirmed an update. Do not ask twice.
            if (engine.IsUpdate) window.Loaded += async (sender, e) => await Run();
        }

        private sealed class FileDialogOwner : Forms.IWin32Window
        {
            internal FileDialogOwner(Window owner) { Handle = new System.Windows.Interop.WindowInteropHelper(owner).Handle; }
            public IntPtr Handle { get; private set; }
        }

        private void SelectScope(bool all)
        {
            machine = all;
            var path = engine.Location(all);
            if (PathBox.Text == initialPath || String.IsNullOrWhiteSpace(PathBox.Text)) PathBox.Text = path;
            initialPath = path;
            Show("ScopeHint", all);
        }

        private void RefreshDataLocation()
        {
            Find<TextBox>("DataPath").Text = dataPath ?? engine.DefaultDataLocation(PathBox.Text);
            Show("DataReset", dataPath != null);
        }

        private async Task Run()
        {
            string directory;
            string selectedData = null;
            try
            {
                directory = engine.ValidateLocation(PathBox.Text, machine);
                if (chooseDataLocation && dataPath != null) selectedData = engine.ValidateDataLocation(dataPath, directory);
                if (!engine.IsRemoval) engine.ValidateDiskSpace(directory);
            }
            catch (Exception error)
            {
                ShowOptions(error.Message);
                return;
            }
            var shortcut = Find<CheckBox>("Shortcut").IsChecked == true;
            var launch = !engine.IsRemoval && (engine.ForceRun || Find<CheckBox>("LaunchApp").IsChecked == true);
            var scope = machine;
            var activeLabel = engine.IsRemoval ? T("正在卸载", "Uninstalling") : engine.IsUpdate ? T("正在升级", "Updating") : T("正在安装", "Installing");
            ShowStage(Stage.Working, activeLabel + " " + engine.Name, engine.IsRemoval
                ? T("正在移除应用文件和快捷方式…", "Removing application files and shortcuts…")
                : T("正在解压并写入应用文件…", "Extracting and writing application files…"));
            string errorText;
            try { errorText = await Task.Run(() => engine.Execute(directory, scope, shortcut)); }
            catch (Win32Exception ex)
            {
                errorText = ex.NativeErrorCode == 1223 ? T("未获得管理员授权。你可以更改安装范围或重试。", "Administrator approval was declined. Change the scope or try again.") : ex.Message;
            }
            catch (Exception ex) { errorText = ex.Message; }
            if (errorText != null)
            {
                exitCode = 2;
                ShowStage(Stage.Failed, T("操作未完成", "Setup could not finish"), errorText);
                return;
            }
            exitCode = 0;
            ShowStage(Stage.Done, engine.Name + " " + (engine.IsRemoval ? T("已卸载", "was removed") : engine.IsUpdate ? T("已升级", "is up to date") : T("已安装", "is ready")),
                engine.IsRemoval ? T("卸载完成，可以关闭此窗口。", "Uninstallation is complete. You can close this window.")
                    : T("你的 AI 工作空间已准备就绪。", "Your AI workspace is ready."));
            if (selectedData != null)
            {
                try { engine.SaveDataLocation(selectedData); }
                catch (Exception ex)
                {
                    SetText("StageDescription", T("程序已安装，但未保存自定义数据位置，因此未自动启动。", "The app was installed, but setup could not save your data location and did not open it.") + "\n" + ex.Message);
                    return;
                }
            }
            if (!launch) return;
            Action.Content = T("完成并打开", "Finish and open");
            launchOnFinish = () => {
                try
                {
                    engine.OpenApp(directory, scope);
                    window.Close();
                }
                catch (Exception ex)
                {
                    SetText("StageDescription", T("安装已完成，但未能自动打开 NovaWay。请从开始菜单手动打开。",
                        "Setup completed, but NovaWay could not open automatically. Open it from the Start menu.") + "\n" + ex.Message);
                }
            };
        }

        private void ShowOptions(string error)
        {
            stage = Stage.Options;
            Show("SetupPanel", true);
            Show("StagePanel", false);
            Show("CancelButton", true);
            Show("ActionButton", true);
            Find<Button>("CloseButton").IsEnabled = true;
            SetText("FooterNote", "");
            Find<Button>("CancelButton").Content = T("取消", "Cancel");
            Action.IsEnabled = !String.IsNullOrWhiteSpace(PathBox.Text);
            Action.Content = engine.IsRemoval ? window.Title : engine.IsUpdate ? T("开始升级", "Update") : T("开始安装", "Install");
            Action.Background = BrushFor(engine.IsRemoval ? "DangerAction" : "Action");
            Action.Foreground = BrushFor(engine.IsRemoval ? "DangerText" : "ActionText");
            Show("Notice", error != null || engine.IsRemoval);
            if (error != null) SetText("NoticeText", error);
            else if (engine.IsRemoval) SetText("NoticeText", T("将移除 NovaWay 程序和快捷方式，保留本机应用数据。",
                "NovaWay and its shortcuts will be removed. Local app data will be kept."));
            RenderSteps(0);
        }

        private void ShowStage(Stage next, string heading, string detail)
        {
            stage = next;
            var busy = next == Stage.Working;
            var done = next == Stage.Done;
            Show("SetupPanel", false);
            Show("StagePanel", true);
            Show("StageIcon", busy);
            Show("StageGlyph", !busy);
            Show("BusyBar", busy);
            Show("CancelButton", next == Stage.Failed);
            Show("ActionButton", !busy);
            Find<Button>("CloseButton").IsEnabled = !busy;
            var glyph = Find<TextBlock>("StageGlyph");
            glyph.Text = done ? "✓" : "!";
            glyph.Foreground = BrushFor(done ? "Success" : "Warning");
            Find<Border>("StageMark").Background = BrushFor(busy ? "Selection" : done ? "SuccessBackground" : "WarningBackground");
            Find<ProgressBar>("BusyBar").IsIndeterminate = busy;
            SetText("StageHeading", heading);
            SetText("StageDescription", detail);
            AutomationProperties.SetLiveSetting(Find<TextBlock>("StageDescription"), AutomationLiveSetting.Polite);
            SetText("FooterNote", busy ? T("操作进行中，请保持窗口打开。", "Keep this window open while setup is working.") : "");
            Action.IsEnabled = !busy;
            Action.Content = done ? T("完成", "Done") : T("重试", "Retry");
            Find<Button>("CancelButton").Content = T("返回", "Back");
            Action.Background = BrushFor("Action");
            Action.Foreground = BrushFor("ActionText");
            RenderSteps(done ? 2 : 1);
            if (!busy) Action.Focus();
        }

        private void RenderSteps(int active)
        {
            var labels = new[] {
                engine.IsRemoval ? T("确认卸载", "Confirm removal") : engine.IsUpdate ? T("确认升级", "Confirm update") : T("安装选项", "Install options"),
                T(operation + "进度", "Progress"), T("完成", "Done"),
            };
            var steps = Find<StackPanel>("Steps");
            steps.Children.Clear();
            for (var i = 0; i < labels.Length; i++)
            {
                var selected = i == active;
                var tone = BrushFor(selected ? "Accent" : i < active ? "Success" : "Muted");
                var count = new Border { Width = 21, Height = 21, BorderThickness = new Thickness(1), BorderBrush = tone,
                    CornerRadius = new CornerRadius(11), Margin = new Thickness(0, 0, 9, 0), Child = new TextBlock {
                        Text = (i + 1).ToString(), FontSize = 11, HorizontalAlignment = HorizontalAlignment.Center,
                        VerticalAlignment = VerticalAlignment.Center, Foreground = tone,
                    },
                };
                var row = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
                row.Children.Add(count);
                row.Children.Add(new TextBlock { Text = labels[i], VerticalAlignment = VerticalAlignment.Center, FontSize = 13,
                    Foreground = BrushFor(selected ? "Accent" : "Muted"), FontWeight = selected ? FontWeights.SemiBold : FontWeights.Normal,
                });
                var surface = new Border { MinHeight = 38, Padding = new Thickness(9, 0, 5, 0), Margin = new Thickness(0, 0, 0, 6),
                    CornerRadius = new CornerRadius(8), Background = selected ? BrushFor("Selection") : Brushes.Transparent, Child = row,
                };
                if (selected) AutomationProperties.SetItemStatus(surface, T("当前步骤", "Current step"));
                steps.Children.Add(surface);
            }
        }

        private void SetTheme()
        {
            var dark = !SystemParameters.HighContrast && engine.UseDarkTheme();
            // Same palette as the interactive preview and the desktop NovaWay theme.
            AddTone("Window", "F5F7FA", "20252D", dark, SystemColors.WindowBrush);
            AddTone("Rail", "EDF0F5", "1B1F26", dark, SystemColors.ControlBrush);
            AddTone("Raised", "FCFDFF", "252B35", dark, SystemColors.ControlBrush);
            AddTone("Text", "1A1E28", "E8EDF4", dark, SystemColors.WindowTextBrush);
            AddTone("Muted", "536478", "A7B6C8", dark, SystemColors.WindowTextBrush);
            AddTone("Border", "D0D7E2", "435163", dark, SystemColors.WindowTextBrush);
            AddTone("Line", "E1E6EE", "34404E", dark, SystemColors.WindowTextBrush);
            AddTone("Selection", "E1EDFB", "243B5D", dark, SystemColors.WindowBrush);
            AddTone("Accent", "0052A3", "8EB9FF", dark, SystemColors.WindowTextBrush);
            AddTone("Action", "1E3A5F", "78B2FF", dark, SystemColors.HighlightBrush);
            AddTone("ActionText", "FFFFFF", "13223B", dark, SystemColors.HighlightTextBrush);
            AddTone("Track", "D0D7E2", "34404E", dark, SystemColors.ControlBrush);
            AddTone("Fill", "397CCA", "86B9F3", dark, SystemColors.HighlightBrush);
            AddTone("SuccessBackground", "D0F0E0", "17382B", dark, SystemColors.ControlBrush);
            AddTone("Success", "04724F", "65C39E", dark, SystemColors.WindowTextBrush);
            AddTone("WarningBackground", "FCE4E8", "3B2026", dark, SystemColors.ControlBrush);
            AddTone("Warning", "A62339", "FF9AA6", dark, SystemColors.WindowTextBrush);
            AddTone("DangerAction", "A62339", "A62339", dark, SystemColors.HighlightBrush);
            AddTone("DangerText", "FFFFFF", "FFFFFF", dark, SystemColors.HighlightTextBrush);
        }

        private void AddTone(string name, string light, string dark, bool useDark, Brush highContrast)
        {
            window.Resources[name] = SystemParameters.HighContrast ? highContrast : new SolidColorBrush((Color)ColorConverter.ConvertFromString("#" + (useDark ? dark : light)));
        }
    }
}
