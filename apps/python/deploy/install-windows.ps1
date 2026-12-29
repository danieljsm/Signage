$ErrorActionPreference = 'Stop'

$SourceDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$InstallDir = Join-Path $env:LOCALAPPDATA 'Signage'
$VenvDir = Join-Path $InstallDir '.venv'
$Python = Join-Path $VenvDir 'Scripts\python.exe'

$PythonLauncher = Get-Command py -ErrorAction SilentlyContinue
if ($PythonLauncher) {
    & $PythonLauncher.Source -3 -m venv $VenvDir
} else {
    $PythonCommand = Get-Command python -ErrorAction SilentlyContinue
    if (-not $PythonCommand) {
        throw 'Python 3.11 or newer is required. Install it for this Windows user, then rerun this script.'
    }
    & $PythonCommand.Source -m venv $VenvDir
}
if ($LASTEXITCODE -ne 0) { throw 'Could not create the signage Python environment.' }

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
foreach ($File in @('app.py', 'desktop_app.py', 'requirements.txt')) {
    Copy-Item -Force (Join-Path $SourceDir $File) (Join-Path $InstallDir $File)
}
foreach ($Directory in @('deploy', 'static', 'templates')) {
    Copy-Item -Recurse -Force (Join-Path $SourceDir $Directory) (Join-Path $InstallDir $Directory)
}

& $Python -m pip install -r (Join-Path $InstallDir 'requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Could not install signage dependencies.' }

$KeyBytes = New-Object byte[] 32
$Random = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $Random.GetBytes($KeyBytes) } finally { $Random.Dispose() }
$GeneratedSessionKey = [BitConverter]::ToString($KeyBytes).Replace('-', '').ToLowerInvariant()
$ConfigPath = Join-Path $InstallDir 'signage.env.json'
$PreviousConfig = if (Test-Path $ConfigPath) {
    Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
} else {
    $null
}
function Get-PreviousConfigValue($Name, $Fallback) {
    if ($PreviousConfig -and $PreviousConfig.PSObject.Properties.Name -contains $Name -and $PreviousConfig.$Name) {
        return [string]$PreviousConfig.$Name
    }
    return $Fallback
}
$Config = @{
    SIGNAGE_SECRET_KEY = Get-PreviousConfigValue 'SIGNAGE_SECRET_KEY' $GeneratedSessionKey
    SIGNAGE_DATA_DIR = Get-PreviousConfigValue 'SIGNAGE_DATA_DIR' (Join-Path $InstallDir 'data')
}
foreach ($Name in @('SIGNAGE_ADMIN_USER', 'SIGNAGE_ADMIN_PASSWORD')) {
    $Value = Get-PreviousConfigValue $Name ''
    if ($Value) { $Config[$Name] = $Value }
}
$Config | ConvertTo-Json | Set-Content -Encoding UTF8 $ConfigPath

$StartupDir = [Environment]::GetFolderPath('Startup')
$ShortcutPath = Join-Path $StartupDir 'FRAME-Work Signage.lnk'
$PowerShellCommand = Get-Command powershell.exe -ErrorAction SilentlyContinue
if (-not $PowerShellCommand) { $PowerShellCommand = Get-Command pwsh.exe -ErrorAction SilentlyContinue }
if (-not $PowerShellCommand) { throw 'PowerShell could not be located for the Windows startup shortcut.' }
$PowerShellPath = $PowerShellCommand.Source
$LauncherPath = Join-Path $InstallDir 'deploy\windows-launch.ps1'
$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($ShortcutPath)
$Shortcut.TargetPath = $PowerShellPath
$Shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$LauncherPath`""
$Shortcut.WorkingDirectory = $InstallDir
$Shortcut.WindowStyle = 7
$Shortcut.Save()

$ProgramsDir = [Environment]::GetFolderPath('Programs')
$ManagerShortcut = $Shell.CreateShortcut((Join-Path $ProgramsDir 'FRAME-Work Signage Manager.lnk'))
$ManagerShortcut.TargetPath = Join-Path $VenvDir 'Scripts\pythonw.exe'
$ManagerShortcut.Arguments = "`"$(Join-Path $InstallDir 'desktop_app.py')`""
$ManagerShortcut.WorkingDirectory = $InstallDir
$ManagerShortcut.Save()

Start-Process -FilePath $PowerShellPath `
    -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$LauncherPath`"") `
    -WindowStyle Hidden

Write-Host ''
Write-Host 'FRAME/WORK Signage is installed for this Windows user.'
Write-Host 'Admin page: http://localhost:8080'
Write-Host 'Display:    http://localhost:8080/display'
Write-Host 'First-login username: admin. If SIGNAGE_ADMIN_PASSWORD is not set in signage.env.json, the server generates a random initial password and prints it once on startup; you will be required to change it.'
Write-Host 'The player opens on Windows Display 2 when that monitor is connected.'
Write-Host 'The web server and player controller start when this user signs in.'
Write-Host 'Launch FRAME-Work Signage Manager from the Start Menu to manage it in a desktop window.'