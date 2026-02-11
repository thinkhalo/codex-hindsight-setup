$ErrorActionPreference = 'Stop'
$taskName = 'Codex-Hindsight-Capture'
$scriptPath = Join-Path $env:USERPROFILE '.codex\hooks\hindsight\start-codex-hindsight-capture.ps1'
if (!(Test-Path $scriptPath)) { throw "Missing startup script: $scriptPath" }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-ExecutionPolicy Bypass -File `"$scriptPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "Scheduled task configured: $taskName"

