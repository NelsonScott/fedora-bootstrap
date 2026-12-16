#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title Favorite Wallpaper
# @vicinae.mode compact
# @vicinae.icon ⭐
# @vicinae.keywords ["favorite","favourite","wallpaper","star","save wallpaper","like wallpaper","variety"]
# @vicinae.packageName Desktop
variety --favorite >/dev/null 2>&1 && echo "⭐ Wallpaper added to Favorites" || echo "Variety is not running"
