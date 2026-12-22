@echo off
setlocal
cd /d "%~dp0app" || exit /b 1
set "PATH=%CD%\.cache\venv\Scripts;%USERPROFILE%\AppData\Local\hermes\node;%PATH%"
start "" /b node.exe scripts\desktop.mjs
if errorlevel 1 pause
