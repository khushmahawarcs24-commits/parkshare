param(
    [ValidateSet("local", "staging")]
    [string]$Environment = "local"
)
$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
if ($Environment -eq "staging") {
    $startScript = Join-Path $projectRoot "start-staging.ps1"
    $stopScript = Join-Path $projectRoot "stop.ps1"
    $envFile = Join-Path $projectRoot ".env.staging"
    $composeFiles = @(
        (Join-Path $projectRoot "compose.staging.yaml"),
        (Join-Path $projectRoot "compose.staging-monitoring.yaml")
    )
    $projectName = "parkshare-staging"
} else {
    $startScript = Join-Path $projectRoot "start.ps1"
    $stopScript = Join-Path $projectRoot "stop.ps1"
    $envFile = Join-Path $env:LOCALAPPDATA "ParkShare\compose.env"
    $composeFiles = @((Join-Path $projectRoot "compose.yaml"))
    $projectName = "parkshare"
}
$composeArgs = @("compose", "--env-file", $envFile, "-p", $projectName)
foreach ($composeFile in $composeFiles) { $composeArgs += @("-f", $composeFile) }
if ($Environment -eq "staging") { $composeArgs += @("--profile", "monitoring") }

Write-Host ""
Write-Host "====================================" -ForegroundColor Cyan
Write-Host "       PARKSHARE $($Environment.ToUpperInvariant()) RESTART" -ForegroundColor Cyan
Write-Host "====================================" -ForegroundColor Cyan
Write-Host ""

try {
    Write-Host "[1/3] Validating configuration..." -ForegroundColor Yellow

    if (-not (Test-Path -LiteralPath $startScript -PathType Leaf)) {
        throw "start.ps1 not found."
    }

    if (-not (Test-Path -LiteralPath $stopScript -PathType Leaf)) {
        throw "stop.ps1 not found."
    }

    if ($Environment -eq "local" -and $env:PS_DB_PASSWORD) {
        throw "Remove the temporary PS_DB_PASSWORD variable first."
    }

    docker @composeArgs config --quiet

    if ($LASTEXITCODE -ne 0) {
        throw "Invalid Compose configuration."
    }

    Write-Host "[2/3] Stopping services..." -ForegroundColor Yellow

    & $stopScript -Environment $Environment

    if ($LASTEXITCODE -ne 0) {
        throw "Shutdown failed. Restart cancelled."
    }

    Write-Host "[3/3] Starting services..." -ForegroundColor Yellow

    & $startScript

    if ($LASTEXITCODE -ne 0) {
        throw "Startup failed."
    }

    Write-Host ""
    Write-Host "====================================" -ForegroundColor Green
    Write-Host "  PARKSHARE RESTARTED SUCCESSFULLY" -ForegroundColor Green
    Write-Host "====================================" -ForegroundColor Green
}
catch {
    Write-Host "RESTART FAILED" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
