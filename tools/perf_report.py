"""Charts for the Milestone 7 performance report, from eval_out/m7/ (perf-bench, perf-memory, V8 profiles).
Usage: python3 tools/perf_report.py   (needs matplotlib)"""
import json, os, collections
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D, OUT = os.path.join(ROOT, "eval_out/m7"), os.path.join(ROOT, "docs/images/m7")
os.makedirs(OUT, exist_ok=True)
MAPS = ["killhouse", "districts", "monastery"]
B = {m: {r["bots"]: r for r in json.load(open(f"{D}/bench_before_{m}.json"))} for m in MAPS}
A = {m: {r["bots"]: r for r in json.load(open(f"{D}/bench_after_{m}.json"))} for m in MAPS}

# 1. tick time, 8 bots: mean / p99 / max, before vs after, against the 50 ms budget
fig, axes = plt.subplots(1, 3, figsize=(10, 3.6), dpi=130, sharey=False)
for ax, key, title in zip(axes, ["mean", "p99", "max"], ["average tick", "slowest 1% of ticks", "worst tick"]):
    x = range(len(MAPS)); w = 0.38
    yb = [B[m][8][key] for m in MAPS]; ya = [A[m][8][key] for m in MAPS]
    ax.bar([i - w / 2 for i in x], yb, w, color="#9aa5ad", label="before")
    ax.bar([i + w / 2 for i in x], ya, w, color="#2fb67a", label="after")
    for i in x: ax.text(i - w / 2, yb[i], f"{yb[i]:.2f}", ha="center", va="bottom", fontsize=7); ax.text(i + w / 2, ya[i], f"{ya[i]:.2f}", ha="center", va="bottom", fontsize=7)
    ax.set_xticks(list(x), MAPS, fontsize=8); ax.set_title(title, fontsize=10); ax.set_ylabel("ms (budget 50 ms)", fontsize=8)
    ax.spines[["top", "right"]].set_visible(False)
axes[0].legend(frameon=False, fontsize=8)
fig.suptitle("Bot AI time per server tick, 8 bots + 4 scripted players, 120 s each", fontsize=11)
fig.tight_layout(); fig.savefig(f"{OUT}/tick_time.png"); plt.close(fig)

# 2. first tick of a match (navigation grid built lazily before; at startup after)
fig, ax = plt.subplots(figsize=(7, 3.0), dpi=130)
x = range(len(MAPS)); w = 0.38
yb = [B[m][1]["first"] for m in MAPS]; ya = [A[m][1]["first"] for m in MAPS]
ax.bar([i - w / 2 for i in x], yb, w, color="#9aa5ad", label="before (grid built on the first tick)")
ax.bar([i + w / 2 for i in x], ya, w, color="#2fb67a", label="after (grids built at server start)")
for i in x: ax.text(i - w / 2, yb[i], f"{yb[i]:.0f}", ha="center", va="bottom", fontsize=8); ax.text(i + w / 2, ya[i], f"{ya[i]:.0f}", ha="center", va="bottom", fontsize=8)
ax.axhline(50, color="#d44", ls="--", lw=1); ax.text(2.45, 52, "50 ms tick budget", color="#d44", fontsize=7, ha="right")
ax.set_xticks(list(x), MAPS); ax.set_ylabel("ms"); ax.set_title("First tick of a match", fontsize=10)
ax.legend(frameon=False, fontsize=7); ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout(); fig.savefig(f"{OUT}/first_tick.png"); plt.close(fig)

# 3. scaling: mean tick vs number of bots
fig, ax = plt.subplots(figsize=(7, 3.2), dpi=130)
for m, c in zip(MAPS, ["#4a90d9", "#f0a03c", "#cc5577"]):
    ns = sorted(B[m]); ax.plot(ns, [B[m][n]["mean"] for n in ns], "--o", color=c, alpha=0.5, label=f"{m} before")
    ax.plot(ns, [A[m][n]["mean"] for n in ns], "-o", color=c, label=f"{m} after")
