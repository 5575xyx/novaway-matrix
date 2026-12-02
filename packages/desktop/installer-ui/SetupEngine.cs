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

        internal bool IsRemoval { get { return Mode == "remove"; } }
        internal bool IsUpdate { get { return Mode == "update"; } }
        internal bool UseMachineByDefault
        {
            get { return Scope == "all" || (Scope != "user" && Existing(false) == "" && Existing(true) != ""); }
        }
        private static bool Chinese { get { return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; } }
        internal static string Text(string chinese, string english) { return Chinese ? chinese : english; }
        private static string Read(string key) { return Environment.GetEnvironmentVariable("NOVAWAY_SETUP_" + key) ?? ""; }

        internal bool Ready { get { return File.Exists(exe) && regKey.StartsWith(@"Software\", StringComparison.Ordinal) && Guid.Length > 0 && FolderName.Length > 0; } }

        internal string Existing(bool machine) { return ReadRegistration(machine, regKey, "InstallLocation"); }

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
            using (var identity = WindowsIdentity.GetCurrent())
            {
                var elevated = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
                var start = new ProcessStartInfo(exe, args) {
                    WorkingDirectory = Environment.SystemDirectory,
                    UseShellExecute = machine && !elevated,
                };
                if (start.UseShellExecute) start.Verb = "runas";
                using (var worker = Process.Start(start))
                {
                    if (worker == null) return Text("无法启动安装引擎。", "Could not start the setup engine.");
                    worker.WaitForExit();
                    if (worker.ExitCode != 0)
                        return Text("安装引擎退出代码：", "Setup engine exit code: ") + worker.ExitCode.ToString(CultureInfo.InvariantCulture);
                }
            }
            var filePresent = File.Exists(Path.Combine(directory, appExe));
            var registered = SamePath(directory, Existing(machine));
            var installedVersion = ReadRegistration(machine, uninstallKey, "DisplayVersion");
            if (IsRemoval ? filePresent || registered : !filePresent || !registered || installedVersion != Version)
                return Text("未能验证操作结果，请重试。", "The result could not be verified. Try again.");
            return null;
        }
    }
}
