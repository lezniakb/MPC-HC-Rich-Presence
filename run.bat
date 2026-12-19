@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "FORCE_UPDATE=0"
set "NO_UPDATE=0"
set "CONSOLE_MODE=0"

:parse_args
if "%~1"=="" goto after_args
if /I "%~1"=="--force-update" set "FORCE_UPDATE=1"
if /I "%~1"=="--no-update" set "NO_UPDATE=1"
if /I "%~1"=="--console" set "CONSOLE_MODE=1"
shift
goto parse_args
:after_args

:: Verify Node.js is available
where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js was not found in your PATH.
    echo Please install Node.js 20+ from https://nodejs.org/ and try again.
    pause
    exit /b 1
)

if not exist "logs" mkdir "logs" >nul 2>&1

:: Smart periodic npm dependency auto-update (at most once per 24h by default, skips if offline)
if "%NO_UPDATE%"=="0" (
    if "%FORCE_UPDATE%"=="1" (
        node "scripts\check-update.js" --force
    ) else (
        node "scripts\check-update.js"
    )

    if errorlevel 20 (
        echo [%DATE% %TIME%] Checking and updating npm dependencies... >> "logs\updater.log"
        if "%CONSOLE_MODE%"=="1" echo Checking and updating npm dependencies...
        call npm update --no-audit --no-fund >> "logs\updater.log" 2>&1
        node "scripts\check-update.js" --mark-updated
    ) else if errorlevel 10 (
        echo [%DATE% %TIME%] Installing missing npm dependencies... >> "logs\updater.log"
        if "%CONSOLE_MODE%"=="1" echo Installing missing npm dependencies...
        call npm install --no-audit --no-fund >> "logs\updater.log" 2>&1
        node "scripts\check-update.js" --mark-updated
    )
)

:: Launch app
if "%CONSOLE_MODE%"=="1" (
    echo Starting MPC-HC Discord RPC 2.0 in console mode...
    node "src\index.js" --console
) else (
    node "scripts\launch-hidden.js"
)

endlocal
exit /b 0
