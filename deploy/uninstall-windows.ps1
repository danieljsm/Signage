param(
    [switch]$PurgeData
)

$ErrorActionPreference = 'Stop'
$InstallDir = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Signage')).TrimEnd('\')
$ConfigPath = Join-Path $InstallDir 'signage.env.json'
$DataDir = Join-Path $InstallDir 'data'

if (Test-Path $ConfigPath) {
    try {
        $Config = Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
        if ($Config.SIGNAGE_DATA_DIR) { $DataDir = [IO.Path]::GetFullPath([string]$Config.SIGNAGE_DATA_DIR) }
    } catch {
        Write-Warning 'Could not read the app config; using the default data folder.'
    }
}

$StopScript = Join-Path $PSScriptRoot 'stop-windows.ps1'
if (Test-Path $StopScript) { & $StopScript }

$StartupShortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'FRAME-Work Signage.lnk'
$ManagerShortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'FRAME-Work Signage Manager.lnk'
Remove-Item $StartupShortcut, $ManagerShortcut -Force -ErrorAction SilentlyContinue

$InstallPrefix = $InstallDir + '\'
$IsAppData = $DataDir.StartsWith($InstallPrefix, [StringComparison]::OrdinalIgnoreCase)
if ($PurgeData -and -not $IsAppData) {
    throw "Refusing to delete data outside the app folder: $DataDir"
}

if (Test-Path $DataDir) {
    if ($PurgeData) {
        Remove-Item $DataDir -Recurse -Force
        Write-Host 'Signage media, schedules, and user data deleted.'
    } elseif ($IsAppData) {
        $BackupName = 'Signage-data-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
        $BackupPath = Join-Path $env:LOCALAPPDATA $BackupName
        Move-Item $DataDir $BackupPath
        Write-Host "Signage data preserved at $BackupPath"
    } else {
        Write-Host "Signage data is outside the app folder and was left at $DataDir"
    }
}

if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force }
Write-Host 'FRAME/WORK Signage has been uninstalled for this Windows user.'