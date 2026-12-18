import { spawn } from "node:child_process"
import path from "node:path"

// The supervisor joins the job before starting the shell. Only the supervisor
// holds a handle, so even an unexpected supervisor exit closes the whole job.
// This controls lifetime only. It grants no filesystem or network isolation.
const supervisor = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$shell = $env:NOVAWAY_JOB_SHELL
$arguments = $env:NOVAWAY_JOB_ARGS
$owner = [System.Diagnostics.Process]::GetProcessById([int]$env:NOVAWAY_JOB_OWNER)
$env:NOVAWAY_JOB_SHELL = $null
$env:NOVAWAY_JOB_ARGS = $null
$env:NOVAWAY_JOB_OWNER = $null
# Pin the original process handle before starting work. Reject a recycled PID.
$ownerHandle = $owner.Handle
if ($owner.HasExited -or $owner.StartTime.ToUniversalTime() -gt [System.Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime()) {
    exit 1
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class VerificationJob {
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(IntPtr job, int kind, byte[] limits, int size);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint timeout);
    public static bool ChildFinished(IntPtr owner, IntPtr child) {
        // Owner death wins a tie. Leaving the supervisor closes the job handle.
        return WaitForMultipleObjects(2, new IntPtr[] { owner, child }, false, uint.MaxValue) == 1;
    }
    public static void Join() {
        var job = CreateJobObject(IntPtr.Zero, null);
        // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, BasicLimitInformation.LimitFlags
        var limits = new byte[IntPtr.Size == 8 ? 144 : 112];
        BitConverter.GetBytes(0x2000).CopyTo(limits, 16); // KILL_ON_JOB_CLOSE
        if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, limits, limits.Length)
            || !AssignProcessToJobObject(job, GetCurrentProcess()))
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    }
}
'@
[VerificationJob]::Join()
if ($owner.HasExited) { exit 1 }
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $shell
$start.Arguments = $arguments
$start.UseShellExecute = $false
$child = [System.Diagnostics.Process]::Start($start)
if (![VerificationJob]::ChildFinished($ownerHandle, $child.Handle)) { exit 1 }
$child.WaitForExit()
exit $child.ExitCode
`

function job(shell: string, args: string) {
  return {
    command: path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"),
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(supervisor, "utf16le").toString("base64"),
    ],
    env: { NOVAWAY_JOB_SHELL: shell, NOVAWAY_JOB_ARGS: args, NOVAWAY_JOB_OWNER: String(process.pid) },
  }
}

function escapeArgument(value: string) {
  return value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")
}

export function windowsTerminalJob(file: string, args: string[]) {
  const line = args
    .map((value) => (value && !/[\s"]/.test(value) ? value : '"' + escapeArgument(value) + '"'))
    .join(" ")
  return job(file, line)
}

export function spawnWindowsVerification(command: string, cwd: string, shell: string, env = process.env) {
  const name = path.win32.parse(shell).name.toLowerCase()
  // CommandLineToArgvW quoting for a single -c argument, including trailing backslashes.
  const quoted = escapeArgument(command)
  const args =
    name === "cmd"
      ? '/d /s /c "' + command + '"'
      : name === "pwsh" || name === "powershell"
        ? '-NoProfile -NonInteractive -Command "' + quoted + '"'
        : '-c "' + quoted + '"'
  const host = job(shell, args)
  return spawn(host.command, host.args, {
    cwd,
    env: { ...env, ...host.env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  })
}
