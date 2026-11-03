param([Parameter(ValueFromRemainingArguments = $true)][string[]]$HubArgs)
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Cần Node.js 22 trở lên.' }
    if (-not (Test-Path -LiteralPath 'node_modules')) {
        & npm.cmd ci
        if ($LASTEXITCODE -ne 0) { throw 'Không cài được dependencies.' }
    }
    & npm.cmd run build --silent
    if ($LASTEXITCODE -ne 0) { throw 'Build thất bại.' }
    & node dist/cli.js @HubArgs
    $hubExitCode = $LASTEXITCODE
} finally { Pop-Location }
exit $hubExitCode
