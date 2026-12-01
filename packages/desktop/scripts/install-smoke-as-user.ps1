# Runs install-smoke.ps1 as a new local, non-administrator Windows account whose name has a space and
# Turkish letters ("Test Kullanici S" with the dotless i, the cedilla S and the dotless i again), so the
# per-user install folder, the app data folder and the throwaway Namzu home all hold those characters.
# The account's profile is loaded for the run (Start-Process -Credential -LoadUserProfile), so the app
# sees that profile's AppData, not the starter's.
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
Write-Host ('created local user "{0}" ({1} characters)' -f $name, $name.Length)
# A standard account, as on a person's PC.
$credential = New-Object System.Management.Automation.PSCredential(('{0}\{1}' -f $env:COMPUTERNAME, $name), $secure)
$process = $null
try {
	$arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Installer "{1}" -Out "{2}" -Label turkish-user -RequireScreenshot' -f (Join-Path $inbox 'install-smoke.ps1'), (Join-Path $inbox 'Namzu-Setup.exe'), $Out
	$process = Start-Process -FilePath 'powershell.exe' -ArgumentList $arguments -Credential $credential -LoadUserProfile -WorkingDirectory $inbox -PassThru -RedirectStandardOutput (Join-Path $Out 'stdout.txt') -RedirectStandardError (Join-Path $Out 'stderr.txt')
	Write-Host ('started the smoke as process {0}' -f $process.Id)
	if (-not $process.WaitForExit($TotalTimeoutSec * 1000)) {
		& taskkill.exe /PID $process.Id /T /F | Out-Null
		throw ('the smoke did not finish within {0} seconds' -f $TotalTimeoutSec)
	}
	Write-Host ('the smoke exited with {0}' -f $process.ExitCode)
	$resultFile = Join-Path $Out 'result.json'
	if (-not (Test-Path -LiteralPath $resultFile)) { throw 'the smoke wrote no result.json' }
	if ($process.ExitCode -ne 0) { throw ('the smoke failed: ' + (Get-Content -Raw -LiteralPath $resultFile)) }
} finally {
	foreach ($captured in 'stdout.txt', 'stderr.txt') {
		$file = Join-Path $Out $captured
		if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -gt 0) { Write-Host ('--- ' + $captured); Get-Content -LiteralPath $file | ForEach-Object { Write-Host "  | $_" } }
	}
	if (Test-Path -LiteralPath (Join-Path $Out 'smoke.log')) { Get-Content -LiteralPath (Join-Path $Out 'smoke.log') | ForEach-Object { Write-Host "  | $_" } }
	Remove-LocalUser -Name $name -ErrorAction SilentlyContinue
}
