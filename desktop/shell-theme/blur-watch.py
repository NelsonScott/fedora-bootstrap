#!/usr/bin/env python3
"""blur-watch: is the top bar's blur leaking memory?

Scott switched on Kiwi's "panel blur" on Dec 1 2026. Blur my Shell once leaked 16 to 25 GB on this PC and killed the
session, so this samples gnome-shell's memory every 30 minutes for a week (timer-job `blur-watch`), and:

  - switches the blur OFF by itself and tells Scott once if memory runs away (so a leak can never kill the session);
  - otherwise sends ONE Telegram after 7 days with the verdict, and removes its own timer.

Samples: ~/.local/state/blur-watch/samples.csv   State: state.json in the same folder.

  blur-watch.py            one sample (what the timer runs)
  blur-watch.py --report   print the numbers so far and the verdict as it stands; changes nothing
  blur-watch.py --dry-run  sample and decide, but switch nothing off, send nothing, remove nothing
QA: --state DIR, --fake-rss MB, --fake-gpu MB and --now EPOCH drive it without the real shell.
"""
import argparse
import csv
import json
import os
import subprocess
import time

KIWI_SCHEMAS = os.path.expanduser("~/.local/share/gnome-shell/extensions/kiwi@kemma/schemas")
DAYS = 7
# trip wires: growth over the first sample of this shell process, or an absolute ceiling
RSS_GROWTH_MB, RSS_CEILING_MB = 2500, 5000
GPU_GROWTH_MB = 3000
# verdict: below this much growth over the week there is no sign of a leak
QUIET_GROWTH_MB = 400


def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=20).stdout.strip()


def shell_pid():
    out = sh(["pgrep", "-x", "-u", str(os.getuid()), "gnome-shell"])
    return int(out.split()[0]) if out else None


def rss_mb(pid):
    try:
        for line in open(f"/proc/{pid}/status"):
            if line.startswith("VmRSS:"):
                return int(line.split()[1]) // 1024
    except OSError:
        pass
    return None


def gpu_mb(pid):
    for line in sh(["nvidia-smi", "pmon", "-c", "1", "-s", "m"]).splitlines():
        f = line.split()
        if len(f) >= 4 and f[1] == str(pid) and f[3].isdigit():
            return int(f[3])
    return None


def blur_on():
    return sh(["gsettings", "--schemadir", KIWI_SCHEMAS, "get", "org.gnome.shell.extensions.kiwi", "panel-blur"]) == "true"


def blur_off():
    subprocess.run(["gsettings", "--schemadir", KIWI_SCHEMAS, "set", "org.gnome.shell.extensions.kiwi", "panel-blur", "false"],
                   timeout=20)


def telegram(text):
    subprocess.run(["node", "-e", "require(process.env.HOME+'/.openclaw/workspace/lib/notify').notify(process.argv[1])", text],
                   timeout=60)


def verdict(rows):
    """Plain-English verdict from this shell process's samples: (text, leaking?)."""
    if len(rows) < 4:
        return "Too few samples to say anything yet.", False
    first, last = rows[0], rows[-1]
    hours = (last["t"] - first["t"]) / 3600
    grew = last["rss"] - first["rss"]
    peak = max(r["rss"] for r in rows)
    gpu = ""
    if first.get("gpu") is not None and last.get("gpu") is not None:
        gpu = f" Its graphics memory went from {first['gpu']} to {last['gpu']} MB."
    base = (f"Over {hours / 24:.1f} days with the bar blur on, the desktop shell's memory went from {first['rss']} to "
            f"{last['rss']} MB (peak {peak} MB).{gpu}")
    if grew < QUIET_GROWTH_MB:
        return base + " No sign of a leak. The blur is safe to keep.", False
    per_day = grew / max(hours / 24, 0.1)
    return base + f" That is about {per_day:.0f} MB a day of growth, which looks like a slow leak. I'd turn the blur off.", True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--state", default=os.path.expanduser("~/.local/state/blur-watch"))
    ap.add_argument("--fake-rss", type=int)
    ap.add_argument("--fake-gpu", type=int)
    ap.add_argument("--now", type=float)
    a = ap.parse_args()
    fake = a.fake_rss is not None
    now = a.now or time.time()
    os.makedirs(a.state, exist_ok=True)
    sp, cp = os.path.join(a.state, "state.json"), os.path.join(a.state, "samples.csv")
    st = json.load(open(sp)) if os.path.exists(sp) else {"started": now, "done": False}
    rows = []
    if os.path.exists(cp):
        for r in csv.DictReader(open(cp)):
            rows.append({"t": float(r["t"]), "pid": int(r["pid"]), "rss": int(r["rss"]),
                         "gpu": int(r["gpu"]) if r["gpu"] else None, "blur": r["blur"] == "1"})

    def same_shell(pid):
        return [r for r in rows if r["pid"] == pid]

    if a.report:
        pid = rows[-1]["pid"] if rows else None
        print(f"{len(rows)} samples since {time.strftime('%b %d %H:%M', time.localtime(st['started']))}; done={st.get('done')}")
        print(verdict(same_shell(pid))[0] if pid else "No samples yet.")
        return
    if st.get("done"):
        return

    pid = 1 if fake else shell_pid()
    if pid is None:
        return                                           # logged out: nothing to measure
    rss = a.fake_rss if fake else rss_mb(pid)
    gpu = a.fake_gpu if fake else gpu_mb(pid)
    on = True if fake else blur_on()
    if rss is None:
        return
    new = not os.path.exists(cp)
    with open(cp, "a", newline="") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["t", "when", "pid", "rss", "gpu", "blur"])
        w.writerow([int(now), time.strftime("%Y-%m-%d %H:%M", time.localtime(now)), pid, rss, "" if gpu is None else gpu, int(on)])
    rows.append({"t": now, "pid": pid, "rss": rss, "gpu": gpu, "blur": on})
    mine = same_shell(pid)
    base = mine[0]

    def finish(text):
        print(text)
        st["done"] = True
        st["result"] = text
        if not a.dry_run:
            json.dump(st, open(sp, "w"), indent=1)
            telegram(text)
            subprocess.run(["timer-job", "rm", "blur-watch"], timeout=30)

    # 1. runaway memory: switch the blur off now, tell Scott once
    grew = rss - base["rss"]
    gpu_grew = (gpu - base["gpu"]) if (gpu is not None and base["gpu"] is not None) else 0
    if on and (grew > RSS_GROWTH_MB or rss > RSS_CEILING_MB or gpu_grew > GPU_GROWTH_MB):
        hours = (now - base["t"]) / 3600
        if not a.dry_run:
            blur_off()
        finish(f"Bar blur switched off by the watcher: the desktop shell's memory went from {base['rss']} to {rss} MB "
               f"in {hours:.0f} hours (graphics memory {base['gpu']} to {gpu} MB). The frosted bar stays, without the "
               f"blur. Logging out and in clears what leaked.")
        return
    # 2. the blur was turned off by hand: nothing left to watch
    if not on:
        st["done"] = True
        st["result"] = "blur was switched off; watch ended quietly"
        if not a.dry_run:
            json.dump(st, open(sp, "w"), indent=1)
            subprocess.run(["timer-job", "rm", "blur-watch"], timeout=30)
        print(st["result"])
        return
    # 3. the week is up: one verdict
    if now - st["started"] >= DAYS * 86400:
        text, leaking = verdict(mine)
        if len(mine) < len(rows):
            text += " (Counted from the last time you logged in.)"
        finish(text)
        return
    if not a.dry_run:
        json.dump(st, open(sp, "w"), indent=1)


if __name__ == "__main__":
    main()
