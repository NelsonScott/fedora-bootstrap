# desktop — Mac-like GNOME 50 restyle + wallpaper rig

Run by `bootstrap.sh` step 11, or standalone: `./desktop/install.sh` (idempotent).

## What you get

- **Shell**: Kiwi + Kiwi Menu (Mac-style panel/menu), Rounded Window Corners
  Reborn (rounds every window, Chrome/Electron included), Rounded Corners
  (screen edges), Just Perfection. Fresh extensions load at the next login.
- **Look**: macOS cursor at 48px (Wayland doesn't scale cursors — 24px is tiny
  at 4K), WhiteSur dark icons, window buttons right, dock icons 84px.
- **Qt apps** (CopyQ, …): qt6ct + Kvantum `KvArcDark` so they stop looking
  like 2005. `environment.d` covers future logins — but see the linger gotcha
  in `install.sh` comments.
- **Wallpaper**: Variety rotating every 2h from Bing UHD + Unsplash (≥4K,
  patched) — plus a styled quote overlay and a **ticking clock** styled to
  match, via a patched `QuoteWriter.py`. Switch looks with
  `variety-style {a|b|c} [top]` (current daily driver: `b top` — Cormorant
  quote bottom-centre, clock top-centre).

## park-right: agent windows go to the side monitor

Agents driving my everyday Chrome (Claude in Chrome, the Playwright Extension) open
windows of their own, login popups mostly, and Mutter puts them on the monitor I work on and
focuses them. `bin/park-right` (linked into `~/.local/bin` by `install.sh`) moves them to the
side monitor instead.

```bash
park-right <window-id>            # or --pid PID, or --title REGEX: move now
park-right --watch --for 20m --app google-chrome
park-right --status               # target monitor, is a watch running
park-right --stop
```

- **Watch mode** remembers every window that exists when it starts and never touches those.
  Each NEW window of the named apps is moved once, as soon as it maps: kept at its size and
  centred if it fits, otherwise it fills the monitor. If it grabbed focus, focus goes back to
  the window I was in. If I drag it back, it stays. One watch at a time (flock on
  `$XDG_RUNTIME_DIR/park-right.lock`); starting another only pushes the end time out.
- **Target monitor** is read live from Mutter's DisplayConfig: the non-primary monitor,
  portrait first, then the rightmost. One monitor connected: it does nothing.
- **Window API**: the Vicinae Shell extension exports `org.gnome.Shell.Extensions.Windows`
  (List, Details, MoveResize, Activate, and an `openwindow` signal). `MoveResize` never raises
  or focuses. No extension of my own, no new one installed. If Vicinae's extension is off,
  park-right fails quietly (watch mode always exits 0) and windows stay where Mutter puts them.
- **My own new windows**: a new window is left alone if I touched the keyboard or mouse in the
  last 1.5 s (Mutter IdleMonitor) and the window focused just before it was the same app, so
  Ctrl+N or a link opening a window in Chrome stays put. Not covered: a Chrome window I open from
  the dock or launcher while a watch runs is moved too, and an agent popup that appears within
  1.5 s of my typing in Chrome is left where it is.
- **Hooked up** (outside this repo): `~/.claude/settings.json` has a `PreToolUse` hook on
  `mcp__claude-in-chrome__.*` that starts a 20-minute watch, detached, in about 3 ms, and is a
  silent no-op where park-right is missing (the Mac shares that file). The Playwright helpers
  that drive the main Chrome (`connectMain` in login-helper and night-studio) start the same
  watch.
- **Off**: `park-right --stop` ends a watch; remove the hook from `~/.claude/settings.json` (or
  the `~/.local/bin/park-right` link, which makes every caller a no-op) to stop it for good.
- Log: `$XDG_RUNTIME_DIR/park-right.log` (one line per window: moved, left alone, ignored).

## Gotchas encoded here (learned the hard way)

| Gotcha | Consequence | Where handled |
|---|---|---|
| GDK misdetects the display on Wayland ([variety#863](https://github.com/varietywalls/variety/issues/863)) | 1980px wallpapers on a 4K screen, portrait-cropped overlays | `GDK_BACKEND=x11` in autostart + `screen_size` pin (user-level `pyoverride/sitecustomize.py` via PYTHONPATH, no root) |
| Negative clock offsets eaten by strftime ([variety#862](https://github.com/varietywalls/variety/issues/862), [PR#864](https://github.com/varietywalls/variety/pull/864)) | `[%HOFFSET-3]` → `[15OFFSET-3]`, magick fails silently | `variety-style` only emits `+N` offsets |
| ImageMagick can't select a weight from a variable font | Clock renders at the thin default master | Static instances cut with fontTools |
| Fedora ships stock wallpapers as `.jxl` | Variety sees 0 images in `/usr/share/backgrounds` | Source disabled |
| `fc-match` backticks in stock `clock_filter` never execute (fixed upstream, broken in Fedora's 0.9.0) | Stock clock never renders | `variety-style` uses font file paths |
| Lingering user services block `environment.d` refresh | Qt/cursor env vars silently missing after re-login | Comment + manual `set-environment` line in `install.sh` |

**After any `dnf update` that touches variety:** run
`~/.config/variety/patches/reapply.sh` (restores the autostart env Variety rewrites on every version bump; and re-copies QuoteWriter/Unsplash into /usr/lib).

**Manual step:** Wallhaven API key (wallhaven.cc/settings/account) is not
committed — the installer prints a reminder.

## ⚠️ Do not install

**Blur my Shell** — v72 has a confirmed OOM leak on GNOME 50.2 Wayland +
NVIDIA (gnome-shell → 16–25 GB RSS → session killed). Wait for the release
containing the fix: [blur-my-shell#957](https://github.com/aunetx/blur-my-shell/issues/957).

**Full GTK themes** (WhiteSur/Orchis/Graphite/…) — only ~2 GTK3 apps remain
here; libadwaita apps ignore them, and their GNOME Shell CSS is frozen at
GNOME 48.

## Not encoded (deliberately)

- Display scaling / monitor layout (hardware-specific): 4K DP-4 at 125%
  fractional scaling, 1080p portrait at x=3072. Set in Settings → Displays.
- ~~Clipboard~~ decided: Copyous (Super+Shift+C) — CopyQ removed Aug 2026.
- "Phase 3" (Marble shell theme, custom amber palette): ON TRIAL locally — will be encoded here once kept.
