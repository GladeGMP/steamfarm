@echo off
setlocal
set "STEAMFARM_NODE=node"
if exist "%~dp0..\.runtime\node-path.txt" set /p "STEAMFARM_NODE="<"%~dp0..\.runtime\node-path.txt"
if not "%STEAMFARM_NODE%"=="node" if not exist "%STEAMFARM_NODE%" set "STEAMFARM_NODE=node"
"%STEAMFARM_NODE%" %*
exit /b %errorlevel%
