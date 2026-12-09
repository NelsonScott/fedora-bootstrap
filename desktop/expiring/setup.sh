#!/usr/bin/env bash
# ~/Expiring: one real folder on disk for things that should not live forever (Nov 6 2026).
#
# Why: on Fedora /tmp lives in RAM (tmpfs, capped at half of memory) and is wiped at reboot.
# Downloads, screenshots and LocalSend drops had been pointed at /tmp, which meant every
# download was eating RAM and a big one could not fit. /tmp stays stock; the user folders move.
#
# What: ~/Expiring/{downloads,screenshots,localsend}; ~/Downloads and ~/Pictures/Screenshots are
# links into it. A per-user systemd-tmpfiles rule deletes any file inside that has not been
# touched (read, modified or changed) for 30 days; each file has its own clock, the folders stay.
# Since Dec 3 2026 the rule covers all of ~/Expiring, so dated work folders expire too.
# The user's daily systemd-tmpfiles-clean.timer does the work. No sudo needed.
set -euo pipefail
cd "$(dirname "$0")"
E="$HOME/Expiring"
mkdir -p "$E/downloads" "$E/screenshots" "$E/localsend"
chmod 700 "$E" "$E"/*
# Downloads / Screenshots: move whatever is in a real folder first, then replace it with a link.
for pair in "$HOME/Downloads:$E/downloads" "$HOME/Pictures/Screenshots:$E/screenshots" "$HOME/Videos/Screencasts:$E/screencasts"; do
  src="${pair%%:*}"; dst="${pair##*:}"
  if [ -d "$src" ] && [ ! -L "$src" ]; then find "$src" -mindepth 1 -maxdepth 1 -exec mv -n -t "$dst/" {} +; rmdir "$src"; fi
  mkdir -p "$(dirname "$src")"; ln -sfn "$dst" "$src"
done
install -Dm644 expiring-tmpfiles.conf ~/.config/user-tmpfiles.d/expiring.conf
rm -f ~/.config/user-tmpfiles.d/downloads.conf   # the old /tmp/downloads rule, if present
systemd-tmpfiles --user --create expiring.conf
systemctl --user is-active systemd-tmpfiles-clean.timer >/dev/null || systemctl --user enable --now systemd-tmpfiles-clean.timer
# Chrome: Settings > Downloads > Location = ~/Downloads (default). If "Save as" ever points at /tmp
# again, set savefile.default_directory in ~/.config/google-chrome/Default/Preferences with Chrome closed.
echo "Expiring ready: $E (30-day rule loaded)"
