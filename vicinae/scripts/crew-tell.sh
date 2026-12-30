#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title Tell a Crew agent
# @vicinae.mode silent
# @vicinae.icon /home/scottnelson/.local/share/icons/hicolor/128x128/apps/crew-native.png
# @vicinae.keywords ["tell","crew","agent","quick message","tell the sonic agent","message an agent"]
# @vicinae.packageName Crew
# Opens Crew's quick box (pick an agent, type, Enter). App: ~/projects/crew/desktop-native (crew-native). "crew" in
# Vicinae opens the Crew window itself through its app entry. Started as its own transient user unit, so a Crew
# started from here is not inside vicinae.service and survives a Vicinae restart. A running Crew just takes the
# request and this exits at once. The two CREW_NATIVE_ settings are the ones in crew-native.desktop: the real hub.
BIN="$HOME/.local/bin/crew-native"
[ -x "$BIN" ] || { echo "Crew is not installed (~/projects/crew/desktop-native/scripts/install.sh)"; exit 1; }
exec systemd-run --user --quiet --collect --unit="crew-native-quick-$(date +%s%N)" \
  --setenv=CREW_NATIVE_REAL=1 --setenv=CREW_NATIVE_MAIN=1 \
  ${XDG_ACTIVATION_TOKEN:+--setenv=XDG_ACTIVATION_TOKEN=$XDG_ACTIVATION_TOKEN} "$BIN" --quick
