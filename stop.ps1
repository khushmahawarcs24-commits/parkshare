param(
    [ValidateSet("local", "staging")]
    [string]$Environment = "local"
)

$ErrorActionPreference = "Stop"

$projectRoot = $PSScriptRoot
if ($Environment -eq "staging") {
    $envFile = Join-Path $projectRoot ".env.staging"
    $composeFiles = @(
        (Join-Path $projectRoot "compose.staging.yaml"),
        (Join-Path $projectRoot "compose.staging-monitoring.yaml")
    )
    $projectName = "parkshare-staging"
} else {
    $envFile = Join-Path $env:LOCALAPPDATA "ParkShare\compose.env"
    $composeFiles = @((Join-Path $projectRoot "compose.yaml"))
    $projectName = "parkshare"
}

foreach ($path in @($envFile) + $composeFiles) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Required $Environment shutdown file is missing: $path"
    }
}

$composeArgs = @("compose", "--env-file", $envFile, "-p", $projectName)
foreach ($composeFile in $composeFiles) { $composeArgs += @("-f", $composeFile) }
if ($Environment -eq "staging") { $composeArgs += @("--profile", "monitoring") }

Write-Host ""
Write-Host "====================================" -ForegroundColor Cyan
Write-Host "       PARKSHARE $($Environment.ToUpperInvariant()) SHUTDOWN" -ForegroundColor Cyan
Write-Host "====================================" -ForegroundColor Cyan
Write-Host ""

try {
    Write-Host "[1/3] Checking Docker Engine..." -ForegroundColor Yellow

    docker info | Out-Null

    if ($LASTEXITCODE -ne 0) {
        throw "Docker Engine is not running."
    }

    Write-Host "[2/3] Stopping ParkShare $Environment services..." -ForegroundColor Yellow

    docker @composeArgs stop -t 60

    if ($LASTEXITCODE -ne 0) {
        throw "Failed to stop ParkShare services."
    }

    Write-Host "[3/3] Checking container status..." -ForegroundColor Yellow

    docker @composeArgs ps -a

    if ($LASTEXITCODE -ne 0) {
        throw "Failed to retrieve container status."
    }

    Write-Host ""
    Write-Host "====================================" -ForegroundColor Green
    Write-Host "  PARKSHARE STOPPED SUCCESSFULLY" -ForegroundColor Green
    Write-Host "====================================" -ForegroundColor Green
    Write-Host ""
    Write-Host "Database and Redis volumes preserved." -ForegroundColor Cyan
    if ($Environment -eq "staging") {
        Write-Host "Run .\start-staging.ps1 to start staging again." -ForegroundColor Cyan
    } else {
        Write-Host "Run .\start.ps1 to start again." -ForegroundColor Cyan
    }
}
catch {
    Write-Host "SHUTDOWN FAILED" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
