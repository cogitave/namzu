# Runs inside Windows Sandbox (started by namzu-smoke.wsb). Finds the installer, or downloads the
# current one from the desktop-latest release, then hands it to install-smoke.ps1, the same script the
# CI install smoke runs, so the checks are the same log events: window_shown, cli_started and
# engine_ready, no failure event, then a clean stop and uninstall. A screenshot of the window is required.
# The result is written to the mapped output folder, also when the download or the install fails.
#
# The file is ASCII on purpose (Windows PowerShell 5.1 reads a file without a byte order mark in the
# system code page).
[CmdletBinding()]
param(
	[string]$InstallerDir = 'C:\NamzuSandbox\installer',
	[string]$Out = 'C:\NamzuSandbox\out',
	[string]$Scripts = 'C:\NamzuSandbox\scripts',
	[string]$Repo = 'bahadirarda/namzu',
	[string]$Tag = 'desktop-latest'
)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$log = Join-Path $Out 'sandbox.log'
function Log([string]$m) {
	$line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $m
	Write-Host $line
	[IO.File]::AppendAllText($log, $line + [Environment]::NewLine, (New-Object Text.UTF8Encoding($false)))
}
function Fail([string]$m) {
	Log ('FAILED: ' + $m)
	$receipt = [ordered]@{ label = 'sandbox'; failures = @($m) }
	[IO.File]::WriteAllText((Join-Path $Out 'result.json'), (ConvertTo-Json -InputObject $receipt -Depth 4), (New-Object Text.UTF8Encoding($false)))
	exit 1
}

try {
	$installer = Get-ChildItem -LiteralPath $InstallerDir -Filter 'Namzu-Setup-*.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
	if ($installer) {
		$path = $installer.FullName
		Log ('using the installer you gave: ' + $installer.Name)
	} else {
		[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocol]::Tls12
		$base = 'https://github.com/{0}/releases/download/{1}' -f $Repo, $Tag
		$work = Join-Path $env:TEMP 'namzu-download'
		New-Item -ItemType Directory -Force -Path $work | Out-Null
		Log ('reading ' + $base + '/latest.yml')
		$yml = (Invoke-WebRequest -UseBasicParsing -Uri ($base + '/latest.yml')).Content
		$match = [regex]::Match([string]$yml, '(?m)^path:\s*(Namzu-Setup-[0-9A-Za-z.+-]+\.exe)\s*$')
		if (-not $match.Success) { Fail 'latest.yml names no Namzu-Setup installer' }
		$name = $match.Groups[1].Value
		$path = Join-Path $work $name
		Log ('downloading ' + $name)
		Invoke-WebRequest -UseBasicParsing -Uri ($base + '/' + $name) -OutFile $path
		# latest.yml carries the sha512 (base64) of the installer: check it before running anything.
		$sha = [regex]::Match([string]$yml, '(?m)^sha512:\s*(\S+)\s*$')
		if ($sha.Success) {
			$bytes = [Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes($path))
			if ([Convert]::ToBase64String($bytes) -ne $sha.Groups[1].Value) { Fail 'the downloaded installer does not match the sha512 in latest.yml' }
			Log 'sha512 matches latest.yml'
		} else { Log 'latest.yml carries no top-level sha512; not checked' }
	}
} catch {
	Fail ('could not get the installer: ' + $_.Exception.Message)
}

# A real, unattended install on a clean desktop. SmartScreen and Defender judge it as they would
# on a new computer; whatever they do shows in the log and the screenshot.
$smoke = Join-Path $Scripts 'install-smoke.ps1'
Log ('running ' + $smoke)
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $smoke -Installer $path -Out $Out -Label 'sandbox' -RequireScreenshot
$code = $LASTEXITCODE
Log ('install-smoke exited with ' + $code)
if (-not (Test-Path -LiteralPath (Join-Path $Out 'result.json'))) { Fail 'install-smoke wrote no result.json' }
exit $code
