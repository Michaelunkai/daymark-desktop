# gmark - installs, updates or repairs Daymark on any Windows 10 or 11 PC, also a freshly installed one.
#
#   irm https://raw.githubusercontent.com/Michaelunkai/daymark-desktop/main/gmark.ps1 | iex
#
# It needs nothing installed and asks nothing. If this PC (or a drive in it) already holds a
# Daymark folder, that folder is used with all its tasks, settings and pairings. Otherwise the
# latest release is downloaded, checked and set up. Running it again updates or repairs.
#
# Options: -Folder PATH  install there    -NoLaunch  do not open the app
#          -Package ZIP  use a local package instead of downloading
#          -NoTailscale  do not install Tailscale (it lets the phone sync away from home)
[CmdletBinding()]
param([string]$Folder, [string]$Package, [switch]$NoLaunch, [switch]$NoTailscale)

function Invoke-Gmark {
    param([string]$Folder, [string]$Package, [switch]$NoLaunch, [switch]$NoTailscale)
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    # A fresh Windows blocks script files. This allows them in this window only, nothing stays changed.
    try { Set-ExecutionPolicy Bypass -Scope Process -Force } catch { }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $source = 'https://github.com/Michaelunkai/daymark-desktop/releases/latest/download'
    $system = Join-Path $env:SystemRoot 'System32'
    function Say([string]$text) { Write-Host "[gmark] $text" -ForegroundColor Cyan }

    if ($Folder -and -not (Test-Path ([IO.Path]::GetPathRoot([IO.Path]::GetFullPath($Folder))))) { throw "The drive for $Folder does not exist on this PC." }

    # 1. Where Daymark is, or where it goes. A folder that holds tasks always wins.
    $known = 'backup\windowsapps\installed\daymark'
    $places = @($Folder)
    $places += (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Daymark' -ErrorAction SilentlyContinue).InstallLocation
    $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -in 'Fixed', 'Removable' } | ForEach-Object { $_.RootDirectory.FullName })
    $places += $drives | ForEach-Object { Join-Path $_ $known }
    $places += Join-Path $env:LOCALAPPDATA 'Daymark'
    $places = @($places | Where-Object { $_ })
    $root = $Folder
    if (-not $root) { $root = $places | Where-Object { Test-Path (Join-Path $_ 'data\sync-state.json') } | Select-Object -First 1 }
    if (-not $root) { $root = Join-Path $env:LOCALAPPDATA 'Daymark' }
    $root = [IO.Path]::GetFullPath($root)
    $hasData = Test-Path (Join-Path $root 'data\sync-state.json')
    if ($hasData) { Say "Found your Daymark with its tasks in $root" } else { Say "Installing Daymark in $root" }

    # 2. The newest version, checked against its published fingerprint.
    $installed = Get-Content (Join-Path $root 'version.txt') -ErrorAction SilentlyContinue | Select-Object -First 1
    $temp = Join-Path ([IO.Path]::GetTempPath()) ('gmark-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Force -Path $temp | Out-Null
    try {
        $wanted = $null
        $expected = $null
        if ($Package) { $zip = (Resolve-Path $Package).Path }
        else {
            $zip = Join-Path $temp 'Daymark-Windows.zip'
            try {
                $answer = Invoke-WebRequest "$source/SHA256SUMS.txt" -UseBasicParsing -TimeoutSec 30
                $sums = $answer.Content
                if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
                $lines = @($sums -split "`r?`n")
                $wanted = $lines[0].Trim()
                $expected = ($lines | Where-Object { $_ -like '*Daymark-Windows.zip' } | Select-Object -First 1) -replace '\s.*$', ''
            } catch {
                if (-not $installed) { throw 'GitHub cannot be reached. Check the internet connection, then run gmark again.' }
                Say 'GitHub cannot be reached, so the installed version is only checked and repaired.'
            }
        }
        $complete = -not (@('Daymark.exe', 'Daymark Runtime.exe', 'resources\app.asar', 'tools\daymark-local-server.mjs', 'tools\core.mjs', 'dist\client\index.html') | Where-Object { -not (Test-Path (Join-Path $root $_)) })
        if ($Package -or ($wanted -and ($wanted -ne $installed -or -not $complete))) {
            if (-not $Package) {
                Say "Downloading Daymark $wanted"
                & (Join-Path $system 'curl.exe') --fail --location --silent --show-error --retry 5 --retry-delay 2 --output $zip "$source/Daymark-Windows.zip"
                if ($LASTEXITCODE -ne 0) { throw 'The download did not finish. Run gmark again.' }
                if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $expected) { throw 'The download is damaged. Run gmark again.' }
            }
            & (Join-Path $system 'tar.exe') -x -f $zip -C $temp
            if ($LASTEXITCODE -ne 0) { throw 'The package could not be unpacked.' }
            $new = Join-Path $temp 'Daymark'
            if (-not (Test-Path (Join-Path $new 'Daymark Runtime.exe'))) { throw 'The package is incomplete.' }

            # 3. Replace the program. Tasks (data), window settings (UserData) and keys (signing) are never touched.
            $stop = Join-Path $new 'tools\stop.ps1'
            if (Test-Path $root) {
                New-Item -ItemType Directory -Force -Path (Join-Path $root 'tools') | Out-Null
                Copy-Item $stop (Join-Path $root 'tools\stop.ps1') -Force
                & (Join-Path $root 'tools\stop.ps1')
                if ($hasData) {
                    $copies = Join-Path $root 'data\before-update'
                    New-Item -ItemType Directory -Force -Path $copies | Out-Null
                    Copy-Item (Join-Path $root 'data\sync-state.json') (Join-Path $copies ('{0}-{1}.json' -f $(if ($installed) { $installed } else { 'old' }), (Get-Date -Format 'yyyyMMdd-HHmmss')))
                    Get-ChildItem $copies -Filter *.json | Sort-Object LastWriteTime -Descending | Select-Object -Skip 5 | Remove-Item -Force
                }
            }
            New-Item -ItemType Directory -Force -Path $root | Out-Null
            & (Join-Path $system 'robocopy.exe') $new $root /E /R:5 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
            if ($LASTEXITCODE -ge 8) { throw "Some files in $root could not be replaced. Close Daymark and run gmark again." }
            # Then drop what an older version left in the folders that hold only the program.
            foreach ($part in 'dist', 'resources', 'locales') { & (Join-Path $system 'robocopy.exe') (Join-Path $new $part) (Join-Path $root $part) /MIR /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null }
            # The phone app refuses older screens, and the server keeps a spare copy of them.
            Remove-Item (Join-Path $root 'data\client-mirror') -Recurse -Force -ErrorAction SilentlyContinue
        } else { Say "Daymark $installed is already the newest version." }

        # 4. "gmark" and "daymark" (tasks from a terminal or an AI agent) work in every terminal from now on.
        $bin = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps'
        if (Test-Path $bin) {
            Copy-Item (Join-Path $root 'gmark.cmd') (Join-Path $bin 'gmark.cmd') -Force -ErrorAction SilentlyContinue
            $target = $root
            if ($root.StartsWith("$env:LOCALAPPDATA\", [StringComparison]::OrdinalIgnoreCase)) { $target = '%LOCALAPPDATA%' + $root.Substring($env:LOCALAPPDATA.Length) }
            Set-Content -Path (Join-Path $bin 'daymark.cmd') -Encoding Ascii -ErrorAction SilentlyContinue -Value ('@"{0}\tools\daymark.cmd" %*' -f $target)
        }

        # 5. Tailscale carries the sync when the phone is not at home.
        if (-not $NoTailscale -and -not (Get-Command tailscale.exe -ErrorAction SilentlyContinue) -and -not (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe")) {
            $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
            if ($winget) {
                Say 'Installing Tailscale, so the phone can sync from anywhere'
                & $winget.Source install --id Tailscale.Tailscale --exact --silent --accept-package-agreements --accept-source-agreements --disable-interactivity | Out-Null
            }
        }

        # 6. Register with Windows, start the server and open the app.
        & (Join-Path $root 'tools\install.ps1') -NoLaunch:$NoLaunch
        if (-not $hasData) {
            Say 'This PC had no tasks yet. To bring yours: in Daymark open Settings, then "Connect a phone", and scan the code with the phone. The phone then sends everything to this PC.'
        }
    } finally {
        Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

try { Invoke-Gmark -Folder $Folder -Package $Package -NoLaunch:$NoLaunch -NoTailscale:$NoTailscale; $global:LASTEXITCODE = 0 }
catch { Write-Host "[gmark] $($_.Exception.Message)" -ForegroundColor Red; $global:LASTEXITCODE = 1 }
# Started as a file, report the result to the caller. Started with "irm | iex", leave the window open.
if ($MyInvocation.MyCommand.Path) { exit $global:LASTEXITCODE }
