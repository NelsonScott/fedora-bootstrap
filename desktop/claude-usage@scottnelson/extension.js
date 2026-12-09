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

// "Glass" build, split (Dec 2026). Two buttons from one extension, each with its own dark see-through card:
//   bar      [PC ●] [✳ 37%  W 37%]      (PC shows only figures at 75%+ instead: amber, red glowing pill from 90%)
//   PC card      This PC · alert when graphics memory is nearly full · 2x2 tiles · who holds graphics memory ·
//                who holds memory (top five apps, memtop.py, only while open) · disk
//   usage card   Usage limits (big figure + wavy line per limit) · OpenRouter credits · claude.ai →
// The Claude figures in the bar are unchanged from the "2d" build: session % and the tightest weekly %, as % USED.
// One SysSampler (owned by the extension) feeds the PC button.

const POLL_SECONDS = 120;
const SYS_SECONDS = 4;
const MEM_SECONDS = 10;            // who holds the memory: rescanned this often, only while the PC card is open
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CREDS_PATH = GLib.build_filenamev([GLib.get_home_dir(), '.claude', '.credentials.json']);
// QA: CLAUDE_USAGE_OR_FIXTURE replaces the OpenRouter cache file
const OR_CACHE_PATH = GLib.getenv('CLAUDE_USAGE_OR_FIXTURE') ||
    GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'openrouter-usage.json']);
// The last good usage response, so a rate limit (or a login during one) still shows figures. Under XDG_CACHE_HOME,
// which the lab points at its own dir.
const LAST_PATH = GLib.build_filenamev([GLib.get_user_cache_dir(), 'claude-usage-last.json']);
const OR_WARN_USD = 5, OR_CRIT_USD = 1; // OpenRouter balance: amber under $5, red under $1
const OR_STALE_SECONDS = 2 * 3600; // written every 30 min by openrouter-usage.timer
const WEEK_HOT_PCT = 80;           // weekly figure in the bar goes warm red from here
const PC_HOT = 90, PC_WARM = 75;   // CPU / memory / GPU / VRAM: red glow, amber
const CARD_WIDTH = 346;            // + the menu's 1px border = the design's 348px card
const VERTICAL = Clutter.Orientation.VERTICAL;

// Wavy lines: sky blue (#8ec5ff) while fine, amber from 75%, red from 90%.
const WAVE_RGB = {
    ok: [0x8e / 255, 0xc5 / 255, 1], warn: [0.91, 0.63, 0.30], crit: [0.94, 0.45, 0.38],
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
    if (pct >= 75) return 'warn';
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

// unix secs -> "10:04 AM" today, "Tue 10:04 AM" on another day
function fmtClock(unix) {
    const t = GLib.DateTime.new_from_unix_local(unix);
    const same = t.format('%F') === GLib.DateTime.new_now_local().format('%F');
    return t.format(same ? '%-I:%M %p' : '%a %-I:%M %p');
}

function isoToUnix(iso) {
    const t = iso ? GLib.DateTime.new_from_iso8601(iso, null) : null;
    return t ? t.to_unix() : NaN;
}

// {response, saved_at} from LAST_PATH, or null
function loadLast() {
    try {
        const [ok, bytes] = GLib.file_get_contents(LAST_PATH);
        const j = ok ? JSON.parse(new TextDecoder().decode(bytes)) : null;
        return j && typeof j.response === 'object' && Number.isFinite(j.saved_at) ? {data: j.response, at: j.saved_at} : null;
    } catch (e) {
        return null; // none yet, or unreadable
    }
}

function saveLast(last) {
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(LAST_PATH), 0o700);
        GLib.file_set_contents_full(LAST_PATH, JSON.stringify({saved_at: last.at, response: last.data}),
            GLib.FileSetContentsFlags.CONSISTENT, 0o600);
    } catch (e) {
        console.warn(`[claude-usage] could not save the last response: ${e.message}`);
    }
}

