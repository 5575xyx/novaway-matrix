# Windows installer integration

`installer.nsh` embeds the native NovaWay window built by `../../installer-ui/build.ps1`. On an interactive install or uninstall it opens that window before NSIS shows any wizard page. The window runs the same engine in a separate `/S` process and waits for the result. Direct `/S` calls—including an old installer's silent removal during upgrade—never start the UI host.

The update contract stays on the original installer `.exe`: `--updated`, `--force-run`, `/S`, `/currentuser` and `/allusers` keep their roles. The desktop updater goes straight to progress; `--force-run` reopens the updated app after the worker has succeeded. Windows still owns UAC. The former optional Defender-exclusion screen is not part of the new window; setup does not change antivirus exclusions.

An interactive install retries a worker exit of `-1` once after revalidating the destination, provided this does not require a second UAC prompt. Uninstalls, other exit codes, and direct silent calls do not automatically retry. The window only reports success after a successful worker exit and verification of the installed executable, location, and version.

When changing electron-builder or NSIS, test a fresh install, direct upgrade from a legacy installer, both installation scopes, cancellation/denied UAC, uninstall, and quiet install/uninstall. For the launch preference, verify with a dummy app that a checked install opens it exactly once before clicking Done, and that an unchecked install does not open it. Build on Windows using the `package:win` command from `packages/desktop` after building the desktop app. The standard Windows .NET Framework compiler is used during packaging; the embedded helper needs no downloads or browser runtime.
