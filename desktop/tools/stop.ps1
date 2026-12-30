# Stops the Daymark window and server that run from this folder, and nothing else.
$root = (Split-Path -Parent $PSScriptRoot).TrimEnd('\')
$all = Get-CimInstance Win32_Process
$mine = $all | Where-Object {
    ($_.ExecutablePath -and $_.ExecutablePath.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) -or
    ($_.Name -in 'wscript.exe', 'cmd.exe', 'node.exe' -and $_.CommandLine -and $_.CommandLine.IndexOf("$root\tools\", [StringComparison]::OrdinalIgnoreCase) -ge 0)
}
# The restarter first, or it would start the server again.
$mine | Sort-Object { if ($_.Name -eq 'wscript.exe') { 0 } elseif ($_.Name -eq 'cmd.exe') { 1 } else { 2 } } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    $left = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase) }
    if (-not $left) { break }
    Start-Sleep -Milliseconds 250
}
