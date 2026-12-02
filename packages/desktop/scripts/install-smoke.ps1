# Installs the built Namzu Desktop installer silently, starts the installed app and proves from the
# app's own diagnostic log that it came up, then stops it by its process id and uninstalls it. It is
# the gate behind .github/workflows/desktop-install-smoke.yml and runs as whichever user starts it,
# so the workflow can run it as a plain account and as one whose name has a space and Turkish letters.
#
# What it decides on, never a fixed sleep:
#   - the installer process exiting (bounded), then the install folder, the packed app and the
#     uninstaller being on disk and the per-user uninstall entry being registered;
#   - the app's log (<userData>\logs\desktop.ndjson) holding window_shown, cli_started and engine_ready
#     within a bounded wait, while the process is still alive and no error dialog is on screen;
#   - the log holding none of the failure events before the app is stopped.
# The wait is a bounded poll of those files and events. It ends the moment they are all there.
#
# It never reaches a network (NAMZU_NETWORK=off), uses a throwaway Namzu home and a throwaway project
# folder, and only ever stops the process ids it started. Everything it saw is written to -Out:
# smoke.log, result.json, the app's logs, and screenshots when the session has a screen.
#
# The file is ASCII on purpose: Windows PowerShell 5.1 reads a file without a byte order mark in the
# system code page. Paths with other letters come from the user's profile at run time.
[CmdletBinding()]
param(
	[Parameter(Mandatory = $true)][string]$Installer,
	[Parameter(Mandatory = $true)][string]$Out,
	[string]$Work = '',
	[string]$Label = 'smoke',
	[int]$InstallTimeoutSec = 600,
	[int]$ReadyTimeoutSec = 240,
	[int]$QuitTimeoutSec = 10,
	[int]$UninstallTimeoutSec = 300,
	[switch]$RequireScreenshot
)

$ErrorActionPreference = 'Stop'
Write-Host ('start: whoami={0} USERPROFILE={1} APPDATA={2} LOCALAPPDATA={3} TEMP={4} folder(LocalApplicationData)={5}' -f (& whoami.exe), $env:USERPROFILE, $env:APPDATA, $env:LOCALAPPDATA, $env:TEMP, [Environment]::GetFolderPath('LocalApplicationData'))
# The shell's answer for the account, else the environment the account was started with.
function Get-Folder([string]$Special, [string]$Variable) {
	$value = [Environment]::GetFolderPath($Special)
	if (-not $value) { $value = [Environment]::GetEnvironmentVariable($Variable) }
	return $value
}
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$LogFile = Join-Path $Out 'smoke.log'
$ResultFile = Join-Path $Out 'result.json'
$Installer = (Resolve-Path -LiteralPath $Installer).Path
if (-not $Work) { $Work = Join-Path $env:TEMP 'namzu-install-smoke' }

