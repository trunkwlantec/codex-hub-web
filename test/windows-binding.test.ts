import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

for (const shell of ["powershell.exe", "pwsh.exe"]) {
  test(
    `Windows binding install and replacement preserve a user-only DACL (${shell})`,
    { skip: process.platform !== "win32" },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), "codexweb-binding-"));
      t.after(() => rm(root, { recursive: true, force: true }));
      await mkdir(join(root, "scripts"));
      await mkdir(join(root, "shared"));
      await copyFile(new URL("../shared/portal-origin.ts", import.meta.url), join(root, "shared/portal-origin.ts"));
      await writeFile(join(root, "portal-origin.txt"), "https://portal.example.test\n");
      await copyFile(
        new URL("../scripts/connect.ps1", import.meta.url),
        join(root, "scripts/connect.ps1"),
      );
      const check = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
# Isolate enrollment from the Store installation on the test machine.
New-Item -ItemType Directory -Path ./app/resources -Force | Out-Null
New-Item -ItemType File -Path ./app/ChatGPT.exe,./app/resources/codex.exe | Out-Null
function Get-AppxPackage([string]$Name) {
    if ($Name -ne 'OpenAI.Codex') { throw 'Unexpected desktop package' }
    [pscustomobject]@{ InstallLocation = $PWD.Path }
}
function Submit-Form([string]$Code, [bool]$Rebind = $false, [string]$Tool = 'codex', [string]$Origin = '') {
    $json = @{code=$Code;rebind=$Rebind;origin=$Origin} | ConvertTo-Json -Compress
    [Console]::SetIn([IO.StringReader]::new($json))
    & ./scripts/connect.ps1 -Tool $Tool
}
$expectedOrigin = 'https://portal.example.test'
function Invoke-RestMethod {
    param($Method,$Uri,$ContentType,$Body,$MaximumRedirection,$Headers)
    if ($Uri -ne "$expectedOrigin/api/enroll") { throw 'Unexpected enrollment destination' }
    $payload = [Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json
    if ($payload.code -eq 'expired-code') {
        $problem = [System.Management.Automation.ErrorRecord]::new(
            [Exception]::new('HTTP 400'), 'InvalidCode', 'InvalidData', $null)
        $problem.ErrorDetails = [System.Management.Automation.ErrorDetails]::new('{"error":"Pairing code expired"}')
        throw $problem
    }
    if ($payload.name -ne [Environment]::MachineName -or $payload.code -ne 'mock-code' -or $payload.tool -ne $Tool) { throw 'Unexpected enrollment payload' }
    if ($expectedOrigin -like 'http:*' -and $Headers.Authorization) { throw 'Cross-origin credential reuse' }
    if ($expectedOrigin -like 'https:*' -and $attempt -eq 2 -and $Headers.Authorization -ne ('Bearer ' + 'a'*64)) { throw 'Previous device credential missing' }
    @{ id = [guid]::NewGuid().ToString(); token = 'a' * 64 }
}
$binding = Join-Path $env:CODEX_WEB_DATA 'device.json'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$previous = ''
foreach ($attempt in 1,2) {
    if ($attempt -eq 2) {
        # Model an existing destination that grants access to other users.
        & icacls.exe $binding /grant '*S-1-5-32-545:(R)' | Out-Null
        if ($LASTEXITCODE) { throw 'Unable to prepare existing destination' }
    }
    Submit-Form 'mock-code' ($attempt -eq 2)
    $config = Get-Content -Raw -LiteralPath $binding | ConvertFrom-Json
    if (!$config.id -or $config.id -eq $previous) { throw 'Binding was not installed' }
    $previous = $config.id
    $acl = Get-Acl -LiteralPath $binding
    $rules = @($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or
        $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') {
        throw 'Unexpected credential file access'
    }
}
$bytes = [Convert]::ToBase64String([IO.File]::ReadAllBytes($binding))
try { Submit-Form 'expired-code' $true; throw 'Expected enrollment to reject an expired code' }
catch { if ($_.Exception.Message -ne 'Pairing code expired') { throw } }
if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($binding)) -ne $bytes) { throw 'Failed enrollment changed the saved binding' }
Submit-Form ''
if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($binding)) -ne $bytes) { throw 'Existing binding was replaced' }
# A package from a different server must never reuse the saved credential.
[IO.File]::WriteAllText((Join-Path $PWD 'portal-origin.txt'), 'https://other.example.test')
Submit-Form ''
if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($binding)) -ne $bytes) { throw 'Unexpected server migration' }
try { Submit-Form '' $true; throw 'Unexpected binding reuse' }
catch { if ($_.Exception.Message -eq 'Unexpected binding reuse') { throw } }
if ((Get-Content -Raw -LiteralPath $binding | ConvertFrom-Json).id -ne $previous) { throw 'Cancelled rebind changed existing binding' }
[IO.File]::WriteAllText((Join-Path $PWD 'portal-origin.txt'), [Environment]::NewLine)
Submit-Form ''
try { Submit-Form 'mock-code' $true 'codex' 'http://remote.example.test'; throw 'Remote HTTP accepted' }
catch { if ($_.Exception.Message -notmatch 'HTTPS') { throw } }
Submit-Form 'mock-code' $true 'codex' 'https://portal.example.test'
if ((Get-Content -Raw -LiteralPath $binding | ConvertFrom-Json).origin -ne 'https://portal.example.test') { throw 'Generic binding failed' }
$expectedOrigin = 'http://192.168.1.100:8080'
Submit-Form 'mock-code' $true 'codex' $expectedOrigin
if ((Get-Content -Raw -LiteralPath $binding | ConvertFrom-Json).origin -ne $expectedOrigin) { throw 'LAN pairing failed' }
$env:PORTAL_ALLOW_PUBLIC_HTTP = '1'
$expectedOrigin = 'http://remote.example.test'
Submit-Form 'mock-code' $true 'codex' $expectedOrigin
$env:PORTAL_ALLOW_PUBLIC_HTTP = '0'
try { Submit-Form ''; throw 'Public HTTP reconnect allowed after opt-out' }
catch { if ($_.Exception.Message -notmatch 'HTTPS') { throw } }
`;
      await writeFile(join(root, "check.ps1"), check);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PORTAL_ALLOW_PUBLIC_HTTP: "0",
        CODEX_WEB_DATA: join(root, "data"),
      };
      // Let each PowerShell edition initialize its compatible system modules.
      for (const key of Object.keys(env))
        if (key.toUpperCase() === "PSMODULEPATH") delete env[key];
      const run = spawnSync(
        shell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          "check.ps1",
        ],
        {
          cwd: root,
          encoding: "utf8",
          timeout: 30000,
          env,
        },
      );
      if (
        (run.error as NodeJS.ErrnoException)?.code === "ENOENT" &&
        shell === "pwsh.exe"
      )
        return t.skip("PowerShell 7 is not installed");
      assert.ifError(run.error);
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.doesNotMatch(run.stderr, /\.env not found/);
    },
  );
}
