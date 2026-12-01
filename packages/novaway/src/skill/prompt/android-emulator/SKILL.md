---
name: android-emulator_android-testing
description: Use ADB to inspect, install, launch, and test Android apps on an explicitly selected emulator or device. Use when working on Android/mobile apps that need local emulator validation.
---

# Android emulator testing

Use this skill when the user asks to build, install, launch, or test an Android app on a local Android emulator or device.

## Resolve ADB and select a device

1. Prefer `adb` from `PATH`. Check `ANDROID_SDK_ROOT` and `ANDROID_HOME` if it is not on `PATH`.
2. Standard SDK roots: `%LOCALAPPDATA%\Android\Sdk` on Windows, `~/Library/Android/sdk` on macOS, and `~/Android/Sdk` on Linux. The ADB binary is in `platform-tools` (named `adb.exe` on Windows). NovaWay Settings → Phone emulator can show a custom SDK root. If a custom root is not available in the task context, ask the user to provide it or configure `ANDROID_SDK_ROOT`; do not guess.
3. Begin with `adb devices -l`. Always target a device explicitly with `adb -s <serial> ...`. If multiple devices are online, ask which one to use. Prefer an `emulator-` serial when the user requested an emulator. Do not operate a physical device unless the user explicitly requested it.

## Test workflow

- Install or update an APK: `adb -s <serial> install -r <path-to-apk>`
- Launch an app: `adb -s <serial> shell monkey -p <applicationId> 1`
- Capture a screenshot: `adb -s <serial> exec-out screencap -p > <screenshot.png>`. Inspect it with an available image/file tool before choosing coordinates.
- Tap: `adb -s <serial> shell input tap <x> <y>`
- Swipe: `adb -s <serial> shell input swipe <x1> <y1> <x2> <y2> [durationMs]`
- Enter text: `adb -s <serial> shell input text '<text-with-ADB-escaping>'`
- Read recent logs: `adb -s <serial> logcat -d -t 500`

Take a fresh screenshot after UI changes and derive coordinates from it. Keep commands scoped to the requested app and device. Never wipe an AVD, clear app data, revoke broad permissions, or perform destructive actions unless the user explicitly asks. Report the exact test commands and results; do not claim a test passed without confirming the output or app state.
