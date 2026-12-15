# Kewbox launcher (no console window). Called by Kewbox.vbs / Kewbox-LAN.vbs / Kewbox-stop.vbs.
# Usage: powershell -ExecutionPolicy Bypass -File kewbox.ps1 [start|stop] [-Lan]
param([string]$Action = 'start', [switch]$Lan, [switch]$Quiet)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$pidFile = Join-Path $root 'kewbox.pid'
$logFile = Join-Path $root 'kewbox.log'
$port = if ($env:PORT) { $env:PORT } else { '3000' }
$url = "http://localhost:$port"

Add-Type -AssemblyName System.Windows.Forms
function Notify($text) { if ($Quiet) { Write-Output $text; return }; [void][System.Windows.Forms.MessageBox]::Show($text, 'Kewbox') }

function Test-Up {
  try { return (Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { return $false }
}
function Stop-Kewbox {
  if (-not (Test-Path $pidFile)) { return $false }
  $raw = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
  $id = 0
  if (-not [int]::TryParse([string]$raw, [ref]$id)) { return $false }
  # stop only our own server: a node process whose command line runs server.js from this folder
  # (after a reboot the PID may belong to another node app)
  $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
  if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -match 'server\.js') { Stop-Process -Id $id -Force; return $true }
  return $false
}

if ($Action -eq 'stop') {
  if (Stop-Kewbox) { Notify 'Kewbox stopped.' } else { Notify 'Kewbox was not running (or was started another way).' }
  exit 0
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Notify 'Node.js was not found. Install Node.js LTS first.'; exit 1 }

if (-not (Test-Up)) {
  if (-not (Test-Path (Join-Path $root 'node_modules'))) {
    $npm = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'npm install' -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
    if ($npm.ExitCode -ne 0) { Notify 'npm install failed. Run it manually in the Kewbox folder.'; exit 1 }
  }
  if ($Lan) { $env:HOST = '0.0.0.0' }
  $proc = Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput $logFile -RedirectStandardError (Join-Path $root 'kewbox.err.log') -PassThru
  Set-Content -Path $pidFile -Value $proc.Id
  $ok = $false
  for ($i = 0; $i -lt 40 -and -not $ok; $i++) { Start-Sleep -Milliseconds 500; $ok = Test-Up }
  if (-not $ok) { Notify "Kewbox did not start. See kewbox.err.log in the Kewbox folder."; exit 1 }
}

if ($Quiet) { Write-Output 'started'; exit 0 }
# open as an app window without the address bar: Edge, then Chrome, then the default browser
foreach ($b in 'msedge', 'chrome') {
  try { Start-Process $b -ArgumentList "--app=$url" -ErrorAction Stop; exit 0 } catch {}
}
Start-Process $url

