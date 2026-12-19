param(
    [string]$IconPath = "",
    [int]$ParentPid = 0,
    [switch]$ShowStartupBalloon
)

$ErrorActionPreference = "SilentlyContinue"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

[System.Windows.Forms.Application]::EnableVisualStyles()

function Send-Event {
    param([string]$Action)
    try {
        $json = '{"action":"' + $Action + '"}'
        [Console]::Out.WriteLine($json)
        [Console]::Out.Flush()
    } catch {}
}

function Clamp-Tooltip {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) {
        return "MPC-HC Discord RPC 2.0"
    }
    if ($Text.Length -gt 63) {
        return $Text.Substring(0, 60) + "..."
    }
    return $Text
}

# Build Tray Icon
$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
if ($IconPath -and (Test-Path -LiteralPath $IconPath)) {
    try {
        $notifyIcon.Icon = New-Object System.Drawing.Icon($IconPath)
    } catch {
        $notifyIcon.Icon = [System.Drawing.SystemIcons]::Application
    }
} else {
    $notifyIcon.Icon = [System.Drawing.SystemIcons]::Application
}
$notifyIcon.Text = "MPC-HC Discord RPC 2.0"
$notifyIcon.Visible = $true

# Build Context Menu
$menu = New-Object System.Windows.Forms.ContextMenuStrip

$headerItem = New-Object System.Windows.Forms.ToolStripMenuItem("MPC-HC Discord RPC 2.0")
$headerItem.Enabled = $false
$headerItem.Font = New-Object System.Drawing.Font($headerItem.Font, [System.Drawing.FontStyle]::Bold)
[void]$menu.Items.Add($headerItem)

$statusItem = New-Object System.Windows.Forms.ToolStripMenuItem("Starting...")
$statusItem.Enabled = $false
[void]$menu.Items.Add($statusItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$pauseItem = New-Object System.Windows.Forms.ToolStripMenuItem("Pause Rich Presence")
$pauseItem.Add_Click({ Send-Event "toggle_pause" })
[void]$menu.Items.Add($pauseItem)

$reloadItem = New-Object System.Windows.Forms.ToolStripMenuItem("Reload Config")
$reloadItem.Add_Click({ Send-Event "reload_config" })
[void]$menu.Items.Add($reloadItem)

$editConfigItem = New-Object System.Windows.Forms.ToolStripMenuItem("Edit Config...")
$editConfigItem.Add_Click({ Send-Event "edit_config" })
[void]$menu.Items.Add($editConfigItem)

$viewLogItem = New-Object System.Windows.Forms.ToolStripMenuItem("View Log...")
$viewLogItem.Add_Click({ Send-Event "view_log" })
[void]$menu.Items.Add($viewLogItem)

$clearCacheItem = New-Object System.Windows.Forms.ToolStripMenuItem("Clear Artwork Cache")
$clearCacheItem.Add_Click({ Send-Event "clear_cache" })
[void]$menu.Items.Add($clearCacheItem)

$updateItem = New-Object System.Windows.Forms.ToolStripMenuItem("Check for Dependency Updates...")
$updateItem.Add_Click({ Send-Event "check_updates" })
[void]$menu.Items.Add($updateItem)

[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))

$exitItem = New-Object System.Windows.Forms.ToolStripMenuItem("Exit")
$exitItem.Add_Click({
    Send-Event "exit"
    $script:shouldExit = $true
})
[void]$menu.Items.Add($exitItem)

$notifyIcon.ContextMenuStrip = $menu

# Double-click shows current status balloon
$notifyIcon.Add_DoubleClick({
    $notifyIcon.ShowBalloonTip(
        2500,
        "MPC-HC Discord RPC 2.0",
        $statusItem.Text,
        [System.Windows.Forms.ToolTipIcon]::Info
    )
})

# Thread-safe queue for stdin commands from Node.js
$queue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()
$script:stdinClosed = $false
$script:shouldExit = $false
$script:tickCounter = 0

