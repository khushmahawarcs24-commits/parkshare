$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
$envFile = Join-Path $env:LOCALAPPDATA "ParkShare\compose.env"
$backendEnv = Join-Path $projectRoot "backend\.env"
$composeFile = Join-Path $projectRoot "compose.yaml"
$volumeName = "parkshare-postgres-data"
$redisVolumeName = "parkshare-redis-data"

Write-Host ""
Write-Host "====================================" -ForegroundColor Cyan
Write-Host "       PARKSHARE STARTUP" -ForegroundColor Cyan
Write-Host "====================================" -ForegroundColor Cyan
Write-Host ""

try {
    # Step 1 - Check Docker installation
    Write-Host "[1/7] Checking Docker installation..." -ForegroundColor Yellow

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        throw "Docker is not installed or is missing from PATH."
    }

    docker compose version

    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose is unavailable."
    }

    Write-Host "Docker is installed." -ForegroundColor Green

    # Step 2 - Check Docker Engine
    Write-Host "[2/7] Checking Docker Engine..." -ForegroundColor Yellow

    docker info | Out-Null

    if ($LASTEXITCODE -ne 0) {
        throw "Docker Engine is not running. Start Docker Desktop."
    }

    Write-Host "Docker Engine is running." -ForegroundColor Green

    # Step 3 - Check configuration files
    Write-Host "[3/7] Checking configuration files..." -ForegroundColor Yellow

    if (-not (Test-Path -LiteralPath $envFile -PathType Leaf)) {
        throw "Missing environment file at $envFile"
    }

    if (-not (Test-Path -LiteralPath $backendEnv -PathType Leaf)) {
        throw "Missing backend/.env file."
    }

    if (-not (Test-Path -LiteralPath $composeFile -PathType Leaf)) {
        throw "Missing compose.yaml file."
    }

    if ($env:PS_DB_PASSWORD) {
        throw "PS_DB_PASSWORD is already set in the shell. Remove it to use compose.env."
    }

    Write-Host "Configuration files found." -ForegroundColor Green

    # Step 4 - Validate Compose configuration
    Write-Host "[4/7] Validating Docker Compose..." -ForegroundColor Yellow

    $composeArgs = @(
        "compose",
        "--env-file", $envFile,
        "-p", "parkshare",
        "-f", $composeFile
    )

    docker @composeArgs config --quiet

    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose configuration is invalid."
    }

    Write-Host "Compose configuration is valid." -ForegroundColor Green

    # Step 5 - Create or reuse persistent database volumes
    Write-Host "[5/7] Preparing PostgreSQL and Redis volumes..." -ForegroundColor Yellow

    docker volume create $volumeName | Out-Null

    if ($LASTEXITCODE -ne 0) {
        throw "Unable to prepare PostgreSQL volume."
    }

    docker volume create $redisVolumeName | Out-Null

    if ($LASTEXITCODE -ne 0) {
        throw "Unable to prepare Redis volume."
    }

    Write-Host "PostgreSQL and Redis volumes are ready." -ForegroundColor Green

    # Step 6 - Start all services
    Write-Host "[6/7] Starting ParkShare services..." -ForegroundColor Yellow

    docker @composeArgs up -d --build --wait --wait-timeout 180

    if ($LASTEXITCODE -ne 0) {
        docker @composeArgs ps -a
        throw "One or more services failed to start."
    }

    # Step 7 - Display service status
    Write-Host "[7/7] Checking service status..." -ForegroundColor Yellow

    docker @composeArgs ps

    if ($LASTEXITCODE -ne 0) {
        throw "Unable to retrieve service status."
    }

    Write-Host ""
    Write-Host "====================================" -ForegroundColor Green
    Write-Host "  PARKSHARE STARTED SUCCESSFULLY" -ForegroundColor Green
    Write-Host "====================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "Frontend  http://127.0.0.1:3000" -ForegroundColor Cyan
    Write-Host "Backend   http://127.0.0.1:5000" -ForegroundColor Cyan
    Write-Host "Health    http://127.0.0.1:5000/health" -ForegroundColor Cyan
    Write-Host "Ready     http://127.0.0.1:5000/ready" -ForegroundColor Cyan
    Write-Host ""
}
catch {
    Write-Host ""
    Write-Host "PARKSHARE STARTUP FAILED" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
