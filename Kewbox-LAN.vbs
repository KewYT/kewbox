' Start Kewbox reachable from the phone over home Wi-Fi (plain HTTP - use only at home). No console window.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\kewbox.ps1"" start -Lan", 0, False
