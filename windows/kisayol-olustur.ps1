# Masaustune "Ucretsiz Yonlendirici" kisayolu olusturur (ya da -Kaldir ile siler).
param([switch]$Kaldir)
$masaustu = [Environment]::GetFolderPath("Desktop")
$lnk = Join-Path $masaustu "Ucretsiz Yonlendirici.lnk"
if ($Kaldir) { if (Test-Path $lnk) { Remove-Item $lnk }; Write-Host "Kisayol kaldirildi."; return }
$vbs = Join-Path $PSScriptRoot "baslat.vbs"
$k = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$k.TargetPath = "$env:WINDIR\System32\wscript.exe"
$k.Arguments = "`"$vbs`""
$k.WorkingDirectory = Split-Path $PSScriptRoot -Parent
$k.IconLocation = "$env:WINDIR\System32\shell32.dll,13"
$k.Description = "Ucretsiz Yonlendirici: sunucuyu baslatir ve kontrol arayuzunu acar"
$k.Save()
Write-Host "Kisayol olusturuldu: $lnk"
