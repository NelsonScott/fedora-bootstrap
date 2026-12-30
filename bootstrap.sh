#!/usr/bin/env bash
#
# fedora-bootstrap — personal Fedora 44 Workstation setup
# Target hardware: Ryzen 9 9950X + RTX 5090 (Blackwell)
#
# Idempotent: safe to re-run. Each step checks before it changes anything.
# `set -x` is on so you can watch every command as it runs.
#
# Usage:
#   git clone https://github.com/nelsonscott/fedora-bootstrap
#   cd fedora-bootstrap
#   ./bootstrap.sh
#
# Do NOT run this whole script with sudo. It calls sudo only where needed,
# so it can still install oh-my-zsh and chsh for your own user.

set -euo pipefail
set -x

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DNF_LIST="$REPO_DIR/packages/dnf.txt"
FLATPAK_LIST="$REPO_DIR/packages/flatpak.txt"

# Read a package list file: strip comments and blank lines, return one per line.
read_pkg_list() {
  # shellcheck disable=SC2002
  grep -vE '^\s*(#|$)' "$1" | sed 's/#.*//' | awk '{$1=$1};1' | grep -v '^$'
}

# Print a clean, visible banner before each major step. Toggling xtrace off/on
# inside braces (with stderr hushed) keeps the banner from being preceded by a
# noisy `+ echo ...` trace line — while every real command still runs under
# `set -x`. So you get both: readable section headers AND full command tracing.
step() {
  { set +x; } 2>/dev/null
  echo
  echo "============================================================"
  echo "==> $*"
  echo "============================================================"
  { set -x; } 2>/dev/null
}

# ---------------------------------------------------------------------------
# 1. System upgrade
# ---------------------------------------------------------------------------
step "Step 1/11  System upgrade (dnf upgrade -y)"
sudo dnf upgrade -y

# ---------------------------------------------------------------------------
# 2. RPM Fusion (free + nonfree) — needed for NVIDIA drivers, codecs, Steam...
#    Idempotent: dnf install of an already-installed release rpm is a no-op.
# ---------------------------------------------------------------------------
step "Step 2/11  Enable RPM Fusion (free + nonfree)"
sudo dnf install -y \
  "https://mirrors.rpmfusion.org/free/fedora/rpmfusion-free-release-$(rpm -E %fedora).noarch.rpm" \
  "https://mirrors.rpmfusion.org/nonfree/fedora/rpmfusion-nonfree-release-$(rpm -E %fedora).noarch.rpm"

# Refresh metadata so the new repos are usable in this same run.
sudo dnf upgrade --refresh -y

# ---------------------------------------------------------------------------
# 3. NVIDIA driver for the RTX 5090 (Blackwell / GB202)
#
#    The RTX 5090 needs the NVIDIA 570+ driver branch. RPM Fusion's
#    `akmod-nvidia` tracks the latest production branch (570/580+), which
#    supports Blackwell — so the standard RPM Fusion package set is correct.
#    There is NO separate "blackwell" package: akmod-nvidia IS the right one.
#
#      akmod-nvidia              -> kernel module, auto-rebuilt on kernel updates
#      xorg-x11-drv-nvidia-cuda  -> CUDA libraries + nvidia-smi
#
#    !!! REBOOT REQUIRED after this step. The akmod has to compile against
#    !!! your running kernel first (can take a few minutes — watch with
#    !!! `modinfo -F version nvidia` until it prints a version, then reboot).
#
#    Secure Boot note: with Secure Boot on, unsigned akmods won't load. Enroll
#    the akmods MOK key once (sudo kmodgenca -a; sudo mokutil --import
#    /etc/pki/akmods/certs/public_key.der; reboot and pick "Enroll MOK").
#    Kernel updates then re-sign the module automatically.
#
#    Skipped automatically when no NVIDIA GPU is present.
# ---------------------------------------------------------------------------
step "Step 3/11  NVIDIA driver (akmod-nvidia + CUDA) — REBOOT after!"
if lspci | grep -qi nvidia; then
  sudo dnf install -y akmod-nvidia xorg-x11-drv-nvidia-cuda
  # Kick off the module build now so it's ready by the time you reboot.
  sudo akmods --force || true
