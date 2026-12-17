# Makes the local Remote Copilot server reachable from the internet and prints the public URL
# to paste into Google Meet chat. Run with:  npm run tunnel   (leave the window open; Ctrl+C to stop)
#
# Default: Tailscale Funnel (fixed https://<pc>.<tailnet>.ts.net address, same every session).
# Fallback: Cloudflare quick tunnel (new random trycloudflare.com address every run). Used when
# Tailscale isn't installed, or on demand with:  npm run tunnel:cloudflare
# Windows PowerShell 5.1 compatible.

param([switch]$Cloudflare)

$ErrorActionPreference = 'Continue'

function Show-ShareUrl($url) {
    Write-Host ''
    Write-Host '============================================================' -ForegroundColor Green
    Write-Host "Share this URL in Meet chat: $url" -ForegroundColor Green
    Write-Host '(plus the password from config\local.yaml - send that separately)' -ForegroundColor Green
    Write-Host '============================================================' -ForegroundColor Green
    Write-Host ''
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

# --- Tailscale Funnel (default) ------------------------------------------------------------------

# A fresh install isn't on the PATH of terminals opened before it, so also try the default location.
$tailscale = $null
$cmd = Get-Command tailscale -ErrorAction SilentlyContinue
if ($null -ne $cmd) {
    $tailscale = $cmd.Source
} elseif (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe") {
    $tailscale = "$env:ProgramFiles\Tailscale\tailscale.exe"
}

if (-not $Cloudflare -and $null -ne $tailscale) {
    $state = $null
    try { $state = (& $tailscale status --json | Out-String | ConvertFrom-Json) } catch {}
    if ($null -eq $state -or $state.BackendState -ne 'Running') {
        Write-Host ''
        Write-Host 'Tailscale is installed but not connected.' -ForegroundColor Red
        Write-Host 'Open Tailscale from the Start menu (or the tray icon) and sign in / click Connect,'
        Write-Host 'then run "npm run tunnel" again. (Or use "npm run tunnel:cloudflare" instead.)'
        exit 1
    }

    Write-Host "Starting Tailscale Funnel to $target ..."
    Write-Host 'Make sure "npm start" is running in another window. Press Ctrl+C here to stop the tunnel.'
    Write-Host 'If Tailscale asks you to enable Funnel, open the link it prints, approve, and it carries on.'
    Write-Host ''

    $shown = $false
    # Foreground funnel: stops (and removes its config) when this window is closed or Ctrl+C is pressed.
    & $tailscale funnel $target 2>&1 | ForEach-Object {
        $text = "$_"
        if (-not $shown -and $text -match '(https://[a-z0-9-]+\.[a-z0-9-]+\.ts\.net)') {
            $shown = $true
            Write-Host $text
            Show-ShareUrl $Matches[1]
        } elseif ($text -match 'listener already exists') {
            Write-Host $text
            Write-Host ''
            Write-Host 'A Tailscale Funnel is already running - probably another tunnel window.' -ForegroundColor Red
            Write-Host 'Close that window (or press Ctrl+C in it), then run "npm run tunnel" again.'
            Write-Host 'If none is open, run "tailscale funnel reset" to clear a leftover funnel.'
        } else {
            Write-Host $text
        }
    }
    exit $LASTEXITCODE
}

# --- Cloudflare quick tunnel (fallback) ----------------------------------------------------------

$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if ($null -eq $cloudflared) {
    Write-Host ''
    if ($Cloudflare) {
        Write-Host 'cloudflared is not installed (or not on PATH).' -ForegroundColor Red
        Write-Host 'Install it with:' -ForegroundColor Yellow
        Write-Host '    winget install --id Cloudflare.cloudflared'
    } else {
        Write-Host 'No tunnel program found.' -ForegroundColor Red
        Write-Host 'Install Tailscale (recommended) from https://tailscale.com/download and sign in,' -ForegroundColor Yellow
        Write-Host 'or install cloudflared with:  winget install --id Cloudflare.cloudflared' -ForegroundColor Yellow
    }
    Write-Host 'then close and reopen this terminal and run "npm run tunnel" again.'
    exit 1
}

Write-Host "Starting Cloudflare quick tunnel to $target ..."
Write-Host 'Make sure "npm start" is running in another window. Press Ctrl+C here to stop the tunnel.'
Write-Host ''

$shown = $false
# cloudflared logs to stderr; 2>&1 merges it so we can watch for the URL line.
& $cloudflared.Source tunnel --no-autoupdate --url $target 2>&1 | ForEach-Object {
    $text = "$_"
    if (-not $shown -and $text -match '(https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com)') {
        $shown = $true
        Show-ShareUrl $Matches[1]
    } else {
        Write-Host $text
    }
}
