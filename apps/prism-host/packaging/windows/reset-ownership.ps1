# For when every owner device of this host is lost: revokes them all and restarts Prism Host,
# which then shows a new setup code. The photo library is untouched. The Start menu runs this.

$identity = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $identity.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Start-Process powershell.exe -Verb RunAs -ArgumentList @(
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`""
  )
  exit
}

Add-Type -AssemblyName System.Windows.Forms
$answer = [System.Windows.Forms.MessageBox]::Show(
  "Revoke every owner device of this Prism Host? Their access stops at once, and the host shows a new setup code.",
  'Reset Prism Host ownership', 'OKCancel', 'Warning')
if ($answer -ne 'OK') {
  exit
}

$ErrorActionPreference = 'Stop'
Stop-Service PrismHost
# The same data folder as the service's, which PrismHostService.xml sets.
$env:PRISM_HOST_DATA_DIR = Join-Path $env:ProgramData 'Prism Host\data'
& (Join-Path $PSScriptRoot 'runtime\node.exe') (Join-Path $PSScriptRoot 'app\index.js') --reset-ownership
if ($LASTEXITCODE -ne 0) {
  Start-Service PrismHost
  throw "Prism Host could not reset ownership (exit code $LASTEXITCODE)."
}
Start-Service PrismHost
& (Join-Path $PSScriptRoot 'show-setup-code.ps1')
