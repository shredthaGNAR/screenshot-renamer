#!/bin/zsh
# Called by the nz.glen.screenshot-renamer launchd agent (WatchPaths on the
# screenshot folder). The work happens in rename.py, which names screenshots with
# the same on-device helper as the Raycast extension. Settings live in
# ~/.config/screenshot-renamer/config.
exec /usr/bin/python3 "$HOME/Library/Scripts/screenshot-renamer/rename.py" "$@"
