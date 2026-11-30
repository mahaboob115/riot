@echo off
title Riot - Starting Services...
echo ====================================================
echo             Starting Riot Secure Chat
echo ====================================================

set BASE=C:\Users\mahab\.gemini\antigravity\scratch\secure-chat
set TOOLS=C:\Users\mahab\.gemini\antigravity\scratch\tools

echo [1/4] Ensuring PostgreSQL and Redis are running...
powershell -ExecutionPolicy Bypass -File "%BASE%\start-services.ps1"

echo [2/4] Starting Fastify Backend (Port 3001)...
start "Riot Backend" cmd /k "cd /d %BASE%\server && npm run dev"

echo [3/4] Starting Vite Web Client (Port 5173)...
start "Riot Web Client" cmd /k "cd /d %BASE%\client && npm run dev -- --host --port 5173"

echo [4/4] Starting HTTPS Gateway & APK Server (Ports 5174, 5175)...
start "Riot HTTPS Gateway" cmd /k "cd /d %BASE% && node https-gateway.mjs"

echo ====================================================
echo  Riot is RUNNING!
echo  - Desktop:       http://localhost:5173/
echo  - Phone Browser: https://192.168.0.6:5174/
echo  - APK Download:  http://192.168.0.6:5175/Riot.apk
echo ====================================================
pause
