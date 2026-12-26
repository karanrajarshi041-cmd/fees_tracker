@echo off
REM Windows helper: start the Tuition Tracker server (keep this window open,
REM or register this file in Task Scheduler to run at startup).
cd /d "%~dp0"
REM One-time dependency install (hash-wasm, for Argon2id password hashing).
if not exist "node_modules\hash-wasm" (
  echo Installing dependencies ^(first run only^)...
  call npm ci --omit=dev
  if errorlevel 1 call npm install --omit=dev
)
node server.js
pause
