param(
    [string]$ShortcutName = "MPC-HC Discord RPC",
    [switch]$ForceUpdate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$projectDir = Split-Path -Parent $PSScriptRoot
$targetBat = Join-Path $projectDir "run.bat"
$iconPath = Join-Path $projectDir "assets\icon.ico"
$desktopDir = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktopDir "$ShortcutName.lnk"

if (-not (Test-Path -LiteralPath $targetBat)) {
    throw "Launcher not found at $targetBat"
}

$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $targetBat
if ($ForceUpdate) {
    $shortcut.Arguments = "--force-update"
}
$shortcut.WorkingDirectory = $projectDir
$shortcut.Description = "Launch MPC-HC Discord RPC 2.0 (System Tray)"
# 7 = Minimized window so brief .bat update check stays unobtrusive
$shortcut.WindowStyle = 7
if (Test-Path -LiteralPath $iconPath) {
    $shortcut.IconLocation = "$iconPath,0"
}
$shortcut.Save()

Write-Output "Desktop shortcut created: $shortcutPath"
