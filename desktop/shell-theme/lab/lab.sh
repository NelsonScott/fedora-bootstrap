#!/bin/bash
# Private headless gnome-shell for trying top-bar looks. Nothing here touches the live session: own runtime dir,
# own D-Bus, own copy of dconf (config/), own extensions dir (data/). Usage: lab.sh <steps-file>
# The steps file is bash, run inside the lab with helpers: gs KEY VALUE (kiwi), theme NAME, wall NAME, snap NAME,
# open WHAT, note TITLE BODY, classes.
set -u
L=/home/scottnelson/Expiring/2026-12-01-bar-lab
if [ -z "${LAB_RT:-}" ]; then
  LAB_RT=$(mktemp -d /tmp/barlab-rt.XXXXXX); export LAB_RT
  cleanup() { fusermount3 -u -z "$LAB_RT/doc" 2>/dev/null; mountpoint -q "$LAB_RT/doc" || rm -rf --one-file-system "$LAB_RT"; }
  trap cleanup EXIT
  XDG_RUNTIME_DIR="$LAB_RT" XDG_CACHE_HOME="$LAB_RT/cache" XDG_CONFIG_HOME="$L/config" XDG_DATA_HOME="$L/data" dbus-run-session --config-file="$L/dbus-session.conf" -- bash "$0" "$@"
  exit $?
fi
cd "$L"
KS=/home/scottnelson/.local/share/gnome-shell/extensions/kiwi@kemma/schemas
gs() { gsettings --schemadir $KS set org.gnome.shell.extensions.kiwi "$1" "$2"; }
theme() { gsettings set org.gnome.shell.extensions.user-theme name "$1"; sleep 1.5; }
wall() { local f; f=$(readlink -f walls/$1.*); gsettings set org.gnome.desktop.background picture-uri "file://$f"; gsettings set org.gnome.desktop.background picture-uri-dark "file://$f"; sleep 2.5; }
call() { gdbus call --session --dest org.gnome.Shell --object-path /xyz/scottnelson/BarLab --method "xyz.scottnelson.BarLab.$@" >/dev/null; }
snap() { call Snap "$L/out/$1.png"; sleep 0.8; }
open() { call Open "$1"; sleep 1.2; }
note() { call Notify "$1" "$2"; sleep 1.5; }
classes() { gdbus call --session --dest org.gnome.Shell --object-path /xyz/scottnelson/BarLab --method xyz.scottnelson.BarLab.Classes; }

# only what shapes the bar; nothing that talks to the real desktop (no keyd, no desktop-actions, no usage meters)
gsettings set org.gnome.shell enabled-extensions "['barlab@scottnelson', 'kiwi@kemma', 'kiwimenu@kemma', 'user-theme@gnome-shell-extensions.gcampax.github.com', 'just-perfection-desktop@just-perfection', 'dash-to-dock@micxgx.gmail.com', 'appindicatorsupport@rgcjonas.gmail.com']"
gsettings set org.gnome.shell disable-user-extensions false
gs enable-firefox-styling false          # never let the lab rewrite the real Firefox profile
gs enable-thunderbird-styling false
gs skip-overview-on-login true

gnome-shell --headless --wayland --no-x11 --virtual-monitor ${LAB_SIZE:-1920x1080} > out/shell.log 2>&1 &
SH=$!
for _ in $(seq 1 40); do sleep 1; grep -q '\[barlab\] enable' out/shell.log && break; done
sleep 4
open desktop; [ -n "${LAB_DUMMIES:-}" ] && { gdbus call --session --dest org.gnome.Shell --object-path /xyz/scottnelson/BarLab --method xyz.scottnelson.BarLab.Dummies "$LAB_DUMMIES" >/dev/null; sleep 1; }
source "$1"
kill "$SH" 2>/dev/null; wait "$SH" 2>/dev/null
grep -c 'JS ERROR' out/shell.log | sed 's/^/JS errors in shell log: /'
