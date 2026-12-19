using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Principal;
using Microsoft.Win32;

namespace NovaWay.Setup
{
    internal sealed class SetupEngine
    {
        private readonly string exe = Read("EXE");
        private readonly string appExe = Read("APP_EXE");
        private readonly string appId = Read("APP_ID");
        private readonly string regKey = Read("REG_KEY");
        private readonly string uninstallKey = Read("UNINSTALL_KEY");
        internal readonly string Name = Read("PRODUCT");
        internal readonly string Version = Read("VERSION");
        internal readonly string FolderName = Read("FOLDER");
        internal readonly string Guid = Read("GUID");
        internal readonly string Mode = Read("MODE");
        internal readonly string Scope = Read("SCOPE");
        internal readonly string DirectoryHint = Read("DIR");
        internal readonly bool ForceRun = Read("FORCE_RUN") == "1";
        internal readonly bool CreateShortcut = Read("NO_SHORTCUT") != "1";
        // electron-builder 以 KiB 传入未压缩应用体积（APP_64_UNPACKED_SIZE）。
        private readonly long unpackedBytes = ParseUnpackedSize(Read("APP_SIZE"));

        internal bool IsRemoval { get { return Mode == "remove"; } }
        internal bool IsUpdate { get { return Mode == "update"; } }
        internal bool UseMachineByDefault
        {
            get { return Scope == "all" || (Scope != "user" && Existing(false) == "" && Existing(true) != ""); }
        }
        private static bool Chinese { get { return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; } }
        internal static string Text(string chinese, string english) { return Chinese ? chinese : english; }
        private static string Read(string key) { return Environment.GetEnvironmentVariable("NOVAWAY_SETUP_" + key) ?? ""; }

        private static long ParseUnpackedSize(string value)
        {
            long kib;
            return long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out kib) && kib > 0 ? kib * 1024L : 0;
        }

