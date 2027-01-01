# Builds the installer for publishing. Keeps the folder names of this computer
# out of the program.
#   powershell -ExecutionPolicy Bypass -File scripts\release.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
$previous = $env:CARGO_ENCODED_RUSTFLAGS
Push-Location $root
try {
  node scripts/licenses.mjs
  if ($LASTEXITCODE) { throw 'Could not collect the licenses.' }
  # The last match wins, so the most specific folders come last.
  $env:CARGO_ENCODED_RUSTFLAGS = @(
    "--remap-path-prefix=$env:USERPROFILE=~"
    "--remap-path-prefix=$root=aeomark"
    "--remap-path-prefix=$cargoHome=cargo"
  ) -join [char]0x1f
  npm run tauri build
  if ($LASTEXITCODE) { throw 'The build failed.' }
} finally {
  $env:CARGO_ENCODED_RUSTFLAGS = $previous
  Pop-Location
}
