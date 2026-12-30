Option Explicit
Dim files, shell, root, nodeFile, reader, nodePath, command, result
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
root = files.GetParentFolderName(WScript.ScriptFullName)
nodeFile = files.BuildPath(root, ".runtime\node-path.txt")
If Not files.FileExists(nodeFile) Then
    MsgBox "Run configure.cmd and save your sessions first.", vbInformation, "SteamFarm"
    WScript.Quit 1
End If
Set reader = files.OpenTextFile(nodeFile, 1)
nodePath = Trim(reader.ReadAll)
reader.Close
If Not files.FileExists(nodePath) Then
    MsgBox "Node.js moved or is missing. Run configure.cmd from a terminal with Node.js available.", vbExclamation, "SteamFarm"
    WScript.Quit 1
End If
shell.CurrentDirectory = root
command = Chr(34) & nodePath & Chr(34) & " " & Chr(34) & files.BuildPath(root, "src\launch.js") & Chr(34) & " start"
result = shell.Run(command, 0, True)
If result <> 0 Then
    MsgBox "Background start failed. Run configure.cmd to save sessions, or check .runtime\worker.log and status.cmd.", vbExclamation, "SteamFarm"
End If
WScript.Quit result