else
  echo "No NVIDIA GPU found, skipping the driver."
fi

# ---------------------------------------------------------------------------
# 4. DNF packages (from packages/dnf.txt)
# ---------------------------------------------------------------------------
step "Step 4/11  Install DNF packages from packages/dnf.txt"
if [[ -f "$DNF_LIST" ]]; then
  # One `dnf install` call with the whole list: idempotent and fast.
  # shellcheck disable=SC2046
  sudo dnf install -y $(read_pkg_list "$DNF_LIST")
fi

# NOTE: we intentionally keep Fedora's preinstalled `ffmpeg-free` rather than
# swapping in RPM Fusion's full `ffmpeg` (the swap conflicts across the whole
# -free library stack). ffmpeg-free covers almost everything. To get the full
# build later: sudo dnf swap --allowerasing ffmpeg-free ffmpeg

# 1Password desktop — not in Fedora/Flathub, so add 1Password's signed vendor
# repo and install it. Idempotent: skipped once the package is present.
if ! rpm -q 1password >/dev/null 2>&1; then
  sudo rpm --import https://downloads.1password.com/linux/keys/1password.asc
  sudo tee /etc/yum.repos.d/1password.repo >/dev/null <<'REPO'
[1password]
name=1Password Stable Channel
baseurl=https://downloads.1password.com/linux/rpm/stable/$basearch
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=https://downloads.1password.com/linux/keys/1password.asc
REPO
  sudo dnf install -y 1password
fi

# ---------------------------------------------------------------------------
# 5. Flatpak apps (from packages/flatpak.txt)
# ---------------------------------------------------------------------------
step "Step 5/11  Set up Flathub + install Flatpak apps from packages/flatpak.txt"
sudo dnf install -y flatpak
# Add Flathub if it isn't there yet (idempotent: --if-not-exists).
flatpak remote-add --if-not-exists flathub \
  https://flathub.org/repo/flathub.flatpakrepo

if [[ -f "$FLATPAK_LIST" ]]; then
  while IFS= read -r app; do
    [[ -z "$app" ]] && continue
    flatpak install -y --noninteractive flathub "$app"
  done < <(read_pkg_list "$FLATPAK_LIST")
fi

# ---------------------------------------------------------------------------
# 6. Node.js (for Claude Code) + npm
# ---------------------------------------------------------------------------
step "Step 6/11  Install Node.js + npm (for Claude Code)"
sudo dnf install -y nodejs npm

set +x
echo
echo ">>> Node installed: $(node --version), npm $(npm --version)"
echo ">>> To install Claude Code, run (after a relogin so PATH is set):"
echo
echo "      sudo npm install -g @anthropic-ai/claude-code"
echo
echo "    (or, to avoid sudo, set an npm prefix in \$HOME and use:"
echo "      npm install -g @anthropic-ai/claude-code )"
echo
set -x

# ---------------------------------------------------------------------------
# 7. keyd — Mac-style Cmd key (swap Super<->Alt + Cmd shortcuts)
#
#    Goal: make the key right next to the spacebar behave like a Mac's Cmd.
#    On a PC keyboard the thumb key next to space is Alt and Super(Win) sits
#    one slot left; on a Mac that thumb key is Cmd. So we swap Super<->Alt to
#    recreate the Mac bottom row, then map Super+C/V/X to Copy/Paste/Cut and
#    Super+T to a new terminal tab. Tapping Super alone still opens Activities.
#
#    keyd is a system-level remapper that works on both X11 and Wayland and is
#    unaffected by the desktop. It is NOT in Fedora's repos, so we enable the
#    alternateved/keyd COPR first. Config lives in keyd/default.conf in this
#    repo (version-controlled) and is copied into place below.
# ---------------------------------------------------------------------------
step "Step 7/11  Install + configure keyd (Mac-style Cmd key)"
sudo dnf copr enable -y alternateved/keyd
sudo dnf install -y keyd

