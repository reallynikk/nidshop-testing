[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)][int]$ClientPort = 5175,
    [ValidateRange(1024, 65535)][int]$ApiPort = 5085,
    [string]$DotnetPath,
    [string]$BrowserPath,
    [switch]$Lab8,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
if ($Lab8 -and $CheckOnly) { throw 'Choose either -Lab8 or -CheckOnly.' }
if ($ClientPort -eq $ApiPort) { throw 'Client and API require distinct ports.' }
if (-not $DotnetPath) { $DotnetPath = (Get-Command dotnet.exe -ErrorAction Stop).Source }
$node = (Get-Command node.exe -ErrorAction Stop).Source
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$sdkList = & $DotnetPath --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($sdkList -match '^10\.')) { throw 'Install .NET SDK 10 or pass -DotnetPath.' }
$nodeVersion = & $node --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
    throw 'Install Node.js 22 or newer.'
}

$client = Join-Path $PSScriptRoot 'client'
$testHost = Join-Path $PSScriptRoot 'server-dotnet.TestHost'
$projectFile = Join-Path $testHost 'server-dotnet.TestHost.csproj'
$vite = Join-Path $client 'node_modules\vite\bin\vite.js'
$apiUrl = "http://127.0.0.1:$ApiPort"
$clientUrl = "http://127.0.0.1:$ClientPort"
$logs = Join-Path $PSScriptRoot '.local-run'
$oldApiUrl = $env:NIDSHOP_API_URL
$apiProcess = $null
$clientProcess = $null

function Confirm-FreePort([int]$Port) {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try { $listener.Start() }
    catch { throw "Port $Port is unavailable. Choose a free port with -ApiPort or -ClientPort." }
    finally { $listener.Stop() }
}

function Wait-ForHttp([string]$Url, [Diagnostics.Process]$Process, [string]$ErrorLog) {
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        if ($Process.HasExited) { throw "Service exited before responding. See $ErrorLog" }
        try {
            return Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2
        } catch {
            Start-Sleep -Milliseconds 250
        }
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Timed out waiting for $Url. See $ErrorLog"
}

try {
    Confirm-FreePort $ApiPort
    Confirm-FreePort $ClientPort
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    if (-not ((Test-Path -LiteralPath $vite) -and
        (Test-Path -LiteralPath (Join-Path $client 'node_modules\@playwright\test\package.json')))) {
        Push-Location -LiteralPath $client
        try {
            & $npm ci --no-audit --no-fund
            if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
        } finally { Pop-Location }
    }

    & $DotnetPath build $projectFile --configuration Debug --nologo
    if ($LASTEXITCODE -ne 0) { throw 'Test API build failed.' }
    $assembly = Join-Path $testHost 'bin\Debug\net10.0\server-dotnet.TestHost.dll'
    Confirm-FreePort $ApiPort
    Confirm-FreePort $ClientPort
    $apiErrors = Join-Path $logs 'api-errors.log'
    $apiProcess = Start-Process -FilePath $DotnetPath -ArgumentList ('"{0}" --urls {1}' -f $assembly, $apiUrl) `
        -WorkingDirectory $testHost -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $logs 'api.log') -RedirectStandardError $apiErrors
    $null = Wait-ForHttp "$apiUrl/api/market/products" $apiProcess $apiErrors

    $env:NIDSHOP_API_URL = $apiUrl
    $clientErrors = Join-Path $logs 'client-errors.log'
    $clientProcess = Start-Process -FilePath $node -ArgumentList ('"{0}" --host 127.0.0.1 --port {1} --strictPort' -f $vite, $ClientPort) `
        -WorkingDirectory $client -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $logs 'client.log') -RedirectStandardError $clientErrors
    $page = Wait-ForHttp $clientUrl $clientProcess $clientErrors
    $null = Wait-ForHttp "$clientUrl/src/main.tsx" $clientProcess $clientErrors
    $market = @(Invoke-RestMethod -Uri "$clientUrl/api/market/products" -TimeoutSec 5)
    if ($market.Count -ne 1 -or -not $market[0].title) { throw 'Unexpected training catalog response.' }
    Write-Host "Client: $clientUrl (HTTP $($page.StatusCode))"
    Write-Host "API: $apiUrl (Swagger: $apiUrl/swagger)"
    Write-Host "Published catalog entries via Vite proxy: $($market.Count)"

    if ($Lab8) {
        $arguments = @((Join-Path $PSScriptRoot 'Lab8\run.cjs'), $clientUrl)
        if ($BrowserPath) { $arguments += $BrowserPath }
        & $node @arguments
        if ($LASTEXITCODE -ne 0) { throw 'Lab 8 checks failed. See Lab8/results/results.json.' }
    } elseif (-not $CheckOnly) {
        Write-Host 'Open the client URL in a browser. Press Ctrl+C to stop the local services.'
        while (-not ($apiProcess.HasExited -or $clientProcess.HasExited)) {
            Start-Sleep -Milliseconds 500
        }
        throw 'A local service stopped. See .local-run logs.'
    }
} finally {
    foreach ($process in @($clientProcess, $apiProcess)) {
        if ($null -ne $process -and -not $process.HasExited) {
            Stop-Process -InputObject $process -ErrorAction SilentlyContinue
            $null = $process.WaitForExit(5000)
        }
    }
    $env:NIDSHOP_API_URL = $oldApiUrl
}
