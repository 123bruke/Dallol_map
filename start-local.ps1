$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
$Python = Join-Path $Root '.venv\Scripts\python.exe'
if (-not (Test-Path $Python)) {
    throw 'Virtual environment not found. Run .\setup.ps1 first.'
}
if (-not (Test-Path (Join-Path $Root '.env'))) {
    Copy-Item (Join-Path $Root '.env.example') (Join-Path $Root '.env')
}

$commands = @(
    @{ Name = 'SmartMap GIS MCP'; Command = "`$env:PYTHONPATH='$Root'; & '$Python' -m mcp_servers.gis_server" },
    @{ Name = 'SmartMap Database MCP'; Command = "`$env:PYTHONPATH='$Root'; & '$Python' -m mcp_servers.database_server" },
    @{ Name = 'SmartMap Knowledge MCP'; Command = "`$env:PYTHONPATH='$Root'; & '$Python' -m mcp_servers.knowledge_server" },
    @{ Name = 'SmartMap API'; Command = "`$env:PYTHONPATH='$Root'; & '$Python' -m uvicorn backend.app.main:app --reload --port 8000" },
    @{ Name = 'SmartMap Frontend'; Command = "Set-Location '$Root\frontend'; npm run dev" }
)

foreach ($item in $commands) {
    Start-Process powershell.exe -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $item.Command) -WorkingDirectory $Root
}

Write-Host 'Started the five development processes in separate PowerShell windows.' -ForegroundColor Green
Write-Host 'Open http://localhost:5173' -ForegroundColor Cyan