# The app-specific overrides (keyd/app.conf) need keyd-application-mapper to
# reach keyd's control socket (/run/keyd.socket, mode root:keyd 660). Add this
# user to the `keyd` group; takes effect on next login.
sudo usermod -aG keyd "$USER"

sudo mkdir -p /etc/keyd
sudo cp "$REPO_DIR/keyd/default.conf" /etc/keyd/default.conf

# Enable + start now, and pick up the config on re-runs.
sudo systemctl enable --now keyd
sudo keyd reload || true

# Per-application overrides (user-level, NOT sudo): inside the terminal, make
# Super+C/V/W/A emit the terminal's Ctrl+Shift+* shortcuts so copy/paste/etc.
# work like a Mac while a bare Ctrl+C still interrupts. Applied by
# keyd-application-mapper, which on GNOME installs a small managing extension
# on first run.
mkdir -p "$HOME/.config/keyd"
cp "$REPO_DIR/keyd/app.conf" "$HOME/.config/keyd/app.conf"

# keyd-application-mapper needs a GNOME Shell extension to read the focused
# window on Wayland. The keyd package ships it, but its metadata may not list
# the very latest GNOME yet — so copy it to a writable location and add the
# running GNOME major version to its supported list (idempotent).
if [[ "${XDG_CURRENT_DESKTOP:-}" == *GNOME* ]] && command -v gnome-shell >/dev/null; then
  EXTDIR="$HOME/.local/share/gnome-shell/extensions/keyd@keyd.rvaiya.github.com"
  GMAJOR="$(gnome-shell --version | grep -oE '[0-9]+' | head -1)"
  if [[ ! -d "$EXTDIR" ]]; then
    mkdir -p "$HOME/.local/share/gnome-shell/extensions"
    cp -r /usr/share/keyd/gnome-extension-45 "$EXTDIR"
  fi
  tmp="$(mktemp)"
  jq --arg v "$GMAJOR" '."shell-version" |= (. + [$v] | unique)' \
    "$EXTDIR/metadata.json" > "$tmp" && mv "$tmp" "$EXTDIR/metadata.json"
  { set +x; } 2>/dev/null
  echo ">>> keyd GNOME extension staged for GNOME $GMAJOR. After your next"
  echo "    LOGOUT/LOGIN (required on Wayland), run these two commands once:"
  echo "      gnome-extensions enable keyd@keyd.rvaiya.github.com"
  echo "      keyd-application-mapper -d"
  { set -x; } 2>/dev/null
fi

# Super+L is freed for "focus URL bar" and Super+Q for "quit app", so move the
# lock-screen shortcut off both -> Super+Escape (a non-letter key untouched by
# the [meta] layer remaps).
gsettings set org.gnome.settings-daemon.plugins.media-keys screensaver "['<Super>Escape']"
# GNOME itself owns Super+Escape ("restore the keyboard shortcuts", for when a VM or remote
# desktop has taken them). While it does, the lock key above never registers: the log says
# "Failed to grab accelerator for keybinding settings:screensaver" at every login and the
# key does nothing (found Dec 29 2026; it had never worked). Move GNOME's own to Shift+Super+Escape.
gsettings set org.gnome.mutter.wayland.keybindings restore-shortcuts "['<Shift><Super>Escape']"