ax.set_xlabel("bots in the match"); ax.set_ylabel("average ms per tick"); ax.set_xticks([1, 4, 8])
ax.set_title("Cost per tick as bots are added", fontsize=10); ax.legend(frameon=False, fontsize=7, ncol=2); ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout(); fig.savefig(f"{OUT}/scaling.png"); plt.close(fig)

# 4. memory over 60 simulated minutes
fig, ax = plt.subplots(figsize=(7, 3.2), dpi=130)
for f, lab, c in [("memory_before", "before", "#9aa5ad"), ("memory_after", "after", "#2fb67a")]:
    r = json.load(open(f"{D}/{f}.json"))["rows"]
    ax.plot([x["min"] for x in r], [x["heapMB"] for x in r], color=c, lw=2, label=lab)
ax.set_xlabel("simulated match minutes"); ax.set_ylabel("JS heap after GC (MB)"); ax.set_ylim(0, 20)
ax.set_title("Memory over a 60-minute match (4 bots, 2 players, districts)", fontsize=10)
ax.legend(frameon=False, fontsize=8); ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout(); fig.savefig(f"{OUT}/memory.png"); plt.close(fig)

# 5. flame graphs (icicle) of the V8 CPU profiles
def flame(prof, fname, title):
    P = json.load(open(prof)); nodes = {n["id"]: n for n in P["nodes"]}
    t = collections.Counter()
    for s, d in zip(P["samples"], P["timeDeltas"]): t[s] += d
    tot = {}
    def total(i):
        if i in tot: return tot[i]
        tot[i] = t[i] + sum(total(c) for c in nodes[i].get("children", [])); return tot[i]
    root = P["nodes"][0]["id"]; T = total(root)
    # start at the frame that calls the game loop, so the chart shows the game, not Node's startup wrappers
    parent = {c: n["id"] for n in P["nodes"] for c in n.get("children", [])}
    loop = next((n["id"] for n in P["nodes"] if n["callFrame"]["functionName"] in ("tickBots", "tickSims")), None)
    start = parent.get(loop, root) if loop else root
    deep = [0]
    fig, ax = plt.subplots(figsize=(11, 2.8), dpi=150)
    cmap = {"world.js": "#e57373", "nemesis-nav.js": "#f0a03c", "nemesis-move.js": "#f6c26b", "nemesis-kit.js": "#7fb3d5",
            "nemesis-brain.js": "#81c784", "nemesis-tactics.js": "#aed581", "nemesis-simplayer.js": "#b39ddb", "nemesis-aim.js": "#4db6ac", "nemesis-bot.js": "#4db6ac"}
    def draw(i, x, depth):
        n = nodes[i]; w = tot[i] / T
        if w < 0.004 or depth > 22: return
        cf = n["callFrame"]; f = cf["url"].split("/")[-1]
        name = cf["functionName"] or "(anon)"
        if depth > 0:
            deep[0] = max(deep[0], depth)
            ax.add_patch(Rectangle((x, -depth), w, 0.95, fc=cmap.get(f, "#d7dde2"), ec="white", lw=0.4))
            if w > 0.035: ax.text(x + 0.002, -depth + 0.45, f"{name} ({100 * w:.0f}%)", fontsize=6.5, va="center", clip_on=True)
        cx = x
        for c in sorted(n.get("children", []), key=lambda c: -tot[c]):
            draw(c, cx, depth + 1); cx += tot[c] / T
    draw(start, 0, 0)
    ax.set_xlim(0, 1); ax.set_ylim(-deep[0] - 0.1, 0); ax.axis("off"); ax.set_title(title, fontsize=10)
    fig.tight_layout(); fig.savefig(f"{OUT}/{fname}"); plt.close(fig)
flame(f"{D}/cpu_before.cpuprofile", "flame_before.png", "V8 CPU profile BEFORE: monastery, 8 bots, 120 s (width = share of CPU time; red = line of sight, orange = A*)")
flame(f"{D}/cpu_after.cpuprofile", "flame_after.png", "V8 CPU profile AFTER: same run (includes building all 11 navigation grids once at startup)")
print("charts written to", OUT)
