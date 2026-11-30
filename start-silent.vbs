Set WshShell = CreateObject("WScript.Shell")
baseDir = "C:\Users\mahab\.gemini\antigravity\scratch\secure-chat"

' 1. Start Postgres & Redis silently
WshShell.Run "powershell -ExecutionPolicy Bypass -File """ & baseDir & "\start-services.ps1""", 0, True

' 2. Start Backend Fastify Server silently
WshShell.Run "cmd /c cd /d """ & baseDir & "\server"" && npm run dev", 0, False

' 3. Start Vite Client silently
WshShell.Run "cmd /c cd /d """ & baseDir & "\client"" && npm run dev -- --host --port 5173 --bypass-lock", 0, False

' 4. Start HTTPS Gateway & APK server silently
WshShell.Run "cmd /c cd /d """ & baseDir & """ && node https-gateway.mjs", 0, False
