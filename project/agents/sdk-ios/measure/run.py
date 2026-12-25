#!/usr/bin/env python3
"""What the SDK costs next to the same app without it, on one simulator. Needs build.sh first.
    python3 run.py <udid> <build dir> <results.json> [cold launches, 12] [journey rounds, 5]
Rounds are interleaved and rotated, each on a fresh install. The method (windows, counters, capture server) is that of
project/agents/sdk-state/measure/ios; `base` is the app without the SDK. A round takes about five minutes."""
import json, os, statistics, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(HERE, "../../sdk-state/measure/ios/scripts")
UDID, BUILD, RESULTS = sys.argv[1:4]
INITS = int(sys.argv[4]) if len(sys.argv) > 4 else 12
ROUNDS = int(sys.argv[5]) if len(sys.argv) > 5 else 5
OUT = tempfile.mkdtemp(prefix="ouo-bench-")
VARIANTS = ["base", "ouo", "ouo_replay"]
app = lambda v: v.split("_")[0]
bid = lambda v: f"dev.step5.{app(v)}"


def simctl(*a, env=None, check=True):
    return subprocess.run(["xcrun", "simctl", *a], check=check, capture_output=True, text=True, timeout=90, env={**os.environ, **(env or {})}).stdout


def launch(v, action):
    simctl("uninstall", UDID, bid(v), check=False)
    simctl("install", UDID, f"{BUILD}/{app(v)}/sim/Bench.app")
    time.sleep(1)
    env = {"SIMCTL_CHILD_STEP5_ACTION": action, "SIMCTL_CHILD_STEP5_REPLAY": "1" if v.endswith("replay") else "0", "SIMCTL_CHILD_STEP5_SINK": "http://127.0.0.1:47100"}
    return simctl("launch", "--terminate-running-process", UDID, bid(v), env=env).split()[-1]


def notes(v):
    c = simctl("get_app_container", UDID, bid(v), "data").strip()
    return {o["kind"]: o for o in map(json.loads, open(f"{c}/Documents/step5.jsonl"))}


def rotated(r):
    return [VARIANTS[(i + r) % len(VARIANTS)] for i in range(len(VARIANTS))]


def stats(xs, nd=1):
    q = statistics.quantiles(xs, n=4) if len(xs) > 1 else [xs[0]] * 3
    return {"median": round(statistics.median(xs), nd), "q1": round(q[0], nd), "q3": round(q[2], nd), "min": round(min(xs), nd), "max": round(max(xs), nd), "n": len(xs)}


log = f"{OUT}/requests.jsonl"
server = subprocess.Popen([sys.executable, "-I", f"{SCRIPTS}/capture.py", "--base", "47100", "--log", log], stdout=subprocess.DEVNULL)
inits, runs = {v: [] for v in VARIANTS}, {v: [] for v in VARIANTS}
try:
    time.sleep(1)
    for v in VARIANTS:  # the first launch of a binary is the simulator's own work
        launch(v, "init"); time.sleep(3)
    for r in range(INITS):
        for v in rotated(r)[: len(VARIANTS)]:
            if v == "base":
                continue
            launch(v, "init"); time.sleep(2.5)
            inits[v].append(notes(v)["init"]["initMs"])
    print("init done", flush=True)
    for r in range(ROUNDS):
        for v in rotated(r):
            t0 = time.time()
            pid = launch(v, "journey")
            f = f"{OUT}/{v}-{r}.json"
            sampler = subprocess.Popen([sys.executable, "-I", f"{SCRIPTS}/sample.py", "--pid", pid, "--out", f, "--seconds", "95"])
            time.sleep(83)
            simctl("launch", UDID, "com.apple.Preferences")
            sampler.wait()
            t1 = time.time()
            n, s = notes(v), json.load(open(f))["samples"]
            simctl("terminate", UDID, bid(v), check=False)
            simctl("terminate", UDID, "com.apple.Preferences", check=False)
            at = lambda t: min(s, key=lambda x: abs(x["t"] - t))
            cpu = lambda a, b: (at(b)["cpu_ns"] - at(a)["cpu_ns"]) / 1e6 * 60 / (at(b)["t"] - at(a)["t"])
            mem = lambda a, b: [x["footprint"] / 2**20 for x in s if a <= x["t"] <= b]
            wire = [q for q in map(json.loads, open(log)) if t0 <= q["t"] <= t1 and q["label"] != "backend"] if os.path.exists(log) else []
            end = n["journey-end"]
            runs[v].append({
                "load": os.getloadavg()[0], "cpu_idle_ms_per_min": cpu(5, 20), "cpu_journey_ms_per_min": cpu(20, 80),
                "main_cpu_journey_ms_per_min": end["main_cpu_ms"] - n["journey-start"]["main_cpu_ms"],
                "mem_idle_mb": statistics.median(mem(10, 20)), "mem_journey_mb": statistics.median(mem(20, 80)), "mem_peak_mb": max(mem(0, 83)),
                "stalls": len(end["stalls"]), "longest_stall_ms": max(end["stalls"], default=0),
                "requests_per_min": len(wire) * 60 / (t1 - t0), "bytes_per_min": sum(q["body_bytes"] for q in wire) * 60 / (t1 - t0),
                "captures": end.get("captures", 0), "capture_ms": end.get("capture_ms", [])})
            print(v, r, {k: round(x) if isinstance(x, float) else x for k, x in runs[v][-1].items() if k != "capture_ms"}, flush=True)
finally:
    server.kill()

res = {"sizes": json.load(open(f"{BUILD}/sizes.json")), "device": "iOS Simulator", "variants": {}}
for v in VARIANTS:
    keys = [k for k in runs[v][0] if k != "capture_ms"]
    res["variants"][v] = {k: stats([x[k] for x in runs[v]]) for k in keys}
    if inits[v]:
        res["variants"][v]["init_ms"] = stats(inits[v], 2)
    captures = sorted(c for x in runs[v] for c in x["capture_ms"])
    if captures:
        res["variants"][v]["capture_main_thread_ms"] = {**stats(captures, 2), "p95": round(captures[int(len(captures) * 0.95)], 2)}
json.dump(res, open(RESULTS, "w"), indent=1)
print(json.dumps(res["variants"], indent=1))
