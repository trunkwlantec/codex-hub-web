param([ValidateSet('Initialize','Status','Detect')][string]$Action = 'Status',
      [ValidateSet('codex')][string]$Tool = 'codex')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
if ($Action -eq 'Detect') {
    $uninstall = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    $programs = @(Get-ItemProperty -Path $uninstall -ErrorAction SilentlyContinue)
    $packages = @(
        if (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue) {
            Get-AppxPackage -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
        }
    )
    $catalog = @(
        @{ Key='codex'; Process='Codex'; Name='^(?:OpenAI )?Codex(?: Desktop)?'; Package='^OpenAI\.Codex$';
           Paths=@('Programs\Codex\Codex.exe','Codex\Codex.exe') }
    )
    $roots = @($env:LOCALAPPDATA,$env:ProgramFiles,${env:ProgramFiles(x86)}) | Where-Object { $_ }
    $detected = @{}
    foreach ($entry in $catalog) {
        $name = $entry.Name + '(?: v?\d+(?:\.\d+)*(?:[-+][\w.-]+)?)?(?: \([^)]*\))?$'
        $running = @(Get-Process -Name $entry.Process -ErrorAction SilentlyContinue)
        if ($entry.Key -eq 'codex') {
            # A standalone codex.exe CLI does not establish that the desktop app is installed.
            $running = @($running | Where-Object { $_.Path -and
                ([IO.Path]::GetFileName($_.Path) -ceq 'Codex.exe' -or $_.Path -match '\\OpenAI\.Codex_') })
        }
        $present = [bool](@($packages -match $entry.Package).Count -or
            @($programs | Where-Object { $_.DisplayName -match $name }).Count -or $running.Count)
        if (!$present) {
            $present = [bool]@(foreach ($directory in $roots) {
                foreach ($relative in $entry.Paths) {
                    if (Test-Path -LiteralPath (Join-Path $directory $relative) -PathType Leaf -ErrorAction SilentlyContinue) { $true }
                }
            }).Count
        }
        $detected[$entry.Key] = $present
    }
    $detected | ConvertTo-Json -Compress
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
