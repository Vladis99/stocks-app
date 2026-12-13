@echo off
chcp 65001 >nul
cd /d "%~dp0.."
echo Stocks App — запускаю сервер (окно можно свернуть)...
echo Остановить: stop.cmd, Ctrl+C или просто закрыть это окно.
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:3000"
node src\server.js
pause
