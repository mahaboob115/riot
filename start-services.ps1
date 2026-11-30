# Starts portable Postgres + Redis (downloaded to ..\tools). Run once per session; leave running.
$t = Join-Path $PSScriptRoot '..\tools' | Resolve-Path
Start-Process "$t\redis\redis-server.exe" -ArgumentList '--port 6379 --save "" --appendonly no' -WindowStyle Minimized
& "$t\pgsql\bin\pg_ctl.exe" -D "$t\pgdata" -l "$t\pg.log" -w start
$env:PGPASSWORD = 'postgres'
$psql = "$t\pgsql\bin\psql.exe"
& $psql -U postgres -h 127.0.0.1 -tc "SELECT 1 FROM pg_roles WHERE rolname='chat'" | Select-String 1 | Out-Null
if (-not $?) { }
& $psql -U postgres -h 127.0.0.1 -c "CREATE USER chat WITH PASSWORD 'chat';" 2>$null
& $psql -U postgres -h 127.0.0.1 -c "CREATE DATABASE chat OWNER chat;" 2>$null
Write-Host "Postgres + Redis running. Now: cd server; npm run dev"
