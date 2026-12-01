# Runs install-smoke.ps1 as a new local, non-administrator Windows account whose name has a space and
# Turkish letters ("Test Kullanici S" with the dotless i, the cedilla S and the dotless i again), so the
# per-user install folder, the app data folder and the throwaway Namzu home all hold those characters.
# It runs as a scheduled task of that account with a password logon: Windows then builds the account's
# own profile and environment (a process started from the administrator with Start-Process -Credential
# inherits the administrator's environment and, on a runner, no loaded profile).
#
# For a disposable CI machine only: it creates a user and gives it a known password. The password is
# generated here, masked in the log and never written to a file.
#
# ASCII on purpose, the name is built from code points; see install-smoke.ps1.
[CmdletBinding()]
param(
	[Parameter(Mandatory = $true)][string]$Installer,
	[Parameter(Mandatory = $true)][string]$SmokeScript,
	[Parameter(Mandatory = $true)][string]$Out,
	[int]$TotalTimeoutSec = 1500
)
$ErrorActionPreference = 'Stop'

# "Test Kullan" + dotless i + "c" + dotless i + " " + S with cedilla
$name = 'Test Kullan' + [char]0x0131 + 'c' + [char]0x0131 + ' ' + [char]0x015E
$password = 'Aa1!' + [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N').Substring(0, 8)
Write-Host "::add-mask::$password"

$root = 'C:\smoke'
$inbox = Join-Path $root 'in'
New-Item -ItemType Directory -Force -Path $inbox, $Out | Out-Null
Copy-Item -LiteralPath $Installer -Destination (Join-Path $inbox 'Namzu-Setup.exe') -Force
Copy-Item -LiteralPath $SmokeScript -Destination (Join-Path $inbox 'install-smoke.ps1') -Force
# The new account reads the inputs and writes its receipts.
& icacls.exe $root /grant 'Users:(OI)(CI)M' /T | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'icacls failed' }

if (Get-LocalUser -Name $name -ErrorAction SilentlyContinue) { Remove-LocalUser -Name $name }
$secure = ConvertTo-SecureString $password -AsPlainText -Force
New-LocalUser -Name $name -Password $secure -PasswordNeverExpires -AccountNeverExpires -UserMayNotChangePassword | Out-Null
Add-LocalGroupMember -Group 'Users' -Member $name
$sid = (Get-LocalUser -Name $name).SID.Value
Write-Host ('created local user "{0}" ({1} characters, {2})' -f $name, $name.Length, $sid)

# A scheduled task logs its account on as a batch job, which an ordinary account is not allowed to by default.
$work = Join-Path $env:RUNNER_TEMP 'rights'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$inf = Join-Path $work 'rights.inf'
& secedit.exe /export /cfg $inf /areas USER_RIGHTS | Out-Null
$text = Get-Content -LiteralPath $inf -Raw
if ($text -match '(?m)^SeBatchLogonRight\s*=\s*(.*)$') {
	$text = $text -replace '(?m)^SeBatchLogonRight\s*=\s*(.*)$', ('SeBatchLogonRight = $1,*' + $sid)
} else {
	$text = $text -replace '(?m)^\[Privilege Rights\]', ("[Privilege Rights]`r`nSeBatchLogonRight = *" + $sid)
}
Set-Content -LiteralPath $inf -Value $text -Encoding Unicode
& secedit.exe /configure /db (Join-Path $work 'rights.sdb') /cfg $inf /areas USER_RIGHTS | Out-Null
Write-Host ('granted the batch logon right, secedit exit {0}' -f $LASTEXITCODE)

$taskName = 'NamzuInstallSmoke'
$command = "& '{0}' -Installer '{1}' -Out '{2}' -Label turkish-user -RequireScreenshot *>&1 | Out-File -LiteralPath '{2}\stdout.txt' -Encoding utf8; exit `$LASTEXITCODE" -f (Join-Path $inbox 'install-smoke.ps1'), (Join-Path $inbox 'Namzu-Setup.exe'), $Out
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -Command "' + $command + '"') -WorkingDirectory $inbox
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds $TotalTimeoutSec) -StartWhenAvailable
try {
	Register-ScheduledTask -TaskName $taskName -Action $action -Settings $settings -User ('{0}\{1}' -f $env:COMPUTERNAME, $name) -Password $password -RunLevel Limited | Out-Null
	$begin = Get-Date
	Start-ScheduledTask -TaskName $taskName
	Write-Host 'started the smoke as a scheduled task of that account'
	$deadline = [DateTime]::UtcNow.AddSeconds($TotalTimeoutSec)
	while ($true) {
		$state = (Get-ScheduledTask -TaskName $taskName).State
		$info = Get-ScheduledTaskInfo -TaskName $taskName
		if ($state -eq 'Ready' -and $info.LastRunTime -ge $begin.AddSeconds(-2)) { break }
		if ([DateTime]::UtcNow -gt $deadline) {
			Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
			throw ('the smoke did not finish within {0} seconds' -f $TotalTimeoutSec)
		}
		Start-Sleep -Seconds 2
	}
	$code = (Get-ScheduledTaskInfo -TaskName $taskName).LastTaskResult
	Write-Host ('the smoke ended with {0}' -f $code)
	if (-not (Test-Path -LiteralPath (Join-Path $Out 'result.json'))) { throw 'the smoke wrote no result.json' }
	if ($code -ne 0) { throw ('the smoke failed: ' + (Get-Content -Raw -LiteralPath (Join-Path $Out 'result.json'))) }
} finally {
	$stdout = Join-Path $Out 'stdout.txt'
	if (Test-Path -LiteralPath $stdout) { Write-Host '--- the smoke output'; Get-Content -LiteralPath $stdout | ForEach-Object { Write-Host "  | $_" } }
	Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
	Remove-LocalUser -Name $name -ErrorAction SilentlyContinue
}
