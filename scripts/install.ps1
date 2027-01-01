# Installs the version that was built last and opens it. Never discards text:
# if AeoMark does not close by itself, nothing is installed. Since 0.4.0 it keeps
# unsaved changes when it closes, or asks, depending on its settings.
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 [-Open file.md]
param([string]$Open)
$ErrorActionPreference = 'Stop'
$installed = Join-Path $env:LOCALAPPDATA 'AeoMark\aeomark.exe'
$bundle = Join-Path $PSScriptRoot '..\src-tauri\target\release\bundle\nsis'
$setup = Get-ChildItem $bundle -Filter '*-setup.exe' | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $setup) { throw 'No installer found. Run "npm run tauri build" first.' }

$running = @(Get-Process aeomark -ErrorAction Ignore | Where-Object { $_.Path -eq $installed })
$keeps = (Test-Path $installed) -and [version](Get-Item $installed).VersionInfo.FileVersion -ge [version]'0.4.0'
foreach ($p in $running) {
  if (-not $keeps -and $p.MainWindowTitle.StartsWith([string][char]0x25CF)) { throw 'AeoMark has unsaved changes. Nothing was installed.' }
}
foreach ($p in $running) {
  if (-not $Open) {
    $line = (Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)").CommandLine
    if ($line -match '^(?:"[^"]*"|\S+)\s+"?(.+?)"?\s*$' -and (Test-Path -LiteralPath $Matches[1])) {
      # Only when that file is still the one being shown.
      if ($p.MainWindowTitle.StartsWith((Split-Path $Matches[1] -Leaf))) { $Open = $Matches[1] }
    }
  }
  [void]$p.CloseMainWindow()
  if (-not $p.WaitForExit(10000)) { throw 'AeoMark did not close. Nothing was installed.' }
}

$result = Start-Process $setup.FullName -ArgumentList '/S' -Wait -PassThru
if ($result.ExitCode -ne 0) { throw "The installer failed with code $($result.ExitCode)." }

# Explorer starts it, so that it does not depend on the terminal.
$link = Join-Path $env:TEMP 'aeomark-open.lnk'
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
$shortcut.TargetPath = $installed
# Brings back the files of all tabs.
$shortcut.Arguments = '--reopen'
if ($Open) { $shortcut.Arguments += ' "' + $Open + '"' }
$shortcut.Save()
explorer.exe $link
Start-Sleep -Seconds 4
Remove-Item -LiteralPath $link
$file = Get-Item $installed
Write-Output "INSTALLED $($file.Length) bytes, built $($file.LastWriteTime)"
Get-Process aeomark -ErrorAction Ignore | ForEach-Object { Write-Output "RUNNING $($_.Id) $($_.Path) [$($_.MainWindowTitle)]" }
