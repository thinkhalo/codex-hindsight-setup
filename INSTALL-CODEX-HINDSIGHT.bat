@echo off
setlocal EnableExtensions EnableDelayedExpansion

title Codex + Hindsight One-Click Setup

set "SCRIPT_DIR=%~dp0"
set "HINDSIGHT_URL=http://34.174.13.163:8888/mcp/claude-code/"
set "TARGET_DIR=%USERPROFILE%\.codex\hooks\hindsight"
set "LOG=%USERPROFILE%\codex-hindsight-setup.log"

echo ============================================================
echo Codex + Hindsight bootstrap starting...
echo Log: %LOG%
echo ============================================================
echo [%DATE% %TIME%] Starting setup > "%LOG%"

call :ensure_winget || goto :fail

call :ensure_tool node "OpenJS.NodeJS.LTS" "Node.js LTS"
set "PATH=%PATH%;%ProgramFiles%\nodejs;%ProgramFiles(x86)%\nodejs;%APPDATA%\npm"

call :ensure_tool npm "OpenJS.NodeJS.LTS" "npm"
call :ensure_tool git "Git.Git" "Git"

call :ensure_codex
call :configure_hindsight_mcp
call :deploy_hindsight_files
call :install_task
call :start_capture

echo.
echo Setup completed.
echo - Codex CLI installed
echo - Hindsight MCP configured
echo - Smart capture scripts deployed
echo - Scheduled task installed and started
echo.
echo Files installed under: %TARGET_DIR%
echo This window can be closed.
echo [%DATE% %TIME%] Setup completed >> "%LOG%"
exit /b 0

:ensure_winget
where winget >nul 2>nul
if %ERRORLEVEL% EQU 0 (
  exit /b 0
)
echo winget is required but not found. Please install App Installer from Microsoft Store.
echo [%DATE% %TIME%] ERROR: winget not found >> "%LOG%"
exit /b 1

:ensure_tool
set "EXE=%~1"
set "PKG=%~2"
set "NICE=%~3"

where %EXE% >nul 2>nul
if %ERRORLEVEL% EQU 0 (
  echo %NICE% already present.
  echo [%DATE% %TIME%] %NICE% already present >> "%LOG%"
  exit /b 0
)

echo Installing %NICE% via winget...
echo [%DATE% %TIME%] Installing %NICE% (%PKG%) >> "%LOG%"
winget install --id %PKG% --silent --accept-source-agreements --accept-package-agreements >> "%LOG%" 2>&1
if %ERRORLEVEL% NEQ 0 (
  echo WARNING: %NICE% install returned non-zero. Continuing...
  echo [%DATE% %TIME%] WARNING: %NICE% install non-zero >> "%LOG%"
) else (
  echo %NICE% installed.
  echo [%DATE% %TIME%] %NICE% installed >> "%LOG%"
)
exit /b 0

:ensure_codex
where codex >nul 2>nul
if %ERRORLEVEL% EQU 0 (
  echo Codex already present.
  echo [%DATE% %TIME%] Codex already present >> "%LOG%"
  exit /b 0
)

echo Installing Codex CLI via npm...
echo [%DATE% %TIME%] Installing Codex via npm >> "%LOG%"
call npm install -g @openai/codex >> "%LOG%" 2>&1
if %ERRORLEVEL% NEQ 0 (
  echo ERROR: Failed to install Codex.
  echo [%DATE% %TIME%] ERROR: npm install -g @openai/codex failed >> "%LOG%"
  goto :fail
)
echo Codex installed.
echo [%DATE% %TIME%] Codex installed >> "%LOG%"
exit /b 0

:configure_hindsight_mcp
echo Configuring Hindsight MCP server in Codex...
echo [%DATE% %TIME%] Configuring Hindsight MCP >> "%LOG%"

call codex mcp add hindsight --url %HINDSIGHT_URL% >> "%LOG%" 2>&1
if %ERRORLEVEL% NEQ 0 (
  echo Hindsight MCP add returned non-zero. It may already exist; continuing.
  echo [%DATE% %TIME%] WARNING: codex mcp add returned non-zero >> "%LOG%"
) else (
  echo Hindsight MCP configured.
  echo [%DATE% %TIME%] Hindsight MCP configured >> "%LOG%"
)
exit /b 0

:deploy_hindsight_files
echo Deploying Hindsight smart-capture scripts...
echo [%DATE% %TIME%] Deploying scripts to %TARGET_DIR% >> "%LOG%"

if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%" >> "%LOG%" 2>&1

copy /Y "%SCRIPT_DIR%codex-hindsight-capture.js" "%TARGET_DIR%\codex-hindsight-capture.js" >nul
if %ERRORLEVEL% NEQ 0 goto :copy_fail
copy /Y "%SCRIPT_DIR%start-codex-hindsight-capture.ps1" "%TARGET_DIR%\start-codex-hindsight-capture.ps1" >nul
if %ERRORLEVEL% NEQ 0 goto :copy_fail
copy /Y "%SCRIPT_DIR%start-codex-hindsight-capture.bat" "%TARGET_DIR%\start-codex-hindsight-capture.bat" >nul
if %ERRORLEVEL% NEQ 0 goto :copy_fail
copy /Y "%SCRIPT_DIR%install-codex-hindsight-task.ps1" "%TARGET_DIR%\install-codex-hindsight-task.ps1" >nul
if %ERRORLEVEL% NEQ 0 goto :copy_fail

echo Scripts deployed.
echo [%DATE% %TIME%] Scripts deployed >> "%LOG%"
exit /b 0

:copy_fail
echo ERROR: Failed to copy one or more hindsight files.
echo [%DATE% %TIME%] ERROR: file deployment failed >> "%LOG%"
goto :fail

:install_task
echo Installing scheduled task...
echo [%DATE% %TIME%] Installing scheduled task >> "%LOG%"
powershell -ExecutionPolicy Bypass -File "%TARGET_DIR%\install-codex-hindsight-task.ps1" >> "%LOG%" 2>&1
if %ERRORLEVEL% NEQ 0 (
  echo ERROR: Scheduled task installation failed.
  echo [%DATE% %TIME%] ERROR: scheduled task install failed >> "%LOG%"
  goto :fail
)
echo Scheduled task installed.
exit /b 0

:start_capture
echo Starting capture daemon...
echo [%DATE% %TIME%] Starting daemon >> "%LOG%"
powershell -ExecutionPolicy Bypass -File "%TARGET_DIR%\start-codex-hindsight-capture.ps1" >> "%LOG%" 2>&1
if %ERRORLEVEL% NEQ 0 (
  echo WARNING: Start daemon returned non-zero. Task is still installed and will run at logon.
  echo [%DATE% %TIME%] WARNING: daemon start returned non-zero >> "%LOG%"
) else (
  echo Capture daemon started.
  echo [%DATE% %TIME%] Daemon started >> "%LOG%"
)
exit /b 0

:fail
echo.
echo Setup failed. See log: %LOG%
echo.
echo [%DATE% %TIME%] Setup failed >> "%LOG%"
exit /b 1
