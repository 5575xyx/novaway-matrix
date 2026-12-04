param([Parameter(Mandatory = $true)][string]$OutputFile)
$ErrorActionPreference = 'Stop'

# Windows already ships .NET Framework. The helper needs no Electron,
# WebView2, NuGet restore, or network on the target computer.
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319'
$wpf = Join-Path $framework 'WPF'
$csc = Join-Path $framework 'csc.exe'
$desktop = Split-Path $PSScriptRoot -Parent
if (-not (Test-Path $csc)) { throw 'The Windows .NET Framework compiler is required for packaging.' }

& $csc /nologo /target:winexe /platform:anycpu /optimize+ /warnaserror+ /codepage:65001 `
    "/out:$OutputFile" `
    "/reference:$wpf\PresentationCore.dll" "/reference:$wpf\PresentationFramework.dll" `
    "/reference:$wpf\WindowsBase.dll" "/reference:$framework\System.Xaml.dll" `
    "/reference:$framework\System.Windows.Forms.dll" "/reference:$framework\Microsoft.CSharp.dll" `
    "/resource:$PSScriptRoot\setup-window.xaml,setup-window.xaml" `
    "/resource:$desktop\src\renderer\novaway-icon.png,novaway-icon.png" `
    "/win32icon:$desktop\resources\icons\icon.ico" `
    "$PSScriptRoot\SetupWindow.cs" "$PSScriptRoot\SetupEngine.cs"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
