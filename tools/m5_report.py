"""Builds the Milestone 5 report from eval_out/m5/runs.json (made by tools/arena-eval.js).

Six bot versions on 6 maps x 3 player skills x 5 seeds, 10 simulated minutes each.
Writes charts to docs/images/m5/charts/ and docs/MILESTONE5.md. Every number is computed here.
Usage: python3 tools/m5_report.py   (needs matplotlib)
"""
import json, os, random, statistics, collections
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RUNS = json.load(open(os.path.join(ROOT, "eval_out/m5/runs.json")))
CH = os.path.join(ROOT, "docs/images/m5/charts")
os.makedirs(CH, exist_ok=True)
SKILLS = ["beginner", "average", "expert"]
MAPS = ["shipment", "killhouse", "range", "blackout", "districts", "monastery"]
LABEL = {"v0.1": "v0.1 (M1)", "v0.4": "v0.4 (M4)", "nolearn": "v0.5, learning off", "notools": "v0.5, no tool learning",
         "noadapt": "v0.5, no difficulty change", "full": "v0.5 full bot"}
COL = {"v0.1": "#9aa5ad", "v0.4": "#f0c83c", "full": "#2fb67a", "nolearn": "#4a90d9"}


def sel(**kw):
    return [r for r in RUNS if all(r[k] == v for k, v in kw.items())]


def kd(rs):
    return sum(r["botKills"] for r in rs) / max(1, sum(r["botDeaths"] for r in rs))


def hit(rs):
    return 100 * sum(r["hits"] for r in rs) / max(1, sum(r["shots"] for r in rs))


def kit(rs):
    k = collections.Counter()
    for r in rs:
        for a, v in (r.get("kit") or {}).items():
            if a != "decisions":
                k[a] += v
    return k


def boot(a, b, skill=None, n=4000):
    keys = sorted({(r["map"], r["skill"], r["seed"]) for r in RUNS if skill in (None, r["skill"])})
    idx = {(r["map"], r["skill"], r["seed"], r["config"]): r for r in RUNS}
    pa, pb = [idx[k + (a,)] for k in keys], [idx[k + (b,)] for k in keys]
    rnd, ds = random.Random(7), []
    for _ in range(n):
        pick = [rnd.randrange(len(keys)) for _ in keys]
        ds.append(kd([pb[i] for i in pick]) - kd([pa[i] for i in pick]))
    ds.sort()
    w = l = 0
    for x, y in zip(pa, pb):
        sx = x["botKills"] / max(1, x["botKills"] + x["botDeaths"]); sy = y["botKills"] / max(1, y["botKills"] + y["botDeaths"])
        w += sy > sx; l += sy < sx
    return kd(pb) - kd(pa), ds[int(0.025 * n)], ds[int(0.975 * n)], w, l


def style(ax, title, ylabel):
    ax.set_title(title); ax.set_ylabel(ylabel)
    ax.spines[["top", "right"]].set_visible(False)


def save(fig, name):
    fig.tight_layout(); fig.savefig(os.path.join(CH, name)); plt.close(fig)


L = []
row = lambda *c: L.append("| " + " | ".join(str(x) for x in c) + " |")


def flush():
    out = "\n".join(L); L.clear(); return out


# 1. K/D by skill: v0.1, v0.4, v0.5
cfgs = ["v0.1", "v0.4", "full"]
fig, ax = plt.subplots(figsize=(9.5, 4.3), dpi=130)
w = 0.27
for i, c in enumerate(cfgs):
    ys = [kd(sel(config=c, skill=s)) for s in SKILLS]
    xs = [g + (i - 1) * w for g in range(3)]
    ax.bar(xs, ys, w, label=LABEL[c], color=COL[c])
    for x, y in zip(xs, ys):
        ax.text(x, y, f"{y:.2f}", ha="center", va="bottom", fontsize=8)
ax.set_xticks(range(3), SKILLS); ax.legend(frameon=False, fontsize=8)
style(ax, "Bot kills per death, by the player's skill", "K/D")
save(fig, "kd_by_skill.png")

# 2. kit use per match by skill (full bot)
tools = [("fragThrown", "frags"), ("flashThrown", "flashbangs"), ("wallJumps", "wall jumps"), ("punishes", "rushes on reload/blind"), ("purposeSlides", "slides in")]
fig, ax = plt.subplots(figsize=(9.5, 4.3), dpi=130)
w = 0.16
for i, (k, lab) in enumerate(tools):
    ys = [kit(sel(config="full", skill=s))[k] / len(sel(config="full", skill=s)) for s in SKILLS]
    xs = [g + (i - 2) * w for g in range(3)]
    ax.bar(xs, ys, w, label=lab)
    for x, y in zip(xs, ys):
        ax.text(x, y, f"{y:.0f}", ha="center", va="bottom", fontsize=7)
ax.set_xticks(range(3), SKILLS); ax.legend(frameon=False, fontsize=8)
style(ax, "How much of its kit the v0.5 bot uses, per 10-minute match", "uses per match")
save(fig, "kit_by_skill.png")

# 3. grenades: damage taken per grenade faced
fig, ax = plt.subplots(figsize=(9.5, 3.6), dpi=130)
vals = []
for c in ["v0.4", "full"]:
    k = kit(sel(config=c)); vals.append(k["nadeDmgTaken"] / max(1, k["nadesFaced"]))