# Background stdin reader using Runspace so UI stays 100% responsive
$readerState = [hashtable]::Synchronized(@{
    Queue = $queue
    Closed = $false
})

$runspace = [runspacefactory]::CreateRunspace()
$runspace.Open()
$runspace.SessionStateProxy.SetVariable("ReaderState", $readerState)

$psReader = [powershell]::Create()
$psReader.Runspace = $runspace
[void]$psReader.AddScript({
    try {
        while ($true) {
            $line = [Console]::In.ReadLine()
            if ($null -eq $line) {
                break
            }
            $ReaderState.Queue.Enqueue($line)
        }
    } catch {}
    $ReaderState.Closed = $true
})
$readerAsync = $psReader.BeginInvoke()

# Handle Windows shutdown / logoff cleanly (no orphan process or stale status)
$sessionEndingHandler = [Microsoft.Win32.SessionEndingEventHandler]{
    param($sender, $e)
    Send-Event "session_ending"
    $script:shouldExit = $true
}
[Microsoft.Win32.SystemEvents]::add_SessionEnding($sessionEndingHandler)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 150
$timer.Add_Tick({
    $line = $null
    while ($queue.TryDequeue([ref]$line)) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        try {
            $msg = $line | ConvertFrom-Json
            if ($msg.cmd -eq "update") {
                if ($null -ne $msg.tooltip) {
                    $notifyIcon.Text = Clamp-Tooltip -Text ([string]$msg.tooltip)
                }
                if ($null -ne $msg.statusLine) {
                    $statusText = [string]$msg.statusLine
                    if ($statusText.Length -gt 80) {
                        $statusText = $statusText.Substring(0, 77) + "..."
                    }
                    $statusItem.Text = $statusText
                }
                if ($null -ne $msg.paused) {
                    $isPaused = [bool]$msg.paused
                    $pauseItem.Checked = $isPaused
                    $pauseItem.Text = if ($isPaused) { "Resume Rich Presence" } else { "Pause Rich Presence" }
                }
            } elseif ($msg.cmd -eq "notify") {
                $title = if ($msg.title) { [string]$msg.title } else { "MPC-HC Discord RPC 2.0" }
                $body = if ($msg.text) { [string]$msg.text } else { "" }
                if ($body) {
                    $notifyIcon.ShowBalloonTip(3000, $title, $body, [System.Windows.Forms.ToolTipIcon]::Info)
                }
            } elseif ($msg.cmd -eq "quit") {
                $script:shouldExit = $true
            }
        } catch {}
    }

    if ($readerState.Closed) {
        $script:shouldExit = $true
    }

    # Periodically verify parent Node.js PID still exists (~every 2.25s)
    $script:tickCounter++
    if ($ParentPid -gt 0 -and ($script:tickCounter % 15 -eq 0)) {
        try {
            $null = Get-Process -Id $ParentPid -ErrorAction Stop
        } catch {
            $script:shouldExit = $true
        }
    }

    if ($script:shouldExit) {
        $timer.Stop()
        $notifyIcon.Visible = $false
        $notifyIcon.Dispose()
        [System.Windows.Forms.Application]::Exit()
    }
})
$timer.Start()

if ($ShowStartupBalloon) {
    $notifyIcon.ShowBalloonTip(
        2500,
        "MPC-HC Discord RPC 2.0",
        "Running in the System Tray. Right-click the icon for options.",
        [System.Windows.Forms.ToolTipIcon]::Info
    )
}

try {
    [System.Windows.Forms.Application]::Run()
} finally {
    try { [Microsoft.Win32.SystemEvents]::remove_SessionEnding($sessionEndingHandler) } catch {}
    try { $timer.Stop(); $timer.Dispose() } catch {}
    try { $notifyIcon.Visible = $false; $notifyIcon.Dispose() } catch {}
    try { $psReader.Dispose() } catch {}
    try { $runspace.Dispose() } catch {}
}
