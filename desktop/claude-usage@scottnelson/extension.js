import GObject from 'gi://GObject';
import St from 'gi://St';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import Cairo from 'cairo';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

// "Glass" build (Dec 2026). One dark see-through card:
//   bar      CPU 12%  MEM 55%  GPU 3%  VRAM 35%   ✳ 37%  W 37%     (a PC figure glows red from 90%)
//   card     This PC tiles · Usage limits (big figure + wavy line per limit) · OpenRouter credits · footer
// The Claude figures in the bar are unchanged from the "2d" build: session % and the tightest weekly %, as % USED.

const POLL_SECONDS = 120;
const SYS_SECONDS = 4;
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CREDS_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.claude', '.credentials.json']);
const OR_CACHE_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'openrouter-usage.json']);
const OR_STALE_SECONDS = 2 * 3600; // written every 30 min by openrouter-usage.timer
const WEEK_HOT_PCT = 80;           // weekly figure in the bar goes warm red from here
const PC_HOT = 90, PC_WARM = 75;   // CPU / memory / GPU / VRAM: red glow, amber
const VERTICAL = Clutter.Orientation.VERTICAL;

const WAVE_RGB = {
    ok: [0.96, 0.94, 0.92], warn: [0.91, 0.63, 0.30], crit: [0.94, 0.45, 0.38], amber: [0.91, 0.63, 0.30],
};

function readCreds() {
    try {
        const [ok, bytes] = GLib.file_get_contents(CREDS_PATH);
        if (!ok) return null;
        return JSON.parse(new TextDecoder().decode(bytes))?.claudeAiOauth ?? null;
    } catch (e) {
        return null;
    }
}

// 'default_claude_max_20x' -> "Max 20x"; falls back to the subscription type ("Pro").
function planName(creds) {
    const m = String(creds?.rateLimitTier ?? '').match(/max_(\d+x)/);
    if (m) return `Max ${m[1]}`;
    const t = String(creds?.subscriptionType ?? '');
    return t ? t[0].toUpperCase() + t.slice(1) : '';
}

function sevClass(pct) {
    if (pct >= 90) return 'crit';
    if (pct >= 70) return 'warn';
    return 'ok';
}

function pcLevel(pct) {
    if (!Number.isFinite(pct)) return 'ok';
    if (pct >= PC_HOT) return 'crit';
    if (pct >= PC_WARM) return 'warn';
    return 'ok';
}

function clampPct(pct) {
    return Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0));
}

// "Resets Fri 2:00 PM · in 1d 17h"
function fmtReset(iso) {
    if (!iso) return '';
    const t = GLib.DateTime.new_from_iso8601(iso, null);
    if (!t) return '';
    const mins = Math.max(0, Math.round(t.difference(GLib.DateTime.new_now_local()) / 60e6));
    const local = t.to_local();
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    const left = d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
    const when = mins < 24 * 60 ? local.format('%-I:%M %p') : local.format('%a %-I:%M %p');
    return `Resets ${when} · in ${left}`;
}

function gb(n) {
    return n >= 100 ? `${Math.round(n)}` : n >= 10 ? n.toFixed(0) : n.toFixed(1);
}

// "/home/x/projects/chatterbox/.venv/bin/python" -> "chatterbox"; ".../llama-server --model ..." -> "llama-server"
function procName(cmd) {
    const path = String(cmd).trim().split(/\s+/)[0];
    const parts = path.split('/').filter(Boolean);
    const base = parts[parts.length - 1] ?? path;
    if (/^python/.test(base)) {
        const i = parts.findIndex(p => /venv/.test(p));
        if (i >= 0) {
            const own = parts[i].replace(/^\.?venv$/, '').replace(/[-_.]?venv$/, '');
            if (own) return own;
            if (i > 0) return parts[i - 1];
        }
    }
    return base;
}

// Track + fill for a thin bar. The fill is sized inside vfunc_allocate from the REAL allocation box, never from
// this.width: while the menu is closed an unallocated St.Widget reports its *natural* width, and sizing the fill
// from that on every poll shrank the bars to nothing (Sep 15 2026 bug).
class BarTrack extends St.Widget {
    static {
        GObject.registerClass(this);
    }

