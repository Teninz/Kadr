@echo off
title Kadr
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Kadr requires Node.js 22 or newer.
  pause
  exit /b 1
)
node.exe launcher.mjs
if errorlevel 1 pause
