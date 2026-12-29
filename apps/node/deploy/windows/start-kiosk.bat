@echo off
setlocal
set "DISPLAY_ID=optiplex-main"
set "SERVER_URL=http://localhost:3000"

echo Waiting for Signage Server at %SERVER_URL% ...
:waitloop
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri '%SERVER_URL%/api/system/status' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if %errorlevel% neq 0 (
    timeout /t 3 /nobreak >nul
    goto waitloop
)

echo Server is up! Launching kiosk display...

set "CHROME_EXE=C:\Program Files\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
if not exist "%CHROME_EXE%" set "CHROME_EXE=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

start "" "%CHROME_EXE%" --kiosk --noerrdialogs --disable-infobars --disable-session-crashed-bubble --autoplay-policy=no-user-gesture-required "%SERVER_URL%/display.html?id=%DISPLAY_ID%"