    _init(params) {
        super._init(params);
        this._frac = 0;
        this.fill = new St.Widget({style_class: 'cu-fill ok'});
        this.add_child(this.fill);
    }

    setFrac(frac, level = 'ok') {
        this._frac = frac;
        this.fill.style_class = `cu-fill ${level}`;
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const content = this.get_theme_node().get_content_box(box);
        const w = Math.round(content.get_width() * this._frac);
        this.fill.allocate(new Clutter.ActorBox({x1: content.x1, y1: content.y1, x2: content.x1 + w, y2: content.y2}));
    }
}

// The meter under each limit: a wavy stroke for the part that is used, a hairline for the rest.
class WaveLine extends St.DrawingArea {
    static {
        GObject.registerClass(this);
    }

    _init() {
        super._init({style_class: 'cu-wave', x_expand: true});
        this._frac = 0;
        this._sev = 'ok';
    }

    set(frac, sev) {
        this._frac = Math.min(1, Math.max(0, frac));
        this._sev = sev;
        this.queue_repaint();
    }

    vfunc_repaint() {
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        const mid = h / 2;
        const end = Math.round(w * this._frac);
        const rest = end > 0 ? end + 5 : 0;
        if (rest < w) {
            cr.setSourceRGBA(1, 1, 1, 0.16);
            cr.setLineWidth(1);
            cr.moveTo(rest, mid + 0.5);
            cr.lineTo(w, mid + 0.5);
            cr.stroke();
        }
        if (end > 3) {
            const [r, g, b] = WAVE_RGB[this._sev] ?? WAVE_RGB.ok;
            const amp = Math.min(2.8, h / 2 - 1.5), len = 15;
            cr.setSourceRGBA(r, g, b, 1);
            cr.setLineWidth(2);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.moveTo(1.5, mid);
            for (let x = 1.5; x <= end; x += 1)
                cr.lineTo(x, mid - amp * Math.sin(((x - 1.5) / len) * 2 * Math.PI));
            cr.stroke();
        }
        cr.$dispose();
    }
}

// One limit:   Weekly                              37% used
//              Resets Fri 2:00 PM · in 1d 17h
//              ~~~~~~~~~~~~~~~──────────────────────────────
//              Fable weekly · 17% used
class LimitBlock extends St.BoxLayout {
    static {
        GObject.registerClass(this);
    }

    _init() {
        super._init({orientation: VERTICAL, style_class: 'cu-limit', x_expand: true});
        const top = new St.BoxLayout({x_expand: true});
        const left = new St.BoxLayout({orientation: VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.END});
        this._title = new St.Label({style_class: 'cu-limit-title'});
        this._sub = new St.Label({style_class: 'cu-dim'});
        left.add_child(this._title);
        left.add_child(this._sub);
        this._value = new St.Label({style_class: 'cu-big', y_align: Clutter.ActorAlign.END});
        this._unit = new St.Label({style_class: 'cu-unit', y_align: Clutter.ActorAlign.END});
        top.add_child(left);
        top.add_child(this._value);
        top.add_child(this._unit);
        this._wave = new WaveLine();
        this._notes = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-notes', visible: false});
        this.add_child(top);
        this.add_child(this._wave);
        this.add_child(this._notes);
    }

    set({title, sub = '', value, unit = '', frac = 0, sev = 'ok', notes = []}) {
        this._title.text = title;
        this._sub.text = sub;
        this._sub.visible = !!sub;
        this._value.text = value;
        this._value.style_class = `cu-big ${sev}`;
        this._unit.text = unit;
        this._wave.set(frac, sev);
        this._notes.destroy_all_children();
        for (const n of notes)
            this._notes.add_child(new St.Label({text: n, style_class: 'cu-dim'}));
        this._notes.visible = notes.length > 0;
    }
}

