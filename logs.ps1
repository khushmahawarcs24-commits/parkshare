param(
    [ValidateSet("local", "staging")]
    [string]$Environment = "local",

    [ValidateSet(
        "parkshare-backend",
        "parkshare-frontend",
        "parkshare-postgres",
        "parkshare-worker",
        "parkshare-reminder-worker",
        "parkshare-expiry-worker",
        "parkshare-review-worker",
        "parkshare-refund-worker",
        "redis",
        "prometheus"
    )]
    [string]$Service,

    [ValidateRange(1, 5000)]
    [int]$Tail = 50,

    [switch]$Follow,

    [switch]$Timestamps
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
    if ($Service -eq "prometheus") {
        $composeFiles += Join-Path $projectRoot "compose.monitoring.yaml"
    }
    $projectName = "parkshare"
}

foreach ($path in @($envFile) + $composeFiles) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        throw "Required $Environment log file is missing: $path"
    }
}

$composeArgs = @("compose", "--env-file", $envFile, "-p", $projectName)
foreach ($composeFile in $composeFiles) { $composeArgs += @("-f", $composeFile) }
if ($Environment -eq "staging") { $composeArgs += @("--profile", "monitoring") }
if ($Environment -eq "local" -and $Service -eq "prometheus") { $composeArgs += @("--profile", "monitoring") }
$composeArgs += @("logs", "--tail", $Tail)

try {
    if ($Follow) {
        $composeArgs += "--follow"
    }

    if ($Timestamps) {
        $composeArgs += "--timestamps"
    }

    if ($Service) {
        $composeArgs += $Service
    }

    Write-Host ""
    Write-Host "====================================" -ForegroundColor Cyan
    Write-Host "        PARKSHARE $($Environment.ToUpperInvariant()) LOGS" -ForegroundColor Cyan
    Write-Host "====================================" -ForegroundColor Cyan

    if ($Service) {
        Write-Host "Service: $Service" -ForegroundColor Yellow
    }
    else {
        Write-Host "Service: All services" -ForegroundColor Yellow
    }

    Write-Host "Last $Tail lines per service" -ForegroundColor Yellow

    if ($Follow) {
        Write-Host "Live monitoring enabled." -ForegroundColor Green
        Write-Host "Press Ctrl+C to exit." -ForegroundColor Cyan
    }

    Write-Host ""

    docker @composeArgs

    if ($LASTEXITCODE -ne 0) {
        throw "Failed to retrieve logs."
    }
}
catch {
    Write-Host "LOG RETRIEVAL FAILED" -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