        internal bool Ready { get { return File.Exists(exe) && regKey.StartsWith(@"Software\", StringComparison.Ordinal) && Guid.Length > 0 && FolderName.Length > 0; } }

        internal string Existing(bool machine) { return ReadRegistration(machine, regKey, "InstallLocation"); }

        private string DataProfile()
        {
            if (!System.Text.RegularExpressions.Regex.IsMatch(appId, @"\A[a-zA-Z0-9][a-zA-Z0-9._-]*\z")) return "";
            var profile = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            return profile == "" ? "" : Path.Combine(profile, appId);
        }

        internal bool CanChooseDataLocation()
        {
            if (IsUpdate || IsRemoval || Existing(false) != "" || Existing(true) != "") return false;
            try
            {
                var profile = DataProfile();
                if (profile == "") return false;
                if (Directory.Exists(profile))
                    foreach (var entry in Directory.EnumerateFileSystemEntries(profile))
                        if (Path.GetFileName(entry) != "installer-theme" && Path.GetFileName(entry) != "lockfile") return false;
                var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                if (home == "") return false;
                foreach (var subdirectory in new[] { @".local\share", ".config", ".cache", @".local\state" })
                {
                    var old = Path.Combine(home, subdirectory, "novaway");
                    if (!Directory.Exists(old)) continue;
                    using (var entries = Directory.EnumerateFileSystemEntries(old).GetEnumerator())
                        if (entries.MoveNext()) return false;
                }
                return true;
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (System.Security.SecurityException) { return false; }
        }

        internal string DefaultDataLocation(string installation)
        {
            try
            {
                var path = Path.GetFullPath(installation.Trim()).TrimEnd('\\');
                var parent = Path.GetDirectoryName(path);
                if (!String.IsNullOrEmpty(parent) && path.Length > 3)
                    return Path.Combine(parent, Path.GetFileName(path) + " Data");
            }
            catch (ArgumentException) { }
            catch (NotSupportedException) { }
            catch (PathTooLongException) { }
            return Text("跟随安装盘", "Alongside the installation");
        }

        internal string ValidateDataLocation(string input, string installation)
        {
            var folder = new DirectoryInfo(input);
            var directory = folder.FullName.TrimEnd('\\');
            if (folder.Parent == null || directory.StartsWith(@"\\", StringComparison.Ordinal) || !folder.Exists ||
                directory.StartsWith(installation + "\\", StringComparison.OrdinalIgnoreCase) ||
                installation.StartsWith(directory + "\\", StringComparison.OrdinalIgnoreCase) || SamePath(directory, installation))
                throw new InvalidOperationException(Text("请选择程序目录之外的本地空文件夹。", "Choose an empty local folder separate from the installation."));
            for (var parent = folder; parent != null; parent = parent.Parent)
                if ((parent.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidOperationException(Text("数据目录不能经过符号链接或目录联接。", "The data path cannot pass through a symbolic link or junction."));
            using (var entries = folder.EnumerateFileSystemInfos().GetEnumerator())
                if (entries.MoveNext()) throw new InvalidOperationException(Text("请选择空文件夹。", "Choose an empty folder."));
            var probe = Path.Combine(directory, ".novaway-write-" + System.Guid.NewGuid().ToString("N"));
            using (new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose)) { }
            return directory;
        }

        internal void SaveDataLocation(string directory)
        {
            var profile = DataProfile();
            if (profile == "") throw new InvalidOperationException(Text("无法识别当前用户配置目录。", "Could not determine the current user's profile."));
            Directory.CreateDirectory(profile);
            var path = Path.Combine(profile, "storage-install-location");
            using (var stream = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream, new System.Text.UTF8Encoding(false))) writer.Write(directory);
        }

        internal bool UseDarkTheme()
        {
            // Installation paths and NSIS registration GUIDs are not the desktop profile ID.
            // A fresh install is light even if a removed copy left a preference behind.
            if (!System.Text.RegularExpressions.Regex.IsMatch(appId, @"\A[a-zA-Z0-9][a-zA-Z0-9._-]*\z")) return false;
            try
            {
                if (Existing(false) == "" && Existing(true) == "") return false;
                var profile = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                if (profile == "") return false;
                var file = new FileInfo(Path.Combine(profile, appId, "installer-theme"));
                return file.Exists && file.Length == 4 && File.ReadAllText(file.FullName) == "dark";
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (System.Security.SecurityException) { return false; }
        }

        private static string ReadRegistration(bool machine, string subKey, string field)
        {
            using (var root = RegistryKey.OpenBaseKey(machine ? RegistryHive.LocalMachine : RegistryHive.CurrentUser,
                Environment.Is64BitOperatingSystem ? RegistryView.Registry64 : RegistryView.Registry32))
            using (var key = root.OpenSubKey(subKey))
                return key == null ? "" : key.GetValue(field, "") as string ?? "";
        }

        internal string Location(bool machine)
        {
            var existing = Existing(machine);
            if (existing != "") return existing;
            var basis = machine ? Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs");
            return Path.Combine(basis, FolderName);
        }

        private static bool SamePath(string first, string second)
        {
            return String.Equals(first.TrimEnd('\\'), second.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase);
        }

        internal string ValidateLocation(string input, bool machine)
        {
            var value = input.Trim().Replace('/', '\\');
            if (value.Length < 4 || !Char.IsLetter(value[0]) || value[1] != ':' || value[2] != '\\' ||
                value.IndexOf(':', 2) >= 0 || value.IndexOfAny(new[] { '"', '<', '>', '|', '?', '*', '\r', '\n' }) >= 0)
                throw new InvalidOperationException(Text("请选择本机磁盘上的完整路径。", "Choose a full path on a local drive."));
            // The current NSIS process checker embeds INSTDIR in a quoted PowerShell string.
            if (value.IndexOf((char)39) >= 0)
                throw new InvalidOperationException(Text("安装路径不能包含单引号。", "The installation path cannot contain an apostrophe."));
            var directory = Path.GetFullPath(value).TrimEnd('\\');
            if (directory.Length < 3)
                throw new InvalidOperationException(Text("不能安装到磁盘根目录。", "Choose a folder, not the root of a drive."));

            var existing = Existing(machine);
            if (IsUpdate || IsRemoval)
            {
                if (existing == "" || !SamePath(directory, existing))
                    throw new InvalidOperationException(Text("未找到此安装范围下对应的 NovaWay。", "Could not find NovaWay in the selected installation scope."));
                return directory;
            }
            if (SamePath(directory, Existing(!machine)))
                throw new InvalidOperationException(Text("该位置已用于另一个安装范围，请选择其他文件夹。", "This folder belongs to the other installation scope. Choose another folder."));
            if (Directory.Exists(directory) && !SamePath(directory, existing))
            {
                using (var entries = Directory.EnumerateFileSystemEntries(directory).GetEnumerator())
                    if (entries.MoveNext())
                        throw new InvalidOperationException(Text("请选择一个空文件夹，以免卸载时影响其他文件。", "Choose an empty folder so uninstalling won't affect other files."));
            }
            for (var parent = new DirectoryInfo(directory); parent != null; parent = parent.Parent)
                if (parent.Exists && (parent.Attributes & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidOperationException(Text("请选择不经过符号链接或目录联接的路径。", "Choose a path without symbolic links or junctions."));
            return directory;
        }

        private static bool IsElevated()
        {
            using (var identity = WindowsIdentity.GetCurrent())
                return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }

        internal void ValidateDiskSpace(string directory)
        {
            if (unpackedBytes <= 0) return;
            // NSIS 先把 app-*.7z 解到 %TEMP%\7z-out，再复制进安装目录；同盘时两者同时存在。
            const long margin = 256L * 1024 * 1024;
            var installRoot = Path.GetPathRoot(Path.GetFullPath(directory));
            var tempRoot = Path.GetPathRoot(Path.GetFullPath(Path.GetTempPath()));
            if (String.IsNullOrEmpty(installRoot) || String.IsNullOrEmpty(tempRoot)) return;
            var same = SamePath(installRoot, tempRoot);
            RequireFreeSpace(installRoot, unpackedBytes + margin + (same ? unpackedBytes + margin : 0));
            if (!same) RequireFreeSpace(tempRoot, unpackedBytes + margin);
        }

        private static void RequireFreeSpace(string root, long required)
        {
            long free;
            try { free = new DriveInfo(root).AvailableFreeSpace; }
            catch (ArgumentException) { return; }
            catch (IOException) { return; }
            catch (UnauthorizedAccessException) { return; }
            if (free >= required) return;
            var drive = root.TrimEnd('\\');
            throw new InvalidOperationException(Text(
                "磁盘空间不足：" + drive + " 盘需要至少 " + Gigabytes(required) + " GB 可用空间，当前仅剩 " + Gigabytes(free) + " GB。请清理磁盘后再重试。",
                "Not enough disk space: drive " + drive + " needs at least " + Gigabytes(required) + " GB free, but only " + Gigabytes(free) + " GB is available. Free up space and try again."));
        }

        private static string Gigabytes(long bytes)
        {
            return (bytes / 1024.0 / 1024.0 / 1024.0).ToString("0.0", CultureInfo.InvariantCulture);
        }

        internal void OpenApp(string directory, bool machine)
        {
            var application = Path.Combine(directory, appExe);
            if (!SamePath(directory, Existing(machine)) || !File.Exists(application))
                throw new InvalidOperationException(Text("找不到已安装的 NovaWay 程序。", "The installed NovaWay executable could not be found."));

            var args = IsUpdate ? "--updated" : "";
            if (IsElevated())
            {
                // Use the interactive Explorer desktop to launch as the signed-in user.
                // Do not fall back to starting the app with the setup process's elevated token.
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
                dynamic windows = shell.Windows();
                object location = 0, root = Type.Missing;
                int hwnd;
                const int desktopWindow = 8, needDispatch = 1;
                dynamic desktop = windows.FindWindowSW(ref location, ref root, desktopWindow, out hwnd, needDispatch);
                if (desktop == null) throw new InvalidOperationException(Text("找不到 Windows 桌面。", "The Windows desktop shell is unavailable."));
                desktop.Document.Application.ShellExecute(application, args, directory, "open", 1);
                return;
            }

            using (var app = Process.Start(new ProcessStartInfo(application, args) {
                WorkingDirectory = directory,
                UseShellExecute = false,
            }))
                if (app == null) throw new InvalidOperationException(Text("Windows 未能启动 NovaWay。", "Windows could not start NovaWay."));
        }

        internal string Execute(string directory, bool machine, bool shortcut)
        {
            // /D and _?= are NSIS raw path suffixes. They must be last and must not be quoted.
            var args = "/S " + (machine ? "/allusers" : "/currentuser");
            if (IsRemoval) args += " _?=" + directory;
            else
            {
                args += " --novaway-ui-worker";
                if (IsUpdate) args += " --updated";
                if (!shortcut) args += " --no-desktop-shortcut";
                var packageFile = Read("PACKAGE");
                if (packageFile != "") args += " \"--package-file=" + packageFile.Replace("\"", "") + "\"";
                args += " /D=" + directory;
            }
            var start = new ProcessStartInfo(exe, args) {
                WorkingDirectory = Environment.SystemDirectory,
                UseShellExecute = machine && !IsElevated(),
            };
            if (start.UseShellExecute) start.Verb = "runas";
            for (var attempt = 0; ; attempt++)
            {
                int code;
                using (var worker = Process.Start(start))
                {
                    if (worker == null) return Text("无法启动安装引擎。", "Could not start the setup engine.");
                    worker.WaitForExit();
                    code = worker.ExitCode;
                }
                if (code == 0) break;
                if (code != -1)
                    return Text("安装引擎退出代码：", "Setup engine exit code: ") + code.ToString(CultureInfo.InvariantCulture);
                // Retry an unexpected exit once, without another UAC prompt or repeating a removal.
                // Revalidate the destination in case the first worker changed it before exiting.
                if (attempt != 0 || IsRemoval || start.UseShellExecute)
                    return Text("安装引擎意外退出（-1）。如果问题持续，请关闭 NovaWay 和其他安装窗口，再重试。",
                        "The setup engine exited unexpectedly (-1). If the problem persists, close NovaWay and any other setup windows, then retry.");
                System.Threading.Thread.Sleep(750);
                ValidateLocation(directory, machine);
            }
            var appPath = Path.Combine(directory, appExe);
            var filePresent = File.Exists(appPath);
            var registeredLocation = Existing(machine);
            var registered = SamePath(directory, registeredLocation);
            var installedVersion = ReadRegistration(machine, uninstallKey, "DisplayVersion");
            if (IsRemoval)
            {
                if (filePresent) return Text("卸载后程序文件仍存在：", "The application file remains after uninstall: ") + appPath;
                if (registered) return Text("卸载后安装注册信息仍存在。", "The installation registration remains after uninstall.");
                return null;
            }
            if (!filePresent)
                return Text("安装后未找到程序文件：", "The application executable was not found after setup: ") + appPath
                    + Text("。可能是安装过程中磁盘空间不足或安全软件拦截，导致文件没有写完整。请确认磁盘剩余空间后重试，并检查安全软件是否隔离了 NovaWay。",
                        ". Disk space exhaustion or security software may have left the installation incomplete. Check free disk space and whether security software quarantined NovaWay, then retry.");
            if (!registered)
                return Text("安装目录注册不一致。选择的目录：", "The registered installation folder does not match. Selected: ") + directory
                    + Text("；注册目录：", "; registered: ") + (registeredLocation == "" ? Text("未注册", "not registered") : registeredLocation);
            if (installedVersion != Version)
                return Text("程序文件已写入，但版本注册信息未更新。应为：", "The application files are present, but the registered version was not updated. Expected: ") + Version
                    + Text("；当前：", "; current: ") + (installedVersion == "" ? Text("未注册", "not registered") : installedVersion)
                    + Text("。请返回并关闭 NovaWay 和其他安装窗口后再重试。", ". Close NovaWay and any other setup windows before retrying.");
            return null;
        }
    }
}
