# Registers Daymark with Windows for the folder this script is in. Safe to run again at any time.
#   powershell -ExecutionPolicy Bypass -File tools\install.ps1 [-NoLaunch] [-NoAdmin]
# Works in Windows PowerShell 5.1 and needs nothing installed.
[CmdletBinding()]
param([switch]$NoLaunch, [switch]$NoAdmin)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$app = Join-Path $root 'Daymark.exe'
$starter = Join-Path $PSScriptRoot 'ensure-server.vbs'
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'

# 1. Start with Windows, for this user. Needs no permission.
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (-not (Test-Path $run)) { New-Item -Path $run -Force | Out-Null }
Set-ItemProperty -Path $run -Name 'DaymarkLocalSyncServer' -Value ('"{0}" //B //NoLogo "{1}"' -f $wscript, $starter)

# 2. Shortcuts.
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) {
    if (-not $folder -or -not (Test-Path $folder)) { continue }
    $link = $shell.CreateShortcut((Join-Path $folder 'Daymark.lnk'))
    $link.TargetPath = $app
    $link.WorkingDirectory = $root
    $link.IconLocation = "$app,0"
    $link.Description = 'Daymark tasks, notes and diary'
    $link.Save()
}

# 3. An entry in "Installed apps", so it can be removed the normal way.
$version = (Get-Content (Join-Path $root 'version.txt') -ErrorAction SilentlyContinue | Select-Object -First 1)
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Daymark'
if (-not (Test-Path $entry)) { New-Item -Path $entry -Force | Out-Null }
$values = @{
    DisplayName = 'Daymark'; DisplayVersion = "$version"; Publisher = 'Michael Fedorovsky'; DisplayIcon = "$app,0"; InstallLocation = $root
    UninstallString = ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{0}"' -f (Join-Path $PSScriptRoot 'uninstall.ps1'))
}
foreach ($name in $values.Keys) { Set-ItemProperty -Path $entry -Name $name -Value $values[$name] }

# 4. What needs administrator rights: the phone may reach this PC, Windows keeps the port
#    free, and a task restarts the server if something stops it.
& (Join-Path $PSScriptRoot 'register-system.ps1') -Check
if ($LASTEXITCODE -ne 0 -and -not $NoAdmin) {
    $script = Join-Path $PSScriptRoot 'register-system.ps1'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -User "{1}"' -f $script, $user
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if ($admin) { & $script -User $user }
    else {
        Write-Host 'Windows asks once for permission: it lets your phone reach this PC and keeps sync running.'
        try { Start-Process powershell.exe -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -Wait }
        catch { Write-Host 'Permission was not given. Daymark works on this PC, but the phone may not reach it. Run gmark again to allow it.' }
    }
    & (Join-Path $PSScriptRoot 'register-system.ps1') -Check
    if ($LASTEXITCODE -ne 0) { Write-Host "Not every Windows setting could be made. Details: $root\logs\install.log" -ForegroundColor Yellow }
}

# 5. Start the server and wait until it answers.
Start-Process $wscript -ArgumentList ('//B //NoLogo "{0}" now' -f $starter)
$ready = $false
for ($attempt = 0; $attempt -lt 60 -and -not $ready; $attempt++) {
    try { $ready = (Invoke-RestMethod 'http://127.0.0.1:18780/api/health' -TimeoutSec 2).status -eq 'ready' } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $ready) { throw "The Daymark server did not start. See $root\logs\server.log" }
# 6. The address for agents in the cloud, only if it was switched on before ("daymark public on").
if (Test-Path (Join-Path $root 'data\public-address.json')) {
    $answer = & { $ErrorActionPreference = 'Continue'; & (Join-Path $PSScriptRoot 'daymark.cmd') public keep 2>&1 }
    if ($LASTEXITCODE -ne 0) { Write-Host "Agents in the cloud cannot connect yet. $answer" -ForegroundColor Yellow }
}
if (-not $NoLaunch) { Start-Process $app -WorkingDirectory $root }
Write-Host "Daymark $version is ready in $root"
$global:LASTEXITCODE = 0
