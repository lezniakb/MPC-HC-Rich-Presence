@echo off
setlocal EnableExtensions
title MPC-HC Discord RPC 2.0 - Dependency Updater
cd /d "%~dp0"

echo ========================================================
echo   MPC-HC Discord RPC 2.0 - NPM Dependency Updater
echo ========================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js was not found in your PATH.
    pause
    exit /b 1
)

echo Checking npm registry and updating packages...
echo.
call npm update --no-audit --no-fund
if errorlevel 1 (
    echo.
    echo [WARN] Update encountered an issue. Make sure you are connected to the internet.
) else (
    node "scripts\check-update.js" --mark-updated
    echo.
    echo [OK] Dependencies are up to date!
    echo If MPC-HC Discord RPC is currently running, restart it from the tray to load updated packages.
)

echo.
pause
endlocal
exit /b 0
