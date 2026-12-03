@echo off
rem ai_dialogue launcher for Windows: double-click to start.
rem   1. check uv  2. uv sync  3. start the server  4. open http://localhost:8000 in the browser
rem Stop with Ctrl-C in this window, or double-click stop.bat.
setlocal
cd /d "%~dp0"
set "URL=http://localhost:8000/"

where uv >nul 2>nul
if errorlevel 1 (
  echo uv was not found. Install it with the command below, then double-click start.bat again.
  echo.
  echo   powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 ^| iex"
  echo.
  echo See "Setup" in README.md for details.
  pause
  exit /b 1
)

where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo Note: ffmpeg was not found. Voice input needs it:  winget install Gyan.FFmpeg
  echo       Text input works without it.
  echo.
)

rem If the server is already running, just open the browser.
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 '%URL%' | Out-Null; exit 0 } catch { exit 1 }"
if not errorlevel 1 (
  echo The server is already running on port 8000. Opening the browser.
  start "" "%URL%"
  exit /b 0
)

echo Installing dependencies (uv sync)...
uv sync
if errorlevel 1 (
  echo uv sync failed. Check the messages above.
  pause
  exit /b 1
)

rem Open the browser once the server answers (waits up to 2 minutes, in the background).
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 240; $i++) { try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 1 '%URL%' | Out-Null; Start-Process '%URL%'; break } catch { Start-Sleep -Milliseconds 500 } }"

echo Starting the server. Press Ctrl-C to stop.
echo.
uv run python -m app.server
pause
