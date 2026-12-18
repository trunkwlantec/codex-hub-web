# Optional standalone workbench. Never registers or replaces the GUI connector.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (!(Test-Path -LiteralPath (Join-Path $root 'dist/index.html'))) { throw 'Run npm ci and npm run build first.' }
$taskName = 'Codex Hub OSS - Local Desktop'
# Avoid a second startup task on installations using the former name.
$legacyTask = 'AI Hub Web OSS - Local Desktop'
if (Get-ScheduledTask -TaskName $legacyTask -TaskPath '\' -ErrorAction SilentlyContinue) {
    throw "Remove the existing standalone task '$legacyTask' before registering '$taskName'."
}
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -File "' + (Join-Path $root 'scripts/start.ps1') + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Write-Output 'Standalone workbench registered for the next sign-in.'
