#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title Favorite Previous Wallpaper
# @vicinae.mode compact
# @vicinae.icon ⭐
# @vicinae.keywords ["favorite","favourite","previous wallpaper","last wallpaper","wallpaper","variety"]
# @vicinae.packageName Desktop
# history.txt: line 1 = index of the current wallpaper, then paths newest first.
H="$HOME/.config/variety/history.txt"; FAV="$HOME/.config/variety/Favorites"
idx=$(head -1 "$H"); f=$(sed -n "$((idx + 3))p" "$H")
[ -f "$f" ] || { echo "No previous wallpaper found"; exit 1; }
if [ -e "$FAV/$(basename "$f")" ]; then echo "Already in Favorites"; else cp -n "$f" "$FAV/" && echo "⭐ Previous wallpaper added to Favorites"; fi
