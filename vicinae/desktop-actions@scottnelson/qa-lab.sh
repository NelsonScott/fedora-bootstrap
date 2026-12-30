#!/bin/bash
# Headless check of desktop-actions (and keyd's shell extension) on the installed GNOME Shell,
# away from the live session:  bash qa-lab.sh <out-dir>
# Scratch HOME is exported BEFORE the private bus starts (a private bus started with the real HOME
# writes the real dconf), the runtime dir is private (Rivet's private-runtime.sh), software rendering,
# and a stub keyd-application-mapper is first on PATH so the real keyd is never talked to.
set -u
OUT=${1:?usage: qa-lab.sh <out-dir>}; mkdir -p "$OUT"
HERE=$(dirname "$(readlink -f "$0")")
if [ -z "${DA_LAB_HOME:-}" ]; then
  export DA_REAL_HOME=$HOME
  DA_LAB_HOME=$(mktemp -d "${TMPDIR:-/tmp}/da-lab.XXXXXX"); export DA_LAB_HOME
  stat -c %Y "$DA_REAL_HOME/.config/dconf/user" > "$OUT/real-dconf.before" 2>/dev/null
  export HOME=$DA_LAB_HOME XDG_CONFIG_HOME=$DA_LAB_HOME/.config XDG_DATA_HOME=$DA_LAB_HOME/.local/share \
         XDG_CACHE_HOME=$DA_LAB_HOME/.cache XDG_STATE_HOME=$DA_LAB_HOME/.local/state
  mkdir -p "$XDG_CONFIG_HOME" "$XDG_DATA_HOME/gnome-shell/extensions" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$DA_LAB_HOME/bin"
  ln -s "$HERE" "$XDG_DATA_HOME/gnome-shell/extensions/desktop-actions@scottnelson"
  K="$DA_REAL_HOME/.local/share/gnome-shell/extensions/keyd@keyd.rvaiya.github.com"
  [ -d "$K" ] && cp -r "$K" "$XDG_DATA_HOME/gnome-shell/extensions/"
  printf '#!/bin/sh\necho "stub mapper called: $*" >> "%s/mapper.log"\nexit 0\n' "$OUT" > "$DA_LAB_HOME/bin/keyd-application-mapper"
  chmod +x "$DA_LAB_HOME/bin/keyd-application-mapper"
  export PATH="$DA_LAB_HOME/bin:/usr/bin:/bin"
  export LIBGL_ALWAYS_SOFTWARE=1 __GLX_VENDOR_LIBRARY_NAME=mesa
  mesa=/usr/share/glvnd/egl_vendor.d/50_mesa.json; [ -e "$mesa" ] && export __EGL_VENDOR_LIBRARY_FILENAMES=$mesa
fi
. "$DA_REAL_HOME/projects/rivet/app/qa/private-runtime.sh"     # re-runs this script once on a private bus + runtime dir
. "$DA_REAL_HOME/projects/rivet/app/qa/nested-shell.sh"
qa_mask_services
EXTS="['desktop-actions@scottnelson'$([ -d "$XDG_DATA_HOME/gnome-shell/extensions/keyd@keyd.rvaiya.github.com" ] && echo ", 'keyd@keyd.rvaiya.github.com'")]"
dconf write /org/gnome/shell/enabled-extensions "$EXTS"
dconf write /org/gnome/shell/disable-user-extensions false
dconf write /org/gnome/shell/welcome-dialog-last-shown-version "'999'"
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720 > "$OUT/shell.log" 2>&1 &
SH=$!
call() { gdbus call --session --dest org.gnome.Shell --object-path /org/scottnelson/DesktopActions \
    --method "org.scottnelson.DesktopActions.$1" 2>&1; }
for _ in $(seq 1 40); do sleep 1; call FocusedWindow > /dev/null 2>&1 && break; done
sleep 2
{
  echo "shell: $(gnome-shell --version)"
  for e in desktop-actions@scottnelson keyd@keyd.rvaiya.github.com; do
    echo "$e: $(gnome-extensions info "$e" 2>&1 | grep -E 'State' | tr -s ' ')"
  done
  echo "ScreenshotSound 1: $(call ScreenshotSound)"
  echo "ScreenshotSound 2: $(call ScreenshotSound)"
  echo "ListWindows: $(call ListWindows)"
  echo "keyd fifo: $(ls -la "$XDG_RUNTIME_DIR/keyd.fifo" 2>&1 | cut -c1-11)"
  echo "mapper: $(cat "$OUT/mapper.log" 2>/dev/null | tail -1)"
} > "$OUT/result.txt" 2>&1
kill "$SH" 2>/dev/null; wait "$SH" 2>/dev/null
grep -nE "JS ERROR|Extension .*(error|Error)|desktop-actions|keyd|pipe opened|SyntaxError|TypeError|ReferenceError" "$OUT/shell.log" | head -30 >> "$OUT/result.txt"
a=$(cat "$OUT/real-dconf.before" 2>/dev/null); b=$(stat -c %Y "$DA_REAL_HOME/.config/dconf/user" 2>/dev/null)
echo "real dconf file mtime before/after: $a / $b (the live session may write it too)" >> "$OUT/result.txt"
rm -rf --one-file-system "$DA_LAB_HOME"
cat "$OUT/result.txt"
