# Removes Daymark from Windows. Your tasks stay in the "data" folder unless you delete it yourself.
$root = Split-Path -Parent $PSScriptRoot
if (Test-Path (Join-Path $root 'data\public-address.json')) { & (Join-Path $PSScriptRoot 'daymark.cmd') public off 2>&1 | Out-Null }
& (Join-Path $PSScriptRoot 'stop.ps1')
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'DaymarkLocalSyncServer' -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Daymark' -Recurse -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Classes\daymark' -Recurse -ErrorAction SilentlyContinue
foreach ($name in 'gmark.cmd', 'daymark.cmd') { Remove-Item (Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\$name") -ErrorAction SilentlyContinue }
foreach ($folder in [Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop')) { Remove-Item (Join-Path $folder 'Daymark.lnk') -ErrorAction SilentlyContinue }
$command = "Unregister-ScheduledTask -TaskName DaymarkLocalSyncServer -Confirm:`$false -ErrorAction SilentlyContinue; Get-NetFirewallRule -DisplayName 'Daymark sync (phone access)' -ErrorAction SilentlyContinue | Remove-NetFirewallRule; netsh int ipv4 delete excludedportrange protocol=tcp startport=18780 numberofports=1"
try { Start-Process powershell.exe -ArgumentList ('-NoProfile -Command "{0}"' -f $command) -Verb RunAs -WindowStyle Hidden -Wait } catch { }
Add-Type -AssemblyName System.Windows.Forms
[void][Windows.Forms.MessageBox]::Show("Daymark was removed from Windows. Your tasks are still in:`n$root\data`n`nDelete the folder if you no longer need them.", 'Daymark')
Start-Process explorer.exe $root