function Log([string]$Message) {
	$line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $Message
	Write-Host $line
	[IO.File]::AppendAllText($LogFile, $line + [Environment]::NewLine, (New-Object Text.UTF8Encoding($false)))
}

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class SmokeWin {
	public delegate bool EnumProc(IntPtr h, IntPtr l);
	[DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
	[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
	[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
	[DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
	[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
	[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
	[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
	[DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc p, IntPtr l);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, int msg, int wparam, StringBuilder lparam);
	// The text of every control in a window, such as the message of an error dialog.
	public static string ChildText(long handle) {
		List<string> parts = new List<string>();
		EnumChildWindows(new IntPtr(handle), delegate (IntPtr c, IntPtr l) {
			StringBuilder t = new StringBuilder(4096);
			SendMessage(c, 0x000D, t.Capacity, t);
			if (t.Length > 0) parts.Add(t.ToString());
			return true;
		}, IntPtr.Zero);
		return string.Join(" | ", parts.ToArray());
	}
	[StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
	public class Info {
		public long Handle; public uint Pid; public string Class; public string Title; public bool Visible;
		public int Left, Top, Right, Bottom;
	}
	public static List<Info> All() {
		List<Info> found = new List<Info>();
		EnumWindows(delegate (IntPtr h, IntPtr l) {
			Info i = new Info();
			i.Handle = h.ToInt64();
			uint pid; GetWindowThreadProcessId(h, out pid); i.Pid = pid;
			StringBuilder c = new StringBuilder(256); GetClassName(h, c, 256); i.Class = c.ToString();
			StringBuilder t = new StringBuilder(512); GetWindowText(h, t, 512); i.Title = t.ToString();
			i.Visible = IsWindowVisible(h);
			RECT r; GetWindowRect(h, out r); i.Left = r.L; i.Top = r.T; i.Right = r.R; i.Bottom = r.B;
			found.Add(i);
			return true;
		}, IntPtr.Zero);
		return found;
	}
}
'@
[void][SmokeWin]::SetProcessDPIAware()

# The process ids of a process and everything started under it.
function Get-ProcessTree([int]$RootId) {
	$all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
	$ids = New-Object 'System.Collections.Generic.HashSet[int]'
	[void]$ids.Add($RootId)
	$grew = $true
	while ($grew) {
		$grew = $false
		foreach ($p in $all) {
			if ($ids.Contains([int]$p.ParentProcessId) -and -not $ids.Contains([int]$p.ProcessId)) {
				[void]$ids.Add([int]$p.ProcessId)
				$grew = $true
			}
		}
	}
	return @($ids)
}

# Stops one process and what it started, by its exact id.
function Stop-Tree([int]$RootId) {
	if (-not (Get-Process -Id $RootId -ErrorAction SilentlyContinue)) { return }
	# taskkill writes to stderr when the process ends between the check and the kill; that is not an error here.
	$previous = $ErrorActionPreference
	$ErrorActionPreference = 'Continue'
	try { & taskkill.exe /PID $RootId /T /F 2>&1 | Out-Null } finally { $ErrorActionPreference = $previous }
}

# The words of a dialog, read through UI Automation (a task dialog's text is not a window of its own).
function Get-DialogText([long]$Handle) {
	try {
		Add-Type -AssemblyName UIAutomationClient
		$root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Handle)
		$all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
		$names = @()
		foreach ($el in $all) { $n = $el.Current.Name; if ($n) { $names += $n } }
		return (($names -join ' | ') -replace '\s+', ' ')
	} catch { return 'text unavailable: ' + $_.Exception.Message }
}

# What on screen says the app is in trouble: an error dialog of the app, or Windows Error Reporting.
function Get-Problems([int[]]$Tree) {
	$found = @()
	foreach ($w in [SmokeWin]::All()) {
		if ($w.Visible -and $w.Class -eq '#32770' -and ($Tree -contains [int]$w.Pid)) {
			$text = ([SmokeWin]::ChildText($w.Handle) -replace '\s+', ' ')
			$ui = Get-DialogText $w.Handle
			if ($ui) { $text = $text + ' / ' + $ui }
			if ($text.Length -gt 1500) { $text = $text.Substring(0, 1500) }
			$found += ('a dialog "{0}" of process {1} is on screen: {2}' -f $w.Title, $w.Pid, $text)
		}
	}
	foreach ($p in @(Get-Process -Name 'WerFault', 'WerFaultSecure' -ErrorAction SilentlyContinue)) {
		$found += ('Windows Error Reporting ({0}, process {1}) is running' -f $p.ProcessName, $p.Id)
	}
	return @($found)
}

# The app's own log, one object per line it has written so far. A half-written last line is skipped.
function Read-Events([string]$Path) {
	$events = @()
	if (-not (Test-Path -LiteralPath $Path)) { return ,$events }
	$stream = [IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
	try {
		$reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8)
		$text = $reader.ReadToEnd()
	} finally { $stream.Dispose() }
	foreach ($raw in ($text -split "`n")) {
		$line = $raw.Trim()
		if (-not $line) { continue }
		try {
			$o = $line | ConvertFrom-Json
			$events += [pscustomobject]@{
				Name = ([string]$o.eventName) -replace '^namzu\.desktop\.', ''
				Severity = [string]$o.severityText
				Operation = [string]$o.attributes.'namzu.desktop.operation'
				Reason = [string]$o.attributes.'namzu.desktop.failure.reason'
				Code = [string]$o.attributes.'namzu.desktop.failure.code'
				ElapsedMs = $o.attributes.'namzu.desktop.elapsedMs'
			}
		} catch { }
	}
	return ,$events
}

# Events that mean the app did not come up, or came up broken. cli_closed is expected when the app is
# stopped on purpose, so it is only judged before that.
$FailureEvents = @(
	'startup_failed', 'unhandled_error', 'ipc_failed', 'cli_closed', 'cli_transport_failed',
	'renderer_load_failed', 'renderer_process_gone', 'renderer_failed', 'project_restore_failed'
)
# A clean machine has no account and the network is off. The app treats that as its normal first state
# (an empty Pal list, an empty schedule), so any failure event here is a real fault.
function Get-Failures($Events) {
	return @($Events | Where-Object { $FailureEvents -contains $_.Name })
}
$ShutdownFailureEvents = @('unhandled_error', 'shutdown_failed')

# A picture of the app's window. A session that owns the display copies it from the screen; a session
# with none of its own (a scheduled task) cannot, so the window paints itself into a bitmap instead.
function Save-Screenshot([int]$MainId) {
	$result = [ordered]@{ window = $false; desktop = $false; note = '' }
	try {
		Add-Type -AssemblyName System.Drawing
		Add-Type -AssemblyName System.Windows.Forms
		# The window the person sees; in a session with no desktop of its own none is marked visible,
		# so the largest titled window of the app stands in.
		$candidates = @([SmokeWin]::All() | Where-Object { $_.Pid -eq $MainId -and $_.Title -and ($_.Right - $_.Left) -gt 200 -and ($_.Bottom - $_.Top) -gt 150 })
		$main = @($candidates | Where-Object { $_.Visible }) + @($candidates) | Select-Object -First 1
		if (-not $main) { $result.note = 'no visible window of the app was found'; return $result }
		$width = $main.Right - $main.Left; $height = $main.Bottom - $main.Top
		$label = ('window "{0}" {1}x{2}' -f $main.Title, $width, $height)
		[void][SmokeWin]::SetForegroundWindow([IntPtr]$main.Handle)
		Start-Sleep -Milliseconds 500
		try {
			$screen = [Windows.Forms.SystemInformation]::VirtualScreen
			$shot = New-Object Drawing.Bitmap($screen.Width, $screen.Height)
			$g = [Drawing.Graphics]::FromImage($shot)
			$g.CopyFromScreen($screen.Left, $screen.Top, 0, 0, $shot.Size)
			$g.Dispose()
			$shot.Save((Join-Path $Out 'desktop.png'), [Drawing.Imaging.ImageFormat]::Png)
			$result.desktop = $true
			$left = [Math]::Max($main.Left, $screen.Left); $top = [Math]::Max($main.Top, $screen.Top)
			$cropWidth = [Math]::Min($main.Right, $screen.Right) - $left; $cropHeight = [Math]::Min($main.Bottom, $screen.Bottom) - $top
			if ($cropWidth -gt 0 -and $cropHeight -gt 0) {
				$crop = $shot.Clone((New-Object Drawing.Rectangle(($left - $screen.Left), ($top - $screen.Top), $cropWidth, $cropHeight)), $shot.PixelFormat)
				$crop.Save((Join-Path $Out 'window.png'), [Drawing.Imaging.ImageFormat]::Png)
				$crop.Dispose()
				$result.window = $true
				$result.note = $label + ', copied from the screen'
			}
			$shot.Dispose()
		} catch {
			$why = $_.Exception.Message
			$shot = New-Object Drawing.Bitmap($width, $height)
			$g = [Drawing.Graphics]::FromImage($shot)
			$dc = $g.GetHdc()
			$ok = [SmokeWin]::PrintWindow([IntPtr]$main.Handle, $dc, 2)
			$g.ReleaseHdc($dc); $g.Dispose()
			if ($ok) {
				$shot.Save((Join-Path $Out 'window.png'), [Drawing.Imaging.ImageFormat]::Png)
				$result.window = $true
				$result.note = $label + ', painted by the window itself (the screen was not available: ' + $why + ')'
			} else { $result.note = $label + ': the screen was not available (' + $why + ') and the window could not paint itself' }
			$shot.Dispose()
		}
	} catch { $result.note = 'screenshot failed: ' + $_.Exception.Message }
	return $result
}

$failures = New-Object System.Collections.ArrayList
$receipt = [ordered]@{
	label = $Label; user = [Environment]::UserName; installDir = ''; userData = ''; installerExit = $null
	events = @(); readyMs = $null; quit = ''; screenshot = $null; uninstall = ''; failures = @()
}
$app = $null
$installDir = ''
$userData = ''

try {
	$localAppData = Get-Folder 'LocalApplicationData' 'LOCALAPPDATA'
	$appData = Get-Folder 'ApplicationData' 'APPDATA'
	$profileDir = Get-Folder 'UserProfile' 'USERPROFILE'
	Log ('user {0}, profile {1}' -f [Environment]::UserName, $profileDir)
	Log ('environment says APPDATA={0} LOCALAPPDATA={1}' -f $env:APPDATA, $env:LOCALAPPDATA)
	# A process started under another account may carry the starter's variables; the profile is the truth.
	$env:APPDATA = $appData; $env:LOCALAPPDATA = $localAppData; $env:USERPROFILE = $profileDir
	$userData = Join-Path $appData 'Namzu'
	$receipt.userData = $userData
	$logPath = Join-Path $userData 'logs\desktop.ndjson'

	if (@(Get-Process -Name 'Namzu' -ErrorAction SilentlyContinue).Count -gt 0) {
		throw 'a Namzu process is already running on this machine; the smoke needs a clean one'
	}

	# --- a. install -----------------------------------------------------------------------------
	Log ('installing {0} silently' -f (Split-Path -Leaf $Installer))
	$setup = Start-Process -FilePath $Installer -ArgumentList '/S' -PassThru
	if (-not $setup.WaitForExit($InstallTimeoutSec * 1000)) {
		Stop-Tree $setup.Id
		throw ('the installer did not exit within {0} seconds' -f $InstallTimeoutSec)
	}
	$receipt.installerExit = $setup.ExitCode
	Log ('installer exited with {0}' -f $setup.ExitCode)
	if ($setup.ExitCode -ne 0) { throw ('the installer exited with {0}' -f $setup.ExitCode) }

	$installDir = Join-Path $localAppData 'Programs\Namzu'
	$receipt.installDir = $installDir
	$exe = Join-Path $installDir 'Namzu.exe'
	foreach ($need in @($exe, (Join-Path $installDir 'resources\app.asar'), (Join-Path $installDir 'resources\cli'), (Join-Path $installDir 'Uninstall Namzu.exe'))) {
		if (-not (Test-Path -LiteralPath $need)) { throw ('the install is missing {0}' -f $need) }
	}
	$entry = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
		Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath).DisplayName -eq 'Namzu' })
	if ($entry.Count -ne 1) { throw ('expected one per-user uninstall entry named Namzu, found {0}' -f $entry.Count) }
	Log ('installed to {0}' -f $installDir)

	# The installed engine answers the Pal list for this account, with a throwaway Namzu home. The app asks
	# the same question at launch, but when it asks is not ours to time, so this asks it directly: it is
	# the first thing that touches the Pal folders, and a refusal names its cause in the reply.
	try {
		$palHome = Join-Path $Work 'pal-check-home'
		New-Item -ItemType Directory -Force -Path $palHome | Out-Null
		$palJs = Join-Path $Work 'pal-check.mjs'
		$palSrc = @'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
const [exe, cli, project] = process.argv.slice(2)
const child = spawn(exe, [join(cli, 'dist', 'bin.js'), 'acp', '--desktop'], { cwd: project, stdio: ['pipe', 'pipe', 'pipe'], env: process.env })
let buf = ''
let answered = false
child.stdout.on('data', (c) => {
  buf += c
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    let m; try { m = JSON.parse(line) } catch { continue }
    if (m.id === 1) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'namzu/pals/list', params: {} }) + '\n')
    if (m.id === 2) { answered = true; console.log('PAL-LIST ' + JSON.stringify(m)); child.kill() }
  }
})
child.on('close', () => { if (!answered) console.log('PAL-LIST no answer') })
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, capabilities: ['permission', 'namzu/tasks'], clientInfo: { name: 'namzu-desktop', version: '0.0.0' } } }) + '\n')
'@
		[IO.File]::WriteAllText($palJs, $palSrc, (New-Object Text.UTF8Encoding($false)))
		$env:ELECTRON_RUN_AS_NODE = '1'
		$env:NAMZU_HOME = $palHome
		$env:NAMZU_NETWORK = 'off'
		try { $palOut = (& $exe $palJs $exe (Join-Path $installDir 'resources\cli') $Work 2>&1 | Out-String) } finally { Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
		$palLine = @($palOut -split "`r?`n" | Where-Object { $_ -like 'PAL-LIST *' })
		if ($palLine.Count -ne 1) { throw ('the installed engine did not answer the Pal list: ' + $palOut) }
		$palReply = $palLine[0].Substring('PAL-LIST '.Length)
		Log ('Pal list reply: ' + $palReply)
		if ($palReply -notmatch '"result":\[\]') { throw ('the installed engine refused the Pal list: ' + $palReply) }
	} catch { throw ('Pal list: ' + $_.Exception.Message) }

	# --- b. start -------------------------------------------------------------------------------
	New-Item -ItemType Directory -Force -Path $Work | Out-Null
	$namzuHome = Join-Path $Work 'namzu-home'
	$project = Join-Path $Work 'project'
	New-Item -ItemType Directory -Force -Path $namzuHome, $project, $userData | Out-Null
	# One saved folder, so the app starts its engine at launch with no click and no key.
	[IO.File]::WriteAllText((Join-Path $userData 'projects.json'), (ConvertTo-Json -InputObject @($project) -Compress), (New-Object Text.UTF8Encoding($false)))
	$env:NAMZU_HOME = $namzuHome
	$env:NAMZU_NETWORK = 'off'
	Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

	$app = Start-Process -FilePath $exe -WorkingDirectory $installDir -PassThru
	$appId = $app.Id
	Log ('started Namzu.exe as process {0}' -f $appId)
	$deadline = [DateTime]::UtcNow.AddSeconds($ReadyTimeoutSec)
	$want = @('window_shown', 'cli_started', 'engine_ready')
	$events = @()
	$ready = $false
	$started = [DateTime]::UtcNow
	while ($true) {
		$events = @(Read-Events $logPath)
		$names = @($events | ForEach-Object { $_.Name })
		$bad = Get-Failures $events
		if ($bad.Count -gt 0) { throw ('the app logged {0}' -f (($bad | ForEach-Object { $_.Name + ' ' + $_.Operation + ' ' + $_.Reason + ' ' + $_.Code }) -join '; ')) }
		$app.Refresh()
		if ($app.HasExited) { throw ('the app exited (code {0}) before it was ready; it logged: {1}' -f $app.ExitCode, ($names -join ', ')) }
		$problems = @(Get-Problems (Get-ProcessTree $appId))
		if ($problems.Count -gt 0) { throw ($problems -join '; ') }
		$missing = @($want | Where-Object { $names -notcontains $_ })
		if ($missing.Count -eq 0) { $ready = $true; break }
		if ([DateTime]::UtcNow -gt $deadline) { throw ('not ready after {0} seconds; still missing {1}; it logged: {2}' -f $ReadyTimeoutSec, ($missing -join ', '), ($names -join ', ')) }
		Start-Sleep -Milliseconds 500
	}
	$receipt.readyMs = [int]([DateTime]::UtcNow - $started).TotalMilliseconds
	Log ('ready after {0} ms: {1}' -f $receipt.readyMs, (@($events | ForEach-Object { $_.Name }) -join ', '))
	foreach ($e in $events) { if ($e.Name -in $want) { Log ('  {0} at {1} ms since the process started' -f $e.Name, $e.ElapsedMs) } }

	$shot = Save-Screenshot $appId
	$receipt.screenshot = $shot
	Log ('screenshot: window={0} desktop={1} {2}' -f $shot.window, $shot.desktop, $shot.note)
	if ($RequireScreenshot -and -not $shot.window) { [void]$failures.Add('no screenshot of the window could be taken: ' + $shot.note) }

	# Whatever else arrived while the screenshot was taken counts too.
	$bad = Get-Failures @(Read-Events $logPath)
	if ($bad.Count -gt 0) { [void]$failures.Add('the app logged ' + (($bad | ForEach-Object { $_.Name + ' ' + $_.Operation + ' ' + $_.Reason + ' ' + $_.Code }) -join '; ') + ' after it was ready') }

	# --- stop by process id -----------------------------------------------------------------------
	$tree = Get-ProcessTree $appId
	[void]$app.CloseMainWindow()
	if ($app.WaitForExit($QuitTimeoutSec * 1000)) {
		$receipt.quit = 'closed its window and exited by itself'
	} else {
		Stop-Tree $appId
		$receipt.quit = 'did not exit when its window was closed; stopped by process id ' + $appId
	}
	Log $receipt.quit
	foreach ($leftover in $tree) {
		if ($leftover -ne $appId -and (Get-Process -Id $leftover -ErrorAction SilentlyContinue)) {
			Log ('process {0} of the app was still running after the app stopped; stopping it by its id' -f $leftover)
			Stop-Tree $leftover
		}
	}
	$events = @(Read-Events $logPath)
	$late = @($events | Where-Object { $ShutdownFailureEvents -contains $_.Name })
	if ($late.Count -gt 0) { [void]$failures.Add('the app logged ' + (($late | ForEach-Object { $_.Name + ' ' + $_.Reason + ' ' + $_.Code }) -join '; ') + ' while stopping') }
	$receipt.events = @($events | ForEach-Object { $_.Name })
} catch {
	[void]$failures.Add($_.Exception.Message)
	Log ('FAILED: ' + $_.Exception.Message)
	if ($app -and -not $app.HasExited) {
		try { $receipt.screenshot = Save-Screenshot $app.Id } catch { }
	}
} finally {
	if ($app -and -not $app.HasExited) { Log ('stopping process {0} by its id' -f $app.Id); Stop-Tree $app.Id }
	# The app's own logs, whatever happened.
	try {
		$logs = Join-Path $Out 'logs'
		New-Item -ItemType Directory -Force -Path $logs | Out-Null
		foreach ($name in 'desktop.ndjson', 'desktop.previous.ndjson') {
			$from = Join-Path $userData ('logs\' + $name)
			if ($userData -and (Test-Path -LiteralPath $from)) { Copy-Item -LiteralPath $from -Destination (Join-Path $logs $name) -Force }
		}
	} catch { }
}

# --- uninstall --------------------------------------------------------------------------------------
if ($installDir -and (Test-Path -LiteralPath (Join-Path $installDir 'Uninstall Namzu.exe'))) {
	try {
		Log 'uninstalling silently'
		# _?= keeps the uninstaller in this process; it must be the last argument and is not quoted.
		$un = Start-Process -FilePath (Join-Path $installDir 'Uninstall Namzu.exe') -ArgumentList ('/S _?=' + $installDir) -PassThru
		if (-not $un.WaitForExit($UninstallTimeoutSec * 1000)) {
			Stop-Tree $un.Id
			throw ('the uninstaller did not exit within {0} seconds' -f $UninstallTimeoutSec)
		}
		if ($un.ExitCode -ne 0) { throw ('the uninstaller exited with {0}' -f $un.ExitCode) }
		if (Test-Path -LiteralPath (Join-Path $installDir 'Namzu.exe')) { throw 'Namzu.exe is still in the install folder after the uninstall' }
		if (Test-Path -LiteralPath (Join-Path $installDir 'resources\app.asar')) { throw 'the packed app is still in the install folder after the uninstall' }
		$left = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
			Where-Object { (Get-ItemProperty -LiteralPath $_.PSPath).DisplayName -eq 'Namzu' })
		if ($left.Count -gt 0) { throw 'the per-user uninstall entry is still registered after the uninstall' }
		if (-not (Test-Path -LiteralPath $userData)) { throw 'the uninstall removed the app data folder; it should keep a person''s profile' }
		$receipt.uninstall = 'removed the app and its uninstall entry, kept the app data folder'
		Log $receipt.uninstall
	} catch {
		$receipt.uninstall = $_.Exception.Message
		[void]$failures.Add('uninstall: ' + $_.Exception.Message)
		Log ('FAILED: uninstall: ' + $_.Exception.Message)
	}
}

$receipt.failures = @($failures)
[IO.File]::WriteAllText($ResultFile, (ConvertTo-Json -InputObject $receipt -Depth 6), (New-Object Text.UTF8Encoding($false)))
if ($failures.Count -gt 0) {
	Log ('{0}: {1} failure(s)' -f $Label, $failures.Count)
	exit 1
}
Log ('{0}: passed' -f $Label)
exit 0
