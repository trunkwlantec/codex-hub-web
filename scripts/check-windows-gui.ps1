# Run with Windows PowerShell -STA against the extracted Windows release.
param([Parameter(Mandatory)][string]$ClientDir, [string]$Preview, [string]$FixtureDirectory)
$ErrorActionPreference = 'Stop'
if (!$FixtureDirectory) {
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $fixture = Join-Path $tempRoot ('aihub-gui-check-' + [guid]::NewGuid())
    $childArgs = @('-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',$PSCommandPath,'-ClientDir',$ClientDir,'-FixtureDirectory',$fixture)
    if ($Preview) { $childArgs += @('-Preview',$Preview) }
    try { & powershell.exe @childArgs; if ($LASTEXITCODE) { throw 'Windows GUI check failed' } }
    finally {
        if ((Test-Path -LiteralPath $fixture) -and ([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($fixture)) -eq $tempRoot.TrimEnd('\'))) {
            Remove-Item -LiteralPath $fixture -Recurse -Force
        }
    }
    return
}
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$app = Join-Path $FixtureDirectory 'app'
$scripts = Join-Path $app 'scripts'
$flags = [Reflection.BindingFlags]'NonPublic,Instance'
$form = $null
$taskName = 'Codex Hub UI test ' + [guid]::NewGuid().ToString('N')
function Await-Ui([scriptblock]$Condition) {
    $until = [datetime]::UtcNow.AddSeconds(25)
    while (!(& $Condition)) {
        if ([datetime]::UtcNow -gt $until) { throw "Native UI timed out waiting for [$Condition]." }
        [Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 40
    }
}
function Field($Object,[string]$Name) { $Object.GetType().GetField($Name,$flags).GetValue($Object) }
function Save-Preview($Window,[string]$Path) {
    if (!$Path) { return }
    [Windows.Forms.Application]::DoEvents()
    $title = $Window.Text
    $Window.Text = $title.Replace([Environment]::MachineName, 'DEMO-PC')
    $bitmap = New-Object Drawing.Bitmap($Window.Width,$Window.Height)
    try { $Window.DrawToBitmap($bitmap,[Drawing.Rectangle]::new(0,0,$bitmap.Width,$bitmap.Height)); $bitmap.Save($Path) }
    finally { $bitmap.Dispose(); $Window.Text = $title }
}
function Watch-Dialog([string]$Title,[scriptblock]$Inspect) {
    $timer = New-Object Windows.Forms.Timer
    $timer.Interval = 35
    $owner = $form
    $result = @{ Timer=$timer; Seen=$false; Error=$null }
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    $timer.Add_Tick({
        $visible = @($owner.OwnedForms | Where-Object Visible)
        $opened = @($visible | Where-Object Text -eq $Title)
        if (!$opened.Count) {
            if ([DateTime]::UtcNow -gt $deadline) {
                $timer.Stop()
                $result.Seen = $true
                $result.Error = "Expected dialog '$Title'. Active: $($visible.Text -join ', ')"
                foreach ($other in $visible) { $other.Close() }
            }
            return
        }
        $timer.Stop()
        $result.Seen = $true
        try { & $Inspect $opened[0] }
        catch { $result.Error = $_; $opened[0].Close() }
    }.GetNewClosure())
    $timer.Start()
    return $result
}
function Complete-Dialog($Check) {
    try {
        Await-Ui { $Check.Seen }
        if ($Check.Error) { throw $Check.Error }
    } finally { $Check.Timer.Dispose() }
}
function Check-RowLayout($row) {
    $primary = Field $row 'Primary'
    $rebind = Field $row 'Rebind'
    if (!(Field $row 'logo').Image -or !$primary.Visible -or $primary.Height -lt 33 -or $primary.Width -lt 180 -or
        $primary.Right -gt $primary.Parent.Width -or $primary.Bottom -gt $primary.Parent.Height -or
        ($rebind.Visible -and $rebind.Right -gt $primary.Left) -or $form.ClientSize.Height -lt $form.ClientSize.Width * 0.60) {
        throw "Invalid controls. Primary $($primary.Bounds) visible=$($primary.Visible) parent=$($primary.Parent.Size) rebind=$($rebind.Bounds) form=$($form.ClientSize)"
    }
}
function Test-Connector {
    try {
        $session = @{Open=$true; Launches=0; Valid=$false}
        $isOpen = [Func[bool]]{ return $session.Open }
        $launch = [Action[Diagnostics.ProcessStartInfo]]{
            param($info)
            $session.Launches++
            $session.Valid = ($info.EnvironmentVariables['CODEX_APP_SERVER_WS_URL'] -cmatch '^ws://127\.0\.0\.1:32123/[a-f0-9]{64}$' -and
                [IO.Path]::GetFileName($info.FileName) -eq 'ChatGPT.exe' -and !$info.UseShellExecute)
            $session.Open = $true
        }
        $confirm = [Func[bool]]{ return $true }
        $ctor = $asm.GetType('AiHub.Connector').GetConstructor($flags,$null,[type[]]@($isOpen.GetType(),$launch.GetType(),$confirm.GetType()),$null)
        $form = $ctor.Invoke([object[]]@($isOpen,$launch,$confirm))
        $form.ShowInTaskbar = $false
        $form.Opacity = 0
        $form.Show()
        $row = Field $form 'codex'
        $codexRow = @{ Primary=(Field $row 'Primary'); Rebind=(Field $row 'Rebind');
            Badge=(Field $row 'Status'); Installation=(Field $row 'Installation'); Details=(Field $row 'Details') }
        Await-Ui { $codexRow.Primary.Enabled -and $codexRow.Badge.Text -eq '未绑定' }
        if ($row.Name -ne 'codex') { throw 'Codex detection failed' }
        $version = (Get-Content -LiteralPath (Join-Path $app 'package.json') -Raw | ConvertFrom-Json).version
        if (!$form.Text.StartsWith("Codex Hub Client v$version · ") -or !$form.Text.Contains([Environment]::MachineName)) { throw 'Version or hostname missing' }
        Check-RowLayout $row
        $logControl = Field $form 'logsButton'
        if ($form.ClientSize.Height -ge 375 -and $form.PointToClient($logControl.PointToScreen([Drawing.Point]::Empty)).Y + $logControl.Height -gt $form.ClientSize.Height) {
            throw 'Log button clipped in the main window'
        }
        Save-Preview $form $Preview
        $mode = Field $form 'sharedLabel'
        $desktop = Field $form 'desktopButton'
        if ($mode.Text -ne '共用 App Server' -or $desktop.Enabled -or
            $form.Controls.Find('sharedMode',$true).Length -or $form.Controls.Find('webApprovals',$true).Length -or
            $mode.Right -gt $desktop.Left -or $desktop.Right -gt $desktop.Parent.Width) {
            throw 'Unexpected mode controls or invalid layout'
        }
        $session.Open = $false

        Await-Ui { $codexRow.Installation.Text -eq '已安装' }
        $detect = Field $form 'detect'
        $detect.PerformClick()
        Await-Ui { $detect.Enabled -and $codexRow.Installation.Text -eq '已安装' }
        Write-Output 'Verified installation detection and manual refresh'
        $bind = Watch-Dialog '绑定并连接' {
            param($dialog)
            if ($dialog.AcceptButton.Enabled) { throw 'Empty code can submit' }
            $input = $dialog.Controls.Find('pairingCode',$true)[0]
            $paste = $dialog.Controls.Find('pastePairingCode',$true)[0]
            $header = $dialog.Controls.Find('pairingHeader',$true)[0]
            $footer = $dialog.Controls.Find('pairingFooter',$true)[0]
            if (!$paste.Visible -or $input.Right -gt $paste.Left -or $paste.Right -gt $paste.Parent.ClientSize.Width -or
                $dialog.AcceptButton.Bottom -gt $footer.ClientSize.Height -or
                [Math]::Abs($header.Width - $dialog.ClientSize.Width) -gt 2 -or
                [Math]::Abs($footer.Bottom - $dialog.ClientSize.Height) -gt 2) {
                throw 'Pairing dialog controls overlap or are clipped'
            }
            if ($env:AI_HUB_GENERIC_TEST) {
                $serverInput = $dialog.Controls.Find('pairingOrigin',$true)[0]
                if (!$serverInput.Visible -or $serverInput.Text) { throw 'Expected empty server field' }
                $hint = $dialog.Controls.Find('pairingHint',$true)[0]
                $serverInput.Text = 'http://192.168.1.100:8080'
                if ($hint.Text -notmatch 'HTTP' -or $hint.Right -gt $dialog.ClientSize.Width) { throw 'Missing or clipped HTTP pairing warning' }
                $serverInput.Text = 'https://example.test'
                if ($hint.Text -match 'HTTP') { throw 'Stale HTTP pairing warning' }
            }
            $input.Text = 'expired-fixture'
            $dialog.AcceptButton.PerformClick()
        }
        $err = Watch-Dialog 'Codex · 接入错误' {
            param($dialog)
            $details = $dialog.Controls.Find('errorDetails',$true)[0]
            if (!$details.ReadOnly) { throw 'Diagnostics must be read-only' }
            if ($details.Text -match 'expired-fixture') { throw 'Pairing code leaked into diagnostics' }
            if ($details.Text -match '\.env not found') { throw 'Optional .env warning was not filtered' }
            if ($details.Text -notmatch '退出码 23') {
                $exitCode = [regex]::Match($details.Text, '退出码 (-?\d+)').Groups[1].Value
                throw "Expected fixture exit code 23, got '$exitCode' (origin mismatch: $($details.Text.Contains('Missing server origin')))"
            }
            if ($details.Text -notmatch '接入码无效或已过期') { throw 'Missing UTF-8 pairing failure message' }
            if ($details.Text -notmatch '第二行诊断') { throw 'Missing second line of UTF-8 diagnostics' }
            $dialog.Close()
        }
        $codexRow.Primary.PerformClick()
        Complete-Dialog $bind
        Complete-Dialog $err
        Await-Ui { $codexRow.Badge.Text -eq '连接失败' -and $codexRow.Details.Visible }
        Write-Output 'Verified Codex binding failure popup'

        $bind = Watch-Dialog '绑定并连接' {
            param($dialog)
            $input = $dialog.Controls.Find('pairingCode',$true)[0]
            if ($env:AI_HUB_GENERIC_TEST) { $dialog.Controls.Find('pairingOrigin',$true)[0].Text = 'https://example.test' }
            $input.Text = 'fixture'
            $dialog.AcceptButton.PerformClick()
        }
        $delayed = Join-Path $app 'not-ready'
        [IO.File]::WriteAllText($delayed,'wait')
        $codexRow.Primary.PerformClick()
        Complete-Dialog $bind
        Await-Ui { (Test-Path (Join-Path $app 'codex.pid')) -and $codexRow.Primary.Enabled }
        Await-Ui { $codexRow.Badge.Text -eq '连接中' -and (Field $row 'Detail').Text -eq '正在连接本机 App Server。' }
        if ($session.Launches) { throw 'Desktop launched before local readiness' }
        Remove-Item -LiteralPath $delayed
        Await-Ui { $codexRow.Badge.Text -eq '在线' -and $codexRow.Primary.Text -eq '停止连接' -and $codexRow.Rebind.Visible }
        if ($session.Launches -ne 1 -or !$session.Valid) { throw 'Desktop did not receive a shared connection' }
        $attached = Join-Path $app 'attached'
        [IO.File]::WriteAllText($attached,'yes')
        Await-Ui { $desktop.Text -eq '桌面已接入' }
        if ($desktop.Enabled) { throw 'Attached desktop can be duplicated' }
        Write-Output 'PASS delayed startup, automatic Desktop launch and attachment'
        $workerId = [int](Get-Content -LiteralPath (Join-Path $app 'codex.pid'))
        $checkUpdate = $form.Controls.Find('checkUpdate',$true)[0]
        $updateLabel = Field $form 'updateLabel'
        Await-Ui { $checkUpdate.Enabled -and $updateLabel.Text -match 'v90\.0\.1' }
        $checkUpdate.PerformClick()
        Await-Ui { $updateLabel.Text -match 'v90\.0\.2' -and $checkUpdate.Enabled }
        if ($updateLabel.Right -gt $checkUpdate.Left -or $checkUpdate.Right -gt $checkUpdate.Parent.Width -or
            $workerId -ne [int](Get-Content -LiteralPath (Join-Path $app 'codex.pid'))) { throw 'Update layout or worker changed unexpectedly' }
        Write-Output 'PASS manual update button and live module version'
        Check-RowLayout $row
        if ($Preview) { Save-Preview $form ([IO.Path]::ChangeExtension($Preview,'.online.png')) }

        $language = Field $form 'languageButton'
        $language.PerformClick()
        Await-Ui { $codexRow.Badge.Text -eq 'Online' -and $codexRow.Primary.Text -eq 'Disconnect' }
        Check-RowLayout $row
        if ($Preview) { Save-Preview $form ([IO.Path]::ChangeExtension($Preview,'.en.png')) }
        if ((Get-Content (Join-Path $env:LOCALAPPDATA 'AIHubWebOSS\language.txt')) -ne 'en') { throw 'Language was not saved' }
        $language.PerformClick()
        Await-Ui { $codexRow.Badge.Text -eq '在线' }
        if ($workerId -ne [int](Get-Content -LiteralPath (Join-Path $app 'codex.pid'))) { throw 'Language switch restarted the worker' }
        $relayFault = Join-Path $app 'relay-error-codex'
        [IO.File]::WriteAllText($relayFault,'test')
        Await-Ui { $codexRow.Badge.Text -eq '重连中' -and $codexRow.Details.Visible }
        [Windows.Forms.Application]::DoEvents()
        if (@($form.OwnedForms | Where-Object Visible).Count) { throw 'A recoverable connection failure opened a dialog' }
        Remove-Item -LiteralPath $relayFault
        Await-Ui { $codexRow.Badge.Text -eq '在线' }
        if ($session.Launches -ne 1) { throw 'Reconnect launched a duplicate desktop' }
        $session.Open = $false
        Remove-Item -LiteralPath $attached
        Await-Ui { $desktop.Enabled }
        if ($session.Launches -ne 1) { throw 'User-closed desktop reopened unexpectedly' }
        $desktop.PerformClick()
        if ($session.Launches -ne 2) { throw 'Manual reopen failed' }
        $session.Open = $false
        (Field $form 'logsButton').PerformClick()
        $logsDialog = @($form.OwnedForms | Where-Object Text -eq '运行日志')[0]
        $logView = $logsDialog.Controls.Find('runtimeLogView',$true)[0]
        if (!$logView.ReadOnly -or $logView.Text -notmatch 'fixture TLS failure' -or
            $logView.Text -notmatch '聚合服务连接已恢复' -or $logView.Text -notmatch 'fixture stdout codex' -or
            $logView.Text -notmatch 'fixture stderr codex' -or $logView.Text -match 'expired-fixture') {
            throw 'Runtime log did not contain safe records from all sources'
        }
        $logsDialog.Close()

        $terminalFault = Join-Path $app 'relay-stop-codex'
        $err = Watch-Dialog 'Codex · 接入错误' {
            param($dialog)
            if ($dialog.Controls.Find('errorDetails',$true)[0].Text -notmatch 'fixture HTTP 403') { throw 'Missing terminal connection diagnostics' }
            $dialog.Close()
        }
        [IO.File]::WriteAllText($terminalFault,'test')
        Complete-Dialog $err
        Await-Ui { $codexRow.Badge.Text -eq '连接失败' }
        $codexRow.Primary.PerformClick()
        Await-Ui { $codexRow.Badge.Text -eq '已停止' -and !(Get-Process -Id $workerId -ErrorAction SilentlyContinue) }
        Remove-Item -LiteralPath $terminalFault
        if ($codexRow.Badge.Text -ne '已停止' -or $codexRow.Primary.Text -ne '开始连接') { throw 'Codex did not stop' }
        if ($Preview) { Save-Preview $form ([IO.Path]::ChangeExtension($Preview,'.stopped.png')) }

        $session.Open = $true
        $wait = Watch-Dialog '请先退出 Codex 桌面版' {
            param($dialog)
            $dialog.CancelButton.PerformClick()
        }
        $codexRow.Primary.PerformClick()
        Complete-Dialog $wait
        if (!$session.Open -or (Field $row 'Worker') -or $session.Launches -ne 2) { throw 'Cancelling must leave Desktop untouched' }
        $session.Open = $false
        Write-Output 'Verified shared App Server and cancel before reconnect'

        $err = Watch-Dialog 'Codex · 接入错误' {
            param($dialog)
            $details = $dialog.Controls.Find('errorDetails',$true)[0].Text
            if ($details -notmatch '退出码 14' -or $details -notmatch 'worker startup trace' -or $details -notmatch 'worker startup failure') {
                throw 'Missing worker exit diagnostics'
            }
            $dialog.Close()
        }
        $fail = Join-Path $app 'fail-codex'
        [IO.File]::WriteAllText($fail,'test')
        $codexRow.Primary.PerformClick()
        Complete-Dialog $err
        Await-Ui { $codexRow.Badge.Text -eq '连接失败' }
        Remove-Item -LiteralPath $fail

        $cancel = Watch-Dialog '重新绑定' { param($dialog) $dialog.Close() }
        $codexRow.Rebind.PerformClick()
        Complete-Dialog $cancel
        $session.Open = $true
        $wait = Watch-Dialog '请先退出 Codex 桌面版' {
            param($dialog)
            if ((Field $row 'Worker') -or $session.Launches -ne 2) { throw 'Worker started before desktop exit' }
            $session.Open = $false
        }
        $codexRow.Primary.PerformClick()
        Complete-Dialog $wait
        Await-Ui { $codexRow.Badge.Text -eq '在线' }
        $workerId = [int](Get-Content -LiteralPath (Join-Path $app 'codex.pid'))
        if ($session.Launches -ne 3 -or !$session.Valid) { throw 'No automatic launch on a new connection' }
        Write-Output 'PASS wait for desktop exit, automatic continuation, reconnect and manual reopen'
        $journal = Field $form 'runtimeLog'
        $append = $journal.GetType().GetMethod('Append',$flags)
        $rowsToAdd = (1..10012 | ForEach-Object { 'retention-' + $_ }) -join "`n"
        [void]$append.Invoke($journal,[object[]]@('fixture','信息',$rowsToAdd))
        $logFile = Join-Path $env:LOCALAPPDATA 'AIHubWebOSS/runtime.log'
        $form.Close()
        Await-Ui { !(Get-Process -Id $workerId -ErrorAction SilentlyContinue) }
        $saved = [IO.File]::ReadAllLines($logFile)
        if ($saved.Length -ne 10000 -or $saved[0] -notmatch 'retention-14$' -or $saved[-2] -notmatch 'retention-10012$') {
            throw 'Runtime log failed to persist only the newest 10,000 lines'
        }

        $form = [Activator]::CreateInstance($asm.GetType('AiHub.Connector'),$true)
        $form.ShowInTaskbar = $false
        $form.Opacity = 0
        $form.Show()
        $again = Field $form 'codex'
        Await-Ui { (Field $again 'Primary').Text -eq '开始连接' }
        (Field $form 'logsButton').PerformClick()
        $logsDialog = @($form.OwnedForms | Where-Object Text -eq '运行日志')[0]
        $logView = $logsDialog.Controls.Find('runtimeLogView',$true)[0]
        if ($logView.Lines.Length -ne 10000 -or $logView.Text -notmatch 'retention-10012') {
            throw 'Restart did not restore the retained logs'
        }
        $clear = $logsDialog.Controls.Find('clearLogs',$true)[0]
        $confirm = $logsDialog.Controls.Find('confirmClearLogs',$true)[0]
        $cancel = $logsDialog.Controls.Find('cancelClearLogs',$true)[0]
        $clear.PerformClick()
        if (!$confirm.Visible -or !$cancel.Visible -or $clear.Visible) { throw 'Missing clear log confirmation' }
        $cancel.PerformClick()
        if (!$clear.Visible -or $logView.Lines.Length -ne 10000) { throw 'Cancel failed to preserve logs' }
        $clear.PerformClick()
        $confirm.PerformClick()
        if ($clear.Enabled -or $logView.TextLength -ne 0 -or (Test-Path -LiteralPath $logFile)) {
            throw 'Clear left old log data in the view or on disk'
        }
        [void]$append.Invoke((Field $form 'runtimeLog'),[object[]]@('fixture','信息','after-clear'))
        $logsDialog.Close()
        (Field $form 'logsButton').PerformClick()
        $logsDialog = @($form.OwnedForms | Where-Object Text -eq '运行日志')[0]
        $logView = $logsDialog.Controls.Find('runtimeLogView',$true)[0]
        if ($logView.Text -notmatch 'after-clear' -or $logView.Text -match 'retention-') {
            throw 'New log entries were not isolated after clearing'
        }
        $logsDialog.Close()
        $form.Close()
        $after = [IO.File]::ReadAllText($logFile)
        if ($after -notmatch 'after-clear' -or $after -match 'retention-') { throw 'Cleared records returned on shutdown' }
        Write-Output 'PASS Codex Hub Client title, log clear, cancel, and subsequent writes'
        Write-Output 'PASS connection recovery without popups, terminal errors, diagnostics, and persistent 10,000-line retention'
    } finally {
        if ($form) { $form.Close(); $form.Dispose() }
    }
}
try {
    New-Item -ItemType Directory -Path $scripts -Force | Out-Null
    $exe = Join-Path $FixtureDirectory 'Codex Hub Client.exe'
    Copy-Item -LiteralPath (Join-Path $ClientDir 'Codex Hub Client.exe') -Destination $exe
    $env:CODEX_WEB_DATA = $FixtureDirectory
    $env:LOCALAPPDATA = Join-Path $FixtureDirectory 'local-app-data'
    $status = [IO.File]::ReadAllText((Join-Path $ClientDir 'app/scripts/client-ui.ps1'))
    $detectCase = @'
if ($Action -eq 'Detect') {
    @{ codex=$true } |
        ConvertTo-Json -Compress
    return
}
'@
    $detectLine = "if (" + '$Action' + " -eq 'Detect') {"
    $status = $status.Replace($detectLine,$detectCase + [Environment]::NewLine + $detectLine)
    Set-Content -Encoding UTF8 -LiteralPath (Join-Path $scripts 'client-ui.ps1') -Value $status
    Copy-Item -LiteralPath (Join-Path $ClientDir 'app/package.json') -Destination $app
    $target = if ($env:AI_HUB_GENERIC_TEST) { "" } else { "https://example.test" }
    Set-Content -LiteralPath (Join-Path $app 'portal-origin.txt') -Value $target
    Set-Content -Encoding UTF8 -LiteralPath (Join-Path $scripts 'connect.ps1') -Value @'
param([string]$Tool)
# The packaged client uses UTF-8 pipes, including on non-interactive Windows runners.
$utf8 = [Text.UTF8Encoding]::new($false)
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8)
try { $data = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
if ($data.code -and $data.origin -ne 'https://example.test') { throw 'Missing server origin' }
if ($data.code -eq 'expired-fixture') {
    $writer = [IO.StreamWriter]::new([Console]::OpenStandardError(), $utf8)
    try {
        $writer.WriteLine('.env not found. Continuing without it.')
        $writer.WriteLine('接入码无效或已过期')
        $writer.WriteLine('第二行诊断：' + [string]$data.code)
    } finally { $writer.Dispose() }
    exit 23
}
$dir = $env:CODEX_WEB_DATA
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$binding = Join-Path $dir 'device.json'
if (!(Test-Path -LiteralPath $binding) -or $data.rebind) {
    if ($data.code -ne 'fixture') { exit 1 }
    Set-Content -LiteralPath $binding -Value '{"origin":"https://example.test"}'
}
@{ node=(Get-Command node.exe).Source; binary=(Join-Path $PSScriptRoot "../resources/codex.exe") } | ConvertTo-Json -Compress
'@
    New-Item -ItemType Directory -Path (Join-Path $app 'bridge') | Out-Null
    Set-Content -Encoding ascii -LiteralPath (Join-Path $app 'bridge/main.ts') -Value @'
import fs from 'node:fs';
const tool = process.env.AIHUB_WINDOWS_TOOL;
if (process.env.CODEX_WEB_BACKEND !== 'shared' || !process.env.CODEX_HUB_DESKTOP_KEY) throw Error('Expected shared App Server');
console.log('@hub-desktop-port=32123');
if (fs.existsSync('fail-'+tool)) {
  console.log('worker startup trace');
  console.error('worker startup failure');
  process.exit(14);
}
const status = process.env.CODEX_WEB_DATA + '/' + '.' + '/client-status.json';
fs.writeFileSync(tool + '.pid', String(process.pid));
console.log('fixture stdout '+tool);
console.error('fixture stderr '+tool);
let updated = false;
process.stdin.on('data', line => { if (String(line).trim() === 'check-update') updated = true; });
function pulse() {
  const fault = fs.existsSync('relay-error-'+tool);
  const stopped = fs.existsSync('relay-stop-'+tool);
  try {
    fs.writeFileSync(status+'.tmp', JSON.stringify({connected:!fault&&!stopped, [tool]:!fs.existsSync('not-ready'), desktopAttached:fs.existsSync('attached'), pid:process.pid,
      updateState:updated?'updated':'current', businessVersion:updated?'90.0.2':'90.0.1',
      message:stopped?'fixture refused':fault?'fixture reconnecting':'',
      connectionError:stopped?'fixture HTTP 403':fault?'fixture TLS failure':'', connectionStopped:stopped}));
    fs.renameSync(status+'.tmp',status);
  } catch (error) {
    if (!['EBUSY','EPERM','EACCES'].includes(error.code)) throw error;
  }
}
pulse();
setInterval(pulse, 550);
'@
    $asm = [Reflection.Assembly]::LoadFrom($exe)
    [void]$asm.GetType('AiHub.Program').GetMethod('SetProcessDPIAware',[Reflection.BindingFlags]'NonPublic,Static').Invoke($null,$null)
    [Windows.Forms.Application]::EnableVisualStyles()
    # Keep one WinForms message loop alive across modal dialogs, just like the packaged app.
    # DoEvents alone can uninstall the UI context and resume async actions on a pool thread.
    [Windows.Forms.Control]::CheckForIllegalCrossThreadCalls = $true
    $runner = New-Object Windows.Forms.Timer
    $runner.Interval = 10
    $result = @{ Error = $null }
    $runner.Add_Tick({
        $runner.Stop()
        try { $result.Report = Test-Connector }
        catch { $result.Error = $_ }
        finally { [Windows.Forms.Application]::ExitThread() }
    })
    $runner.Start()
    [Windows.Forms.Application]::Run()
    if ($result.Error) { throw $result.Error }
    $result.Report
} finally {
    if ($runner) { $runner.Dispose() }
}
