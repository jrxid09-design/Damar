@echo off
rem Damar canonical daemon (Cybersec DCD patrol loop + Otomasi brief service).
rem Loopback only: Core reads its projections at 127.0.0.1:3000.
setlocal
cd /d "%~dp0.."
if not defined HOST set HOST=127.0.0.1
if not defined PORT set PORT=3000
set DAMAR_NO_BANNER=1
if not exist "%LOCALAPPDATA%\DAMAR\logs" mkdir "%LOCALAPPDATA%\DAMAR\logs"
"C:\Program Files\nodejs\node.exe" --use-system-ca src\server.js >> "%LOCALAPPDATA%\DAMAR\logs\daemon.log" 2>&1
endlocal
