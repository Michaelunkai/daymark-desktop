' Runs the Daymark sync server without a window and starts it again if it ever ends.
' Ends itself when another copy already keeps a server running.
' Uses the runtime that comes with Daymark, so nothing else has to be installed.
Option Explicit
Dim files, shell, root, env, runtime
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = files.GetParentFolderName(files.GetParentFolderName(WScript.ScriptFullName))
runtime = root & "\Daymark Runtime.exe"
Set env = shell.Environment("PROCESS")
env("ELECTRON_RUN_AS_NODE") = "1"
env("NODE_OPTIONS") = ""
shell.CurrentDirectory = root
Do While files.FileExists(runtime)
  shell.Run """" & runtime & """ --max-old-space-size=256 """ & root & "\tools\daymark-local-server.mjs""", 0, True
  WScript.Sleep 3000
  If ServerAnswers() Then Exit Do
Loop

Function ServerAnswers()
  Dim request
  ServerAnswers = False
  On Error Resume Next
  Set request = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  request.setTimeouts 2000, 2000, 3000, 3000
  request.Open "GET", "http://127.0.0.1:18780/api/health", False
  request.Send
  If Err.Number = 0 Then ServerAnswers = (request.Status = 200)
End Function
