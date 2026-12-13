' Ucretsiz Yonlendirici baslatici (Windows).
' Sunucu calismiyorsa pencere acmadan arka planda baslatir, sonra kontrol arayuzunu tarayicida acar.
Option Explicit
Dim sh, fso, depo, ayarDizini, ayar, log, adres, i
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
depo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
' Ayar %USERPROFILE%\.ucretsiz-yonlendirici altinda (kalici-baslat.cmd ile ayni yer; %APPDATA% bazi uygulamalarda sanal).
ayarDizini = sh.ExpandEnvironmentStrings("%USERPROFILE%") & "\.ucretsiz-yonlendirici"
If Not fso.FolderExists(ayarDizini) Then fso.CreateFolder ayarDizini
ayar = ayarDizini & "\yonlendirici.json"
log = ayarDizini & "\sunucu.log"
adres = "http://127.0.0.1:43100"

Function Calisiyor()
  On Error Resume Next
  Dim h
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  h.setTimeouts 1000, 1000, 1000, 1000
  h.open "GET", adres & "/saglik", False
  h.send
  Calisiyor = (Err.Number = 0 And h.status = 200)
  Err.Clear
End Function

If Not Calisiyor() Then
  sh.Run "cmd /c node """ & depo & "\src\sunucu.mjs"" --config """ & ayar & """ --olustur > """ & log & """ 2>&1", 0, False
  For i = 1 To 40
    WScript.Sleep 250
    If Calisiyor() Then Exit For
  Next
  If Not Calisiyor() Then
    MsgBox "Yonlendirici baslatilamadi. Node.js 20+ kurulu mu? Ayrinti: " & log, 48, "Ucretsiz Yonlendirici"
    WScript.Quit 1
  End If
End If
sh.Run adres & "/", 1, False
