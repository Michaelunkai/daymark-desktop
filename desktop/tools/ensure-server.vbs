' Starts the Daymark sync server unless it already runs. Harmless to call at any time.
' Started at logon (then it waits, so the scheduled task can go first), by the task
' that checks every few minutes, and by the app ("now").
Option Explicit
Dim files, shell, here, service, running, request
If WScript.Arguments.Count = 0 Then WScript.Sleep 20000
Set files = CreateObject("Scripting.FileSystemObject")
here = files.GetParentFolderName(WScript.ScriptFullName)
On Error Resume Next
Set request = CreateObject("MSXML2.ServerXMLHTTP.6.0")
request.setTimeouts 2000, 2000, 3000, 3000
request.Open "GET", "http://127.0.0.1:18780/api/health", False
request.Send
If Err.Number = 0 Then
  If request.Status = 200 Then WScript.Quit 0
End If
Err.Clear
Set service = GetObject("winmgmts:\\.\root\cimv2")
Set running = service.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name='wscript.exe' AND CommandLine LIKE '%start-server-hidden.vbs%'")
If running.Count > 0 Then WScript.Quit 0
On Error GoTo 0
Set shell = CreateObject("WScript.Shell")
shell.Run "wscript.exe //B //NoLogo """ & here & "\start-server-hidden.vbs""", 0, False
