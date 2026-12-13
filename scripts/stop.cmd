@echo off
chcp 65001 >nul
cd /d "%~dp0.."
set "APP_PORT=3000"
if defined PORT set "APP_PORT=%PORT%"
echo Stocks App — останавливаю сервер на порту %APP_PORT%...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$port = %APP_PORT%; $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if (-not $conn) { Write-Host ('Сервер не запущен: порт ' + $port + ' свободен.'); exit 2 }; $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue; if (-not $proc) { Write-Host 'Не удалось определить процесс сервера.'; exit 1 }; if ($proc.ProcessName -ne 'node') { Write-Host ('Порт ' + $port + ' занят процессом ' + $proc.ProcessName + ' (PID ' + $proc.Id + ') — не останавливаю.'); exit 1 }; Stop-Process -Id $proc.Id -Force; Write-Host ('Сервер остановлен (PID ' + $proc.Id + ').')"
echo.
pause