ax.barh([LABEL["v0.4"], LABEL["full"]], vals, color=[COL["v0.4"], COL["full"]])
for i, v in enumerate(vals):
    ax.text(v, i, f" {v:.0f}", va="center")
style(ax, "Damage the bot takes per player grenade that lands near it", "")
ax.set_xlabel("HP lost per grenade")
save(fig, "grenade_damage.png")

# ---------------- tables
T = {c: sel(config=c) for c in LABEL}
K = {c: kit(T[c]) for c in LABEL}
row("Measurement", LABEL["v0.1"], LABEL["v0.4"], LABEL["full"])
row(*["---"] * 4)
for s in SKILLS:
    row(f"K/D vs. {'average player' if s == 'average' else s}s", *[f"{kd([r for r in T[c] if r['skill'] == s]):.2f}" for c in cfgs])
row("Bot hit rate", *[f"{hit(T[c]):.1f}%" for c in cfgs])
row("Shots fired aiming down sights", "0%", "0%", f"{100 * K['full']['adsShots'] / max(1, K['full']['adsShots'] + K['full']['hipShots']):.0f}%")
row("Time stuck while moving (avg)", *[f"{statistics.mean(r['stuckPct'] for r in T[c]):.2f}%" for c in cfgs])
row("Snap turns faster than a person can flick", *[sum(r.get("snapTurns", 0) for r in T[c]) for c in cfgs])
row("Shots fired while facing away", *[sum(r["firedFacingAway"] for r in T[c]) for c in cfgs])
headline = flush()

k = K["full"]
n = len(T["full"])
row("Tool", "Uses (all 90 matches)", "What happened")
row(*["---"] * 3)
row("Frag grenade", k["fragThrown"], f"hit the player {k['fragHits']} times for {k['fragDmg']:,} damage; {k['fragKills']} kills")
row("Flashbang", k["flashThrown"], f"blinded the player {k['flashBlinded']} times; pushed in as {k.get('flashPushes', 0)} of them popped")
row("Rush a reloading or blinded player", k["punishes"], "")
row("Reload", k["reloads"], f"{k['reloadsSafe']} with nobody in sight; died mid-reload {k['deathsReloading']} times ({100 * k['deathsReloading'] / max(1, k['reloads']):.0f}%)")
row("Pistol instead of reloading", k["swapsInsteadOfReload"], "empty in a close fight")
row("Dodge a player grenade", k["evades"], f"escaped {k['evadeOk']}, caught {k['evadeFail']}")
row("Wall jump out of a losing fight", k["wallJumps"], "")
row("Slide in with the shotgun", k["purposeSlides"], "")
row("Flashlight on (night map)", f"{k['lightSecs'] / 60:.0f} min", "off while holding an ambush or near the player")
tool_tbl = flush()

per = []
for s in SKILLS:
    rs = sel(config="full", skill=s); kk = kit(rs)
    per.append((s, *[kk[t] / len(rs) for t, _ in tools]))
row("Player skill", *[lab for _, lab in tools])
row(*["---"] * 6)
for p in per:
    row(p[0], *[f"{x:.1f}" for x in p[1:]])
per_skill = flush()

cmp = [("v0.4", "full", None, "v0.4 → v0.5 (kit + planner), all players"),
       ("v0.4", "full", "expert", "v0.4 → v0.5, vs. experts"),
       ("v0.4", "full", "average", "v0.4 → v0.5, vs. average players"),
       ("noadapt", "full", "expert", "Difficulty change, vs. experts"),
       ("nolearn", "noadapt", None, "Learning the player (no difficulty change), all players"),
       ("nolearn", "noadapt", "expert", "Learning the player, vs. experts"),
       ("notools", "full", None, "Learning which tools work on this player")]
row("Comparison", "K/D change", "95% interval", "Matched runs better / worse")
row(*["---"] * 4)
res = {}
for a, b, sk, lab in cmp:
    d, lo, hi, wn, ls = boot(a, b, sk)
    res[(a, b, sk)] = (d, lo, hi, wn, ls)
    row(lab, f"{d:+.2f}", f"{lo:+.2f} to {hi:+.2f}", f"{wn} / {ls}")
contrib = flush()

row("Map", *[LABEL[c] for c in cfgs])
row(*["---"] * 4)
for m in MAPS:
    row(m, *[f"{kd([r for r in T[c] if r['map'] == m]):.2f}" for c in cfgs])
per_map = flush()

tpl = open(os.path.join(ROOT, "docs/MILESTONE5.template.md")).read()
rep = {"RUNS": len(RUNS), "HEADLINE": headline, "TOOLS": tool_tbl, "PER_SKILL": per_skill, "CONTRIB": contrib, "PER_MAP": per_map}
for key, v in rep.items():
    tpl = tpl.replace("{{" + key + "}}", str(v))
assert "{{" not in tpl
open(os.path.join(ROOT, "docs/MILESTONE5.md"), "w").write(tpl)
print(headline, "\n\n", tool_tbl, "\n\n", per_skill, "\n\n", contrib, "\n\n", per_map)
