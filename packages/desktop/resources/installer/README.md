# Windows installer integration

`installer.nsh` embeds the native NovaWay window built by `../../installer-ui/build.ps1`. On an interactive install or uninstall it opens that window before NSIS shows any wizard page. The window runs the same engine in a separate `/S` process and waits for the result. Direct `/S` calls—including an old installer's silent removal during upgrade—never start the UI host.

The update contract stays on the original installer `.exe`: `--updated`, `--force-run`, `/S`, `/currentuser` and `/allusers` keep their roles. The desktop updater goes straight to progress; `--force-run` reopens the updated app after the worker has succeeded. Windows still owns UAC. The former optional Defender-exclusion screen is not part of the new window; setup does not change antivirus exclusions.

When changing electron-builder or NSIS, test a fresh install, direct upgrade from a legacy installer, both installation scopes, cancellation/denied UAC, uninstall, and quiet install/uninstall. Build on Windows using the `package:win` command from `packages/desktop` after building the desktop app. The standard Windows .NET Framework compiler is used during packaging; the embedded helper needs no downloads or browser runtime.
