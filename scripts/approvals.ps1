param([ValidateSet('codex')][string]$Tool,[ValidateSet('Enable','Disable')][string]$Action)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
if (!$env:CODEX_WEB_DATA -or !$Action) { throw 'Missing client configuration.' }
$directory = Join-Path $env:CODEX_WEB_DATA 'web-approval'
if (Test-Path -LiteralPath $directory) {
    if ((Get-Item -LiteralPath $directory -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unsafe approval directory.' }
} else {
    [IO.Directory]::CreateDirectory($directory) | Out-Null
}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.DirectorySecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
if ($PSVersionTable.PSEdition -eq 'Core') {
    [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($directory), $acl)
} else {
    [IO.Directory]::SetAccessControl($directory, $acl)
}
& (Get-Command node.exe).Source (Join-Path $PSScriptRoot 'approval-config.mjs') $Action
if ($LASTEXITCODE) { exit $LASTEXITCODE }
