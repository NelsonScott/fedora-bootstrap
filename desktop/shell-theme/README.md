# Shell theme: Desk-islands / Desk-frost

Scott's GNOME Shell look, built Dec 1 2026. `python3 build.py` writes two themes into `~/.themes`:

- **Desk-islands** (the one in use): a see-through top bar with three soft islands (left, centre, right).
- **Desk-frost**: the same, with one frosted band across the bar. Pairs with Kiwi's "panel blur".

Both import the stock stylesheet from the running shell and change only three things: the bar, the notification
banner (a dark card in place of the grey slab), and the notifications in the calendar / quick settings list. A GNOME
upgrade therefore brings its own stylesheet along; only these few rules can go stale.

## Current choice (Dec 1 2026, late evening)
Scott tried the islands and the frosted band on his real bar and went back to the original solid black bar:
`Desk-plain` (stock bar, only the notification cards restyled), Kiwi panel transparency off, icon picker Bar color
White. `Desk-islands` and `Desk-frost` stay installed for another try. `blur-watch.py` is kept for the day the blur
is switched on again (`timer-job add blur-watch --cron "*/30 * * * *" --timeout 90 --cmd "python3 <path>/blur-watch.py"`,
after deleting `~/.local/state/blur-watch/`).

## What it depends on
- **User Themes** extension: `gsettings set org.gnome.shell.extensions.user-theme name Desk-islands`
  (`''` puts the stock look back).
- **Kiwi** "panel transparency" at level 0 with "invert tray icons" on. Kiwi measures the wallpaper behind the bar
  and puts `.kiwi-panel-dark-text` or `.kiwi-panel-light-text` on the panel; the theme flips the islands with it.
  ```
  KS=~/.local/share/gnome-shell/extensions/kiwi@kemma/schemas
  gsettings --schemadir $KS set org.gnome.shell.extensions.kiwi panel-transparency true
  gsettings --schemadir $KS set org.gnome.shell.extensions.kiwi panel-transparency-level 0
  gsettings --schemadir $KS set org.gnome.shell.extensions.kiwi panel-invert-tray-icons true
  ```
- **Kiwi icon picker "Bar color"** is set to none (`text_color: ""`), so the menu icon keeps its own colours. "White"
  paints it white with an inline style, which no theme rule can override, and it vanishes on a light wallpaper.

## What was learned (so nobody repeats it)
- Kiwi owns the panel's `background-color` (inline, `!important`) and its `box-shadow`. A tint on the whole bar has
  to be a tiled `background-image`; inset box-shadows on `#panel` do nothing.
- Kiwi's own tint (levels above 0) is always black, which turns a light wallpaper into a grey band.
- A pill per item looks busy with fifteen tray icons. Three islands (`#panelLeft`, `#panelCenter`, `#panelRight`) do
  the same job quietly.
- A bare see-through bar (text shadow only) fails on mid-bright, busy and half-light half-dark wallpapers. In a
  sample of 215 wallpapers from the rotation: 44% dark, 35% mid, 21% light at the top edge; 4% mixed.
- St ignores `font-weight` on the banner title and does not recolour the banner's source icon.
- **A shell theme never wins over an extension's stylesheet**, whatever the specificity and with or without
  `!important`; it does not beat an inline style either. Anything an extension styles has to be fixed in that
  extension's own `stylesheet.css` (reload it with `gnome-extensions disable` then `enable`). That is how the blurry
  usage meter and Rivet count were fixed: both had a black text shadow made for a dark bar, and each now drops it
  under `#panel.kiwi-panel-dark-text`.

## The lab (`lab/`)
`lab/lab.sh steps.sh` starts a private headless gnome-shell (own runtime dir, own D-Bus limited to dconf, own copy of
dconf, own extensions dir) and runs the steps file with helpers: `theme NAME`, `wall NAME`, `gs KEY VALUE` (Kiwi),
`snap NAME`, `open quick|date|overview|desktop`, `note TITLE BODY`, `classes`. Nothing touches the live session.
Set it up once: copy `lab/` to a work folder, put `barlab@scottnelson` under `data/gnome-shell/extensions/` with
links to the real `kiwi@kemma`, `kiwimenu@kemma` and `dash-to-dock`, link `~/.local/share/{icons,fonts,glib-2.0}`
into `data/`, copy `~/.config/dconf/user` to `config/dconf/user`, and link a few wallpapers into `walls/` as
`dark.*`, `mid.*`, `light.*`. The paths at the top of `lab.sh` and in `dbus-session.conf` point at the work folder.
`LAB_DUMMIES=13` adds stand-in tray icons. `sheet.py` and `crop.py` lay screenshots out for comparison.

The D-Bus config matters: without it the private session auto-starts the file indexer, which crawls the whole home
directory. Never share the live runtime dir (see `~/.claude/rules/pc.md`).

To check the real bar silently: `gdbus call --session --dest org.gnome.Shell --object-path /xyz/scottnelson/Rivet
--method xyz.scottnelson.Rivet.Snap /path/to.png` (the Rivet extension's QA screenshot, no flash, no sound).
