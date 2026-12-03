@echo off
rem Stop the ai_dialogue server on Windows (only the "python -m app.server" listening on port 8000).
setlocal
powershell -NoProfile -Command ^
  "$found = $false;" ^
  "foreach ($c in (Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue)) {" ^
  "  $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $c.OwningProcess);" ^
  "  if ($p -and $p.CommandLine -like '*app.server*') { Stop-Process -Id $c.OwningProcess -Force; $found = $true }" ^
  "};" ^
  "if ($found) { Write-Output 'Stopped the server.' } else { Write-Output 'The ai_dialogue server is not running.' }"
timeout /t 5
