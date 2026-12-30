@echo off
rem "daymark": use Daymark from a terminal or an AI agent. "daymark help" lists the commands.
setlocal
set "ELECTRON_RUN_AS_NODE=1"
set "NODE_OPTIONS="
"%~dp0..\Daymark Runtime.exe" "%~dp0daymark.mjs" %*
