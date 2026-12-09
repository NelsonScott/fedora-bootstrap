#!/bin/bash
# Screenshots of this extension in a private headless gnome-shell. Nothing here touches the live desktop: own
# runtime dir (a nested shell on the live one unmounts the Flatpak document portal), own D-Bus that can only start
# dconf, own dconf, own extensions dir. The usage figures come from a fixture, so there is no network either.
#   qa-lab.sh <out-dir> [fixture.json]   writes bar.png, card.png (usage card), pc-card.png (This PC card) with the
#   real PC figures, warm-bar.png + warm-pc-card.png (memory pinned at 78%, the rest low), the same three as the
#   first with PC figures pinned hot (hot-bar.png, hot-card.png, hot-pc-card.png), cycle-bar.png (after a
#   disable/enable cycle) and shell.log. Then the usage API cases, by flipping the lab's copy of the fixture to
#   {"status":429}: or-amber-card / or-red-card (OpenRouter balance $4.60 / $0.60), ratelimited-bar + ratelimited-card
#   (429 with a saved response), login-ratelimited-card (a fresh enable during the 429, figures from the saved file),
#   reset-since-card (saved 3 h ago, the session reset 1 h ago), nodata-bar + nodata-card (429, nothing saved),
#   recovered-card (the API answers again). The saved response lives in the lab's own XDG_CACHE_HOME.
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
  # writable copies: the lab flips the usage fixture to a 429 and the OpenRouter balance to low figures
  cp "$FIX" "$LAB_RT/usage.json"; export LAB_FIX="$FIX"
  cp "$HOME/.cache/openrouter-usage.json" "$LAB_RT/or-real.json" 2>/dev/null || echo '{}' > "$LAB_RT/or-real.json"
  cp "$LAB_RT/or-real.json" "$LAB_RT/or.json"
  XDG_RUNTIME_DIR="$LAB_RT/run" XDG_CACHE_HOME="$LAB_RT/cache" XDG_CONFIG_HOME="$LAB_RT/config" XDG_DATA_HOME="$LAB_RT/data" \
    CLAUDE_USAGE_FIXTURE="$LAB_RT/usage.json" CLAUDE_USAGE_OR_FIXTURE="$LAB_RT/or.json" dbus-run-session --config-file="$LAB_RT/bus.conf" -- bash "$0" "$@"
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
call OpenPcMenu; sleep 2.5; call Snap "$OUT/pc-card.png"; sleep 1.5; call CloseMenu; sleep 1
# warm: one figure at 78%, the rest low (the bar shows one amber chip instead of "PC ●")
call Sys '{"cpu":12,"load":1.8,"mem":78,"memUsedGb":48.7,"memTotalGb":62.4,"gpu":4,"gpuTemp":41,"vram":22,"vramUsedGb":7.0,"vramTotalGb":31.8}'
sleep 1; call Snap "$OUT/warm-bar.png"; sleep 1.5
call OpenPcMenu; sleep 2.5; call Snap "$OUT/warm-pc-card.png"; sleep 1.5; call CloseMenu; sleep 1
# the "maxed" set from the SplitPC design; the third item of a proc is its systemd unit (named as a real one is)
call Sys '{"cpu":97,"load":31.4,"mem":78,"memUsedGb":48.2,"memTotalGb":62.4,"gpu":99,"gpuTemp":83,"vram":98,"vramUsedGb":31.4,"vramTotalGb":31.8,"procs":[["python",21.0,"comfyui.service"],["python",4.1,"dictate.service"],["python",3.6,"session-2.scope"]],"memApps":[["homeassistant VM",5.3],["ComfyUI",21.4],["Chrome",9.8],["Desktop",2.1],["Claude Code",1.6],["sonic",0.5]]}'
sleep 1; call Snap "$OUT/hot-bar.png"; sleep 1.5
call OpenMenuRaw; sleep 2.5; call Snap "$OUT/hot-card.png"; sleep 1.5; call CloseMenu; sleep 1
call OpenPcMenu; sleep 2.5; call Snap "$OUT/hot-pc-card.png"; sleep 1.5; call CloseMenu
call Sys ''; sleep 5
# disable / enable inside the lab (its own dconf): disable must drop both buttons and the D-Bus object, cleanly
OTHERS="'kiwi@kemma', 'kiwimenu@kemma', 'user-theme@gnome-shell-extensions.gcampax.github.com'"
gsettings set org.gnome.shell enabled-extensions "[$OTHERS]"; sleep 3
if gdbus call $D --method org.scottnelson.ClaudeUsage.Desktop >/dev/null 2>&1; then echo "disable: D-Bus object STILL exported"; else echo "disable: D-Bus object gone"; fi
gsettings set org.gnome.shell enabled-extensions "['claude-usage@scottnelson', $OTHERS]"; sleep 5
call Snap "$OUT/cycle-bar.png"; sleep 1.5
echo "enable count: $(grep -c 'claude-usage\] enable' "$OUT/shell.log") (2 = enabled, disabled, enabled again)"

