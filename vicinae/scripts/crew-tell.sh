#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title Tell a Crew agent
# @vicinae.mode silent
# @vicinae.icon /home/scottnelson/.local/share/icons/hicolor/128x128/apps/crew-desktop.png
# @vicinae.keywords ["tell","crew","agent","quick message","tell the sonic agent","message an agent"]
# @vicinae.packageName Crew
# Opens Crew's quick box (pick an agent, type, Enter). App: ~/projects/crew/desktop (crew-desktop). "crew" in
# Vicinae opens the Crew window itself through its app entry. Started as its own transient user unit, so a Crew
# started from here is not inside vicinae.service and survives a Vicinae restart. A running Crew just takes the
# request and this exits at once.
BIN="$HOME/.local/bin/crew-desktop"
[ -x "$BIN" ] || { echo "Crew desktop is not installed (~/projects/crew/desktop/scripts/install.sh)"; exit 1; }
exec systemd-run --user --quiet --collect --unit="crew-desktop-quick-$(date +%s%N)" \
  ${XDG_ACTIVATION_TOKEN:+--setenv=XDG_ACTIVATION_TOKEN=$XDG_ACTIVATION_TOKEN} "$BIN" --quick
