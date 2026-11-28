#!/usr/bin/env bash
# Install opencode-move-session-plugin into opencode's config directory
# (Linux/macOS).
# v2 branch: requires opencode v2.0.0 or newer (ctx.session.move). For
# opencode v1.x use the "v1" branch of this repository.
#
# Only one file is installed. Legacy files from earlier versions are warned
# about but never removed without explicit consent (--remove-legacy).
set -euo pipefail

# Same lookup order opencode itself uses: an explicit config directory wins,
# then the XDG base directory, then ~/.config.
DEST="${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
SRC="$(cd "$(dirname "$0")" && pwd)"

mkdir -p "$DEST/plugins"

cp "$SRC/plugins/move-session.js" "$DEST/plugins/"
echo "installed: $DEST/plugins/move-session.js"

# Legacy files: the v1 command stub (it registers a model-driven command with
# the same name and can shadow this plugin), plus leftovers from
# opencode-move-session (bash) and opencode-move-session-ps (PowerShell).
LEGACY=()
[ -f "$DEST/commands/move-session.md" ]           && LEGACY+=("$DEST/commands/move-session.md")
[ -f "$DEST/plugins/session-env.js" ]             && LEGACY+=("$DEST/plugins/session-env.js")
[ -f "$DEST/plugins/move-session-auto-undo.js" ]  && LEGACY+=("$DEST/plugins/move-session-auto-undo.js")
[ -f "$DEST/commands/move-session.ps1" ]          && LEGACY+=("$DEST/commands/move-session.ps1")

if [ "${#LEGACY[@]}" -gt 0 ]; then
  if [ "${1:-}" = "--remove-legacy" ]; then
    for f in "${LEGACY[@]}"; do
      rm -f "$f"
      echo "removed legacy: $f"
    done
  else
    echo "" >&2
    echo "WARNING: legacy move-session files detected; they will conflict with this plugin:" >&2
    for f in "${LEGACY[@]}"; do echo "  $f" >&2; done
    echo "Remove them manually (or re-run: $0 --remove-legacy), then restart opencode." >&2
  fi
fi

echo ""
echo "Restart opencode for changes to take effect."
