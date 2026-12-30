@echo off
setlocal
cd /d "%~dp0"
call "%~dp0scripts\run-node.cmd" "%~dp0src\configure.js"
pause
