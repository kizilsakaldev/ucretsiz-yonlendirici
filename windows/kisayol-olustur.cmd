@echo off
rem Cift tikla: masaustune "Ucretsiz Yonlendirici" kisayolunu olusturur.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0kisayol-olustur.ps1" %*
pause
