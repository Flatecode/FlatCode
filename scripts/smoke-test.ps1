# Installs FlatCode silently, then checks that the installed app and the portable app both open a window.
$ErrorActionPreference = 'Stop'

function Get-One($pattern) {
  $found = @(Get-ChildItem $pattern)
  if ($found.Count -ne 1) { throw "Expected one file for $pattern, found $($found.Count)." }
  $found[0].FullName
}

function Test-Opens($exe, $name) {
  $before = @(Get-Process FlatCode -ErrorAction SilentlyContinue | ForEach-Object Id)
  Start-Process $exe
  $deadline = (Get-Date).AddSeconds(90)
  $window = $null
  while (-not $window -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $window = Get-Process FlatCode -ErrorAction SilentlyContinue |
      Where-Object { $_.Id -notin $before -and $_.MainWindowTitle -eq 'FlatCode' } | Select-Object -First 1
  }
  if (-not $window) { throw "$name did not open a window." }
  Start-Sleep -Seconds 3
  if ($window.HasExited) { throw "$name closed by itself." }
  Write-Host "$name opened from $($window.Path)"
  [void]$window.CloseMainWindow()
  if (-not $window.WaitForExit(15000)) { throw "$name did not close when asked." }
}

$setup = Get-One 'dist/FlatCode-Setup-*.exe'
$portable = Get-One 'dist/FlatCode-Portable-*.exe'
$target = Join-Path ([IO.Path]::GetTempPath()) 'FlatCodeInstalled'

$install = Start-Process $setup -ArgumentList '/S', '/currentuser', "/D=$target" -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "The installer failed with exit code $($install.ExitCode)." }

Test-Opens (Join-Path $target 'FlatCode.exe') 'The installed app'
Test-Opens $portable 'The portable app'
