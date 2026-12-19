<#
.SYNOPSIS
  Uninstall GemiPulse plugin for Antigravity on Windows 11.
.EXAMPLE
  .\scripts\uninstall.ps1
  .\scripts\uninstall.ps1 --purge
#>
[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ForwardArgs
)

$ErrorActionPreference = 'Stop'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "[GemiPulse] Error: Node.js not found in PATH." -ForegroundColor Red
  exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$uninstallerPath = Join-Path $scriptDir 'uninstall.mjs'

& $nodeCmd.Source --no-warnings $uninstallerPath @ForwardArgs
exit $LASTEXITCODE