# ---------------------------------------------------------------------------
# 8. GNOME desktop settings — macOS-style quality-of-life tweaks
#
#    All per-user (no sudo) and reversible. gsettings writes are idempotent.
# ---------------------------------------------------------------------------
step "Step 8/11  GNOME desktop settings (macOS-style QoL)"
# Window buttons: GNOME hides minimize/maximize by default — put them back.
# (The opt-in desktop/install.sh restyle moves them to the left in Mac order.)
gsettings set org.gnome.desktop.wm.preferences button-layout 'appmenu:minimize,maximize,close'
# Natural scrolling like macOS. GNOME defaults the touchpad to natural but
# leaves the mouse wheel "traditional" and gives it no Settings-GUI toggle, so
# set both keys explicitly here.
gsettings set org.gnome.desktop.peripherals.mouse natural-scroll true
gsettings set org.gnome.desktop.peripherals.touchpad natural-scroll true
# Blank the screen after 15 min idle (desktop), not the 5 min default.
gsettings set org.gnome.desktop.session idle-delay 900
# Lock 60s after the screen blanks instead of instantly (grace period).
gsettings set org.gnome.desktop.screensaver lock-delay 60
# Don't auto-suspend a workstation while on AC power.
gsettings set org.gnome.settings-daemon.plugins.power sleep-inactive-ac-type 'nothing'

# macOS-style screenshots: Super+Shift+4 = interactive area-select (keep Print
# too), Super+Shift+3 = whole screen to file. (Mac Cmd+Shift+4 / Cmd+Shift+3.)
gsettings set org.gnome.shell.keybindings show-screenshot-ui "['<Shift><Super>4', 'Print']"
gsettings set org.gnome.shell.keybindings screenshot "['<Shift><Super>3']"

# Window tiling like Rectangle (see RECTANGLE_KEYS.md): GNOME built-in halves +
# maximize via Super+arrows; quarters come from the Tiling Shell extension.
gsettings set org.gnome.mutter.keybindings toggle-tiled-left  "['<Super>Left']"
gsettings set org.gnome.mutter.keybindings toggle-tiled-right "['<Super>Right']"
gsettings set org.gnome.desktop.wm.keybindings maximize   "['<Super>Up']"
gsettings set org.gnome.desktop.wm.keybindings unmaximize "['<Super>Down']"

# Install Tiling Shell straight from extensions.gnome.org for the running GNOME
# version (no extensions-app needed). Enable after next login:
#   gnome-extensions enable tilingshell@ferrarodomenico.com
if command -v gnome-extensions >/dev/null && [[ "${XDG_CURRENT_DESKTOP:-}" == *GNOME* ]]; then
  TS_UUID="tilingshell@ferrarodomenico.com"
  if [[ ! -d "$HOME/.local/share/gnome-shell/extensions/$TS_UUID" ]]; then
    GVER="$(gnome-shell --version | grep -oE '[0-9]+' | head -1)"
    TS_DL="$(curl -fsSL "https://extensions.gnome.org/extension-info/?uuid=${TS_UUID}&shell_version=${GVER}" | jq -r '.download_url')"
    if [[ -n "$TS_DL" && "$TS_DL" != "null" ]]; then
      curl -fsSL "https://extensions.gnome.org${TS_DL}" -o /tmp/tilingshell.zip \
        && gnome-extensions install --force /tmp/tilingshell.zip \
        && echo ">>> Tiling Shell installed — after login: gnome-extensions enable $TS_UUID"
    else
      echo ">>> No Tiling Shell build for GNOME $GVER yet; install via Extension Manager later."
    fi
  fi
fi

# Firefox add-ons are installed MANUALLY (one click each) so they're not
# "managed by your organization" and stay fully removable. See the AMO links
# in FIREFOX_EXTENSIONS.md (uBlock Origin, Vimium, Videospeed, 1Password,
# FireShot). No enterprise policy is used.

# ---------------------------------------------------------------------------
# 9. oh-my-zsh + make zsh the default shell
# ---------------------------------------------------------------------------
step "Step 9/11  Install oh-my-zsh + set zsh as default shell"
if [[ ! -d "$HOME/.oh-my-zsh" ]]; then
  # Unattended install: doesn't run zsh or change the shell itself.
  RUNZSH=no CHSH=no KEEP_ZSHRC=yes \
    sh -c "$(curl -fsSL https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)"
