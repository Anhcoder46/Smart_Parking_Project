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

function Get-ConfigValue {
    param(
        [string]$Key,
        [string]$DefaultValue = ""
    )
    $envVal = [Environment]::GetEnvironmentVariable($Key)
    if (-not [string]::IsNullOrWhiteSpace($envVal)) {
        return $envVal.Trim()
    }
    $dotVal = Read-DotEnvValue -FilePath $EnvPath -Key $Key
    if (-not [string]::IsNullOrWhiteSpace($dotVal)) {
        return $dotVal.Trim()
    }
    return $DefaultValue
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

function Sync-TunnelUrlToSupabase {
    param(
        [string]$TunnelUrl,
        [string]$SupabaseUrl,
        [string]$ServiceKey
    )

    $cleanUrl = ($TunnelUrl | Out-String).Trim().TrimEnd("/")
    if ($cleanUrl -notmatch "^https://") {
        return $false
    }

    if ([string]::IsNullOrWhiteSpace($SupabaseUrl) -or [string]::IsNullOrWhiteSpace($ServiceKey)) {
        Write-Host "[SYNC WARN] Thieu SUPABASE_URL hoac SUPABASE_SERVICE_ROLE_KEY trong .env; bo qua tu dong dong bo." -ForegroundColor Yellow
        return $false
    }

    $endpoint = ($SupabaseUrl.Trim().TrimEnd("/")) + "/rest/v1/system_logs"
    $headers = @{
        "apikey"        = $ServiceKey
        "Authorization" = "Bearer $ServiceKey"
        "Content-Type"  = "application/json"
        "Prefer"        = "return=minimal"
    }
    $payload = @{
        action_type = "EDGE_TUNNEL_SYNC"
        description = $cleanUrl
    } | ConvertTo-Json -Compress

    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            Invoke-RestMethod -UseBasicParsing -UserAgent "SmartParkingEdgeSync/1.0" -Uri $endpoint -Method Post -Headers $headers -Body $payload -TimeoutSec 10 | Out-Null
            Write-Host "[SYNC OK] Da tu dong dong bo URL Tunnel len Supabase: $cleanUrl" -ForegroundColor Green
            Write-Host "[SYNC OK] Render va Vercel se tu cap nhat URL moi trong vai giay (khong can Redeploy)." -ForegroundColor Green
            return $true
        } catch {
            $sbErr = ""
            if ($_.Exception.Response -and $_.Exception.Response.Headers) {
                $sbErr = $_.Exception.Response.Headers["sb-error-code"]
            }
            $suffix = if ($sbErr) { " [$sbErr]" } else { "" }
            Write-Host "[SYNC WARN] Lan thu $attempt/3 that bai: $($_.Exception.Message)$suffix" -ForegroundColor Yellow
            if ($attempt -lt 3) {
                Start-Sleep -Seconds 2
            }
        }
    }
    return $false
}

function Wait-TunnelReady {
    param(
        [string]$TunnelUrl,
        [int]$MaxWaitSec = 18
    )

    $healthUrl = ($TunnelUrl.Trim().TrimEnd("/")) + "/health/cameras"
    Start-Sleep -Seconds 3
    $deadline = (Get-Date).AddSeconds([Math]::Max(3, $MaxWaitSec - 3))

    while ((Get-Date) -lt $deadline) {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
            $resp = Invoke-WebRequest -UseBasicParsing -UserAgent "SmartParkingEdgeSync/1.0" -Uri $healthUrl -Method Get -TimeoutSec 4
            if ($resp.StatusCode -eq 200) {
                Write-Host "[TUNNEL OK] Da xac nhan tunnel thong tuyen qua HTTP/2." -ForegroundColor Green
                return $true
            }
        } catch {
            $statusCode = $null
            if ($_.Exception.Response) {
                try { $statusCode = [int]$_.Exception.Response.StatusCode } catch {}
            }
            if ($statusCode -eq 503) {
                Write-Host "[TUNNEL OK] Da xac nhan tunnel thong tuyen qua HTTP/2." -ForegroundColor Green
                return $true
            }
        }
        Start-Sleep -Seconds 2
    }

    Write-Host "[TUNNEL INFO] Tunnel chua phan hoi 200 (co the main.py dang khoi dong) -> van dong bo URL len Supabase." -ForegroundColor Yellow
    return $false
}

