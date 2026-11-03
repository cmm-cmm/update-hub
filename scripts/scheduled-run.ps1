param(
    [Parameter(Mandatory = $true)][string]$PayloadBase64
)
$ErrorActionPreference = 'Stop'
$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
Set-Location -LiteralPath $payload.project
$hubArgs = @($payload.cli, '--no-tui', '--notify', '--config', $payload.configFile, '--data-dir', $payload.dataDir, '--log-dir', $payload.logDir)
if ($payload.mode -eq 'update') { $hubArgs += '--yes' } else { $hubArgs += '--check' }
& $payload.node @hubArgs
exit $LASTEXITCODE
