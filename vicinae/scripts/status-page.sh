#!/bin/bash
# @vicinae.schemaVersion 1
# @vicinae.title Status Page
# @vicinae.mode silent
# @vicinae.icon 📊
# @vicinae.keywords ["status","stewards","handlers","youtube","views","channels","what needs me"]
# @vicinae.packageName Home
# Opens Scott's status page (channel views, stewards, what needs him) in Firefox. Source: skills-repo pc/status-page.
exec firefox --new-tab "$(cat "$HOME/.local/state/status-page/page.url")"
