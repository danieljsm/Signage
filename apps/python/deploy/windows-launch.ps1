$ErrorActionPreference = 'Stop'

$InstallDir = Split-Path -Parent $PSScriptRoot
$ConfigPath = Join-Path $InstallDir 'signage.env.json'
$Config = Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
foreach ($Name in @('SIGNAGE_ADMIN_USER', 'SIGNAGE_ADMIN_PASSWORD', 'SIGNAGE_SECRET_KEY', 'SIGNAGE_DATA_DIR')) {
    [Environment]::SetEnvironmentVariable($Name, [string]$Config.$Name, 'Process')
}

$Python = Join-Path $InstallDir '.venv\Scripts\python.exe'
$Waitress = Join-Path $InstallDir '.venv\Scripts\waitress-serve.exe'
$Agent = Join-Path $PSScriptRoot 'windows_player_agent.py'
$Logs = Join-Path $InstallDir 'logs'
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Test-LocalPort($Port) {
    $Client = [System.Net.Sockets.TcpClient]::new()
    try {
        $Attempt = $Client.BeginConnect('127.0.0.1', $Port, $null, $null)
        if (-not $Attempt.AsyncWaitHandle.WaitOne(300)) { return $false }
        $Client.EndConnect($Attempt)
        return $true
    } catch {
        return $false
    } finally {
        $Client.Dispose()
    }
}

if (-not (Test-LocalPort 8080)) {
    Start-Process -FilePath $Waitress `
        -ArgumentList @('--listen=0.0.0.0:8080', 'app:app') `
        -WorkingDirectory $InstallDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $Logs 'server.log') `
        -RedirectStandardError (Join-Path $Logs 'server-error.log')
}

if (-not (Test-LocalPort 8091)) {
    Start-Process -FilePath $Python `
        -ArgumentList @('-u', "`"$Agent`"") `
        -WorkingDirectory $InstallDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $Logs 'player-agent.log') `
        -RedirectStandardError (Join-Path $Logs 'player-agent-error.log')
}