#!/usr/bin/env bash
# LocalSend on the PC as a background drop target for iPhone screenshots (Nov 2 2026).
# Files land in ~/Expiring/localsend (see desktop/expiring: real disk folder, files auto-delete after
# 30 days untouched; /tmp is RAM on Fedora, so nothing user-facing goes there). The app lives in the
# top-bar tray (needs the AppIndicator extension) and starts hidden at login. Port 53317 is LocalSend's.
set -euo pipefail
cd "$(dirname "$0")"
flatpak install -y --user --noninteractive flathub org.localsend.localsend_app
flatpak override --user --filesystem="$HOME/Expiring/localsend" org.localsend.localsend_app
install -Dm644 localsend.desktop ~/.config/autostart/localsend.desktop
# Folder and its 30-day rule come from desktop/expiring/setup.sh (run that first).
# In the app once: Settings > Receive > Destination = ~/Expiring/localsend
# (shared_preferences.json key flutter.ls_destination; edit only with the app closed).
# LocalSend port. FedoraWorkstation zone already allows high ports; this covers other zones.
sudo firewall-cmd --permanent --add-port=53317/tcp --add-port=53317/udp && sudo firewall-cmd --reload
# In the app once: Settings > Minimize to tray = on, Receive > Quick Save = on, name it "fedora".
# (shared_preferences.json: ls_minimize_to_tray is a bool, ls_quick_save is a STRING enum, do not hand-edit the latter.)
flatpak run --user org.localsend.localsend_app --hidden &
