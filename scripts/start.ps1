$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path $PSScriptRoot -Parent)
$port = 4317
if (Test-Path .env) {
    $line = Get-Content .env | Where-Object { $_ -match '^PORT=\d+$' } | Select-Object -First 1
    if ($line) { $port = [int]($line.Substring(5)) }
}
$listener = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object { $_.Port -eq $port }
if ($listener) {
    try {
        $health = Invoke-RestMethod "http://127.0.0.1:$port/api/status" -TimeoutSec 5
        if ($health.PSObject.Properties.Name -contains 'revision') { return }
    } catch {}
    throw "Port $port is already in use."
}
if (!(Test-Path dist/index.html)) { throw 'Run npm ci and npm run build first.' }
$logDir = Join-Path $env:LOCALAPPDATA 'AIHubWebOSS'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
& node --env-file-if-exists=.env server/index.ts >> (Join-Path $logDir 'service.log') 2>&1
exit $LASTEXITCODE
