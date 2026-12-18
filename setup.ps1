$ErrorActionPreference = 'Stop'
$Root = $PSScriptRoot
Set-Location $Root

if (-not (Test-Path '.env')) {
    Copy-Item '.env.example' '.env'
    Write-Host 'Created .env from .env.example. Add your Gemini API key if you want Gemini-powered reasoning.' -ForegroundColor Yellow
}

if (-not (Test-Path '.venv')) {
    $PythonLauncher = Get-Command py -ErrorAction SilentlyContinue
    if ($PythonLauncher) {
        & py -3.12 --version *> $null
        if ($LASTEXITCODE -eq 0) {
            & py -3.12 -m venv .venv
        } else {
            & py -3.11 --version *> $null
            if ($LASTEXITCODE -eq 0) {
                & py -3.11 -m venv .venv
            } else {
                throw 'Python 3.11 or 3.12 was not found. Install Python 3.11+ and try again.'
            }
        }
    } else {
        $PythonCommand = Get-Command python -ErrorAction SilentlyContinue
        if (-not $PythonCommand) { throw 'Python was not found. Install Python 3.11+ and try again.' }
        & python --version
        & python -m venv .venv
    }
}

$VenvPython = Join-Path $Root '.venv\Scripts\python.exe'
& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install -r requirements.txt

if (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location '.\frontend'
    npm install
    Pop-Location
} else {
    Write-Host 'Node.js/npm was not found. Install Node.js 22 LTS, then run npm install inside frontend.' -ForegroundColor Yellow
}

Write-Host ''
Write-Host 'Setup finished.' -ForegroundColor Green
Write-Host 'For the easiest start, run: docker compose up --build' -ForegroundColor Cyan
Write-Host 'For manual startup, follow the Local run without Docker section in README.md.' -ForegroundColor Cyan
