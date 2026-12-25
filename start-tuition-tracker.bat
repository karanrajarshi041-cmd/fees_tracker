@echo off
REM Windows helper: start the Tuition Tracker server (keep this window open,
REM or register this file in Task Scheduler to run at startup).
cd /d "%~dp0"
node server.js
pause
