@echo off
chcp 65001 >nul
cd /d "%~dp0.."

set "APP_PORT=3000"
if defined PORT set "APP_PORT=%PORT%"

rem уже запущен? — просто откроем браузер
powershell -NoProfile -Command "$c = Get-NetTCPConnection -LocalPort %APP_PORT% -State Listen -ErrorAction SilentlyContinue; if ($c) { exit 0 } else { exit 1 }"
if %ERRORLEVEL% EQU 0 (
  echo Stocks App уже запущен на порту %APP_PORT% — открываю браузер.
  start "" http://127.0.0.1:%APP_PORT%
  timeout /t 3 /nobreak >nul
  exit /b 0
)

if not exist "logs" mkdir "logs"
echo Stocks App — запускаю сервер в ФОНОВОМ режиме (это окно можно закрыть)...
powershell -NoProfile -Command "Start-Process -FilePath 'node' -ArgumentList 'src\server.js' -WorkingDirectory '%CD%' -WindowStyle Hidden -RedirectStandardOutput 'logs\server.out.log' -RedirectStandardError 'logs\server.err.log'"
timeout /t 2 /nobreak >nul
start "" http://127.0.0.1:%APP_PORT%
echo.
echo Сервер работает в фоне. Окно можно закрыть — сервер продолжит работать.
echo Логи:            logs\server.out.log, logs\server.err.log
echo Остановить:      stop.cmd
timeout /t 5 /nobreak >nul
