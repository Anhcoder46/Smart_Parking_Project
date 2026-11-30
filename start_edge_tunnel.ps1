$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$EnvPath = Join-Path $ProjectRoot ".env"

function Read-DotEnvValue {
    param(
        [string]$FilePath,
        [string]$Key
    )
    if (-not (Test-Path $FilePath)) {
        return ""
    }
    foreach ($line in Get-Content -Path $FilePath) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith("#")) {
            continue
        }
        $parts = $trimmed.Split("=", 2)
        if ($parts.Count -eq 2 -and $parts[0].Trim() -eq $Key) {
            return $parts[1].Trim().Trim('"').Trim("'")
        }
    }
    return ""
}

function Resolve-Cloudflared {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) {
        return $cmd.Source
    }
    $candidates = @(
        "$env:ProgramFiles\cloudflared\cloudflared.exe",
        "${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links\cloudflared.exe"
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path $candidate)) {
            return $candidate
        }
    }
    return ""
}

$cloudflaredExe = Resolve-Cloudflared
if (-not $cloudflaredExe) {
    Write-Host "[ERROR] Chua tim thay 'cloudflared'." -ForegroundColor Red
    Write-Host "Hay cai dat bang lenh:" -ForegroundColor Yellow
    Write-Host "  winget install --id Cloudflare.cloudflared -e"
    exit 1
}

$bridgePort = if ($env:BARRIER_BRIDGE_PORT) { $env:BARRIER_BRIDGE_PORT } else { Read-DotEnvValue -FilePath $EnvPath -Key "BARRIER_BRIDGE_PORT" }
if (-not $bridgePort) {
    $bridgePort = "5055"
}

$bridgeToken = if ($env:BARRIER_BRIDGE_TOKEN) { $env:BARRIER_BRIDGE_TOKEN } else { Read-DotEnvValue -FilePath $EnvPath -Key "BARRIER_BRIDGE_TOKEN" }
if (-not $bridgeToken) {
    Write-Host "[CANH BAO] BARRIER_BRIDGE_TOKEN dang trong trong .env! Ai biet URL tunnel co the goi /command." -ForegroundColor Yellow
} else {
    Write-Host "[OK] Da bat xac thuc BARRIER_BRIDGE_TOKEN cho /status, /command, /shutdown." -ForegroundColor Green
}

$tunnelToken = if ($env:CLOUDFLARE_TUNNEL_TOKEN) { $env:CLOUDFLARE_TUNNEL_TOKEN } else { Read-DotEnvValue -FilePath $EnvPath -Key "CLOUDFLARE_TUNNEL_TOKEN" }

Write-Host "[INFO] Hay dam bao ban da chay 'python main.py' tren may tram." -ForegroundColor Cyan

if ($tunnelToken) {
    Write-Host "[TUNNEL] Dang chay Named Cloudflare Tunnel..." -ForegroundColor Cyan
    & $cloudflaredExe tunnel run --token $tunnelToken
} else {
    $targetUrl = "http://127.0.0.1:$bridgePort"
    Write-Host "[TUNNEL] Dang chay Quick Tunnel toi $targetUrl ..." -ForegroundColor Cyan
    Write-Host "[HUONG DAN] Copy URL 'https://...trycloudflare.com' ben duoi vao:" -ForegroundColor Yellow
    Write-Host "  - Render -> BARRIER_BRIDGE_URL" -ForegroundColor Yellow
    Write-Host "  - Vercel -> VITE_AI_STREAM_URL (sau do Redeploy frontend)" -ForegroundColor Yellow
    & $cloudflaredExe tunnel --url $targetUrl
}
