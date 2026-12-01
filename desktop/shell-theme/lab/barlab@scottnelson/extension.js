import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const IFACE = `<node><interface name="xyz.scottnelson.BarLab">
  <method name="Snap"><arg type="s" name="path" direction="in"/></method>
  <method name="Open"><arg type="s" name="what" direction="in"/></method>
  <method name="Notify"><arg type="s" name="title" direction="in"/><arg type="s" name="body" direction="in"/></method>
  <method name="Dummies"><arg type="i" name="n" direction="in"/></method>
  <method name="Tree"><arg type="s" name="out" direction="out"/></method>
  <method name="Classes"><arg type="s" name="out" direction="out"/></method>
</interface></node>`;

export default class BarLab extends Extension {
    Snap(path) {
        try {
            const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
            const shooter = new Shell.Screenshot();
            shooter.screenshot(false, stream, (o, res) => {
                try { shooter.screenshot_finish(res); console.log(`[barlab] snap -> ${path}`); }
                catch (e) { console.warn(`[barlab] snap failed: ${e.message}`); }
                finally { stream.close(null); }
            });
        } catch (e) { console.warn(`[barlab] snap failed: ${e.message}`); }
    }

    Open(what) {
        const a = Main.panel.statusArea;
        try { a.dateMenu?.menu.close(false); a.quickSettings?.menu.close(false); } catch (e) {}
        if (what === 'desktop') Main.overview.hide();
        if (what === 'overview') Main.overview.show();
        if (what === 'date') a.dateMenu?.menu.open(false);
        if (what === 'quick') a.quickSettings?.menu.open(false);
    }

    Notify(title, body) { Main.notify(title, body); }

    // Stand-ins for the tray icons and the window title of the real desktop, so the bar is as busy as the real one.
    Dummies(n) {
        const icons = ['night-light-symbolic', 'network-wireless-symbolic', 'bluetooth-active-symbolic',
            'audio-volume-high-symbolic', 'microphone-sensitivity-high-symbolic', 'media-playback-start-symbolic',
            'edit-paste-symbolic', 'view-grid-symbolic', 'folder-download-symbolic', 'weather-clear-symbolic',
            'camera-photo-symbolic', 'mail-unread-symbolic', 'preferences-system-symbolic'];
        this._dummies ??= [];
        for (let i = 0; i < n; i++) {
            const b = new PanelMenu.Button(0.0, `dummy${i}`, true);
            if (i === 4)
                b.add_child(new St.Label({text: '65%  W 83%', y_align: Clutter.ActorAlign.CENTER}));
            else
                b.add_child(new St.Icon({icon_name: icons[i % icons.length], style_class: 'system-status-icon'}));
            Main.panel.addToStatusArea(`barlab-dummy-${i}`, b, 0, 'right');
            this._dummies.push(b);
        }
        const t = new PanelMenu.Button(0.0, 'dummy-title', true);
        const box = new St.BoxLayout({style: 'spacing: 6px;'});
        box.add_child(new St.Icon({icon_name: 'utilities-terminal-symbolic', style_class: 'system-status-icon'}));
        box.add_child(new St.Label({text: 'Terminal', y_align: Clutter.ActorAlign.CENTER}));
        t.add_child(box);
        Main.panel.addToStatusArea('barlab-dummy-title', t, 1, 'left');
        this._dummies.push(t);
    }

    // The banner's actor tree with style classes, to find the right selectors.
    Tree() {
        const root = Main.messageTray._bannerBin ?? Main.messageTray;
        const lines = [];
        const walk = (a, d) => {
            if (d > 9) return;
            const cls = a.get_style_class_name?.() ?? '';
            const txt = a.text ?? a.get_text?.() ?? '';
            lines.push(`${'  '.repeat(d)}${a.constructor.name} .${cls}${txt ? ` "${String(txt).slice(0, 24)}"` : ''}`);
            a.get_children().forEach(c => walk(c, d + 1));
        };
        walk(root, 0);
        return lines.join('\n');
    }

    Classes() { return `${Main.panel.get_style_class_name()} | ${Main.panel.get_style()}`; }

    enable() {
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
        this._dbus.export(Gio.DBus.session, '/xyz/scottnelson/BarLab');
        console.log('[barlab] enable');
    }

    disable() { this._dbus?.unexport(); this._dbus = null; this._dummies?.forEach(d => d.destroy()); this._dummies = null; }
}
