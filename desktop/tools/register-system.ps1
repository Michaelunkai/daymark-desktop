# The part of the installation that needs administrator rights. -Check only reports
# (exit code 0 = everything is in place).
param([string]$User, [switch]$Check)
$root = Split-Path -Parent $PSScriptRoot
$runtime = Join-Path $root 'Daymark Runtime.exe'
$ruleName = 'Daymark sync (phone access)'
$taskName = 'DaymarkLocalSyncServer'
$port = 18780
$starter = Join-Path $PSScriptRoot 'ensure-server.vbs'
# Tasks of earlier versions. Their scripts no longer exist, so they could only fail or flash a window.
$oldTasks = 'DaymarkServerKeepAlive', 'DaymarkGuard', 'DaymarkSyncHealth', 'DaymarkSyncWatchdog', 'DaymarkSnap'

function Test-Firewall {
    $rule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Allow' }
    if (-not $rule) { return $false }
    return @($rule | Get-NetFirewallApplicationFilter | Where-Object { $_.Program -eq $runtime }).Count -gt 0
}
function Test-Port { return ((netsh int ipv4 show excludedportrange protocol=tcp) -join "`n") -match "(?m)^\s*$port\s+$port\s+\*" }
function Test-Task {
    $task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    # Not whether it is enabled: the server turns it on again by itself, without asking for permission.
    # Priority 7, the default for tasks, would make sync slow on a busy PC after every sign-in.
    return [bool]($task -and "$($task.Actions[0].Arguments)" -like "*$starter*" -and $task.Settings.Priority -eq 5 -and @($task.Triggers | Where-Object { $_.Repetition.Interval -eq 'PT1M' }).Count -eq 1 -and @($task.Triggers | Where-Object { $_.Repetition.Interval -eq 'PT10M' }).Count -eq 1)
}
function Get-OldTask { return @(Get-ScheduledTask -TaskName $oldTasks -ErrorAction SilentlyContinue) }
if ($Check) {
    if ((Test-Firewall) -and (Test-Port) -and (Test-Task) -and (Get-OldTask).Count -eq 0) { exit 0 }
    exit 1
}

$ErrorActionPreference = 'Continue'
$log = Join-Path $root 'logs\install.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null
function Write-Step([string]$text) { "$(Get-Date -Format s) $text" | Add-Content -Path $log }

if (-not (Test-Firewall)) {
    Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    # Home network and Tailscale only; never addresses from the internet.
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -Program $runtime -Profile Any -RemoteAddress LocalSubnet, '100.64.0.0/10', 'fd7a:115c:a1e0::/48' | Out-Null
    Write-Step $(if (Test-Firewall) { 'firewall rule added' } else { 'FIREWALL RULE NOT ADDED' })
}
if (-not (Test-Port)) {
    # Windows (Hyper-V) may otherwise reserve this port for itself at any start.
    $nat = Get-Service winnat -ErrorAction SilentlyContinue
    $wasRunning = $nat -and $nat.Status -eq 'Running'
    $answer = netsh int ipv4 add excludedportrange protocol=tcp startport=$port numberofports=1 store=persistent
    if (-not (Test-Port) -and $wasRunning) {
        Stop-Service winnat -Force -ErrorAction SilentlyContinue
        $answer = netsh int ipv4 add excludedportrange protocol=tcp startport=$port numberofports=1 store=persistent
        Start-Service winnat -ErrorAction SilentlyContinue
    }
    Write-Step "port reservation: $($answer -join ' ')"
}
if (-not (Test-Task)) {
    if (-not $User) { $User = [Security.Principal.WindowsIdentity]::GetCurrent().Name }
    $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'System32\wscript.exe') -Argument ('//B //NoLogo "{0}" now' -f $starter)
    # At logon, and a cheap check every ten minutes that ends at once while the server runs.
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $User
    # The first ten minutes every minute: the drive with Daymark may come up later than the sign-in.
    $logon.Repetition = (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Minutes 10)).Repetition
    $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 10)
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -Priority 5
    $who = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $logon, $repeat -Settings $settings -Principal $who -Force | Out-Null
    Write-Step $(if (Test-Task) { 'task registered' } else { 'TASK NOT REGISTERED' })
}
foreach ($old in Get-OldTask) { $old | Unregister-ScheduledTask -Confirm:$false; Write-Step "old task removed: $($old.TaskName)" }
if ((Test-Firewall) -and (Test-Port) -and (Test-Task) -and (Get-OldTask).Count -eq 0) { exit 0 }
Write-Step "not complete: $($Error | Select-Object -First 3 | ForEach-Object { $_.Exception.Message })"
exit 1
