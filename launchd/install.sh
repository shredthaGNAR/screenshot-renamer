#!/bin/zsh
# Installs the launchd screenshot renamer:
#   ~/Library/Scripts/rename-new-screenshots.sh         (shim launchd calls)
#   ~/Library/Scripts/screenshot-renamer/rename.py      (the worker)
#   ~/Library/Scripts/screenshot-renamer/screenshot-namer  (on-device helper)
#   ~/.config/screenshot-renamer/config                 (created if missing)
# Safe to re-run after changing code or rebuilding the helper.
set -euo pipefail

HERE="${0:A:h}"
PROJECT="${HERE:h}"
SCRIPTS="$HOME/Library/Scripts"
DEST="$SCRIPTS/screenshot-renamer"
CONFIG_DIR="$HOME/.config/screenshot-renamer"
AGENT="nz.glen.screenshot-renamer"
PLIST="$HOME/Library/LaunchAgents/$AGENT.plist"
HELPER="$PROJECT/assets/screenshot-namer"

if [[ ! -x "$HELPER" ]]; then
  echo "Helper not built. Run: npm run build:swift  (in $PROJECT)" >&2
  exit 1
fi

mkdir -p "$DEST" "$CONFIG_DIR"

# Keep the old Shortcut-based script once, in case you want it back.
OLD="$SCRIPTS/rename-new-screenshots.sh"
if [[ -f "$OLD" ]] && ! grep -q "screenshot-renamer/rename.py" "$OLD"; then
  cp "$OLD" "$OLD.shortcut-version.bak"
  echo "Backed up old script -> $OLD.shortcut-version.bak"
fi

install -m 755 "$HERE/rename-new-screenshots.sh" "$OLD"
install -m 644 "$HERE/rename.py" "$DEST/rename.py"
install -m 755 "$HELPER" "$DEST/screenshot-namer"

if [[ ! -f "$CONFIG_DIR/config" ]]; then
  install -m 644 "$HERE/config.example" "$CONFIG_DIR/config"
  echo "Created $CONFIG_DIR/config"
else
  echo "Kept existing $CONFIG_DIR/config"
fi

if [[ ! -f "$PLIST" ]]; then
  # The agent needs absolute paths, so fill them in for this Mac.
  WATCH_DIR=$(defaults read com.apple.screencapture location 2>/dev/null || echo "$HOME/Desktop")
  WATCH_DIR=${WATCH_DIR/#\~/$HOME}
  mkdir -p "${PLIST:h}"
  sed -e "s|__SCREENSHOTS_DIR__|$WATCH_DIR|g" -e "s|__HOME__|$HOME|g" \
    "$HERE/$AGENT.plist.template" > "$PLIST"
  echo "Installed $PLIST (watching $WATCH_DIR)"
fi
if ! launchctl print "gui/$(id -u)/$AGENT" >/dev/null 2>&1; then
  launchctl enable "gui/$(id -u)/$AGENT"
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Loaded $AGENT"
else
  echo "$AGENT already loaded (picks up the new script on its next run)"
fi

echo
/usr/bin/python3 "$DEST/rename.py" --check || true
