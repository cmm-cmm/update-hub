param(
    [Parameter(Mandatory = $true)][ValidateSet('install', 'remove', 'status')][string]$Action,
    [Parameter(Mandatory = $true)][string]$PayloadBase64
)
$ErrorActionPreference = 'Stop'
$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
if ($payload.name -notmatch '^CLIUpdateHub-[a-f0-9]{10}$') { throw 'Invalid task name.' }
$existing = Get-ScheduledTask -TaskName $payload.name -ErrorAction SilentlyContinue
if ($Action -eq 'remove') {
    if ($existing) { Unregister-ScheduledTask -TaskName $payload.name -Confirm:$false }
    @{ name = $payload.name; enabled = $false; state = 'Removed' } | ConvertTo-Json -Compress
    exit 0
}
if ($Action -eq 'install') {
    foreach ($file in @($payload.node, $payload.cli, $payload.runner, $payload.configFile)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing file: $file" }
    }
    if ($payload.time -notmatch '^(?:[01]\d|2[0-3]):[0-5]\d$') { throw 'Invalid time.' }
    if ($payload.mode -notin @('check', 'update')) { throw 'Invalid mode.' }
    $powerShellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    # The only dynamic command-line data is a quoted script path and a base64 JSON argument.
    $runnerPath = '"' + $payload.runner + '"'
    $arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File ' + $runnerPath + ' -PayloadBase64 ' + $PayloadBase64
    $taskAction = New-ScheduledTaskAction -Execute $powerShellPath -Argument $arguments -WorkingDirectory $payload.project
    $trigger = New-ScheduledTaskTrigger -Daily -At ([DateTime]::ParseExact($payload.time, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture))
    $userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $principal = New-ScheduledTaskPrincipal -UserId $userSid -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 4)
    Register-ScheduledTask -TaskName $payload.name -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Description 'CLI Update Hub: daily CLI update check or selected updates for this project.' -Force | Out-Null
    $existing = Get-ScheduledTask -TaskName $payload.name
}
if (-not $existing) {
    @{ name = $payload.name; enabled = $false; state = 'Not registered' } | ConvertTo-Json -Compress
} else {
    $info = Get-ScheduledTaskInfo -TaskName $payload.name
    @{ name = $payload.name; enabled = [bool]$existing.Settings.Enabled; state = [string]$existing.State; nextRun = $info.NextRunTime.ToString('o'); lastRun = $info.LastRunTime.ToString('o'); lastResult = $info.LastTaskResult } | ConvertTo-Json -Compress
}
