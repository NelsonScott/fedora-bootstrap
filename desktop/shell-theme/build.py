#!/usr/bin/env python3
"""Build Scott's shell themes into ~/.themes: Desk-islands and Desk-frost.

Both are the stock GNOME Shell look (imported from the running shell, so a GNOME upgrade brings its own
stylesheet along) plus three small changes:
  1. the top bar is see-through, with either three soft islands (left, centre, right) or one frosted band;
  2. notification banners are a dark card in place of the stock grey slab;
  3. notifications in the calendar / quick settings list match the banner.
The bar relies on Kiwi's "panel transparency" (level 0), which measures the wallpaper behind the bar and puts
.kiwi-panel-dark-text (light wallpaper) or .kiwi-panel-light-text (dark wallpaper) on the panel.

Run after editing: python3 build.py   then   gsettings set org.gnome.shell.extensions.user-theme name Desk-islands
"""
import os
from PIL import Image

STOCK = '@import url("resource:///org/gnome/shell/theme/gnome-shell-dark.css");\n'

ISLANDS = """
/* --- Top bar: three islands -------------------------------------------------------------------------------
   One soft shape behind each group (left, centre, right) and not a pill per item: with fifteen tray icons a
   pill each looks busy. Smoke under white text, frost under dark text. Without Kiwi's classes (lock screen,
   Kiwi off) the islands fall back to smoke. */
#panelLeft, #panelCenter, #panelRight {
  border-radius: 999px; margin: 3px 6px; padding: 0 4px;
  background-color: rgba(10, 12, 12, 0.30);
}
#panel.kiwi-panel-dark-text #panelLeft,
#panel.kiwi-panel-dark-text #panelCenter,
#panel.kiwi-panel-dark-text #panelRight { background-color: rgba(255, 255, 255, 0.52); }
"""

FROST = """
/* --- Top bar: one frosted band ----------------------------------------------------------------------------
   An even tint across the whole bar, dark under white text and light under dark text. It is drawn as a tiled
   image because Kiwi owns the panel's background-color. Pairs well with Kiwi's "panel blur". */
#panel.kiwi-panel-light-text { background-image: url("frost-dark.png"); background-repeat: repeat; }
#panel.kiwi-panel-dark-text { background-image: url("frost-light.png"); background-repeat: repeat; }
"""

BAR_COMMON = """
/* The Kiwi menu icon is tinted white by the icon picker's "Bar color" (an inline style). Over a light wallpaper it
   has to turn dark with the rest of the bar, so this is marked important to win over the inline colour. */
#panel.kiwi-panel-dark-text .panel-button .menu-button { color: rgba(0, 0, 0, 0.9) !important; }
"""

NOTIFICATIONS = """
/* --- Notification banner: a calm dark card ----------------------------------------------------------------
   Warm near-black, hairline edge, soft deep shadow, a quiet header line. */
.notification-banner {
  width: 31em; min-height: 56px; margin: 10px; padding: 9px 10px;
  border-radius: 20px;
  background-color: rgba(23, 21, 20, 0.96);
  border: 1px solid rgba(255, 240, 222, 0.10);
  box-shadow: 0 10px 26px 0 rgba(0, 0, 0, 0.42);
  color: #efe6da;
}
.notification-banner:hover, .notification-banner:focus { background-color: rgba(32, 29, 27, 0.98); }
.notification-banner .message-header { color: rgba(239, 230, 218, 0.55); }
.notification-banner .message-header .message-header-content .message-source-title { color: rgba(239, 230, 218, 0.62); }
.notification-banner .message-header .message-header-content .event-time { color: rgba(239, 230, 218, 0.42); }
.notification-banner .message-title { color: #f7f0e6; }
.notification-banner .message-body { color: rgba(239, 230, 218, 0.72); }
.notification-banner .message-header .message-close-button,
.notification-banner .message-header .message-expand-button {
  background-color: rgba(255, 240, 222, 0.07); color: rgba(239, 230, 218, 0.75); }
.notification-banner .message-header .message-close-button:hover,
.notification-banner .message-header .message-expand-button:hover { background-color: rgba(255, 240, 222, 0.16); }

/* --- Notifications in the calendar / quick settings list: same family, set into the menu ------------------- */
.message-view .message, .message-list .message, .popup-menu-content .message {
  background-color: rgba(18, 16, 15, 0.55);
  border: 1px solid rgba(255, 240, 222, 0.07);
  color: #efe6da;
}
.message-view .message:hover, .message-list .message:hover, .popup-menu-content .message:hover {
  background-color: rgba(18, 16, 15, 0.75); }
.message-view .message .message-body, .popup-menu-content .message .message-body { color: rgba(239, 230, 218, 0.72); }
"""

THEMES = {"Desk-islands": STOCK + ISLANDS + BAR_COMMON + NOTIFICATIONS,
          "Desk-frost": STOCK + FROST + BAR_COMMON + NOTIFICATIONS}


def tile(path, rgb, alpha):
    Image.new("RGBA", (8, 8), (*rgb, int(255 * alpha))).save(path)


for name, css in THEMES.items():
    d = os.path.expanduser(f"~/.themes/{name}/gnome-shell")
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "gnome-shell.css"), "w") as f:
        f.write(f"/* {name}: built by build.py, edit that and rebuild. */\n" + css)
    tile(os.path.join(d, "frost-dark.png"), (0, 0, 0), 0.32)
    tile(os.path.join(d, "frost-light.png"), (255, 255, 255), 0.44)
    print("built", d)
