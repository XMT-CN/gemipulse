<#
.SYNOPSIS
  Install GemiPulse plugin for Antigravity on Windows 11.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
  .\scripts\install.ps1 --skip-tests
#>
[CmdletBinding()]
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ForwardArgs
)

$ErrorActionPreference = 'Stop'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "[GemiPulse] Error: Node.js >= 22.0.0 was not found in PATH." -ForegroundColor Red
  Write-Host "Install Node.js 22 LTS via winget:" -ForegroundColor Yellow
  Write-Host "  winget install OpenJS.NodeJS.LTS" -ForegroundColor Cyan
  exit 1
}

$nodeVerRaw = (& $nodeCmd.Source -v).Trim()
$nodeMajor = 0
if ($nodeVerRaw -match '^v(\d+)\.') {
  $nodeMajor = [int]$Matches[1]
}
if ($nodeMajor -lt 22) {
  Write-Host "[GemiPulse] Error: Node.js >= 22.0.0 is required (found $nodeVerRaw)." -ForegroundColor Red
  Write-Host "Upgrade Node.js via: winget upgrade OpenJS.NodeJS.LTS" -ForegroundColor Yellow
  exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$installerPath = Join-Path $scriptDir 'install.mjs'

& $nodeCmd.Source --no-warnings $installerPath @ForwardArgs
exit $LASTEXITCODE
