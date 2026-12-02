# Runs the Namzu Desktop installer in a fresh Windows Sandbox and brings back what happened.
#
#   powershell -File packages\desktop\scripts\windows-sandbox\start-sandbox.ps1
#   powershell -File ...\start-sandbox.ps1 -Installer C:\path\to\Namzu-Setup-0.9.1.exe
#
# Without -Installer the sandbox downloads the current installer from the desktop-latest release.
# Needs Windows 10/11 Pro, Enterprise or Education with "Windows Sandbox" turned on
# (Turn Windows features on or off). It does not touch this computer's Namzu: the sandbox is a clean
# machine that is thrown away when its window closes. Results land in -Out (default: a new folder
# under your temp folder): result.json, smoke.log, window.png and the app's logs.
#
# The file is ASCII on purpose (Windows PowerShell 5.1 reads a file without a byte order mark in the
# system code page).
[CmdletBinding()]
param(
	[string]$Installer = '',
	[string]$Out = '',
	[int]$WaitMinutes = 30
)
$ErrorActionPreference = 'Stop'

$exe = Join-Path $env:SystemRoot 'System32\WindowsSandbox.exe'
if (-not (Test-Path -LiteralPath $exe)) {
	throw 'Windows Sandbox is not turned on. Turn on "Windows Sandbox" in Turn Windows features on or off, restart, and run this again.'
}
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$scripts = (Resolve-Path -LiteralPath (Join-Path $here '..')).Path
if (-not $Out) { $Out = Join-Path $env:TEMP ('namzu-sandbox-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path -LiteralPath $Out).Path

# The installer folder is always mapped (an empty one when the sandbox is to download).
$installerDir = Join-Path $Out 'installer-input'
New-Item -ItemType Directory -Force -Path $installerDir | Out-Null
if ($Installer) {
	$Installer = (Resolve-Path -LiteralPath $Installer).Path
	Copy-Item -LiteralPath $Installer -Destination (Join-Path $installerDir ([IO.Path]::GetFileName($Installer))) -Force
}

$config = (Get-Content -LiteralPath (Join-Path $here 'namzu-smoke.wsb') -Raw).
	Replace('__SCRIPTS__', $scripts).Replace('__INSTALLER__', $installerDir).Replace('__OUT__', (Join-Path $Out 'result'))
New-Item -ItemType Directory -Force -Path (Join-Path $Out 'result') | Out-Null
$wsb = Join-Path $Out 'namzu-smoke.wsb'
[IO.File]::WriteAllText($wsb, $config, (New-Object Text.UTF8Encoding($false)))

Write-Host ('Starting Windows Sandbox. Results: {0}' -f (Join-Path $Out 'result'))
Start-Process -FilePath $exe -ArgumentList ('"' + $wsb + '"')

$resultFile = Join-Path $Out 'result\result.json'
$deadline = (Get-Date).AddMinutes($WaitMinutes)
while (-not (Test-Path -LiteralPath $resultFile)) {
	if ((Get-Date) -gt $deadline) { throw ('No result after {0} minutes. Look in {1}\result\smoke.log.' -f $WaitMinutes, $Out) }
	Start-Sleep -Seconds 5
}
Start-Sleep -Seconds 2
$result = Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json
if (@($result.failures).Count -eq 0) {
	Write-Host 'PASSED: the installer installed, started, showed its window and uninstalled.'
} else {
	Write-Host 'FAILED:'
	$result.failures | ForEach-Object { Write-Host ('  ' + $_) }
}
Write-Host ('Evidence: {0}' -f (Join-Path $Out 'result'))
Write-Host 'Close the Sandbox window when you are done; everything inside it is discarded.'
if (@($result.failures).Count -gt 0) { exit 1 }
exit 0
