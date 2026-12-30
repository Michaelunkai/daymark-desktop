@echo off
rem gmark - installs, updates or repairs Daymark. Double-click it, or type "gmark" in any terminal.
rem Works on a freshly installed Windows 10 or 11 and needs no other file.
setlocal
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
set "SCRIPT=%TEMP%\gmark-%RANDOM%%RANDOM%.ps1"
"%SystemRoot%\System32\curl.exe" --fail --location --silent --retry 3 --output "%SCRIPT%" "https://raw.githubusercontent.com/Michaelunkai/daymark-desktop/main/gmark.ps1"
if errorlevel 1 (
  rem No internet: use the copy next to this file, or the one in a Daymark folder on any drive.
  if exist "%~dp0gmark.ps1" copy /y "%~dp0gmark.ps1" "%SCRIPT%" >nul
  if not exist "%SCRIPT%" if exist "%LOCALAPPDATA%\Daymark\gmark.ps1" copy /y "%LOCALAPPDATA%\Daymark\gmark.ps1" "%SCRIPT%" >nul
  for %%D in (C D E F G H I J K) do if not exist "%SCRIPT%" if exist "%%D:\backup\windowsapps\installed\daymark\gmark.ps1" copy /y "%%D:\backup\windowsapps\installed\daymark\gmark.ps1" "%SCRIPT%" >nul
)
if not exist "%SCRIPT%" (
  echo gmark needs an internet connection the first time. Connect, then run it again.
  set "CODE=1"
  goto end
)
"%PS%" -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
set "CODE=%ERRORLEVEL%"
del "%SCRIPT%" >nul 2>&1
:end
rem Leave an error readable for a minute when started by double-click, but never wait for a key.
echo %CMDCMDLINE% | "%SystemRoot%\System32\find.exe" /i "%~nx0""" >nul && if not "%CODE%"=="0" "%SystemRoot%\System32\timeout.exe" /t 60 2>nul
exit /b %CODE%