// "✳ Claude Code  Max 20x"
function providerRow(extPath, name, iconFile) {
    const row = new St.BoxLayout({style_class: 'cu-provider'});
    if (iconFile) {
        row.add_child(new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(GLib.build_filenamev([extPath, iconFile]))}),
            style_class: 'cu-provider-icon', y_align: Clutter.ActorAlign.CENTER,
        }));
    } else {
        row.add_child(new St.Widget({style_class: 'cu-provider-dot', y_align: Clutter.ActorAlign.CENTER}));
    }
    row.add_child(new St.Label({text: name, style_class: 'cu-provider-name', y_align: Clutter.ActorAlign.CENTER}));
    const chip = new St.Label({text: '', style_class: 'cu-plan', y_align: Clutter.ActorAlign.CENTER, visible: false});
    row.add_child(chip);
    row.setChip = text => { chip.text = text; chip.visible = !!text; };
    return row;
}

// CPU and memory from /proc every few seconds, GPU from nvidia-smi (async, never blocks the shell).
class SysSampler {
    constructor(onUpdate) {
        this._cb = onUpdate;
        this.state = {};
        this._prev = null;
        this._cancel = new Gio.Cancellable();
        this._gpuOk = true;
        this._gpuBusy = false;
        this._sources = [];
    }

