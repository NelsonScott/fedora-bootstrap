#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title This PC
# @vicinae.mode silent
# @vicinae.icon 🖥️
# @vicinae.keywords ["pc","cpu","memory","ram","gpu","vram","graphics memory","disk","stats","system","this pc"]
# @vicinae.packageName Desktop
# Opens the "This PC" card of the claude-usage@scottnelson top-bar extension.
sleep 0.3   # let the launcher close first, or its closing steals the menu's focus
gdbus call --session --dest org.gnome.Shell --object-path /org/scottnelson/ClaudeUsage \
  --method org.scottnelson.ClaudeUsage.OpenPcMenu >/dev/null
