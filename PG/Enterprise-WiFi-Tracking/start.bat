@echo off
title QR Attendance Server
cd /d "%~dp0"

rem ---- Run as Administrator (needed once to open the firewall port) ----
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)

rem ---- Manager login (change the password if you like, 12+ characters) ----
if "%ADMIN_USER%"=="" set ADMIN_USER=abdo
if "%ADMIN_PASSWORD%"=="" set ADMIN_PASSWORD=abdoabdo1234

rem ---- Install libraries automatically (and repair them if they were built for another Node version) ----
if exist node_modules (
  node -e "new (require('better-sqlite3'))(':memory:')" >nul 2>&1
  if errorlevel 1 rmdir /s /q node_modules
)
if not exist node_modules call npm install

echo.
echo Starting server... wait for the line "[TUNNEL] Ready" then open:
echo     http://localhost:3000/admin-qr
echo.
call npm start
pause
