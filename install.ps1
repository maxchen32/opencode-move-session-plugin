# opencode-move-session-plugin installer (Windows)
# Copies the plugin + command stub into ~/.config/opencode.
#
# Legacy files from the bash original or its PowerShell fork define the same
# /move-session command and must be removed for this plugin to take over.
# Nothing is deleted automatically: pass -RemoveLegacy to opt in, or delete
# the files listed below yourself.

param(
  [switch]$RemoveLegacy
)

$ErrorActionPreference = 'Stop'
$src = $PSScriptRoot
$dest = "$env:USERPROFILE\.config\opencode"

New-Item -ItemType Directory -Path "$dest\plugins", "$dest\commands" -Force | Out-Null

Copy-Item "$src\plugins\move-session.js"  "$dest\plugins\" -Force
Copy-Item "$src\commands\move-session.md" "$dest\commands\" -Force
Write-Host "installed: $dest\plugins\move-session.js"
Write-Host "installed: $dest\commands\move-session.md"

# Legacy files from the bash original or its PowerShell fork — superseded by
# this plugin. They are NOT removed without explicit consent (-RemoveLegacy).
$legacy = @(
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
