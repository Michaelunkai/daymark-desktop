' Runs the Daymark sync server without a window and starts it again if it ever ends.
' Uses the runtime that comes with Daymark, so nothing else has to be installed.
Option Explicit
Dim files, shell, root, env, runtime
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = files.GetParentFolderName(files.GetParentFolderName(WScript.ScriptFullName))
runtime = root & "\Daymark Runtime.exe"
Set env = shell.Environment("PROCESS")
env("ELECTRON_RUN_AS_NODE") = "1"
env("DAYMARK_NO_CHILDREN") = "1"
env("NODE_OPTIONS") = ""
shell.CurrentDirectory = root
Do While files.FileExists(runtime)
  shell.Run """" & runtime & """ --max-old-space-size=256 """ & root & "\tools\daymark-local-server.mjs""", 0, True
  WScript.Sleep 3000
Loop
