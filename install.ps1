# opencode-move-session-plugin installer (Windows) - v2 branch.
# Copies the server plugin into opencode's config directory.
#
# Requires opencode v2.0.0 or newer: the plugin uses the server-side
# ctx.session.move API, which v1.x does not provide. For opencode v1.x use
# the "v1" branch of this repository instead.
#
# Older installs shipped a commands/move-session.md stub that registered a
# model-driven command with the same name and could shadow this plugin. It is
# no longer installed and is listed as legacy below. Nothing is deleted
# automatically: pass -RemoveLegacy to opt in, or delete the files yourself.

param(
  [switch]$RemoveLegacy
)

$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
# Same lookup order opencode itself uses: an explicit config directory wins,
# then the XDG base directory, then ~/.config. These are ordinary environment
# variables, so they behave identically on Windows.
if ($env:OPENCODE_CONFIG_DIR) {
  $dest = $env:OPENCODE_CONFIG_DIR
} elseif ($env:XDG_CONFIG_HOME) {
  $dest = Join-Path $env:XDG_CONFIG_HOME "opencode"
} else {
  $dest = Join-Path $env:USERPROFILE ".config\opencode"
}

New-Item -ItemType Directory -Path "$dest\plugins" -Force | Out-Null

Copy-Item "$src\plugins\move-session.js" "$dest\plugins\" -Force
Write-Host "installed: $dest\plugins\move-session.js"

# Files from earlier versions of this plugin, its bash original, or its
# PowerShell fork. All of them define the same /move-session command and
# conflict with this plugin. They are NOT removed without explicit consent
# (-RemoveLegacy).
$legacy = @(
  "$dest\commands\move-session.md",
  "$dest\plugins\session-env.js",
  "$dest\plugins\move-session-auto-undo.js",
  "$dest\commands\move-session.ps1"
)
$found = @($legacy | Where-Object { Test-Path -LiteralPath $_ })

if ($found.Count -gt 0) {
  if ($RemoveLegacy) {
    foreach ($f in $found) {
      Remove-Item -LiteralPath $f -Force
      Write-Host "removed legacy: $f"
    }
  } else {
    Write-Host ""
    Write-Host "WARNING: legacy move-session files detected; they will conflict with this plugin:"
    foreach ($f in $found) { Write-Host "  $f" }
    Write-Host "Re-run with -RemoveLegacy to delete them, or remove them manually, then restart opencode."
  }
}

Write-Host ""
Write-Host "Restart opencode for changes to take effect."
