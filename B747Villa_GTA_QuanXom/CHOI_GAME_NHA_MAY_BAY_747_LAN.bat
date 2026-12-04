@echo off
chcp 65001 >nul
title BOEING 747 LUXURY VILLA ^& EE2 SANCTUARY - LAN SERVER
echo ====================================================================
echo   BOEING 747 LUXURY VILLA ^& EE2 SANCTUARY - LAN MULTIPLAYER SERVER
echo ====================================================================
echo.
echo   [*] Dang mo cong noi bo (Port 8899)...
echo   [*] Lan chay dau can Internet de tai thu vien 3D (thu muc lib).
echo   [*] Hay giu nguyen cua so Command Prompt nay trong suot khi choi.
echo.

where python >nul 2>nul
if %ERRORLEVEL% EQU 0 (
    python -u "%~dp0B747_Villa_LAN_Game\server.py"
) else (
    py -3 -u "%~dp0B747_Villa_LAN_Game\server.py"
)

if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [ERROR] Khong the khoi dong Python server. Kiem tra lai Python!
    echo.
    pause
)
