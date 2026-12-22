#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title Keyboard Shortcuts (every key binding on this PC)
# @vicinae.mode silent
# @vicinae.icon ⌨️
# @vicinae.keywords ["keys","keymap","key map","keybindings","key bindings","shortcuts","keyboard shortcuts","hotkeys","remap","mappings","keyd","cheat sheet"]
# @vicinae.packageName Desktop
# The same page Cmd+/ opens: every binding, read live from keyd, GNOME, Tiling Shell and the terminal.
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
# Vicinae kills a silent script ~10s after launch, so never exec a GUI app: detach it.
setsid -f "$HOME/fedora-bootstrap/keymap/keys-page.sh" >/dev/null 2>&1
