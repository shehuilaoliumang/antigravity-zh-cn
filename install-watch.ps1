# Antigravity Desktop zh-CN patch - register a current-user logon task.
# No administrator required. Does not modify the Antigravity install directory
# and does not disable official updates. The task starts a hidden logon-only
# helper (wscript + node --logon). There is no directory watch and no 15-minute poll.
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Vbs = Join-Path $Root 'watch-hidden.vbs'
$TaskName = 'AntigravityZhCnReapply'
$Wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'

if (-not (Test-Path -LiteralPath $Vbs)) {
    throw 'watch-hidden.vbs not found'
}
if (-not (Test-Path -LiteralPath $Wscript)) {
    throw 'wscript.exe not found'
}

# Stop any leftover long-running watcher, then replace the task definition.
if (Test-Path -LiteralPath $Vbs) {
    try {
        Start-Process -FilePath $Wscript -ArgumentList @('//nologo','//B',"`"$Vbs`"","--stop") -WindowStyle Hidden -Wait | Out-Null
    } catch { }
}
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
    try { Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}

$arg = '//nologo //B "' + $Vbs + '"'
$action = New-ScheduledTaskAction -Execute $Wscript -Argument $arg
$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -MultipleInstances IgnoreNew
$settings.Hidden = $true
$settings.DisallowStartIfOnBatteries = $false
$settings.StopIfGoingOnBatteries = $false

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User $userId -Force | Out-Null

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
if ($task.State -eq 'Disabled') {
    throw "Scheduled task $TaskName was created but is disabled."
}
$cmd = [string]$task.Actions.Execute
$taskArg = [string]$task.Actions.Arguments
if ($cmd -notlike '*wscript.exe' -or $taskArg -notlike '*watch-hidden.vbs*') {
    throw "Scheduled task did not record the hidden launcher: $cmd $taskArg"
}

# Start the hidden logon helper now so a logoff is not required.
try {
    Start-ScheduledTask -TaskName $TaskName
} catch {
    throw ("Registered $TaskName but failed to start the logon helper: " + $_.Exception.Message)
}

Write-Host "Registered current-user logon task: $TaskName"
Write-Host "It starts a hidden helper that checks once at logon. It does not watch the install directory."
Write-Host "If Antigravity is already running at logon, it waits for a clean quit, then re-applies if needed, and exits. It never kills processes and does not write while the app is running."
Write-Host "Log: %LOCALAPPDATA%\antigravity-zh-cn\watch.log"
Write-Host ""
Write-Host "Disable (keep task definition): Disable-ScheduledTask -TaskName $TaskName"
Write-Host "Remove:                        .\uninstall-watch.ps1"
Write-Host "Manual read-only detect:       .\watch.ps1 -Detect"
