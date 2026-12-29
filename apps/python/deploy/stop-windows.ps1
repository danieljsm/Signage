$ErrorActionPreference = 'Stop'

$InstallDir = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Signage')).TrimEnd('\')
$BrowserProfile = Join-Path $InstallDir 'ChromiumDisplay2'
$Processes = Get-CimInstance Win32_Process | Where-Object {
    if (-not $_.CommandLine) { return $false }
    $_.CommandLine.IndexOf($InstallDir, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
        $_.CommandLine.IndexOf($BrowserProfile, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

if (-not $Processes) {
    Write-Host 'No FRAME/WORK Signage processes are running.'
    exit 0
}

foreach ($Process in $Processes) {
    try {
        Stop-Process -Id $Process.ProcessId -Force -ErrorAction Stop
        Write-Host "Stopped $($Process.Name) (PID $($Process.ProcessId))."
    } catch {
        Write-Warning "Could not stop $($Process.Name) (PID $($Process.ProcessId)): $($_.Exception.Message)"
    }
}