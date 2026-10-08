@echo off
rem Runs install.ps1. The execution policy is bypassed for this run only, so
rem the installer works on a machine where PowerShell scripts are disabled.
setlocal
rem A PowerShell 7 window passes its own module path on, and Windows PowerShell
rem 5.1 then fails to load its own modules. Empty, 5.1 builds its default.
set PSModulePath=
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
set RC=%errorlevel%
rem Keep the window open after a double-click, so the result stays readable.
echo %cmdcmdline% | find /i "%~nx0" >nul && pause
exit /b %RC%
