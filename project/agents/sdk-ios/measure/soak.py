#!/usr/bin/env python3
"""Runs the bench app's soak and watches what must not grow: memory, threads, open files, files on disk. Needs build.sh first.
    python3 soak.py <udid> <build dir> <results.json> [minutes, 20]
The collector goes away for two minutes in every six, and the app is sent to the background for ten seconds in every
five minutes. At the end `leaks` reads the process, which must still be the one that was launched. Every leak counts,
whatever its name: run it with STEP5_VARIANT=base (the same app without the SDK) to see which are the system's.
One block of 64 KiB is no leak: the signal stack of the crash handler, made once, whose address only the kernel holds."""
import atexit, collections, json, os, re, statistics, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "../../sdk-state/measure/ios/scripts")
UDID, BUILD, RESULTS = sys.argv[1:4]
MINUTES = float(sys.argv[4]) if len(sys.argv) > 4 else 20
OUT = tempfile.mkdtemp(prefix="ouo-soak-")
VARIANT = os.environ.get("STEP5_VARIANT", "ouo")
ID = f"dev.step5.{VARIANT}"


def run(*a, env=None):
    return subprocess.run(a, capture_output=True, text=True, timeout=120, env={**os.environ, **(env or {})}).stdout


def simctl(*a, env=None):
    return run("xcrun", "simctl", *a, env=env)


def server():
    return subprocess.Popen([sys.executable, "-I", f"{SCRIPTS}/capture.py", "--base", "47100", "--log", f"{OUT}/requests.jsonl"], stdout=subprocess.DEVNULL)


simctl("uninstall", UDID, ID)
simctl("install", UDID, f"{BUILD}/{VARIANT}/sim/Bench.app")
up = server()
atexit.register(lambda: up and up.kill())
time.sleep(1)
assert up.poll() is None, "port 47100 is taken"
launch = lambda *f: simctl("launch", *f, UDID, ID, env={"SIMCTL_CHILD_STEP5_ACTION": "soak", "SIMCTL_CHILD_STEP5_REPLAY": "1", "SIMCTL_CHILD_STEP5_SINK": "http://127.0.0.1:47100"}).split()[-1]
pid = launch("--terminate-running-process")
box = simctl("get_app_container", UDID, ID, "data").strip()
sampler = subprocess.Popen([sys.executable, "-I", f"{SCRIPTS}/sample.py", "--pid", pid, "--out", f"{OUT}/samples.json", "--seconds", str(MINUTES * 60), "--interval", "2"])
rows, t0, away = [], time.time(), 0
try:
    while (t := time.time() - t0) < MINUTES * 60 - 5:
        offline = t % 360 >= 240
        if offline and up:
            up.kill(); up.wait(); up = None
        elif not offline and not up:
            up = server()
        if t // 300 > away:
            away = t // 300
            simctl("launch", UDID, "com.apple.Preferences"); time.sleep(10)
            assert launch() == pid, "the app died"
        files = [os.path.join(d, f) for d, _, fs in os.walk(f"{box}/Library/Application Support/ouo") for f in fs]
        size = 0
        for f in files:
            try: size += os.path.getsize(f)
            except OSError: pass
        rows.append({"t": round(t), "threads": len(run("ps", "-M", pid).splitlines()) - 1, "fds": len(run("lsof", "-p", pid).splitlines()), "files": len(files), "disk_kib": size // 1024, "online": bool(up), "load": round(os.getloadavg()[0])})
        time.sleep(10)
    alive = run("ps", "-p", pid, "-o", "pid=").strip() == pid
    sampler.wait()
    leaks = run("leaks", pid)
finally:
    if up: up.kill()
simctl("terminate", UDID, ID)
samples = [x for x in json.load(open(f"{OUT}/samples.json"))["samples"]]
part = lambda a, b: round(statistics.median(x["footprint"] / 2**20 for x in samples if a <= x["t"] / (MINUTES * 60) < b), 1)
m = re.search(r"(\d+) leaks? for (\d+) total leaked bytes", leaks)
open(f"{OUT}/leaks.txt", "w").write(leaks)
ends = lambda k: [round(statistics.median(r[k] for r in rows[a:b])) for a, b in ((3, 12), (-9, None))]
res = {"minutes": MINUTES, "alive": alive, "footprint_mib_by_quarter": [part(i / 4, (i + 1) / 4) for i in range(4)], "threads_start_end": ends("threads"), "fds_start_end": ends("fds"),
       "disk_kib_max": max(r["disk_kib"] for r in rows), "disk_kib_end_online": rows[-1]["disk_kib"], "files_max": max(r["files"] for r in rows),
       "footprint_mib_max": round(max(x["footprint"] for x in samples) / 2**20, 1), "load_max": max(r["load"] for r in rows),
       "leaks": int(m[1]) if m else None, "leaked_bytes": int(m[2]) if m else None, "leak_roots": collections.Counter(re.findall(r"^ {4,8}\d+ \([^)]*\) (?:<<|ROOT) ?(?:LEAK|CYCLE): (<\S+|0x)", leaks, re.M)), "out": OUT, "rows": rows}
json.dump(res, open(RESULTS, "w"), indent=1)
print(json.dumps({k: v for k, v in res.items() if k != "rows"}, indent=1))