    start() {
        this._tick();
        this._sources.push(GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 1, () => { this._tick(); return GLib.SOURCE_REMOVE; }));
        this._sources.push(GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SYS_SECONDS, () => { this._tick(); return GLib.SOURCE_CONTINUE; }));
    }

    stop() {
        // the one-shot source may already be gone; GLib.Source.remove on a dead id only logs, so check first
        for (const id of this._sources)
            if (GLib.MainContext.default().find_source_by_id(id)) GLib.source_remove(id);
        this._sources = [];
        this._cancel.cancel();
        this._cb = null;
    }

    _read(path) {
        try {
            const [ok, bytes] = GLib.file_get_contents(path);
            return ok ? new TextDecoder().decode(bytes) : '';
        } catch (e) {
            return '';
        }
    }

    _tick() {
        const s = this.state;
        const f = this._read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
        if (f.length >= 5 && f.every(Number.isFinite)) {
            const idle = f[3] + f[4], total = f.reduce((a, b) => a + b, 0);
            if (this._prev && total > this._prev.total) {
                const now = 100 * (1 - (idle - this._prev.idle) / (total - this._prev.total));
                // half-weight smoothing, so one busy second does not flash the bar red
                s.cpu = Number.isFinite(s.cpu) ? 0.5 * s.cpu + 0.5 * now : now;
            }
            this._prev = {idle, total};
        }
        s.load = parseFloat(this._read('/proc/loadavg'));
        const mi = this._read('/proc/meminfo');
        const kb = k => Number((mi.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) ?? [])[1]);
        const tot = kb('MemTotal'), avail = kb('MemAvailable');
        if (tot > 0 && Number.isFinite(avail)) {
            s.mem = 100 * (tot - avail) / tot;
            s.memUsedGb = (tot - avail) / 1048576;
            s.memTotalGb = tot / 1048576;
        }
        this._cb?.(s);
        this._gpu();
    }

    _gpu() {
        if (!this._gpuOk || this._gpuBusy) return;
        let proc;
        try {
            proc = Gio.Subprocess.new(
                ['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            this._gpuOk = false; // no NVIDIA tools: the GPU figures stay hidden
            return;
        }
        this._gpuBusy = true;
        proc.communicate_utf8_async(null, this._cancel, (p, res) => {
            this._gpuBusy = false;
            try {
                const [, out] = p.communicate_utf8_finish(res);
                const v = String(out ?? '').trim().split('\n')[0].split(',').map(x => parseFloat(x));
                if (v.length >= 4 && v.every(Number.isFinite) && v[2] > 0) {
                    const s = this.state;
                    s.gpu = v[0];
                    s.vram = 100 * v[1] / v[2];
                    s.vramUsedGb = v[1] / 1024;
                    s.vramTotalGb = v[2] / 1024;
                    s.gpuTemp = v[3];
                    this._cb?.(s);
                }
            } catch (e) {
                // cancelled on disable, or nvidia-smi failed this once
            }
        });
    }
}

const PC_KEYS = [['cpu', 'CPU'], ['mem', 'MEM'], ['gpu', 'GPU'], ['vram', 'VRAM']];

class Indicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    _init(extPath) {
        super._init(0.5, 'Claude Usage');
        this._extPath = extPath;

        // ---- bar: CPU 12%  MEM 55%  GPU 3%  VRAM 35%   ✳ 37%  W 37% ----
        const box = new St.BoxLayout({style_class: 'claude-usage-box'});
        this._chips = {};
        const sys = new St.BoxLayout({style_class: 'cu-sys', y_align: Clutter.ActorAlign.CENTER});
        for (const [key, tag] of PC_KEYS) {
            const chip = new St.BoxLayout({style_class: 'cu-chip ok', y_align: Clutter.ActorAlign.CENTER, visible: key === 'cpu' || key === 'mem'});
            chip.add_child(new St.Label({text: tag, style_class: 'cu-chip-tag', y_align: Clutter.ActorAlign.CENTER}));
            chip._val = new St.Label({text: '–', style_class: 'cu-chip-val', y_align: Clutter.ActorAlign.CENTER});
            chip.add_child(chip._val);
            sys.add_child(chip);
            this._chips[key] = chip;
        }
        this._icon = new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(GLib.build_filenamev([extPath, 'claude-symbolic.svg']))}),
            style_class: 'system-status-icon claude-usage-icon',
        });
        this._label = new St.Label({text: '…', y_align: Clutter.ActorAlign.CENTER, style_class: 'claude-usage-label'});
        this._week = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER, style_class: 'claude-usage-week', visible: false});
        box.add_child(sys);
        box.add_child(this._icon);
        box.add_child(this._label);
        box.add_child(this._week);
        this.add_child(box);

        // ---- card ----
        this.menu.actor.add_style_class_name('claude-usage-menu');
        const section = new PopupMenu.PopupMenuSection();
        const card = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-card'});
        section.actor.add_child(card);
        this.menu.addMenuItem(section);

        // This PC
        const pcHead = new St.BoxLayout({style_class: 'cu-head'});
        pcHead.add_child(new St.Label({text: 'This PC', style_class: 'cu-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        this._disk = new St.Label({text: '', style_class: 'cu-dim', y_align: Clutter.ActorAlign.CENTER});
        pcHead.add_child(this._disk);
        card.add_child(pcHead);

        const tiles = new St.BoxLayout({style_class: 'cu-tiles', x_expand: true});
        this._tiles = {};
        for (const [key, tag] of PC_KEYS) {
            const tile = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-tile ok', x_expand: true});
            tile.add_child(new St.Label({text: tag, style_class: 'cu-tile-tag'}));
            tile._val = new St.Label({text: '–', style_class: 'cu-tile-val'});
            tile._bar = new BarTrack({style_class: 'cu-track', x_expand: true, clip_to_allocation: true});
            tile._sub = new St.Label({text: ' ', style_class: 'cu-tile-sub'});
            tile.add_child(tile._val);
            tile.add_child(tile._bar);
            tile.add_child(tile._sub);
            tiles.add_child(tile);
            this._tiles[key] = tile;
        }
        card.add_child(tiles);
        this._top = new St.Label({text: '', style_class: 'cu-dim cu-top', visible: false});
        this._top.clutter_text.line_wrap = true;
        card.add_child(this._top);

        card.add_child(new St.Widget({style_class: 'cu-sep', x_expand: true}));

        // Usage limits
        const head = new St.BoxLayout({style_class: 'cu-head'});
        head.add_child(new St.Label({text: 'Usage limits', style_class: 'cu-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        this._status = new St.Label({text: '', style_class: 'cu-dim', y_align: Clutter.ActorAlign.CENTER});
        head.add_child(this._status);
        const refresh = new St.Button({
            style_class: 'cu-iconbtn', can_focus: true, y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({icon_name: 'view-refresh-symbolic', icon_size: 13}),
        });
        refresh.connect('clicked', () => this._refresh(true));
        head.add_child(refresh);
        card.add_child(head);

        this._claudeRow = providerRow(extPath, 'Claude Code', 'claude-symbolic.svg');
        card.add_child(this._claudeRow);
        this._blocks = {};
        this._limitsBox = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-limits'});
        card.add_child(this._limitsBox);

        card.add_child(new St.Widget({style_class: 'cu-sep', x_expand: true}));

        this._orProvider = providerRow(extPath, 'OpenRouter', null);
        card.add_child(this._orProvider);
        this._orBlock = new LimitBlock();
        card.add_child(this._orBlock);

        card.add_child(new St.Widget({style_class: 'cu-sep', x_expand: true}));

        const foot = new St.BoxLayout({style_class: 'cu-foot'});
        this._error = new St.Label({text: '', style_class: 'cu-dim', x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._error.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
        foot.add_child(this._error);
        const link = new St.Button({style_class: 'cu-link', label: 'claude.ai →', can_focus: true});
        link.connect('clicked', () => {
            this.menu.close(true);
            Gio.AppInfo.launch_default_for_uri('https://claude.ai/settings/usage', null);
        });
        foot.add_child(link);
        card.add_child(foot);

        this.menu.connect('open-state-changed', (m, open) => {
            if (!open) return;
            this._showAge();
            this._refreshTop();
            this._refreshDisk();
        });

        this._session = new Soup.Session({timeout: 20});
        this._cancel = new Gio.Cancellable();
        this._lastOk = null;
        this._backoffUntil = 0; // unix secs; set from a 429's Retry-After
        this._sysOverride = null;
        this._sampler = new SysSampler(s => this._onSys(s));
        this._sampler.start();
        this._refreshDisk();
        this._refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // ---------- This PC ----------

    _onSys(raw) {
        const s = this._sysOverride ? {...raw, ...this._sysOverride} : raw;
        const subs = {
            cpu: Number.isFinite(s.load) ? `load ${s.load.toFixed(1)}` : ' ',
            mem: Number.isFinite(s.memUsedGb) ? `${gb(s.memUsedGb)} of ${gb(s.memTotalGb)} GB` : ' ',
            gpu: Number.isFinite(s.gpuTemp) ? `${Math.round(s.gpuTemp)}°C` : ' ',
            vram: Number.isFinite(s.vramUsedGb) ? `${gb(s.vramUsedGb)} of ${gb(s.vramTotalGb)} GB` : ' ',
        };
        for (const [key] of PC_KEYS) {
            const v = s[key], has = Number.isFinite(v);
            const level = pcLevel(v), text = has ? `${Math.round(clampPct(v))}%` : '–';
            const chip = this._chips[key], tile = this._tiles[key];
            chip.visible = has || key === 'cpu' || key === 'mem';
            chip._val.text = text;
            chip.style_class = `cu-chip ${level}`;
            tile.visible = chip.visible;
            tile._val.text = text;
            tile.style_class = `cu-tile ${level}`;
            tile._bar.setFrac(clampPct(v) / 100, level);
            tile._sub.text = subs[key];
        }
    }

    // Free space on the home disk; amber from 90% used, red from 95%.
    _refreshDisk() {
        Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_LOW, this._cancel, (f, res) => {
                try {
                    const info = f.query_filesystem_info_finish(res);
                    const size = info.get_attribute_uint64('filesystem::size'), free = info.get_attribute_uint64('filesystem::free');
                    if (size <= 0) return;
                    const used = 100 * (size - free) / size;
                    this._disk.text = `Disk · ${gb(free / 1e9)} GB free`;
                    this._disk.style_class = 'cu-dim' + (used >= 95 ? ' crit' : used >= 90 ? ' warn' : '');
                } catch (e) {
                    // cancelled or unreadable: leave the last text
                }
            });
    }

    // Who holds the graphics memory, biggest first. Asked only when the card opens.
    _refreshTop() {
        if (this._sysOverride?.top !== undefined) {
            this._top.text = this._sysOverride.top;
            this._top.visible = !!this._sysOverride.top;
            return;
        }
        let proc;
        try {
            proc = Gio.Subprocess.new(
                ['nvidia-smi', '--query-compute-apps=used_memory,name', '--format=csv,noheader,nounits'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            return;
        }
        proc.communicate_utf8_async(null, this._cancel, (p, res) => {
            try {
                const [, out] = p.communicate_utf8_finish(res);
                const rows = String(out ?? '').trim().split('\n').map(l => {
                    const i = l.indexOf(',');
                    return {mb: parseFloat(l.slice(0, i)), name: procName(l.slice(i + 1))};
                }).filter(r => Number.isFinite(r.mb) && r.mb >= 1024).sort((a, b) => b.mb - a.mb).slice(0, 3);
                this._top.text = rows.length ? 'GPU memory in GB · ' + rows.map(r => `${r.name} ${gb(r.mb / 1024)}`).join(' · ') : '';
                this._top.visible = rows.length > 0;
            } catch (e) {
                // cancelled or failed: keep the last line
            }
        });
    }

    // ---------- Claude ----------

    _block(key) {
        if (!this._blocks[key]) {
            this._blocks[key] = new LimitBlock();
            this._limitsBox.add_child(this._blocks[key]);
        }
        return this._blocks[key];
    }

    _showAge() {
        if (!this._lastOk) return;
        const mins = Math.round(GLib.DateTime.new_now_local().difference(this._lastOk) / 60e6);
        this._status.text = mins < 1 ? 'Updated just now' : `Updated ${mins} min ago`;
    }

    // force=true (refresh button / D-Bus) ignores a pending Retry-After backoff.
    _refresh(force = false) {
        this._refreshOpenRouter();
        const nowSecs = GLib.DateTime.new_now_local().to_unix();
        if (!force && nowSecs < this._backoffUntil) {
            const at = GLib.DateTime.new_from_unix_local(this._backoffUntil).format('%-I:%M %p');
            this._error.text = `Rate-limited · retrying ${at}`;
            return;
        }
        // QA/demo: CLAUDE_USAGE_FIXTURE=/path/to/usage.json replaces the network call
        const fixture = GLib.getenv('CLAUDE_USAGE_FIXTURE');
        if (fixture) {
            try {
                const [, bytes] = GLib.file_get_contents(fixture);
                this._apply(JSON.parse(new TextDecoder().decode(bytes)));
            } catch (e) {
                this._setError('fixture', `Fixture error: ${e.message}`);
            }
            return;
        }
        const token = readCreds()?.accessToken;
        if (!token) {
            this._setError('no token', 'No Claude Code credentials found');
            return;
        }
        const msg = Soup.Message.new('GET', USAGE_URL);
        msg.request_headers.append('Authorization', `Bearer ${token}`);
        msg.request_headers.append('anthropic-beta', 'oauth-2025-04-20');
        msg.request_headers.append('Accept', 'application/json');
        this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null, (sess, res) => {
            try {
                const bytes = sess.send_and_read_finish(res);
                let status;
                try {
                    status = msg.get_status();
                } catch (e) {
                    // libsoup's Status enum lacks some codes (e.g. 429) and GJS throws
                    const m = String(e.message ?? '').match(/\d{3}/);
                    status = m ? Number(m[0]) : 0;
                }
                if (status === 429) {
                    // Honour Retry-After (seconds); polling through it just extends the penalty.
                    const ra = parseInt(msg.response_headers.get_one('retry-after') ?? '', 10);
                    const wait = Number.isFinite(ra) && ra > 0 ? ra + 15 : 10 * 60;
                    this._backoffUntil = GLib.DateTime.new_now_local().to_unix() + wait;
                    const at = GLib.DateTime.new_from_unix_local(this._backoffUntil).format('%-I:%M %p');
                    this._setError('429', `Rate-limited · retrying ${at}`);
                    return;
                }
                if (status !== 200) {
                    this._setError(`HTTP ${status}`, `API error ${status} · run claude to refresh the token`);
                    return;
                }
                this._apply(JSON.parse(new TextDecoder().decode(bytes.get_data())));
            } catch (e) {
                this._setError('err', `Error: ${e.message}`);
            }
        });
    }

    // OpenRouter credits come from a local cache file written by openrouter-usage.timer (systemd --user): no
    // network and no keys in GJS. Shown as what is LEFT; the line is the share that is left.
    _refreshOpenRouter() {
        try {
            const [ok, bytes] = GLib.file_get_contents(OR_CACHE_PATH);
            if (!ok) throw new Error('no cache file');
            const j = JSON.parse(new TextDecoder().decode(bytes));
            const used = j.total_usage, total = j.total_credits;
            const age = GLib.DateTime.new_now_local().to_unix() - (j.fetched_at ?? 0);
            if (age > OR_STALE_SECONDS || !Number.isFinite(used) || !Number.isFinite(total))
                throw new Error('stale');
            const left = Math.max(0, total - used);
            const frac = total > 0 ? left / total : 0;
            const fetched = GLib.DateTime.new_from_unix_local(j.fetched_at).format('%-I:%M %p');
            this._orBlock.set({
                title: 'Credits', sub: `of $${Math.round(total)} · checked ${fetched}`,
                value: `$${left.toFixed(2)}`, unit: 'left', frac, sev: 'amber',
            });
        } catch (e) {
            this._orBlock.set({title: 'Credits', sub: 'no recent data', value: '–', unit: '', frac: 0, sev: 'amber'});
        }
    }

    _apply(data) {
        // Prefer the structured limits[] array; fall back to legacy fields.
        const items = [];
        if (Array.isArray(data.limits) && data.limits.length) {
            for (const l of data.limits) {
                let key, title, weekly = false, scoped = false;
                if (l.kind === 'session') { key = 'session'; title = 'Session'; }
                else if (l.kind === 'weekly_all') { key = 'weekly'; title = 'Weekly'; weekly = true; }
                else if (l.kind === 'weekly_scoped') {
                    const name = l.scope?.model?.display_name ?? l.scope?.surface ?? 'scoped';
                    key = `scoped:${name}`; title = `${name} weekly`; weekly = true; scoped = true;
                } else { key = l.kind; title = l.kind; }
                items.push({key, title, weekly, scoped, pct: l.percent ?? 0, reset: l.resets_at});
            }
        } else {
            if (data.five_hour) items.push({key: 'session', title: 'Session', weekly: false, pct: data.five_hour.utilization, reset: data.five_hour.resets_at});
            if (data.seven_day) items.push({key: 'weekly', title: 'Weekly', weekly: true, pct: data.seven_day.utilization, reset: data.seven_day.resets_at});
            for (const [k, n] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet']])
                if (data[k]) items.push({key: `scoped:${n}`, title: `${n} weekly`, weekly: true, scoped: true, pct: data[k].utilization, reset: data[k].resets_at});
        }

        // Scoped weekly limits (Fable) ride as a line under the all-models weekly block when there is one.
        const hasWeekly = items.some(it => it.key === 'weekly');
        const notes = hasWeekly ? items.filter(it => it.scoped).map(it => `${it.title} · ${Math.round(it.pct)}% used`) : [];
        const shown = new Set();
        let session = null, tightestWeek = null;
        for (const it of items) {
            if (it.key === 'session') session = it.pct;
            else if (it.weekly && (tightestWeek === null || it.pct > tightestWeek)) tightestWeek = it.pct;
            if (it.scoped && hasWeekly) continue;
            shown.add(it.key);
            this._block(it.key).set({
                title: it.title, sub: fmtReset(it.reset), value: `${Math.round(it.pct)}%`, unit: 'used',
                frac: clampPct(it.pct) / 100, sev: sevClass(it.pct), notes: it.key === 'weekly' ? notes : [],
            });
        }
        for (const key of Object.keys(this._blocks)) {
            if (shown.has(key)) continue;
            this._blocks[key].destroy();
            delete this._blocks[key];
        }
        this._claudeRow.setChip(planName(readCreds()));

        // bar: session % + tightest weekly; nothing about OpenRouter up here
        const sessPct = session ?? (items[0]?.pct ?? 0);
        this._label.text = `${Math.round(sessPct)}%`;
        const sev = sevClass(sessPct);
        this._label.style_class = 'claude-usage-label' + (sev === 'ok' ? '' : ` claude-usage-${sev}`);
        if (tightestWeek !== null) {
            this._week.text = `W ${Math.round(tightestWeek)}%`;
            this._week.style_class = 'claude-usage-week' + (tightestWeek >= WEEK_HOT_PCT ? ' claude-usage-crit' : '');
            this._week.visible = true;
        } else {
            this._week.visible = false;
        }
        console.log(`[claude-usage] ${this._label.text} ${this._week.visible ? this._week.text : ''}`.trim());

        this._lastOk = GLib.DateTime.new_now_local();
        this._error.text = '';
        this._showAge();
    }

    _setError(short, long) {
        console.warn(`[claude-usage] ${long}`);
        this._label.style_class = 'claude-usage-label claude-usage-stale';
        this._week.style_class = 'claude-usage-week claude-usage-stale';
        if (!this._lastOk) this._label.text = short;
        this._error.text = long;
        this._status.text = this._lastOk ? `Last ok ${this._lastOk.format('%-I:%M %p')}` : '';
    }

    destroy() {
        if (this._timer) { GLib.source_remove(this._timer); this._timer = null; }
        this._sampler?.stop();
        this._sampler = null;
        this._cancel.cancel();
        this._session?.abort();
        super.destroy();
    }
}

const DBUS_IFACE = `<node><interface name="org.scottnelson.ClaudeUsage">
  <method name="OpenMenu"/><method name="OpenMenuRaw"/><method name="CloseMenu"/><method name="Refresh"/>
  <method name="Snap"><arg type="s" name="path" direction="in"/></method>
  <method name="Sys"><arg type="s" name="json" direction="in"/></method>
  <method name="Desktop"/>
</interface></node>`;

export default class ClaudeUsageExtension extends Extension {
    OpenMenu() { this._indicator?._refresh(); this._indicator?.menu.open(true); }
    // QA: open/close WITHOUT a refresh, to reproduce live timing (data applied while the menu is closed).
    OpenMenuRaw() { this._indicator?.menu.open(true); }
    CloseMenu() { this._indicator?.menu.close(true); }
    Refresh() { this._indicator?._refresh(true); }

    // QA: pin the PC figures, e.g. '{"cpu":97,"vram":98,"vramUsedGb":31.8,"top":"GPU memory · llama-server 21 GB"}'.
    // An empty string goes back to the real readings.
    Sys(json) {
        const ind = this._indicator;
        if (!ind) return;
        try {
            ind._sysOverride = json ? JSON.parse(json) : null;
        } catch (e) {
            console.warn(`[claude-usage] bad Sys json: ${e.message}`);
            return;
        }
        ind._onSys(ind._sampler.state);
        ind._refreshTop();
    }

    // QA: leave the overview a fresh headless shell starts in, so screenshots show the bar as it is in use.
    Desktop() { Main.overview.hide(); }

    // QA helper: screenshot the shell (works inside a headless gnome-shell too).
    Snap(path) {
        try {
            const stream = Gio.File.new_for_path(path).replace(null, false, Gio.FileCreateFlags.NONE, null);
            const shooter = new Shell.Screenshot();
            shooter.screenshot(false, stream, (o, res) => {
                try { shooter.screenshot_finish(res); console.log(`[claude-usage] snap -> ${path}`); }
                catch (e) { console.warn(`[claude-usage] snap failed: ${e.message}`); }
                finally { stream.close(null); }
            });
        } catch (e) {
            console.warn(`[claude-usage] snap failed: ${e.message}`);
        }
    }

    enable() {
        console.log('[claude-usage] enable (glass build)');
        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/scottnelson/ClaudeUsage');
        this._indicator = new Indicator(this.path);
        // position 0 in the right box = leftmost of the right-hand indicators
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');
    }

    disable() {
        this._dbus?.unexport(); this._dbus = null;
        this._indicator?.destroy();
        this._indicator = null;
    }
}