$cloudflaredExe = Resolve-Cloudflared
if (-not $cloudflaredExe) {
    Write-Host "[ERROR] Chua tim thay 'cloudflared'." -ForegroundColor Red
    Write-Host "Hay cai dat bang lenh:" -ForegroundColor Yellow
    Write-Host "  winget install --id Cloudflare.cloudflared -e"
    exit 1
}

$bridgePort = Get-ConfigValue -Key "BARRIER_BRIDGE_PORT" -DefaultValue "5055"
$bridgeToken = Get-ConfigValue -Key "BARRIER_BRIDGE_TOKEN"
if (-not $bridgeToken) {
    Write-Host "[CANH BAO] BARRIER_BRIDGE_TOKEN dang trong trong .env! Ai biet URL tunnel co the goi /command." -ForegroundColor Yellow
} else {
    Write-Host "[OK] Da bat xac thuc BARRIER_BRIDGE_TOKEN cho /status, /command, /shutdown." -ForegroundColor Green
}

$supabaseUrl = Get-ConfigValue -Key "SUPABASE_URL"
$serviceKey = Get-ConfigValue -Key "SUPABASE_SERVICE_ROLE_KEY"
$tunnelToken = Get-ConfigValue -Key "CLOUDFLARE_TUNNEL_TOKEN"
$publicUrl = Get-ConfigValue -Key "EDGE_TUNNEL_PUBLIC_URL"
$tunnelProtocol = Get-ConfigValue -Key "CLOUDFLARE_TUNNEL_PROTOCOL" -DefaultValue "http2"
$edgeIpVersion = Get-ConfigValue -Key "CLOUDFLARE_EDGE_IP_VERSION" -DefaultValue "4"

Write-Host "[INFO] Hay dam bao ban da chay 'python main.py --headless' tren may tram." -ForegroundColor Cyan
Write-Host "[INFO] GIU CUA SO NAY MO trong suot thoi gian xem camera tren Web (khong dong hoac bam Ctrl+C)." -ForegroundColor Cyan

if ($tunnelToken) {
    if ($publicUrl) {
        Sync-TunnelUrlToSupabase -TunnelUrl $publicUrl -SupabaseUrl $supabaseUrl -ServiceKey $serviceKey | Out-Null
    }
    Write-Host "[TUNNEL] Dang chay Named Cloudflare Tunnel (protocol=$tunnelProtocol, ipv$edgeIpVersion)..." -ForegroundColor Cyan
    & $cloudflaredExe tunnel --protocol $tunnelProtocol --edge-ip-version $edgeIpVersion run --token $tunnelToken
} else {
    $targetUrl = "http://127.0.0.1:$bridgePort"
    Write-Host "[TUNNEL] Dang chay Quick Tunnel toi $targetUrl (protocol=$tunnelProtocol, ipv$edgeIpVersion)..." -ForegroundColor Cyan
    Write-Host "[AUTO SYNC] Script se tu bat URL 'https://...trycloudflare.com' va dong bo len Supabase." -ForegroundColor Cyan

    $lastSyncedUrl = ""
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $cloudflaredExe tunnel --protocol $tunnelProtocol --edge-ip-version $edgeIpVersion --url $targetUrl 2>&1 | ForEach-Object {
            $line = $_.ToString()
            Write-Host $line
            if ($line -match "(https://[a-zA-Z0-9-]+\.trycloudflare\.com)") {
                $detectedUrl = $Matches[1].TrimEnd("/")
                if ($detectedUrl -and $detectedUrl -ne "https://api.trycloudflare.com" -and $detectedUrl -ne $lastSyncedUrl) {
                    Wait-TunnelReady -TunnelUrl $detectedUrl -MaxWaitSec 18 | Out-Null
                    $synced = Sync-TunnelUrlToSupabase -TunnelUrl $detectedUrl -SupabaseUrl $supabaseUrl -ServiceKey $serviceKey
                    if ($synced) {
                        $lastSyncedUrl = $detectedUrl
                    }
                }
            }
        }
    } finally {
        $ErrorActionPreference = $prevEap
    }
}