// API response -> [{key, title, weekly, scoped, pct, reset}]
function parseLimits(data) {
    const items = [];
    if (Array.isArray(data?.limits) && data.limits.length) {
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
    } else if (data) {
        if (data.five_hour) items.push({key: 'session', title: 'Session', weekly: false, pct: data.five_hour.utilization, reset: data.five_hour.resets_at});
        if (data.seven_day) items.push({key: 'weekly', title: 'Weekly', weekly: true, pct: data.seven_day.utilization, reset: data.seven_day.resets_at});
        for (const [k, n] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet']])
            if (data[k]) items.push({key: `scoped:${n}`, title: `${n} weekly`, weekly: true, scoped: true, pct: data[k].utilization, reset: data[k].resets_at});
    }
    return items;
}

const RESET_SINCE = 'reset since last check';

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

// systemd unit -> the name Scott knows it by. Tested against the unit name in lower case.
const UNIT_NAMES = [
    [/^dictate\.service$/, 'Dictation'], [/^sous\.service$/, 'Sous voice'], [/^deskvoice\.service$/, 'Sequoia voice'],
    [/^ollama/, 'Ollama'], [/comfy/, 'ComfyUI'], [/sunshine/, 'Sunshine'], [/gnome[.-]shell/, 'Desktop'],
];

// "sous.service" -> "Sous voice"; "app-gnome-org.mozilla.firefox-48213.scope" -> "Firefox";
// "session-3.scope", "user@1000.service", "init.scope" -> null (no useful unit: keep the process name)
function unitPlainName(unit) {
    const u = String(unit ?? '').trim().replace(/\\x2d/g, '-');
    if (!u) return null;
    for (const [re, name] of UNIT_NAMES)
        if (re.test(u.toLowerCase())) return name;
    if (/^(session-.*\.scope|user@.*|init\.scope|user-runtime-dir@.*)$/.test(u) || !/\.(service|scope)$/.test(u)) return null;
    let n = u.replace(/\.(service|scope)$/, '').replace(/@.*$/, '')
        .replace(/^app-/, '').replace(/^(gnome|flatpak|systemd|kde)-/, '')
        .replace(/-[0-9a-f]{8,}$/i, '').replace(/-\d+$/, '').replace(/-autostart$/, '');
    if (/^[\w-]+(\.[\w-]+){2,}$/.test(n)) { // reverse-DNS app id: its last part, unless that is generic ("Client")
        const parts = n.split('.');
        n = parts.pop();
        if (/^(client|desktop|app|application)$/i.test(n)) n = parts.pop();
    }
    return n ? n[0].toUpperCase() + n.slice(1) : null;
}

// A memtop.py group -> display name: units as for graphics memory; plain names through the same table
// ("gnome-shell" -> "Desktop"), else as they come ("Chrome", "homeassistant VM", "claude").
function memName(kind, key) {
    if (kind === 'u') return unitPlainName(key) ?? key.replace(/\.(service|scope)$/, '');
    for (const [re, name] of UNIT_NAMES)
        if (re.test(String(key).toLowerCase())) return name;
    return key;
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
        this.fill.style_class = `cu-fill ${this.key ? `k-${this.key} ` : ''}${level}`;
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

    // small: the thinner line under a scoped limit (Fable weekly): 1.6 stroke, lower and shorter waves
    _init(small = false) {
        super._init({style_class: small ? 'cu-wave cu-wave-sm' : 'cu-wave', x_expand: true});
        this._frac = 0;
        this._sev = 'ok';
        this._stroke = small ? 1.6 : 2;
        this._amp = small ? 2.2 : 2.8;
        this._len = small ? 12 : 15;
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
            const amp = Math.min(this._amp, h / 2 - 1.5), len = this._len;
            cr.setSourceRGBA(r, g, b, 1);
            cr.setLineWidth(this._stroke);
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
//              Fable weekly                        17% used     (one small block per scoped limit)
//              ~~~~~~───────────────────────────────────────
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
        this._subs = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-subs', visible: false});
        this.add_child(top);
        this.add_child(this._wave);
        this.add_child(this._subs);
    }

    // subs: [{title, pct, past}] scoped limits drawn small under this one. past: its reset time has gone by since
    // the response was fetched, so the old figure is not current: "reset since last check" replaces figure and line.
    // wave: false for a figure that is not a share of anything (OpenRouter balance).
    set({title, sub = '', value, unit = '', frac = 0, sev = 'ok', subs = [], past = false, wave = true}) {
        this._title.text = title;
        this._sub.text = sub;
        this._sub.visible = !!sub;
        this._value.text = past ? RESET_SINCE : value;
        this._value.style_class = past ? 'cu-reset-note' : `cu-big ${sev}`;
        this._unit.text = unit;
        this._unit.visible = !past && !!unit;
        this._wave.set(frac, sev);
        this._wave.visible = wave && !past;
        this._subs.destroy_all_children();
        for (const {title: t, pct, past: gone} of subs) {
            const s = sevClass(pct);
            const box = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-sublimit', x_expand: true});
            const row = new St.BoxLayout({x_expand: true});
            row.add_child(new St.Label({text: t, style_class: 'cu-sub-title', x_expand: true, y_align: Clutter.ActorAlign.END}));
            if (gone) {
                row.add_child(new St.Label({text: RESET_SINCE, style_class: 'cu-sub-unit', y_align: Clutter.ActorAlign.END}));
            } else {
                row.add_child(new St.Label({text: `${Math.round(pct)}%`, style_class: `cu-sub-val ${s}`, y_align: Clutter.ActorAlign.END}));
                row.add_child(new St.Label({text: 'used', style_class: 'cu-sub-unit', y_align: Clutter.ActorAlign.END}));
            }
            box.add_child(row);
            if (!gone) {
                const line = new WaveLine(true);
                line.set(clampPct(pct) / 100, s);
                box.add_child(line);
            }
            this._subs.add_child(box);
        }
        this._subs.visible = subs.length > 0;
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


// "1.4 TB" / "512 GB" (decimal, as disks are sold)
function fmtBytes(n) {
    if (n >= 1e12) return `${(n / 1e12).toFixed(1).replace(/\.0$/, '')} TB`;
    return `${Math.round(n / 1e9)} GB`;
}

// A card inside a panel menu: one fixed-width St box in a menu section.
function addCard(menu, styleClass) {
    menu.actor.add_style_class_name('claude-usage-menu');
    const section = new PopupMenu.PopupMenuSection();
    const card = new St.BoxLayout({orientation: VERTICAL, style_class: styleClass, width: CARD_WIDTH});
    section.actor.add_child(card);
    menu.addMenuItem(section);
    return card;
}

const PC_KEYS = [['cpu', 'CPU', 'CPU'], ['mem', 'MEM', 'Memory'], ['gpu', 'GPU', 'GPU'], ['vram', 'VRAM', 'Graphics memory']];

// ---------------------------------------------------------------- PC button: chips in the bar, This PC card
class PcIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    _init(extPath) {
        super._init(0.5, 'This PC');
        this._extPath = extPath;
        this._memTimer = null;
        this._memBusy = false;
        this._raw = {};
        this._sysOverride = null; // QA: pinned figures (D-Bus Sys)
        this._procs = [];
        this._cancel = new Gio.Cancellable();

        // ---- bar: "PC ●" while all is well; only the figures at 75% or more when not (VRAM 98%) ----
        const sys = new St.BoxLayout({style_class: 'cu-sys', y_align: Clutter.ActorAlign.CENTER});
        this._calm = new St.BoxLayout({style_class: 'cu-chip cu-calm', y_align: Clutter.ActorAlign.CENTER});
        this._calm.add_child(new St.Label({text: 'PC', style_class: 'cu-chip-tag cu-pc-tag', y_align: Clutter.ActorAlign.CENTER}));
        this._calm.add_child(new St.Widget({style_class: 'cu-pc-dot', y_align: Clutter.ActorAlign.CENTER}));
        sys.add_child(this._calm);
        this._chips = {};
        for (const [key, tag] of PC_KEYS) {
            const chip = new St.BoxLayout({style_class: 'cu-chip ok', y_align: Clutter.ActorAlign.CENTER, visible: false});
            chip.add_child(new St.Label({text: tag, style_class: 'cu-chip-tag', y_align: Clutter.ActorAlign.CENTER}));
            chip._val = new St.Label({text: '–', style_class: 'cu-chip-val', y_align: Clutter.ActorAlign.CENTER});
            chip.add_child(chip._val);
            sys.add_child(chip);
            this._chips[key] = chip;
        }
        this.add_child(sys);

        // ---- card ----
        const card = addCard(this.menu, 'cu-card cu-pc-card');

        const head = new St.BoxLayout({style_class: 'cu-head'});
        head.add_child(new St.Label({text: 'This PC', style_class: 'cu-title', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        head.add_child(new St.Label({text: `Live · every ${SYS_SECONDS} s`, style_class: 'cu-dim', y_align: Clutter.ActorAlign.CENTER}));
        card.add_child(head);

        // red banner, only while graphics memory is at 90% or more
        this._alert = new St.BoxLayout({style_class: 'cu-alert', visible: false});
        this._alert.add_child(new St.Icon({icon_name: 'dialog-warning-symbolic', style_class: 'cu-alert-icon', y_align: Clutter.ActorAlign.START}));
        this._alertText = new St.Label({style_class: 'cu-alert-text', x_expand: true});
        this._alertText.clutter_text.line_wrap = true;
        this._alert.add_child(this._alertText);
        card.add_child(this._alert);

        // 2x2 tiles: name, big figure, thin bar, sub line
        const grid = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-grid'});
        this._tiles = {};
        this._rows = [];
        for (let r = 0; r < 2; r++) {
            const row = new St.BoxLayout({style_class: 'cu-grid-row', x_expand: true});
            row.layout_manager.homogeneous = true;
            for (const [key, , name] of PC_KEYS.slice(r * 2, r * 2 + 2)) {
                // k-<key> gives the tile its own colour (name + bar); warn / crit win over it
                const tile = new St.BoxLayout({orientation: VERTICAL, style_class: `cu-ptile k-${key} ok`, x_expand: true});
                tile.add_child(new St.Label({text: name, style_class: 'cu-ptile-name'}));
                tile._val = new St.Label({text: '–', style_class: 'cu-ptile-val'});
                tile._bar = new BarTrack({style_class: 'cu-track', x_expand: true, clip_to_allocation: true});
                tile._bar.key = key;
                tile._sub = new St.Label({text: ' ', style_class: 'cu-ptile-sub'});
                tile.add_child(tile._val);
                tile.add_child(tile._bar);
                tile.add_child(tile._sub);
                row.add_child(tile);
                this._tiles[key] = tile;
            }
            grid.add_child(row);
            this._rows.push(row);
        }
        card.add_child(grid);

        // Who holds graphics memory (caption "VRAM"): top three, GB right-aligned
        this._procSep = new St.Widget({style_class: 'cu-hair', x_expand: true, visible: false});
        card.add_child(this._procSep);
        this._procBox = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-sect', visible: false});
        this._procBox.add_child(new St.Label({text: 'VRAM', style_class: 'cu-caption'}));
        this._procRows = [];
        for (let i = 0; i < 3; i++) {
            const row = new St.BoxLayout({style_class: 'cu-proc', visible: false});
            row._name = new St.Label({style_class: 'cu-proc-name', x_expand: true});
            row._name.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
            row._gb = new St.Label({style_class: 'cu-proc-gb'});
            row.add_child(row._name);
            row.add_child(row._gb);
            this._procBox.add_child(row);
            this._procRows.push(row);
        }
        card.add_child(this._procBox);

        // Who holds the memory (caption "MEMORY", used / available on the right): top five apps, GB right-aligned.
        // Scanned by memtop.py (PSS, helpers summed under their app) when the card opens, then every 10 s while open.
        this._memSep = new St.Widget({style_class: 'cu-hair', x_expand: true, visible: false});
        card.add_child(this._memSep);
        this._memBox = new St.BoxLayout({orientation: VERTICAL, style_class: 'cu-sect', visible: false});
        const memHead = new St.BoxLayout({style_class: 'cu-memhead'});
        memHead.add_child(new St.Label({text: 'MEMORY', style_class: 'cu-caption', x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
        this._memTot = new St.Label({text: '', style_class: 'cu-memtot', y_align: Clutter.ActorAlign.CENTER});
        memHead.add_child(this._memTot);
        this._memBox.add_child(memHead);
        this._memRows = [];
        for (let i = 0; i < 5; i++) {
            const row = new St.BoxLayout({style_class: 'cu-proc', visible: false});
            row._name = new St.Label({style_class: 'cu-proc-name', x_expand: true});
            row._name.clutter_text.ellipsize = 3; // Pango.EllipsizeMode.END
            row._gb = new St.Label({style_class: 'cu-proc-gb'});
            row.add_child(row._name);
            row.add_child(row._gb);
            this._memBox.add_child(row);
            this._memRows.push(row);
        }
        card.add_child(this._memBox);

        // Disk
        card.add_child(new St.Widget({style_class: 'cu-hair', x_expand: true}));
        const disk = new St.BoxLayout({style_class: 'cu-disk'});
        disk.add_child(new St.Label({text: 'Disk', style_class: 'cu-sect-title', x_expand: true}));
        this._disk = new St.Label({text: '', style_class: 'cu-disk-val'});
        disk.add_child(this._disk);
        card.add_child(disk);

        this.menu.connect('open-state-changed', (m, open) => {
            this._stopMemTimer();
            if (!open) return;
            this._refreshProcs();
            this._refreshMem();
            this._refreshDisk();
            this._memTimer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, MEM_SECONDS, () => {
                this._refreshMem();
                return GLib.SOURCE_CONTINUE;
            });
        });
        this._refreshDisk();
    }

    // Every sample from the shared SysSampler (also while the card is open: the tiles stay live).
    _onSys(raw) {
        if (this._destroyed) return;
        this._raw = raw;
        const s = this._sysOverride ? {...raw, ...this._sysOverride} : raw;
        const subs = {
            cpu: Number.isFinite(s.load) ? `load ${s.load.toFixed(1)}` : ' ',
            mem: Number.isFinite(s.memUsedGb) ? `${Math.round(s.memUsedGb)} of ${Math.round(s.memTotalGb)} GB` : ' ',
            gpu: Number.isFinite(s.gpuTemp) ? `${Math.round(s.gpuTemp)} °C` : ' ',
            vram: Number.isFinite(s.vramUsedGb) ? `${s.vramUsedGb.toFixed(1)} of ${Math.round(s.vramTotalGb)} GB` : ' ',
        };
        let hot = 0;
        for (const [key] of PC_KEYS) {
            const v = s[key], has = Number.isFinite(v);
            const level = pcLevel(v), text = has ? `${Math.round(clampPct(v))}%` : '–';
            const chip = this._chips[key], tile = this._tiles[key];
            chip.visible = level !== 'ok';
            if (chip.visible) hot++;
            chip._val.text = text;
            chip.style_class = `cu-chip ${level}`;
            tile.visible = has || key === 'cpu' || key === 'mem';
            tile._val.text = text;
            tile.style_class = `cu-ptile k-${key} ${level}`;
            tile._bar.setFrac(clampPct(v) / 100, level);
            tile._sub.text = subs[key];
        }
        this._calm.visible = hot === 0;
        this._rows[1].visible = this._tiles.gpu.visible || this._tiles.vram.visible;

        const full = Number.isFinite(s.vram) && s.vram >= PC_HOT;
        const who = this._procs[0]?.name;
        this._alertText.text = 'Graphics memory is nearly full. Past this point the screens can go black.' +
            (who ? ` ${who} holds most of it.` : '');
        this._alert.visible = full;
    }

    // Who holds the graphics memory, biggest first, by plain name (its systemd unit when it has one). Asked only
    // when the card opens.
    _refreshProcs() {
        const pinned = this._sysOverride?.procs;
        if (pinned !== undefined) {
            // QA: [name, GB] or [name, GB, unit]; the unit goes through the same naming as a real one
            this._setProcs((pinned ?? []).map(([name, g, unit]) => ({name: unitPlainName(unit) ?? name, mb: g * 1024})));
            return;
        }
        let proc;
        try {
            proc = Gio.Subprocess.new(
                ['nvidia-smi', '--query-compute-apps=pid,used_memory,name', '--format=csv,noheader,nounits'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            return; // no NVIDIA tools: the section stays hidden
        }
        proc.communicate_utf8_async(null, this._cancel, (p, res) => {
            let rows;
            try {
                const [, out] = p.communicate_utf8_finish(res);
                rows = String(out ?? '').trim().split('\n').map(l => {
                    const [pid, mb, ...cmd] = l.split(',');
                    return {pid: parseInt(pid, 10), mb: parseFloat(mb), name: procName(cmd.join(','))};
                }).filter(r => Number.isFinite(r.mb) && r.mb >= 100).sort((a, b) => b.mb - a.mb).slice(0, 3);
            } catch (e) {
                return; // cancelled on disable, or nvidia-smi failed this once: keep the last list
            }
            this._nameByUnit(rows, () => this._setProcs(rows));
        });
    }

    // Reads /proc/<pid>/cgroup (async) for each row; the last path segment is the unit. Calls done() once.
    _nameByUnit(rows, done) {
        let left = rows.length;
        if (!left) { done(); return; }
        for (const r of rows) {
            Gio.File.new_for_path(`/proc/${r.pid}/cgroup`).load_contents_async(this._cancel, (f, res) => {
                try {
                    const [, bytes] = f.load_contents_finish(res);
                    const line = new TextDecoder().decode(bytes).split('\n').find(l => l.startsWith('0::')) ?? '';
                    r.name = unitPlainName(line.trim().split('/').pop()) ?? r.name;
                } catch (e) {
                    // gone, not ours, or cancelled: keep the process name
                }
                if (--left === 0 && !this._cancel.is_cancelled()) done();
            });
        }
    }

    _setProcs(rows) {
        if (this._destroyed) return;
        this._procs = rows.sort((a, b) => b.mb - a.mb).slice(0, 3);
        this._procRows.forEach((row, i) => {
            const r = this._procs[i];
            row.visible = !!r;
            if (!r) return;
            row._name.text = r.name;
            row._gb.text = `${(r.mb / 1024).toFixed(1)} GB`;
        });
        this._procBox.visible = this._procSep.visible = this._procs.length > 0;
        this._onSys(this._raw); // the alert names the top process
    }

    _stopMemTimer() {
        if (this._memTimer) GLib.source_remove(this._memTimer);
        this._memTimer = null;
    }

    // Top five apps by memory, from memtop.py (async; one run at a time; the last list stays up meanwhile).
    _refreshMem() {
        const pinned = this._sysOverride?.memApps;
        if (pinned !== undefined) {
            // QA: [[name, GB], ...] plus memUsedGb / memTotalGb from the pinned figures
            const s = {...this._raw, ...this._sysOverride};
            this._setMem((pinned ?? []).map(([name, g]) => ({name, kb: g * 1048576})),
                s.memUsedGb * 1048576, (s.memTotalGb - s.memUsedGb) * 1048576);
            return;
        }
        if (this._memBusy || this._destroyed) return;
        let proc;
        try {
            proc = Gio.Subprocess.new(['python3', '-I', GLib.build_filenamev([this._extPath, 'memtop.py'])],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            return; // no python3: the section stays hidden
        }
        this._memBusy = true;
        proc.communicate_utf8_async(null, this._cancel, (p, res) => {
            this._memBusy = false;
            let d;
            try {
                const [, out] = p.communicate_utf8_finish(res);
                d = JSON.parse(String(out ?? ''));
            } catch (e) {
                return; // cancelled on disable, or the scan failed this once: keep the last list
            }
            const by = new Map(); // several groups can share a display name (two Chrome scopes): sum them
            for (const [kind, key, kb] of d.apps ?? []) {
                const name = memName(kind, key);
                by.set(name, (by.get(name) ?? 0) + kb);
            }
            this._setMem([...by].map(([name, kb]) => ({name, kb})), d.total - d.avail, d.avail);
        });
    }

    _setMem(apps, usedKb, availKb) {
        if (this._destroyed) return;
        const top = apps.filter(a => a.kb >= 51200).sort((a, b) => b.kb - a.kb).slice(0, 5);
        this._memRows.forEach((row, i) => {
            const a = top[i];
            row.visible = !!a;
            if (!a) return;
            row._name.text = a.name;
            row._gb.text = `${(a.kb / 1048576).toFixed(1)} GB`;
        });
        const gb = kb => `${(kb / 1048576).toFixed(1)} GB`;
        this._memTot.text = Number.isFinite(usedKb) && Number.isFinite(availKb) ? `${gb(usedKb)} used · ${gb(availKb)} available` : '';
        this._memBox.visible = this._memSep.visible = top.length > 0;
    }

    // "1.4 TB free of 2 TB" for the home disk; amber from 90% used, red from 95%.
    _refreshDisk() {
        Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_LOW, this._cancel, (f, res) => {
                try {
                    const info = f.query_filesystem_info_finish(res);
                    const size = info.get_attribute_uint64('filesystem::size'), free = info.get_attribute_uint64('filesystem::free');
                    if (size <= 0 || this._destroyed) return;
                    const used = 100 * (size - free) / size;
                    this._disk.text = `${fmtBytes(free)} free of ${fmtBytes(size)}`;
                    this._disk.style_class = 'cu-disk-val' + (used >= 95 ? ' crit' : used >= 90 ? ' warn' : '');
                } catch (e) {
                    // cancelled or unreadable: leave the last text
                }
            });
    }

    destroy() {
        this._destroyed = true;
        this._stopMemTimer();
        this._cancel.cancel();
        super.destroy();
    }
}

// ---------------------------------------------------------------- Claude button: figures in the bar, usage card
class UsageIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    _init(extPath) {
        super._init(0.5, 'Claude Usage');
        this._extPath = extPath;

        // ---- bar: ✳ 37%  W 37% ----
        const box = new St.BoxLayout({style_class: 'claude-usage-box'});
        this._icon = new St.Icon({
            gicon: new Gio.FileIcon({file: Gio.File.new_for_path(GLib.build_filenamev([extPath, 'claude-symbolic.svg']))}),
            style_class: 'system-status-icon claude-usage-icon',
        });
        this._label = new St.Label({text: '…', y_align: Clutter.ActorAlign.CENTER, style_class: 'claude-usage-label'});
        this._week = new St.Label({text: '', y_align: Clutter.ActorAlign.CENTER, style_class: 'claude-usage-week', visible: false});
        box.add_child(this._icon);
        box.add_child(this._label);
        box.add_child(this._week);
        this.add_child(box);

        // ---- card ----
        const card = addCard(this.menu, 'cu-card');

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
        this._empty = new St.Label({text: 'No usage figures yet', style_class: 'cu-empty', visible: false});
        card.add_child(this._empty);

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
            if (open) this._render(); // ages and reset times move on while the card is closed
        });

        this._session = new Soup.Session({timeout: 20});
        this._cancel = new Gio.Cancellable();
        this._last = loadLast();  // {data, at}: the last good response and when it came (unix secs)
        this._fail = null;        // footer text while the last fetch failed (rate limit, HTTP error, ...)
        this._backoffUntil = 0;   // unix secs; set from a 429's Retry-After
        this._render();
        this._refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _block(key) {
        if (!this._blocks[key]) {
            this._blocks[key] = new LimitBlock();
            this._limitsBox.add_child(this._blocks[key]);
        }
        return this._blocks[key];
    }

    // force=true (refresh button / D-Bus) ignores a pending Retry-After backoff.
    _refresh(force = false) {
        this._refreshOpenRouter();
        const nowSecs = GLib.DateTime.new_now_local().to_unix();
        if (!force && nowSecs < this._backoffUntil) {
            const at = GLib.DateTime.new_from_unix_local(this._backoffUntil).format('%-I:%M %p');
            this._fail = `Rate-limited · retrying ${at}`;
            this._render();
            return;
        }
        // QA/demo: CLAUDE_USAGE_FIXTURE=/path/to/usage.json replaces the network call. A fixture of
        // {"status": 429, "retry_after": 1800} answers as the API does when it rate-limits.
        const fixture = GLib.getenv('CLAUDE_USAGE_FIXTURE');
        if (fixture) {
            try {
                const [, bytes] = GLib.file_get_contents(fixture);
                const j = JSON.parse(new TextDecoder().decode(bytes));
                if (Number.isFinite(j.status) && j.status !== 200) this._onStatus(j.status, j.retry_after);
                else this._onGood(j);
            } catch (e) {
                this._onFail(`Fixture error: ${e.message}`);
            }
            return;
        }
        const token = readCreds()?.accessToken;
        if (!token) {
            this._onFail('No Claude Code credentials found');
            return;
        }
        const msg = Soup.Message.new('GET', USAGE_URL);
        msg.request_headers.append('Authorization', `Bearer ${token}`);
        msg.request_headers.append('anthropic-beta', 'oauth-2025-04-20');
        msg.request_headers.append('Accept', 'application/json');
        this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, this._cancel, (sess, res) => {
            if (this._destroyed) return; // cancelled on disable: the labels are gone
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
                if (status !== 200) {
                    this._onStatus(status, parseInt(msg.response_headers.get_one('retry-after') ?? '', 10));
                    return;
                }
                this._onGood(JSON.parse(new TextDecoder().decode(bytes.get_data())));
            } catch (e) {
                this._onFail(`Error: ${e.message}`);
            }
        });
    }

    _onStatus(status, retryAfter) {
        if (status === 429) {
            // Honour Retry-After (seconds); polling through it just extends the penalty.
            const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter + 15 : 10 * 60;
            this._backoffUntil = GLib.DateTime.new_now_local().to_unix() + wait;
            const at = GLib.DateTime.new_from_unix_local(this._backoffUntil).format('%-I:%M %p');
            console.log(`[claude-usage] rate-limited, retrying ${at}`);
            this._fail = `Rate-limited · retrying ${at}`;
            this._render();
            return;
        }
        this._onFail(status === 401 || status === 403 ? `API error ${status} · run claude to refresh the token` : `API error ${status}`);
    }

    // A fetch failed: the figures stay as they were (the last good response), only the header and footer change.
    _onFail(text) {
        console.warn(`[claude-usage] ${text}`);
        this._fail = text;
        this._render();
    }

    _onGood(data) {
        this._last = {data, at: GLib.DateTime.new_now_local().to_unix()};
        saveLast(this._last);
        this._fail = null;
        this._render();
    }

    // OpenRouter credits come from a local cache file written by openrouter-usage.timer (systemd --user): no
    // network and no keys in GJS. Only the balance that is left: total_credits is everything ever bought, not a
    // budget, so there is no "of $X" and no line. Amber under $5, red under $1.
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
            const sev = left < OR_CRIT_USD ? 'crit' : left < OR_WARN_USD ? 'warn' : 'ok';
            this._orBlock.set({
                title: 'Credits', sub: `checked ${fmtClock(j.fetched_at)}`,
                value: `$${left.toFixed(2)}`, unit: 'left', sev, wave: false,
            });
        } catch (e) {
            this._orBlock.set({title: 'Credits', sub: 'no recent data', value: '–', unit: '', wave: false});
        }
    }

    // Bar and card from the last good response (this._last) and the state of the last fetch (this._fail).
    _render() {
        if (this._destroyed) return;
        const now = GLib.DateTime.new_now_local().to_unix();
        this._error.text = this._fail ?? '';
        this._claudeRow.setChip(planName(readCreds()));

        if (!this._last) {
            // nothing fetched yet, nothing saved: never a status code as the figure
            this._label.text = '…';
            this._label.style_class = 'claude-usage-label claude-usage-stale';
            this._week.visible = false;
            for (const key of Object.keys(this._blocks)) this._blocks[key].destroy();
            this._blocks = {};
            this._empty.visible = true;
            this._status.text = '';
            return;
        }
        this._empty.visible = false;

        // A limit whose reset time came after the response was fetched and has now gone by: its figure is old.
        const {data, at} = this._last;
        const items = parseLimits(data).map(it => {
            const r = isoToUnix(it.reset);
            return {...it, past: r > at && r <= now};
        });

        // Scoped weekly limits (Fable) ride as small blocks under the all-models weekly block when there is one.
        const hasWeekly = items.some(it => it.key === 'weekly');
        const subs = hasWeekly ? items.filter(it => it.scoped).map(it => ({title: it.title, pct: it.pct, past: it.past})) : [];
        const shown = new Set();
        let session = null, tightestWeek = null;
        for (const it of items) {
            if (it.key === 'session') session = it;
            else if (it.weekly && !it.past && (tightestWeek === null || it.pct > tightestWeek)) tightestWeek = it.pct;
            if (it.scoped && hasWeekly) continue;
            shown.add(it.key);
            const sub = it.past ? `Reset ${fmtClock(isoToUnix(it.reset))}` : fmtReset(it.reset);
            this._block(it.key).set({
                title: it.title, sub, value: `${Math.round(it.pct)}%`, unit: 'used', past: it.past,
                frac: clampPct(it.pct) / 100, sev: sevClass(it.pct), subs: it.key === 'weekly' ? subs : [],
            });
        }
        for (const key of Object.keys(this._blocks)) {
            if (shown.has(key)) continue;
            this._blocks[key].destroy();
            delete this._blocks[key];
        }

        // bar: session % + tightest weekly; a limit that has reset since shows '–', not its old figure
        const first = session ?? items[0];
        if (first && !first.past) {
            this._label.text = `${Math.round(first.pct)}%`;
            const sev = sevClass(first.pct);
            this._label.style_class = 'claude-usage-label' + (sev === 'ok' ? '' : ` claude-usage-${sev}`);
        } else {
            this._label.text = '–';
            this._label.style_class = 'claude-usage-label claude-usage-stale';
        }
        if (tightestWeek !== null) {
            this._week.text = `W ${Math.round(tightestWeek)}%`;
            this._week.style_class = 'claude-usage-week' + (tightestWeek >= WEEK_HOT_PCT ? ' claude-usage-crit' : '');
            this._week.visible = true;
        } else {
            this._week.visible = false;
        }

        // header: how fresh the figures are
        if (this._fail) {
            this._status.text = `As of ${fmtClock(at)}`;
        } else {
            const mins = Math.round((now - at) / 60);
            this._status.text = mins < 1 ? 'Updated just now' : `Updated ${mins} min ago`;
        }
    }

    destroy() {
        this._destroyed = true;
        if (this._timer) { GLib.source_remove(this._timer); this._timer = null; }
        this._cancel.cancel();
        this._session?.abort();
        this._session = null;
        super.destroy();
    }
}

const DBUS_IFACE = `<node><interface name="org.scottnelson.ClaudeUsage">
  <method name="OpenMenu"/><method name="OpenMenuRaw"/><method name="OpenPcMenu"/><method name="CloseMenu"/><method name="Refresh"/>
  <method name="Snap"><arg type="s" name="path" direction="in"/></method>
  <method name="Sys"><arg type="s" name="json" direction="in"/></method>
  <method name="Desktop"/>
</interface></node>`;

export default class ClaudeUsageExtension extends Extension {
    OpenMenu() { this._usage?._refresh(); this._usage?.menu.open(true); }
    // QA: open WITHOUT a refresh, to reproduce live timing (data applied while the menu is closed).
    OpenMenuRaw() { this._usage?.menu.open(true); }
    OpenPcMenu() { this._pc?.menu.open(true); }
    CloseMenu() { this._usage?.menu.close(true); this._pc?.menu.close(true); }
    Refresh() { this._usage?._refresh(true); }

    // QA: pin the PC figures, e.g. '{"cpu":97,"vram":98,"vramUsedGb":31.4,"procs":[["python",21,"ollama.service"],["nemo",4.1]]}'
    // (a proc's optional third item is its systemd unit, named as a real one would be).
    // An empty string goes back to the real readings.
    Sys(json) {
        const pc = this._pc;
        if (!pc) return;
        try {
            pc._sysOverride = json ? JSON.parse(json) : null;
        } catch (e) {
            console.warn(`[claude-usage] bad Sys json: ${e.message}`);
            return;
        }
        pc._onSys(this._sampler?.state ?? {});
        pc._refreshProcs();
        pc._refreshMem();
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
        console.log('[claude-usage] enable (glass build, two buttons)');
        this._dbus = Gio.DBusExportedObject.wrapJSObject(DBUS_IFACE, this);
        this._dbus.export(Gio.DBus.session, '/org/scottnelson/ClaudeUsage');
        this._usage = new UsageIndicator(this.path);
        this._pc = new PcIndicator(this.path);
        // position 0 in the right box = leftmost of the right-hand indicators; the PC button goes in last so it
        // lands immediately left of the Claude button
        Main.panel.addToStatusArea(this.uuid, this._usage, 0, 'right');
        Main.panel.addToStatusArea(`${this.uuid}:pc`, this._pc, 0, 'right');
        this._sampler = new SysSampler(s => this._pc?._onSys(s));
        this._sampler.start();
    }

    disable() {
        this._sampler?.stop();
        this._sampler = null;
        this._dbus?.unexport();
        this._dbus = null;
        this._pc?.destroy();
        this._pc = null;
        this._usage?.destroy();
        this._usage = null;
    }
}
