param([ValidateSet('Initialize','Status','Detect')][string]$Action = 'Status',
      [ValidateSet('codex')][string]$Tool = 'codex')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
if ($Action -eq 'Detect') {
    $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1
    $available = $pkg -and (Test-Path -LiteralPath (Join-Path $pkg.InstallLocation 'app/ChatGPT.exe') -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $pkg.InstallLocation 'app/resources/codex.exe') -PathType Leaf)
    @{codex=[bool]$available} | ConvertTo-Json -Compress
    return
}
$defaultData = Join-Path $env:LOCALAPPDATA 'AIHubWebOSS'
function Get-DataRoot([string]$Directory) {
    if (!(Test-Path -LiteralPath (Join-Path $Directory '.env'))) { return $defaultData }
    Push-Location -LiteralPath $Directory
    try {
        $value = & node.exe --env-file=.env -p "require('node:path').resolve(process.env.CODEX_WEB_DATA || require('node:path').join(process.env.LOCALAPPDATA,'AIHubWebOSS'))"
        if ($LASTEXITCODE) { throw '无法读取本机数据目录。' }
        return ($value | Select-Object -Last 1).Trim()
    } finally { Pop-Location }
}
$dataRoot = if ($env:CODEX_WEB_DATA) { $env:CODEX_WEB_DATA }
    elseif (Test-Path -LiteralPath '.env') { Get-DataRoot $root }
    else { $defaultData }
$data = $dataRoot
$binding = Join-Path $data 'device.json'
$bound = Test-Path -LiteralPath $binding
$origin = ([string](Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'portal-origin.txt'))).Trim()
$packageOrigin = $origin
if ($bound) {
    try { $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $binding | ConvertFrom-Json; if ($saved.origin) { $origin = $saved.origin } }
    catch { } # Keep the explicit rebind action available for damaged bindings.
}
@{bound=$bound; origin=$origin; packageOrigin=$packageOrigin; data=$data; dataRoot=$dataRoot;
  version=(Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
} | ConvertTo-Json -Compress
