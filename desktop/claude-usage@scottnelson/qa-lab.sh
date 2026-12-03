#!/bin/bash
# Screenshots of this extension in a private headless gnome-shell. Nothing here touches the live desktop: own
# runtime dir (a nested shell on the live one unmounts the Flatpak document portal), own D-Bus that can only start
# dconf, own dconf, own extensions dir. The usage figures come from a fixture, so there is no network either.
#   qa-lab.sh <out-dir> [fixture.json]        writes bar.png, card.png, hot-bar.png, hot-card.png, shell.log
set -u
SRC=$(dirname "$(readlink -f "$0")")
OUT=$(readlink -f "${1:?out dir}"); mkdir -p "$OUT"
FIX=$(readlink -f "${2:-$SRC/fixture.example.json}")
if [ -z "${LAB_RT:-}" ]; then
  LAB_RT=$(mktemp -d /tmp/usage-lab.XXXXXX); export LAB_RT
  cleanup() { fusermount3 -u -z "$LAB_RT/doc" 2>/dev/null; mountpoint -q "$LAB_RT/doc" || rm -rf --one-file-system "$LAB_RT"; }
  trap cleanup EXIT
  E="$LAB_RT/data/gnome-shell/extensions"; mkdir -p "$E" "$LAB_RT/config" "$LAB_RT/cache" "$LAB_RT/services" "$LAB_RT/run"
  ln -s "$SRC" "$E/claude-usage@scottnelson"
  for x in kiwi@kemma kiwimenu@kemma; do [ -d "$HOME/.local/share/gnome-shell/extensions/$x" ] && ln -s "$HOME/.local/share/gnome-shell/extensions/$x" "$E/$x"; done
  ln -s "$HOME/.local/share/fonts" "$LAB_RT/data/fonts" 2>/dev/null
  printf '[D-BUS Service]\nName=ca.desrt.dconf\nExec=/usr/libexec/dconf-service\n' > "$LAB_RT/services/ca.desrt.dconf.service"
  cat > "$LAB_RT/bus.conf" <<EOF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><keep_umask/><listen>unix:tmpdir=/tmp</listen><servicedir>$LAB_RT/services</servicedir>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
EOF
  XDG_RUNTIME_DIR="$LAB_RT/run" XDG_CACHE_HOME="$LAB_RT/cache" XDG_CONFIG_HOME="$LAB_RT/config" XDG_DATA_HOME="$LAB_RT/data" \
    CLAUDE_USAGE_FIXTURE="$FIX" dbus-run-session --config-file="$LAB_RT/bus.conf" -- bash "$0" "$@"
  exit $?
fi
chmod 700 "$XDG_RUNTIME_DIR"
D="--session --dest org.gnome.Shell --object-path /org/scottnelson/ClaudeUsage"
call() { gdbus call $D --method "org.scottnelson.ClaudeUsage.$1" "${@:2}" >/dev/null; }
KS=$HOME/.local/share/gnome-shell/extensions/kiwi@kemma/schemas
# Kiwi is in the list because the real bar runs under it.
gsettings set org.gnome.shell enabled-extensions "['claude-usage@scottnelson', 'kiwi@kemma', 'kiwimenu@kemma', 'user-theme@gnome-shell-extensions.gcampax.github.com']"
gsettings --schemadir "$KS" set org.gnome.shell.extensions.kiwi skip-overview-on-login true
gsettings --schemadir "$KS" set org.gnome.shell.extensions.kiwi enable-firefox-styling false     # never let the lab rewrite the real Firefox profile
gsettings --schemadir "$KS" set org.gnome.shell.extensions.kiwi enable-thunderbird-styling false
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'   # a fresh profile opens the Welcome dialog, whose vignette dims the bar
gsettings set org.gnome.shell.extensions.user-theme name "${LAB_THEME:-Desk-plain}"
gsettings set org.gnome.desktop.interface color-scheme prefer-dark
if [ -n "${LAB_WALL:-}" ]; then gsettings set org.gnome.desktop.background picture-uri "file://$LAB_WALL"; gsettings set org.gnome.desktop.background picture-uri-dark "file://$LAB_WALL"; fi
gnome-shell --headless --wayland --no-x11 --virtual-monitor "${LAB_SIZE:-1600x900}" > "$OUT/shell.log" 2>&1 &
SH=$!
for _ in $(seq 1 40); do sleep 1; grep -q 'claude-usage\] enable' "$OUT/shell.log" && break; done
sleep 6
call Desktop
sleep 2
call Snap "$OUT/bar.png"; sleep 1.5
call OpenMenu; sleep 2.5; call Snap "$OUT/card.png"; sleep 1.5; call CloseMenu; sleep 1
call Sys '{"cpu":97,"load":31.2,"mem":78,"gpu":53,"gpuTemp":61,"vram":98,"vramUsedGb":31.8,"vramTotalGb":31.8,"top":"GPU memory in GB · llama-server 21 · nemo 4.1 · chatterbox 3.6"}'
sleep 1; call Snap "$OUT/hot-bar.png"; sleep 1.5
call OpenMenuRaw; sleep 2.5; call Snap "$OUT/hot-card.png"; sleep 1.5; call CloseMenu
call Sys ''; sleep 5
kill "$SH" 2>/dev/null; wait "$SH" 2>/dev/null
echo "JS errors: $(grep -c 'JS ERROR' "$OUT/shell.log")   warnings naming the extension: $(grep -c -i 'claude-usage.*\(error\|warn\)\|claude-usage@scottnelson' "$OUT/shell.log")"
grep -A6 'JS ERROR' "$OUT/shell.log" | head -40
