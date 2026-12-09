#!/usr/bin/python3 -IS
"""Who holds the memory: one JSON line for the This PC card (claude-usage extension).

{"total": kB, "avail": kB, "apps": [[kind, key, kB], ...]}   biggest first, at most 16 groups
  kind "u": key is a systemd unit (the extension turns it into a plain name, as for graphics memory)
  kind "n": key is already a name ("Chrome", "homeassistant VM", "claude", "node")
Memory is PSS from /proc/<pid>/smaps_rollup (shared pages split between their users, so nothing is counted
twice), or RSS from /proc/<pid>/status where smaps_rollup is not ours to read (root and qemu processes).
Grouping: browsers by family; helpers (same program as their parent, WebKit web processes) go to their parent;
interpreters (python, node, ...) by their systemd service or app scope, else by script name; anything else by
the program name. Runs niced, reads only /proc, about 50 ms of CPU.
"""
import json
import os

os.nice(10)

FAMILIES = {
    'chrome': 'Chrome', 'google-chrome': 'Chrome', 'chrome_crashpad_handler': 'Chrome',
    'chromium': 'Chromium', 'chromium-browser': 'Chromium',
    'firefox': 'Firefox', 'firefox-bin': 'Firefox',
    'claude': 'Claude Code',
}
INTERPRETERS = ('python', 'node', 'bun', 'deno', 'java', 'ruby', 'perl', 'gjs', 'bash', 'sh', 'zsh', 'uv')
HELPERS = ('WebKitWebProcess', 'WebKitNetworkProcess', 'WebKitGPUProcess')


def read(path, mode='r'):
    try:
        with open(path, mode) as f:
            return f.read()
    except OSError:
        return None


def is_interp(base):
    return any(base == i or base.startswith(i + '3') or base.startswith(i + '.') or base.startswith(i + '2')
               for i in INTERPRETERS)


def useful_unit(u):
    # a service, or an app scope GNOME / Flatpak made for a launched app; not a terminal tab or login session
    return u.endswith('.service') and not u.startswith('user@') or u.startswith('app-') and u.endswith('.scope')


def script_name(argv):
    for i, a in enumerate(argv[1:], 1):
        if a == '-m' and i + 1 < len(argv):
            return argv[i + 1].split('.')[0]
        if a.startswith('-'):
            continue
        b = os.path.basename(a.rstrip('/'))
        for ext in ('.py', '.js', '.mjs', '.ts', '.sh'):
            if b.endswith(ext):
                b = b[:-len(ext)]
        return b or None
    return None


procs = {}
for d in os.listdir('/proc'):
    if not d.isdigit():
        continue
    raw = read(f'/proc/{d}/cmdline', 'rb')
    if not raw:
        continue  # kernel thread or gone
    argv = [a.decode('utf-8', 'replace') for a in raw.rstrip(b'\0').split(b'\0')]
    kb = None
    roll = read(f'/proc/{d}/smaps_rollup')
    if roll:
        for line in roll.splitlines():
            if line.startswith('Pss:'):
                kb = int(line.split()[1])
                break
    if kb is None:
        st = read(f'/proc/{d}/status') or ''
        for line in st.splitlines():
            if line.startswith('VmRSS:'):
                kb = int(line.split()[1])
                break
    if not kb:
        continue
    stat = read(f'/proc/{d}/stat') or ''
    try:
        ppid = int(stat[stat.rindex(')') + 2:].split()[1])
    except (ValueError, IndexError):
        ppid = 0
    try:
        exe = os.readlink(f'/proc/{d}/exe').removesuffix(' (deleted)')
    except OSError:
        exe = argv[0]
    unit = ''
    for line in (read(f'/proc/{d}/cgroup') or '').splitlines():
        if line.startswith('0::'):
            unit = line.rsplit('/', 1)[-1]
    procs[int(d)] = {'argv': argv, 'exe': exe, 'kb': kb, 'ppid': ppid, 'unit': unit.replace('\\x2d', '-')}


def own_key(p):
    argv0 = os.path.basename(p['argv'][0].split(' ')[0]) or os.path.basename(p['exe'])
    base = os.path.basename(p['exe'])
    for b in (base, argv0):
        if b in FAMILIES:
            return ('n', FAMILIES[b])
    if base.startswith('qemu-system') or argv0.startswith('qemu-system'):
        for i, a in enumerate(p['argv']):
            if a == '-name' and i + 1 < len(p['argv']):
                return ('n', p['argv'][i + 1].split(',')[0].removeprefix('guest=') + ' VM')
        return ('n', 'VM')
    if is_interp(base) or is_interp(argv0):
        if useful_unit(p['unit']):
            return ('u', p['unit'])
        return ('n', script_name(p['argv']) or argv0)
    return ('n', argv0)


def key_of(pid, depth=0):
    p = procs[pid]
    if 'key' in p:
        return p['key']
    par = procs.get(p['ppid'])
    base = os.path.basename(p['exe'])
    if par and depth < 32 and (base in HELPERS or (p['exe'] == par['exe'] and p['unit'] == par['unit'])):
        k = key_of(p['ppid'], depth + 1)
    else:
        k = own_key(p)
    p['key'] = k
    return k


groups = {}
for pid, p in procs.items():
    k = key_of(pid)
    groups[k] = groups.get(k, 0) + p['kb']

mi = {}
for line in (read('/proc/meminfo') or '').splitlines():
    name, _, rest = line.partition(':')
    if rest.strip():
        mi[name] = int(rest.split()[0])

top = sorted(groups.items(), key=lambda kv: -kv[1])[:16]
print(json.dumps({'total': mi.get('MemTotal', 0), 'avail': mi.get('MemAvailable', 0),
                  'apps': [[k[0], k[1], kb] for k, kb in top]}))
