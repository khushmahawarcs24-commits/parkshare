param(
    [ValidateSet("small", "medium", "large", "full")]
    [string]$Profile = "small",
    [ValidateSet("baseline", "optimized")]
    [string]$ResultSet = "baseline",
    [string]$Concurrency = "1,10,25,50,100,200",
    [int]$DurationMs = 30000,
    [int]$WarmupMs = 5000,
    [ValidateRange(1, 5)]
    [int]$Runs = 3,
    [ValidateRange(1, 10)]
    [int]$BookingRounds = 10,
    [string]$HttpRoutes = "search,search-cold,details,schedule,profile,booking-history,owner-bookings,owner-dashboard",
    [string]$SkipHttpRoutes = "",
    [switch]$Reset,
    [switch]$SkipSeed,
    [switch]$AllowLarge,
    [switch]$SkipExplain,
    [switch]$RestartBenchmarkRedis,
    [switch]$SkipHttp,
    [switch]$SkipConcurrency,
    [switch]$SkipBookingConcurrency,
    [switch]$SkipPayments
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$previousLocation = Get-Location
$previousResultSet = $env:PS_BENCH_RESULT_SET

function Invoke-BenchmarkNpm {
    param([Parameter(Mandatory)][string[]]$Arguments)
    Write-Output ("`n> npm " + ($Arguments -join " "))
    & npm @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Benchmark command exited with code $LASTEXITCODE. Existing result files were kept."
    }
}

try {
    Set-Location -LiteralPath $repoRoot
    $env:PS_BENCH_RESULT_SET = $ResultSet
    Write-Output "Benchmark artifacts will be saved under results\$ResultSet."
    $rootEnv = Join-Path $repoRoot "benchmarks\.env.benchmark"
    $backendEnv = Join-Path $repoRoot "backend\.env.benchmark"
    if (-not (Test-Path -LiteralPath $rootEnv) -or -not (Test-Path -LiteralPath $backendEnv)) {
        throw "Private benchmark-only env files are missing. See benchmarks\README.md; never copy production or staging secrets."
    }

    Write-Output "Checking the isolated benchmark Compose project..."
    & docker compose --env-file $rootEnv -p parkshare-benchmark -f "benchmarks\compose.benchmark.yaml" ps
    if ($LASTEXITCODE -ne 0) { throw "Docker Engine is not reachable from this terminal." }
    $ready = Invoke-RestMethod -Uri "http://127.0.0.1:5500/ready" -TimeoutSec 5
    if ($ready -ne "OK") { throw "Benchmark API readiness did not return OK." }

    if ($RestartBenchmarkRedis) {
        Write-Output "Restarting ephemeral benchmark Redis to clear benchmark cache only..."
        & docker compose --env-file $rootEnv -p parkshare-benchmark -f "benchmarks\compose.benchmark.yaml" restart benchmark-redis
        if ($LASTEXITCODE -ne 0) { throw "Could not restart the isolated benchmark Redis service." }
        $ready = $null
        for ($attempt = 0; $attempt -lt 15 -and $ready -ne "OK"; $attempt++) {
            Start-Sleep -Seconds 2
            try { $ready = Invoke-RestMethod -Uri "http://127.0.0.1:5500/ready" -TimeoutSec 3 } catch { $ready = $null }
        }
        if ($ready -ne "OK") { throw "Benchmark API readiness did not recover after its Redis cache restart." }
        Write-Output "Benchmark API readiness recovered; PostgreSQL and its synthetic rows were untouched."
    }

    if (-not $SkipSeed) {
        $seedArguments = @("--prefix", "backend", "run", "bench:seed", "--", "--profile=$Profile")
        if ($Reset) { $seedArguments += "--reset" }
        if ($AllowLarge) { $seedArguments += "--allow-large" }
        Invoke-BenchmarkNpm -Arguments $seedArguments
    } else {
        Write-Output "Skipping seed; existing isolated benchmark rows will be used."
    }

    if (-not $SkipExplain) {
        Invoke-BenchmarkNpm -Arguments @("--prefix", "backend", "run", "bench:explain")
    } else {
        Write-Output "Skipping EXPLAIN; existing successful plan artifact will be kept."
    }

    if (-not $SkipHttp) {
        $allowedRoutes = @("search", "search-cold", "details", "schedule", "profile", "booking-history", "owner-bookings", "owner-dashboard")
        $routes = @($HttpRoutes.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $skipRoutes = @($SkipHttpRoutes.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        $unknownRoutes = @($routes | Where-Object { $_ -notin $allowedRoutes })
        $unknownSkipRoutes = @($skipRoutes | Where-Object { $_ -notin $allowedRoutes })
        if ($routes.Count -eq 0 -or $unknownRoutes.Count -gt 0 -or $unknownSkipRoutes.Count -gt 0) {
            throw "Invalid HTTP route list. Allowed routes: $($allowedRoutes -join ', ')."
        }
        $routes = @($routes | Where-Object { $_ -notin $skipRoutes })
        if ($skipRoutes.Count -gt 0) { Write-Output "Skipping HTTP routes: $($skipRoutes -join ', ')" }
        if ($routes.Count -eq 0) { throw "No HTTP routes remain after applying -SkipHttpRoutes." }
        foreach ($route in $routes) {
            Invoke-BenchmarkNpm -Arguments @(
                "--prefix", "backend", "run", "bench:http", "--",
                "--route=$route", "--concurrency=$Concurrency", "--duration=$DurationMs",
                "--warmup=$WarmupMs", "--runs=$Runs"
            )
        }
    }

    if (-not $SkipConcurrency) {
        if (-not $SkipBookingConcurrency) {
            Invoke-BenchmarkNpm -Arguments @("--prefix", "backend", "run", "bench:bookings", "--", "--rounds=$BookingRounds")
        } else {
            Write-Output "Skipping booking-concurrency; the existing passed report will be kept."
        }
        Invoke-BenchmarkNpm -Arguments @("--prefix", "backend", "run", "bench:lifecycle", "--", "--rounds=$BookingRounds")
    }

    if (-not $SkipPayments) {
        Invoke-BenchmarkNpm -Arguments @("--prefix", "backend", "run", "bench:payments")
    }

    Write-Output "`nBenchmark run completed. Timestamped JSON artifacts are in results\$ResultSet."
    Write-Output "No application source was changed by this runner."
}
catch {
    Write-Error $_
    exit 1
}
finally {
    if ($null -eq $previousResultSet) { Remove-Item Env:PS_BENCH_RESULT_SET -ErrorAction SilentlyContinue }
    else { $env:PS_BENCH_RESULT_SET = $previousResultSet }
    Set-Location -LiteralPath $previousLocation
}
