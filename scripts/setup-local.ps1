param([switch]$SkipInstall, [ValidateSet('all','configure','database')][string]$Phase='all', [switch]$AllowExistingDatabase)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path $PSScriptRoot -Parent
Set-Location -LiteralPath $projectRoot
if ($Phase -eq 'configure') { & (Join-Path $PSScriptRoot 'bootstrap-native.ps1') }
else { & (Join-Path $PSScriptRoot 'bootstrap-native.ps1') -Postgres }
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $SkipInstall) {
    & (Join-Path $PSScriptRoot 'run.ps1') install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
$setupArgs = @('exec','tsx','scripts/dev-setup.ts',"--phase=$Phase")
if ($AllowExistingDatabase) { $setupArgs += '--allow-existing-database' }
& (Join-Path $PSScriptRoot 'run.ps1') @setupArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($Phase -ne 'all') {
    Write-Host 'Selected setup phase complete. Existing private configuration is never overwritten.'
    exit 0
}
& (Join-Path $PSScriptRoot 'run.ps1') delivery:build --skip-mini
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host 'HTTP-only setup complete. Setup-started PostgreSQL is stopped; database data is preserved.'
Write-Host 'Start backend: .\scripts\run.ps1 local:start (starts and owns the prepared database only when stopped)'
Write-Host 'Status inspection: .\scripts\run.ps1 doctor (a stopped database is reported explicitly)'
Write-Host 'Start shared-screen replay: .\scripts\run.ps1 preview:serve'
