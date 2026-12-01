@echo off
title Planetario N-Cuerpos (no cierres esta ventana)
cd /d "%~dp0"
echo.
echo  Iniciando el simulador... en unos segundos se abrira el navegador.
echo  NO cierres esta ventana mientras uses el simulador.
echo  Para terminar, cierra esta ventana.
echo.
start "" cmd /c "timeout /t 3 >nul & start http://localhost:8000"
py -m http.server 8000 2>nul || python -m http.server 8000
echo.
echo  No se pudo iniciar. Python no esta instalado o no esta en el PATH.
pause
