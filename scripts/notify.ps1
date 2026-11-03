param([Parameter(Mandatory = $true)][string]$PayloadBase64)
$ErrorActionPreference = 'Stop'
$payload = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PayloadBase64)) | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
try {
    $icon.Icon = [System.Drawing.SystemIcons]::Information
    $icon.Text = 'CLI Update Hub'
    $icon.Visible = $true
    $icon.BalloonTipTitle = [string]$payload.title
    $icon.BalloonTipText = [string]$payload.message
    $icon.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::Info
    $icon.ShowBalloonTip(4000)
    Start-Sleep -Seconds 5
} finally {
    $icon.Visible = $false
    $icon.Dispose()
}