# ---- usage API cases
SAVED="$XDG_CACHE_HOME/claude-usage-last.json"
cycle() { gsettings set org.gnome.shell enabled-extensions "[$OTHERS]"; sleep 3; gsettings set org.gnome.shell enabled-extensions "['claude-usage@scottnelson', $OTHERS]"; sleep 5; }
card() { call OpenMenuRaw; sleep 2.5; call Snap "$OUT/$1"; sleep 1.5; call CloseMenu; sleep 1; }
echo "saved response: $(stat -c '%a %s bytes' "$SAVED" 2>&1)"
NOW=$(date +%s)
echo "{\"total_credits\":126,\"total_usage\":121.4,\"fetched_at\":$NOW}" > "$LAB_RT/or.json"; call Refresh; sleep 1; card or-amber-card.png
echo "{\"total_credits\":126,\"total_usage\":125.4,\"fetched_at\":$NOW}" > "$LAB_RT/or.json"; call Refresh; sleep 1; card or-red-card.png
cp "$LAB_RT/or-real.json" "$LAB_RT/or.json"
echo '{"status": 429, "retry_after": 1800}' > "$LAB_RT/usage.json"
call Refresh; sleep 1; call Snap "$OUT/ratelimited-bar.png"; sleep 1.5; card ratelimited-card.png
cycle; card login-ratelimited-card.png
# a response saved 3 h ago whose session limit reset 1 h ago; the weekly one resets tomorrow
echo "{\"saved_at\": $((NOW - 10800)), \"response\": {\"limits\": [
  {\"kind\": \"session\", \"percent\": 92, \"resets_at\": \"$(date -u -d @$((NOW - 3600)) +%FT%T+00:00)\"},
  {\"kind\": \"weekly_all\", \"percent\": 74, \"resets_at\": \"$(date -u -d @$((NOW + 86400)) +%FT%T+00:00)\"},
  {\"kind\": \"weekly_scoped\", \"percent\": 17, \"resets_at\": \"$(date -u -d @$((NOW - 1800)) +%FT%T+00:00)\", \"scope\": {\"model\": {\"display_name\": \"Fable\"}}}]}}" > "$SAVED"
cycle; call Snap "$OUT/reset-since-bar.png"; sleep 1.5; card reset-since-card.png
rm -f "$SAVED"
cycle; call Snap "$OUT/nodata-bar.png"; sleep 1.5; card nodata-card.png
cp "$LAB_FIX" "$LAB_RT/usage.json"
call Refresh; sleep 1; card recovered-card.png
echo "saved again after recovery: $(stat -c '%a %s bytes' "$SAVED" 2>&1)"
kill "$SH" 2>/dev/null; wait "$SH" 2>/dev/null
echo "JS errors: $(grep -c 'JS ERROR' "$OUT/shell.log")   warnings naming the extension: $(grep -c -i 'claude-usage.*\(error\|warn\)\|claude-usage@scottnelson' "$OUT/shell.log")"
grep -A6 'JS ERROR' "$OUT/shell.log" | head -40
