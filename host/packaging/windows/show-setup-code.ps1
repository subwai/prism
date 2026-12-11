# Shows Prism Host's setup code: the one-time code that the first device to enter it, in the
# Prism desktop app, becomes this host's owner with. The installer's last page and the Start menu
# run this. The host writes the code to its data folder, which only administrators can read, so
# this asks to run as one.

$dataFolder = Join-Path $env:ProgramData 'Prism Host\data'
$codeFile = Join-Path $dataFolder 'setup-code.json'

$identity = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', "`"$PSCommandPath`""
  )
  exit
}

# Returns the code the host has written, if it still works, after waiting up to $Seconds for it.
function Wait-SetupCode([int]$Seconds) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  do {
    if (Test-Path $codeFile) {
      $setup = Get-Content $codeFile -Raw | ConvertFrom-Json
      if ([DateTime]$setup.expiresAt -gt (Get-Date)) {
        return $setup
      }
    }
    Start-Sleep -Seconds 1
  } while ((Get-Date) -lt $deadline)
  return $null
}

# A just-installed host may still be starting.
$setup = Wait-SetupCode 15
if (-not $setup) {
  # A code works for a few minutes. A host with no owner shows a new one each time it starts.
  Restart-Service PrismHost
  $setup = Wait-SetupCode 30
}

Add-Type -AssemblyName System.Windows.Forms
if ($setup) {
  $until = ([DateTime]$setup.expiresAt).ToShortTimeString()
  $message = "To set up `"$($setup.hostName)`", choose it in Prism on your computer and enter this code:`n`n" +
    "$($setup.code)`n`nThe code works until $until. Press Ctrl+C to copy this message."
} else {
  $message = "This host already has an owner. To add a device, open Library hosts in Prism on an " +
    "owner's device. If every owner device is lost, choose Reset Ownership in the Start menu."
}
[void][System.Windows.Forms.MessageBox]::Show($message, 'Prism Host setup code')
