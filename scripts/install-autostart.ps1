# Damar autostart (Owner logon, Session 1, RunLevel Limited - never elevated,
# so Explorer drag-and-drop into the Notch keeps working).
# One task, two actions:
#   1. Presence GUI via the exact Owner shortcut command; it starts Core on
#      the single port 29623 if needed and Presence rebinds by itself
#      (never pin --session).
#   2. Canonical daemon (Cybersec patrol + Otomasi) on loopback 3000.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1 [-RepoRoot C:\Workspace\Damar]
param([string]$RepoRoot = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$node = 'C:\Program Files\nodejs\node.exe'
$presence = New-ScheduledTaskAction -Execute $node `
  -Argument ('"' + (Join-Path $RepoRoot 'apps\desktop\release\damar.cjs') + '" presence') `
  -WorkingDirectory (Join-Path $RepoRoot 'apps\desktop')
$daemon = New-ScheduledTaskAction -Execute (Join-Path $RepoRoot 'scripts\damar-daemon.cmd') `
  -WorkingDirectory $RepoRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$trigger.Delay = 'PT20S'
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 0) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName 'DamarAutoStart' -Action @($presence, $daemon) -Trigger $trigger `
  -Principal $principal -Settings $settings -Force | Out-Null
Write-Output 'DamarAutoStart registered (logon, Session 1, Limited)'
