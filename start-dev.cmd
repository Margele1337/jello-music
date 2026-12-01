@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [Jello Dev] Node.js ^>= 20.19.0 not found in PATH.
  pause
  exit /b 1
)

node tools\dev.mjs %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [Jello Dev] Dev environment exited with code %EXIT_CODE%.
  if "%~1"=="" pause
)

exit /b %EXIT_CODE%
