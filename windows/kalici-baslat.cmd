@echo off
rem Ucretsiz Yonlendirici - gorunur, kalici pencerede baslatir.
rem Bu pencere acik kaldigi surece yonlendirici calisir; hicbir Claude/ajan oturumuna bagli degildir.
rem Istek kaydi: %USERPROFILE%\.ucretsiz-yonlendirici\logs\istekler.jsonl
chcp 65001 >nul
title Ucretsiz Yonlendirici (43100) - kapatma
cd /d "%~dp0.."
rem Ayar ve kayit %USERPROFILE%\.ucretsiz-yonlendirici altinda: Claude masaustu uygulamasi %APPDATA%'yi
rem kendine ozel sanal kopya olarak gordugu icin oradaki ayar baska pencerelerden gorunmuyor.
set "AYAR=%USERPROFILE%\.ucretsiz-yonlendirici\yonlendirici.json"
set "NODE=C:\Program Files\nodejs\node.exe"
if not exist "%NODE%" set "NODE=node"
:dongu
echo [%date% %time%] yonlendirici basliyor... ayar: %AYAR%
"%NODE%" src\sunucu.mjs --config "%AYAR%"
echo [%date% %time%] yonlendirici kapandi (kod %errorlevel%). 5 sn sonra yeniden baslatiliyor...
timeout /t 5 /nobreak >nul
goto dongu
