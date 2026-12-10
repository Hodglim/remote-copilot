# Starts a Cloudflare quick tunnel to the local Remote Copilot server and prints the public URL
# to paste into Google Meet chat. Run with:  npm run tunnel   (leave the window open; Ctrl+C to stop)
# Windows PowerShell 5.1 compatible.

$ErrorActionPreference = 'Continue'

$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if ($null -eq $cloudflared) {
    Write-Host ''
    Write-Host 'cloudflared is not installed (or not on PATH).' -ForegroundColor Red
    Write-Host 'Install it with:' -ForegroundColor Yellow
    Write-Host '    winget install --id Cloudflare.cloudflared'
    Write-Host 'then close and reopen this terminal and run "npm run tunnel" again.'
    exit 1
}

# Port: read the "port:" line from config/local.yaml, default 8080.
$port = 8080
$localYaml = Join-Path (Join-Path $PSScriptRoot '..') 'config\local.yaml'
if (Test-Path $localYaml) {
    foreach ($line in Get-Content $localYaml) {
        if ($line -match '^\s*port:\s*(\d+)') {
            $port = [int]$Matches[1]
            break
        }
    }
} else {
    Write-Host "config\local.yaml not found - using port $port." -ForegroundColor Yellow
}

# 127.0.0.1, not localhost: the server listens on IPv4 and localhost may resolve to ::1 first.
$target = "http://127.0.0.1:$port"
Write-Host "Starting Cloudflare quick tunnel to $target ..."
Write-Host 'Make sure "npm start" is running in another window. Press Ctrl+C here to stop the tunnel.'
Write-Host ''

$shown = $false
# cloudflared logs to stderr; 2>&1 merges it so we can watch for the URL line.
& $cloudflared.Source tunnel --no-autoupdate --url $target 2>&1 | ForEach-Object {
    $text = "$_"
    if (-not $shown -and $text -match '(https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com)') {
        $shown = $true
        $url = $Matches[1]
        Write-Host ''
        Write-Host '============================================================' -ForegroundColor Green
        Write-Host "Share this URL in Meet chat: $url" -ForegroundColor Green
        Write-Host '(plus the password from config\local.yaml - send that separately)' -ForegroundColor Green
        Write-Host '============================================================' -ForegroundColor Green
        Write-Host ''
    } else {
        Write-Host $text
    }
}
