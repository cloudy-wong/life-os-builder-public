# Real Windows console resize stress for life-os.
# Starts the real TUI in a NEW visible console window, changes that window's
# size with Win32 MoveWindow / ShowWindow (which makes conhost raise actual
# console screen-buffer resize events inside Node), keeps checking that the
# process is alive, then delivers a real Ctrl-C and records the exit code.
#
# Output: one JSON object on stdout.
#   status = passed      -> exit 0
#   status = unavailable -> exit 2 (no visible desktop / disabled by env)
#   status = failed      -> exit 1
# All messages are ASCII so Windows PowerShell 5.1 parses this file regardless
# of the system code page.
param(
  [Parameter(Mandatory = $true)][string]$NodePath,
  [Parameter(Mandatory = $true)][string]$AppEntry,
  [string]$WorkDir = "",
  [int]$StressIterations = 80,
  [int]$RapidDelayMs = 18
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Result([hashtable]$Result, [int]$Code) {
  $json = $Result | ConvertTo-Json -Compress -Depth 8
  [Console]::Out.WriteLine($json)
  exit $Code
}

if (-not [Environment]::UserInteractive) {
  Write-Result @{ status = 'unavailable'; reason = 'session is not interactive (Environment.UserInteractive = false)' } 2
}
if ($env:LIFE_OS_SKIP_REAL_CONSOLE -eq '1') {
  Write-Result @{ status = 'unavailable'; reason = 'LIFE_OS_SKIP_REAL_CONSOLE=1' } 2
}
if (-not (Test-Path -LiteralPath $NodePath)) {
  Write-Result @{ status = 'failed'; error = "node executable not found: $NodePath" } 1
}
if (-not (Test-Path -LiteralPath $AppEntry)) {
  Write-Result @{ status = 'failed'; error = "app entry not found: $AppEntry" } 1
}

Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class LifeOsConsoleNative {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll", CharSet = CharSet.Auto)]
  public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool AttachConsole(uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GenerateConsoleCtrlEvent(uint dwCtrlEvent, uint dwProcessGroupId);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool SetConsoleCtrlHandler(IntPtr HandlerRoutine, bool Add);
}
'@

function Get-RectInfo([IntPtr]$Handle) {
  $rect = New-Object LifeOsConsoleNative+RECT
  $ok = [LifeOsConsoleNative]::GetWindowRect($Handle, [ref]$rect)
  if (-not $ok) { return $null }
  return @{
    x = [int]$rect.Left; y = [int]$rect.Top
    w = [int]($rect.Right - $rect.Left); h = [int]($rect.Bottom - $rect.Top)
  }
}

$stamp = [Guid]::NewGuid().ToString('N').Substring(0, 8)
$tempRoot = Join-Path ([IO.Path]::GetTempPath()) ("lifeos-real-console-" + $stamp)
$dataDir = Join-Path $tempRoot 'home'
$appDataDir = Join-Path $tempRoot 'appdata'
$localAppDataDir = Join-Path $tempRoot 'localappdata'
New-Item -ItemType Directory -Path $dataDir, $appDataDir, $localAppDataDir -Force | Out-Null

# Isolate application data and suppress the first-run welcome modal. The child
# still has a real TTY on stdout/stdin, so the interactive TUI runs for real.
$envNames = @('DSH_LIFEOS_HOME', 'LIFE_OS_HOME', 'DSH_LIFEOS_VIEW', 'APPDATA', 'LOCALAPPDATA', 'DSH_LIFEOS_FORCE_TUI')
$savedEnv = @{}
foreach ($name in $envNames) {
  $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
$env:DSH_LIFEOS_HOME = $dataDir
[Environment]::SetEnvironmentVariable('LIFE_OS_HOME', $null, 'Process')
[Environment]::SetEnvironmentVariable('DSH_LIFEOS_VIEW', $null, 'Process')
$env:APPDATA = $appDataDir
$env:LOCALAPPDATA = $localAppDataDir
$env:DSH_LIFEOS_FORCE_TUI = '1'

$proc = $null
$handle = [IntPtr]::Zero
$events = New-Object System.Collections.ArrayList
$out = @{
  status = 'failed'
  consoleType = $null
  windowHandle = $null
  stressIterations = $StressIterations
  sizes = @()
  aliveAfterStress = $false
  gracefulInterruptAttached = $false
  gracefulInterruptSent = $false
  exitCode = $null
  nodeVersion = $null
  host = @{ platform = 'win32'; arch = $env:PROCESSOR_ARCHITECTURE; workDir = $WorkDir }
  tempRoot = $tempRoot
}

try {
  $out.nodeVersion = (& $NodePath --version | Select-Object -First 1)
  $arguments = '"' + $AppEntry + '"'
  $startParams = @{
    FilePath = $NodePath
    ArgumentList = $arguments
    PassThru = $true
    WindowStyle = 'Normal'
  }
  if ($WorkDir -and (Test-Path -LiteralPath $WorkDir)) { $startParams.WorkingDirectory = $WorkDir }
  $proc = Start-Process @startParams
  $out.pid = $proc.Id

  # Wait for the new console window to exist.
  $deadline = (Get-Date).AddSeconds(10)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 150
    $proc.Refresh()
    if ($proc.HasExited) {
      $out.error = "TUI process exited before its console window became available (exit code $($proc.ExitCode))"
      $out.exitCode = $proc.ExitCode
      Write-Result $out 1
    }
    if ($proc.MainWindowHandle -ne [IntPtr]::Zero) {
      $handle = $proc.MainWindowHandle
      break
    }
  }
  if ($handle -eq [IntPtr]::Zero) {
    # Alive but no top-level console window (for example a non-desktop CI host).
    try { if (-not $proc.HasExited) { $proc.Kill() } } catch { }
    $out.status = 'unavailable'
    $out.reason = 'no visible console window handle appeared within 10s (non-interactive desktop?)'
    Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    Write-Result $out 2
  }

  $out.windowHandle = [int64]$handle
  $classBuilder = New-Object System.Text.StringBuilder 256
  [void][LifeOsConsoleNative]::GetClassName($handle, $classBuilder, 256)
  $className = $classBuilder.ToString()
  if ($className -eq 'ConsoleWindowClass') { $out.consoleType = 'conhost' }
  elseif ($className -match 'CASCADIA|WindowsTerminal') { $out.consoleType = 'windows-terminal' }
  else { $out.consoleType = $className }
  $initial = Get-RectInfo $handle
  $out.initialRect = $initial

  # Give the TUI time to start, register SIGWINCH, draw the first frame and
  # report its initial console size through the internal viewport HTML comment.
  Start-Sleep -Milliseconds 1800
  $proc.Refresh()
  if ($proc.HasExited) {
    $out.error = "TUI process exited during startup (exit code $($proc.ExitCode))"
    $out.exitCode = $proc.ExitCode
    Write-Result $out 1
  }
  $out.aliveAfterStartup = $true
  $out.mainWindowAfterStartup = [int64]$proc.MainWindowHandle
  $out.oldWindowAliveAfterStartup = [LifeOsConsoleNative]::IsWindow($handle)

  # Deterministic minimum/edge sizes first, then rapid oscillation including
  # maximize/restore cycles. Every call is a real window resize.
  $sizes = @( @(760, 560), @(640, 430), @(900, 620), @(1100, 760), @(640, 430), @(1280, 860) )
  $occ = 0
  foreach ($s in $sizes) {
    [void][LifeOsConsoleNative]::MoveWindow($handle, 70, 70, [int]$s[0], [int]$s[1], $true)
    Start-Sleep -Milliseconds 110
    $occ++
    $proc.Refresh()
    if ($proc.HasExited) {
      $out.error = "TUI process exited during deterministic window resize #$occ (exit code $($proc.ExitCode))"
      $out.exitCode = $proc.ExitCode
      $out.sizes = $events.ToArray()
      Write-Result $out 1
    }
    $rect = Get-RectInfo $handle
    [void]$events.Add(@{ op = 'move'; step = $occ; targetW = [int]$s[0]; targetH = [int]$s[1]; actual = $rect })
  }
  $out.deterministicResizes = $occ
  $proc.Refresh()
  $out.mainWindowAfterDeterministic = [int64]$proc.MainWindowHandle
  $out.oldWindowAliveAfterDeterministic = [LifeOsConsoleNative]::IsWindow($handle)

  for ($i = 0; $i -lt $StressIterations; $i++) {
    $w = 780 + (($i * 53) % 430)
    $h = 540 + (($i * 37) % 300)
    [void][LifeOsConsoleNative]::MoveWindow($handle, 60 + ($i % 6) * 8, 50 + ($i % 4) * 6, $w, $h, $true)
    Start-Sleep -Milliseconds $RapidDelayMs
    if (-not [LifeOsConsoleNative]::IsWindow($handle)) {
      $proc.Refresh()
      $out.error = "console window disappeared during rapid resize #$($i + 1) (target $w x $h); process alive=$(-not $proc.HasExited), current MainWindowHandle=$([int64]$proc.MainWindowHandle)"
      $out.windowLostAt = "rapid #$($i + 1) target $w x $h"
      $out.sizes = $events.ToArray()
      if (-not $proc.HasExited) { try { $proc.Kill() } catch { } }
      Write-Result $out 1
    }
    $rect = Get-RectInfo $handle
    [void]$events.Add(@{ op = 'move'; step = ($i + 1); targetW = $w; targetH = $h; actual = $rect })
    $proc.Refresh()
    if ($proc.HasExited) {
      $out.error = "TUI process exited during rapid window resize #$($i + 1) (exit code $($proc.ExitCode))"
      $out.exitCode = $proc.ExitCode
      $out.sizes = $events.ToArray()
      Write-Result $out 1
    }
    if (($i % 10) -eq 9) {
      [void][LifeOsConsoleNative]::ShowWindow($handle, 3)   # SW_MAXIMIZE
      Start-Sleep -Milliseconds 24
      [void]$events.Add(@{ op = 'maximize'; step = ($i + 1) })
      if (-not [LifeOsConsoleNative]::IsWindow($handle)) {
        $proc.Refresh()
        $out.error = "console window disappeared after maximize #$($i + 1); process alive=$(-not $proc.HasExited), current MainWindowHandle=$([int64]$proc.MainWindowHandle)"
        $out.windowLostAt = "maximize #$($i + 1)"
        $out.sizes = $events.ToArray()
        if (-not $proc.HasExited) { try { $proc.Kill() } catch { } }
        Write-Result $out 1
      }
      $proc.Refresh()
      if ($proc.HasExited) {
        $out.error = "TUI process exited after maximize #$($i + 1) (exit code $($proc.ExitCode))"
        $out.exitCode = $proc.ExitCode
        $out.sizes = $events.ToArray()
        Write-Result $out 1
      }
      [void][LifeOsConsoleNative]::ShowWindow($handle, 9)   # SW_RESTORE
      Start-Sleep -Milliseconds 24
      [void]$events.Add(@{ op = 'restore'; step = ($i + 1) })
      if (-not [LifeOsConsoleNative]::IsWindow($handle)) {
        $proc.Refresh()
        $out.error = "console window disappeared after restore #$($i + 1); process alive=$(-not $proc.HasExited), current MainWindowHandle=$([int64]$proc.MainWindowHandle)"
        $out.windowLostAt = "restore #$($i + 1)"
        $out.sizes = $events.ToArray()
        if (-not $proc.HasExited) { try { $proc.Kill() } catch { } }
        Write-Result $out 1
      }
      $proc.Refresh()
      if ($proc.HasExited) {
        $out.error = "TUI process exited after restore #$($i + 1) (exit code $($proc.ExitCode))"
        $out.exitCode = $proc.ExitCode
        $out.sizes = $events.ToArray()
        Write-Result $out 1
      }
      # Put the window back at a mid size before the next oscillation.
      [void][LifeOsConsoleNative]::MoveWindow($handle, 70, 60, 940, 640, $true)
      Start-Sleep -Milliseconds $RapidDelayMs
    }
  }
  $out.sizes = $events.ToArray()
  # 留出尾沿防抖的整帧重绘时间（应用在尺寸安静 80ms 后重绘），再做存活判定。
  Start-Sleep -Milliseconds 250
  $out.aliveAfterStress = (-not $proc.HasExited)
  $proc.Refresh()
  $out.mainWindowAfterStress = [int64]$proc.MainWindowHandle
  $out.oldWindowAliveAfterStress = [LifeOsConsoleNative]::IsWindow($handle)
  if ($proc.MainWindowHandle -ne [IntPtr]::Zero) { $handle = $proc.MainWindowHandle }

  # Graceful exit through a real console control event (Ctrl-C -> SIGINT).
  $attached = $false
  try {
    $freed = [LifeOsConsoleNative]::FreeConsole()
    $freeErr = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $out.freeConsole = $freed
    $out.freeConsoleError = $freeErr
    $attached = [LifeOsConsoleNative]::AttachConsole([uint32]$proc.Id)
    $attachErr = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $out.attachConsoleError = $attachErr
    $out.gracefulInterruptAttached = $attached
    if ($attached) {
      [void][LifeOsConsoleNative]::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
      $sent = [LifeOsConsoleNative]::GenerateConsoleCtrlEvent(0, 0)
      $out.gracefulInterruptSent = $sent
      $out.ctrlEventError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
      Start-Sleep -Milliseconds 80
      [void][LifeOsConsoleNative]::FreeConsole()
    }
  } catch {
    $out.gracefulInterruptError = $_.Exception.Message
    try { [void][LifeOsConsoleNative]::FreeConsole() } catch { }
  }

  if (-not $out.gracefulInterruptSent) {
    # Fallback when the helper cannot attach to the new console (AttachConsole
    # is not always permitted): ask the console window to close, which is the
    # same path as clicking its close button. Node receives the console close
    # event; the process must still exit within the grace period.
    $closeSent = $false
    try { $closeSent = $proc.CloseMainWindow() } catch { $out.closeMainWindowError = $_.Exception.Message }
    $out.closeMainWindowSent = $closeSent
    $ownerPid = [uint32]0
    [void][LifeOsConsoleNative]::GetWindowThreadProcessId($handle, [ref]$ownerPid)
    $out.windowOwnerPid = [int]$ownerPid
    $out.windowStillExists = [LifeOsConsoleNative]::IsWindow($handle)
    if (-not $closeSent -and [LifeOsConsoleNative]::IsWindow($handle)) {
      # WM_CLOSE = 0x0010 on the conhost window is equivalent to clicking X.
      $posted = [LifeOsConsoleNative]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
      $out.closeMainWindowSent = $posted
      $out.postMessageError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    }
  }

  $exited = $proc.WaitForExit(6000)
  if (-not $exited) {
    $out.error = 'TUI process did not exit within 6s after the console close/Ctrl-C request'
    try { $proc.Kill() } catch { }
    Write-Result $out 1
  }
  $out.exitCode = $proc.ExitCode
  if ($proc.ExitCode -ne 0) {
    $out.error = "TUI exited with non-zero code $($proc.ExitCode) after the console close/Ctrl-C request"
    Write-Result $out 1
  }

  # Optional evidence that the isolated data directory was really used.
  $out.dataDirUsed = (Test-Path -LiteralPath (Join-Path $dataDir 'data.json'))
  $out.status = 'passed'
  $out.finishedAt = (Get-Date).ToUniversalTime().ToString('o')
} catch {
  $out.status = 'failed'
  $out.error = $_.Exception.Message
  try { if ($proc -and -not $proc.HasExited) { $proc.Kill() } } catch { }
  try {
    if ($handle -ne [IntPtr]::Zero) {
      [void][LifeOsConsoleNative]::FreeConsole()
    }
  } catch { }
} finally {
  foreach ($name in $envNames) {
    [Environment]::SetEnvironmentVariable($name, $savedEnv[$name], 'Process')
  }
}

if ($out.status -eq 'passed') {
  Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
  $out.Remove('tempRoot') | Out-Null
  Write-Result $out 0
}

if ($out.error) {
  # Keep tempRoot on failure for post-mortem; report where it is.
  Write-Result $out 1
}
Write-Result $out 1
