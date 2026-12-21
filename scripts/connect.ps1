param([ValidateSet('codex')][string]$Tool = 'codex')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $root
if (![Console]::IsInputRedirected) { throw '请双击 Codex Hub Client.exe 打开接入端。' }
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
if ([Console]::InputEncoding.CodePage -ne 65001) { [Console]::InputEncoding = New-Object Text.UTF8Encoding($false) }
$form = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($form -isnot [pscustomobject]) { throw '请双击 Codex Hub Client.exe 打开接入端。' }
if ([version](& node -p process.versions.node) -lt [version]'24.0') { throw 'Install Node.js 24 or newer.' }
$node = (Get-Command node.exe).Source
$pkg = Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
if (!$pkg -or !(Test-Path -LiteralPath (Join-Path $pkg.InstallLocation 'app/ChatGPT.exe') -PathType Leaf)) {
    throw '请安装 Microsoft Store 版 Codex 桌面应用。'
}
$binary = Join-Path $pkg.InstallLocation 'app/resources/codex.exe'
if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw '未找到桌面版自带的 Codex App Server，请更新 Codex。' }
$launch = @{node=$node; binary=$binary}
$envFileArgs = @()
if (Test-Path -LiteralPath '.env' -PathType Leaf) { $envFileArgs += '--env-file=.env' }
$data = & $node @envFileArgs --input-type=module -e "import path from 'node:path'; console.log(path.resolve(process.env.CODEX_WEB_DATA || path.join(process.env.LOCALAPPDATA,'AIHubWebOSS')))"
if ($LASTEXITCODE -ne 0) { throw 'Could not locate Codex Hub data.' }
$data = ($data | Select-Object -Last 1).Trim()
$binding = Join-Path $data 'device.json'
New-Item -ItemType Directory -Force -Path $data | Out-Null
try { $installLock = [IO.File]::Open((Join-Path $data 'install.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { throw '无法锁定安装目录，请检查是否有另一个接入程序正在运行。' }
try {
    $saved = $null
    if (Test-Path -LiteralPath $binding) {
        try {
            $saved = Get-Content -Raw -Encoding UTF8 -LiteralPath $binding | ConvertFrom-Json
            $savedUri = [uri]$saved.origin
            if (!$savedUri.IsAbsoluteUri -or !$savedUri.Host -or $savedUri.Scheme -notin @('http','https') -or $savedUri.UserInfo -or $savedUri.Query -or $savedUri.Fragment -or $savedUri.AbsolutePath -ne '/' -or
                $saved.id -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or $saved.token -cnotmatch '^[0-9a-f]{64}$') { throw 'Invalid binding' }
        } catch {
            if (!$form.rebind) { throw '已有绑定文件无法读取。请在窗口中选择「重新绑定」。' }
            $saved = $null
        }
    }
    $package = ([string](Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $root 'portal-origin.txt'))).Trim()
    $Server = if ($saved -and !$form.rebind) { [string]$saved.origin }
        elseif ($package) { $package }
        else { ([string]$form.origin).Trim() }
    # Validate with the same URL parser and policy as the WebSocket bridge, before sending a code.
    $env:CODEX_HUB_PAIR_ORIGIN = $Server
    try {
        $Server = & $node @envFileArgs --input-type=module -e "import { gatewayOrigin } from './shared/portal-origin.ts'; try { console.log(gatewayOrigin(process.env.CODEX_HUB_PAIR_ORIGIN)) } catch { process.exit(1) }"
        if ($LASTEXITCODE -ne 0 -or !$Server) {
            throw '请填写 HTTP 或 HTTPS 服务端地址，不含路径或凭据。HTTP 默认仅限本机和局域网 IP。'
        }
        $Server = $Server.Trim()
    } finally { Remove-Item Env:CODEX_HUB_PAIR_ORIGIN -ErrorAction SilentlyContinue }
    if ($saved -and !$form.rebind) {
        $launch | ConvertTo-Json -Compress
        return
    }
    $ComputerName = [Environment]::MachineName
    $code = ([string]$form.code).Trim()
    if (!$code) { throw '请在网页「添加Codex」中生成一次性接入码。' }
    $temp = Join-Path $data ('binding-' + [guid]::NewGuid() + '.tmp')
    function Protect-BindingFile([string]$Path) {
        # Set only the DACL. Copying the complete descriptor can require SeSecurityPrivilege.
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl = [Security.AccessControl.FileSecurity]::new()
        $acl.SetAccessRuleProtection($true, $false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
        if ($PSVersionTable.PSEdition -eq 'Core') {
            [IO.FileSystemAclExtensions]::SetAccessControl([IO.FileInfo]::new($Path), $acl)
        } else {
            [IO.File]::SetAccessControl($Path, $acl)
        }
    }
    try {
        # Move carries the temporary file's DACL. Replace retains the destination's DACL.
        New-Item -ItemType File -Path $temp | Out-Null
        Protect-BindingFile $temp
        if (Test-Path -LiteralPath $binding) { Protect-BindingFile $binding }
        $payload = @{code=$code;name=$ComputerName;tool=$Tool;platform="win32"} | ConvertTo-Json -Compress
        $headers = @{}
        if ($saved -and $savedUri.GetLeftPart([UriPartial]::Authority) -eq $Server) { $headers.Authorization = 'Bearer ' + $saved.token }
        try {
            $paired = Invoke-RestMethod -Method Post -Uri "$Server/api/enroll" -Headers $headers -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($payload)) -MaximumRedirection 0
        } catch {
            $details = $null
            try { if ($_.ErrorDetails.Message) { $details = $_.ErrorDetails.Message | ConvertFrom-Json } } catch {}
            if ($details.error -is [string] -and $details.error.Trim()) { throw $details.error }
            throw
        }
        if ($paired.id -notmatch '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' -or $paired.token -cnotmatch '^[0-9a-f]{64}$') { throw '服务端返回的绑定无效。' }
        $config = @{origin=$Server;id=$paired.id;token=$paired.token} | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($temp,$config,(New-Object Text.UTF8Encoding($false)))
        if (Test-Path -LiteralPath $binding) { [IO.File]::Replace($temp,$binding,[System.Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($temp,$binding) }
        $launch | ConvertTo-Json -Compress
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
    }
} finally { $installLock.Dispose() }
