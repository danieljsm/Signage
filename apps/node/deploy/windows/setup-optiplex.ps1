# Run as Administrator on the Dell OptiPlex 3020
param(
    [string]$DisplayId = "optiplex-main"
)

$ErrorActionPreference = "Stop"

Write-Host "1. Opening Windows Firewall port 3000 (TCP)..." -ForegroundColor Cyan
$ruleName = "Digital Signage Server (TCP 3000)"
if (-not (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow | Out-Null
    Write-Host "   Firewall rule created." -ForegroundColor Green
} else {
    Write-Host "   Firewall rule already exists." -ForegroundColor Yellow
}

Write-Host "2. Disabling sleep and monitor timeout on AC power..." -ForegroundColor Cyan
powercfg /change monitor-timeout-ac 0
powercfg /change standby-timeout-ac 0
Write-Host "   Power settings updated." -ForegroundColor Green

Write-Host "3. Adding kiosk launcher to Windows Startup..." -ForegroundColor Cyan
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$kioskBat = Join-Path $scriptDir "start-kiosk.bat"

# Update DISPLAY_ID in start-kiosk.bat if a custom one was passed.
# Build the replacement line directly instead of using -replace, whose
# replacement string treats '$' as a group reference.
if ($DisplayId -ne "optiplex-main") {
    if ($DisplayId -match '["\r\n]') {
        throw "DisplayId must not contain quotes or line breaks: $DisplayId"
    }
    $lines = Get-Content $kioskBat | ForEach-Object {
        if ($_ -match '^set "DISPLAY_ID=.*"$') {
            'set "DISPLAY_ID=' + $DisplayId + '"'
        } else {
            $_
        }
    }
    Set-Content -Path $kioskBat -Value $lines
}

$startupFolder = [Environment]::GetFolderPath("Startup")
$shortcutPath = Join-Path $startupFolder "SignageKiosk.lnk"

$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $kioskBat
$shortcut.WorkingDirectory = $scriptDir
$shortcut.WindowStyle = 7 # Minimized console while waiting for Docker
$shortcut.Save()

Write-Host "   Startup shortcut created at: $shortcutPath" -ForegroundColor Green
Write-Host "Done! Make sure Docker Desktop is set to 'Start Docker Desktop when you sign in to your computer'." -ForegroundColor Green