fi

# chsh needs util-linux-user on Fedora (installed via dnf.txt). Only change if needed.
ZSH_PATH="$(command -v zsh)"
if [[ "${SHELL:-}" != "$ZSH_PATH" ]]; then
  chsh -s "$ZSH_PATH" || echo "chsh failed — run manually: chsh -s $ZSH_PATH"
fi

# ---------------------------------------------------------------------------
# 10. Dictation — double-tap Ctrl -> local speech-to-text typed anywhere.
#     Nemotron word-streaming (GPU) + Whisper large-v3 fallback. Details and
#     revert instructions: dictation/README.md
# ---------------------------------------------------------------------------
#     OPT-IN: several GB of models and CUDA libraries, plus root udev rules.
#     Run with BOOTSTRAP_DICTATION=1 to include it.
step "Step 10/11  Dictation (double-tap Ctrl, local Whisper/Nemotron)"
if [[ "${BOOTSTRAP_DICTATION:-0}" == 1 ]]; then
  bash "$REPO_DIR/dictation/install.sh"
else
  echo "Skipped (set BOOTSTRAP_DICTATION=1 to install). See dictation/README.md"
fi

# ---------------------------------------------------------------------------
# 11. Desktop restyle — Mac-like GNOME (extensions, icons/cursor, Qt theming)
#     + Variety wallpaper rig (styled quote overlay, ticking styled clock).
#     Details, gotchas, and the DO-NOT-INSTALL Blur-my-Shell warning:
#     desktop/README.md
# ---------------------------------------------------------------------------
#     OPT-IN: changes your theme, cursor, icons, extensions and wallpaper.
#     Run with BOOTSTRAP_DESKTOP=1 to include it.
step "Step 11/11  Desktop restyle (Mac-like GNOME + wallpaper rig)"
if [[ "${BOOTSTRAP_DESKTOP:-0}" == 1 ]]; then
  bash "$REPO_DIR/desktop/install.sh"
else
  echo "Skipped (set BOOTSTRAP_DESKTOP=1 to install). See desktop/README.md"
fi

# ---------------------------------------------------------------------------
# 12. Next steps
# ---------------------------------------------------------------------------
set +x
cat <<'STEPS'

============================================================================
  BOOTSTRAP COMPLETE — next steps (do these in order)
============================================================================

  1. REBOOT NOW. The NVIDIA akmod (if installed) needs a reboot to load.
       Verify after reboot:  nvidia-smi   (should list your GPU)

  2. Log out and back in once more so the keyd swap + zsh default shell
     take full effect. Test: the key next to the spacebar now acts as Cmd
     (Super): Super+C copies, Super+T opens a new tab.

  3. Generate an SSH key and add it to GitHub:
       ssh-keygen -t ed25519 -C "you@example.com"
       eval "$(ssh-agent -s)" && ssh-add ~/.ssh/id_ed25519
       cat ~/.ssh/id_ed25519.pub      # paste into github.com/settings/keys
     Or use the GitHub CLI:
       gh auth login                  # then: gh ssh-key add ~/.ssh/id_ed25519.pub

  4. Clone your dotfiles and create symlinks:
       git clone git@github.com:<you>/dotfiles.git ~/dotfiles
     Then follow dotfiles-symlinks.md (run the ln commands one at a time).

  5. Install Claude Code:
       sudo npm install -g @anthropic-ai/claude-code

  6. Apply window-management shortcuts: see RECTANGLE_KEYS.md
     (install Tiling Shell from the GNOME Extensions site — link inside).

  7. Work through MIGRATION.md (apps) and FIREFOX_EXTENSIONS.md (add-ons).

============================================================================
STEPS
