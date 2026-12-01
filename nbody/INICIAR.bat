@echo off
title Planetario N-Cuerpos (no cierres esta ventana)
cd /d "%~dp0web"
echo Abriendo el simulador en http://localhost:8000 ...
echo Cuando termines, cierra esta ventana.
start "" cmd /c "timeout /t 2 >nul & start http://localhost:8000"
where py >nul 2>nul
if %errorlevel%==0 (py -m http.server 8000) else (python -m http.server 8000)
pause
