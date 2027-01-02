@echo off
rem Ruru Chess: starts the local server and opens the program in its own window.
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || goto nonode
node -e "process.exit(+process.versions.node.split('.')[0] >= 24 ? 0 : 1)" || goto nonode
if not exist node_modules (
  echo First start: installing packages...
  call npm install
)
if not exist dist\web\index.html (
  echo Building the interface...
  call npm run build
)
node src\server\main.ts --open
exit /b

:nonode
echo.
echo Ruru Chess needs Node.js 24 or newer (free): https://nodejs.org
echo Install it (the LTS version) and open Ruru Chess again.
echo.
start "" https://nodejs.org/
pause
exit /b 1
