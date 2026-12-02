"""Builds the Milestone 4 report from eval_out/m4 (made by tools/arena-eval.js).

  runs.json          v0.1, nolearn, noadapt, full on 6 maps x 3 skills x 5 seeds
  runs_v0.2.0.json   the same three v0.2 configs run with the Milestone 2 code (tag v0.2.0)
  series.json        3 matches in a row vs. the same player, with and without memory

Writes charts to docs/images/m4/charts/ and docs/MILESTONE4.md (from docs/MILESTONE4.template.md).
Every number is computed here from the run data.
Usage: python3 tools/m4_report.py   (needs matplotlib)
"""
import json, os, random, statistics
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "eval_out/m4")
RUNS = json.load(open(os.path.join(D, "runs.json")))
OLD = json.load(open(os.path.join(D, "runs_v0.2.0.json")))
SERIES = json.load(open(os.path.join(D, "series.json")))
CH = os.path.join(ROOT, "docs/images/m4/charts")
os.makedirs(CH, exist_ok=True)
MAPS = ["shipment", "killhouse", "range", "blackout", "districts", "monastery"]
SKILLS = ["beginner", "average", "expert"]
CFG = ["v0.1", "nolearn", "noadapt", "full"]
LABEL = {"v0.1": "v0.1 (Milestone 1)", "nolearn": "learning off", "noadapt": "learning on, no difficulty change", "full": "full bot"}
COL = {"v0.1": "#9aa5ad", "nolearn": "#f0c83c", "noadapt": "#4a90d9", "full": "#2fb67a"}
MIN = RUNS[0]["minutes"]
SEEDS = max(r["seed"] for r in RUNS)


def sel(rs, **kw):
    return [r for r in rs if all(r[k] == v for k, v in kw.items())]


def kd(rs):
    return sum(r["botKills"] for r in rs) / max(1, sum(r["botDeaths"] for r in rs))


def mean(rs, key):
    return statistics.mean(r[key] for r in rs) if rs else 0


def hit(rs):
    return 100 * sum(r["hits"] for r in rs) / max(1, sum(r["shots"] for r in rs))


def boot_diff(rs, a, b, skill=None, n=4000):
    """K/D(b) - K/D(a) with a 95% bootstrap interval over matched (map, skill, seed) runs."""
    keys = sorted({(r["map"], r["skill"], r["seed"]) for r in rs if skill in (None, r["skill"])})
    idx = {(r["map"], r["skill"], r["seed"], r["config"]): r for r in rs}
    pa = [idx[k + (a,)] for k in keys]
    pb = [idx[k + (b,)] for k in keys]
    rnd = random.Random(7)
    ds = []
    for _ in range(n):
        pick = [rnd.randrange(len(keys)) for _ in keys]
        ds.append(kd([pb[i] for i in pick]) - kd([pa[i] for i in pick]))
    ds.sort()
    return kd(pb) - kd(pa), ds[int(0.025 * n)], ds[int(0.975 * n)]


def paired(rs, a, b, skill=None):
    """matched runs where b's share of fights won is higher / lower than a's"""
    w = l = 0
    for r in sel(rs, config=a):
        if skill and r["skill"] != skill:
            continue
        o = next(x for x in rs if x["config"] == b and x["map"] == r["map"] and x["skill"] == r["skill"] and x["seed"] == r["seed"])
        sa = r["botKills"] / max(1, r["botKills"] + r["botDeaths"])
        sb = o["botKills"] / max(1, o["botKills"] + o["botDeaths"])
        w += sb > sa
        l += sb < sa
    return w, l


def skill_ok(rs, at=None):
    def lvl(r):
        if at is None:
            return r["expertise"]
        xs = [x for x in r["skillSamples"] if x["t"] >= at]
        return xs[0]["level"] if xs else r["expertise"]
    return sum(1 for r in rs if lvl(r) == r["skill"]), len(rs)


def bars(fname, title, ylabel, groups, cfgs, value, fmt="{:.2f}"):
    fig, ax = plt.subplots(figsize=(9.5, 4.3), dpi=130)
    w = 0.8 / len(cfgs)
    for i, c in enumerate(cfgs):
        xs = [g + (i - (len(cfgs) - 1) / 2) * w for g in range(len(groups))]
        ys = [value(c, g) for g in groups]
        ax.bar(xs, ys, w, label=LABEL[c], color=COL[c])
        for x, y in zip(xs, ys):
            ax.text(x, y, fmt.format(y), ha="center", va="bottom", fontsize=7)
    ax.set_xticks(range(len(groups)), groups)
    ax.set_title(title)
    ax.set_ylabel(ylabel)
    ax.legend(frameon=False, fontsize=8)
    ax.spines[["top", "right"]].set_visible(False)
    fig.tight_layout()
    fig.savefig(os.path.join(CH, fname))
    plt.close(fig)


L = []
row = lambda *c: L.append("| " + " | ".join(str(x) for x in c) + " |")


def flush():
    out = "\n".join(L)
    L.clear()
    return out


# ---------------- 1. what each part is worth (current code)
bars("kd_by_skill.png", "Bot kills per death, by the player's skill", "K/D", SKILLS, CFG,
     lambda c, s: kd(sel(RUNS, config=c, skill=s)))
tot = {c: sel(RUNS, config=c) for c in CFG}
row("Measurement", *[LABEL[c] for c in CFG])
row(*["---"] * 5)
row("K/D vs. beginners", *[f"{kd(sel(tot[c], skill='beginner')):.2f}" for c in CFG])
row("K/D vs. average players", *[f"{kd(sel(tot[c], skill='average')):.2f}" for c in CFG])
row("K/D vs. experts", *[f"{kd(sel(tot[c], skill='expert')):.2f}" for c in CFG])
row("K/D, all runs", *[f"{kd(tot[c]):.2f}" for c in CFG])
row("Bot hit rate", *[f"{hit(tot[c]):.1f}%" for c in CFG])
row("Time stuck while moving (avg / worst run)", *[f"{mean(tot[c], 'stuckPct'):.1f}% / {max(r['stuckPct'] for r in tot[c]):.0f}%" for c in CFG])
row("Shots fired while facing away", *[sum(r["firedFacingAway"] for r in tot[c]) for c in CFG])
row("Map reached (avg)", *[f"{mean(tot[c], 'coveragePct'):.0f}%" for c in CFG])
headline = flush()

ls = boot_diff(RUNS, "nolearn", "noadapt")
ls_e = boot_diff(RUNS, "nolearn", "noadapt", "expert")
ad_e = boot_diff(RUNS, "noadapt", "full", "expert")
all_e = boot_diff(RUNS, "nolearn", "full", "expert")
pw, pl = paired(RUNS, "nolearn", "noadapt")
row("Comparison", "K/D change", "95% interval", "Matched runs better / worse")
row(*["---"] * 4)
row("Learning (learning off → learning on, no difficulty change), all players", f"{ls[0]:+.2f}", f"{ls[1]:+.2f} to {ls[2]:+.2f}", f"{pw} / {pl}")
pw2, pl2 = paired(RUNS, "nolearn", "noadapt", "expert")
row("Learning, vs. experts only", f"{ls_e[0]:+.2f}", f"{ls_e[1]:+.2f} to {ls_e[2]:+.2f}", f"{pw2} / {pl2}")
pw3, pl3 = paired(RUNS, "noadapt", "full", "expert")
row("Difficulty change (playing harder once it rates an expert), vs. experts", f"{ad_e[0]:+.2f}", f"{ad_e[1]:+.2f} to {ad_e[2]:+.2f}", f"{pw3} / {pl3}")
pw4, pl4 = paired(RUNS, "nolearn", "full", "expert")
row("Both together, vs. experts", f"{all_e[0]:+.2f}", f"{all_e[1]:+.2f} to {all_e[2]:+.2f}", f"{pw4} / {pl4}")
contrib = flush()
LEARN_SIG = "the interval does not include zero" if ls[1] > 0 else "the interval still includes zero, so this is not yet a clear gain"

# ---------------- 2. Milestone 2 code vs Milestone 4 code, same configs and seeds
TRIO = ["nolearn", "noadapt", "full"]
row("Measurement", "Milestone 2 code (v0.2.0)", "Milestone 4 code (v0.4)")
row(*["---"] * 3)
o, n = sel(OLD, config="full"), sel(RUNS, config="full")
row("Full bot K/D vs. experts", f"{kd(sel(o, skill='expert')):.2f}", f"{kd(sel(n, skill='expert')):.2f}")
row("Full bot K/D vs. average players", f"{kd(sel(o, skill='average')):.2f}", f"{kd(sel(n, skill='average')):.2f}")
row("Full bot K/D vs. beginners (it plays easy on purpose)", f"{kd(sel(o, skill='beginner')):.2f}", f"{kd(sel(n, skill='beginner')):.2f}")
og, ng = boot_diff(OLD, "nolearn", "noadapt"), ls
row("Gain from learning alone (K/D), all players", f"{og[0]:+.2f} ({og[1]:+.2f} to {og[2]:+.2f})", f"{ng[0]:+.2f} ({ng[1]:+.2f} to {ng[2]:+.2f})")
row("Bot hit rate (full bot)", f"{hit(o):.1f}%", f"{hit(n):.1f}%")
for s in SKILLS:
    a, b = skill_ok(sel(o, skill=s)), skill_ok(sel(n, skill=s))
    row(f"{s.capitalize()}s rated correctly at the end of the match", f"{a[0]}/{a[1]}", f"{b[0]}/{b[1]}")
a, b = skill_ok(o, 60), skill_ok(n, 60)
row("All players rated correctly after 60 s", f"{a[0]}/{a[1]}", f"{b[0]}/{b[1]}")
row("Time stuck while moving (full bot, avg / worst run)", f"{mean(o, 'stuckPct'):.2f}% / {max(r['stuckPct'] for r in o):.0f}%",
    f"{mean(n, 'stuckPct'):.2f}% / {max(r['stuckPct'] for r in n):.0f}%")
before_after = flush()

fig, ax = plt.subplots(figsize=(9.5, 4.3), dpi=130)
xs = range(len(SKILLS))
for i, (lab, rs, col) in enumerate([("Milestone 2 (v0.2.0)", o, "#9aa5ad"), ("Milestone 4 (v0.4)", n, "#2fb67a")]):
    ys = [100 * skill_ok(sel(rs, skill=s))[0] / max(1, skill_ok(sel(rs, skill=s))[1]) for s in SKILLS]
    b = ax.bar([x + (i - 0.5) * 0.38 for x in xs], ys, 0.38, label=lab, color=col)
    for x, y in zip(xs, ys):
        ax.text(x + (i - 0.5) * 0.38, y, f"{y:.0f}%", ha="center", va="bottom", fontsize=8)
ax.set_xticks(list(xs), SKILLS)
ax.set_ylim(0, 105)
ax.set_ylabel("% of matches")
ax.set_title("Player's skill rated correctly at the end of a 10-minute match")
ax.legend(frameon=False, fontsize=8)
ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout()
fig.savefig(os.path.join(CH, "skill_end_m2_vs_m4.png"))
plt.close(fig)

# ---------------- 3. learning curve vs experts over the match
fig, ax = plt.subplots(figsize=(9.5, 4.3), dpi=130)
curve = {}
for c in ["nolearn", "noadapt", "full"]:
    rs = sel(RUNS, config=c, skill="expert")
    ys = []
    for m in range(0, MIN, 2):
        k = sum(r["perMin"][m]["kills"] + r["perMin"][m + 1]["kills"] for r in rs)
        d = sum(r["perMin"][m]["deaths"] + r["perMin"][m + 1]["deaths"] for r in rs)
        ys.append(k / max(1, k + d))
    curve[c] = ys
    ax.plot([f"{m}-{m + 2}" for m in range(0, MIN, 2)], ys, marker="o", label=LABEL[c], color=COL[c], lw=2)
ax.set_title("Against EXPERT players: share of fights the bot wins, over the match")
ax.set_xlabel("match minute")
ax.set_ylabel("bot kills / (kills + deaths)")
ax.set_ylim(0, 0.6)
ax.legend(frameon=False, fontsize=8)
ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout()
fig.savefig(os.path.join(CH, "learning_curve_expert.png"))
plt.close(fig)
row("Match minutes", *[LABEL[c] for c in ["nolearn", "noadapt", "full"]])
row(*["---"] * 4)
for i, m in enumerate(range(0, MIN, 2)):
    row(f"{m}-{m + 2}", *[f"{curve[c][i]:.2f}" for c in ["nolearn", "noadapt", "full"]])
curve_tbl = flush()

# ---------------- 4. memory across matches
row("Match in the series", "No memory: K/D", "With memory: K/D", "No memory: player rated right at 60 s", "With memory: rated right at 60 s")
row(*["---"] * 5)
mem = {}
for k in (1, 2, 3):
    a, b = [x for x in SERIES if x["match"] == k and not x["memory"]], [x for x in SERIES if x["match"] == k and x["memory"]]
    kd2 = lambda xs: sum(x["kills"] for x in xs) / max(1, sum(x["deaths"] for x in xs))
    ra = sum(1 for x in a if x["skillAt60"] == x["skill"])
    rb = sum(1 for x in b if x["skillAt60"] == x["skill"])
    mem[k] = (kd2(a), kd2(b), ra / len(a), rb / len(b))
    row(f"Match {k}", f"{kd2(a):.2f}", f"{kd2(b):.2f}", f"{ra}/{len(a)}", f"{rb}/{len(b)}")
memory_tbl = flush()
SER_MIN = 6
SER_N = len({(x["map"], x["skill"], x["seed"]) for x in SERIES})

# ---------------- 4b. how human-like (current code)
def fights(rs, kinds):
    w = l = 0
    for r in rs:
        for k, v in r.get("fights", {}).items():
            if k in kinds: w += v[0]; l += v[1]
    return w, l
row("Measurement", *[LABEL[c] for c in CFG])
row(*["---"] * 5)
row("Turns faster than a person can flick (over 2000°/s), all runs", *[sum(r.get("snapTurns", 0) for r in tot[c]) for c in CFG])
row("Shots fired while facing away", *[sum(r["firedFacingAway"] for r in tot[c]) for c in CFG])
row("Path prediction: right within 6 m, 4 s ahead (avg)", *["-" if c == "v0.1" else f"{100 * mean([r for r in tot[c] if r.get('predHit') is not None], 'predHit'):.0f}%" for c in CFG])
row("Ambushes set (waiting where the player is predicted to pass)", *[sum(r.get("ambushes", 0) for r in tot[c]) for c in CFG])
row("Fights started from an ambush: won / lost", *[("-" if c in ("v0.1", "nolearn") else "{} / {}".format(*fights(tot[c], ("ambush", "backstab")))) for c in CFG])
row("... of those, caught the player from behind: won / lost", *[("-" if c in ("v0.1", "nolearn") else "{} / {}".format(*fights(tot[c], ("backstab",)))) for c in CFG])
row("Other fights: won / lost", *["{} / {}".format(*fights(tot[c], ("other",))) if c != "v0.1" else "-" for c in CFG])
human_tbl = flush()
AMB_W, AMB_L = fights(tot["full"], ("ambush", "backstab"))
OTH_W, OTH_L = fights(tot["full"], ("other",))

# ---------------- 5. per map (full bot)
row("Map", *[f"{LABEL[c]}: K/D / stuck" for c in CFG])
row(*["---"] * 5)
for m in MAPS:
    row(m, *[f"{kd(sel(RUNS, config=c, map=m)):.2f} / {mean(sel(RUNS, config=c, map=m), 'stuckPct'):.1f}%" for c in CFG])
per_map = flush()

tpl = open(os.path.join(ROOT, "docs/MILESTONE4.template.md")).read()
rep = {"RUNS": len(RUNS), "OLDRUNS": len(OLD), "MIN": MIN, "SEEDS": SEEDS, "HEADLINE": headline, "CONTRIB": contrib,
       "BEFORE_AFTER": before_after, "CURVE": curve_tbl, "MEMORY": memory_tbl, "PER_MAP": per_map, "LEARN_SIG": LEARN_SIG,
       "SERIES_N": SER_N, "HUMAN": human_tbl, "AMB_RATE": f"{100 * AMB_W / max(1, AMB_W + AMB_L):.0f}%", "OTH_RATE": f"{100 * OTH_W / max(1, OTH_W + OTH_L):.0f}%",
       "AMB_N": AMB_W + AMB_L, "SERIES_MATCHES": len(SERIES), "SER_MIN": SER_MIN}
for k, v in rep.items():
    tpl = tpl.replace("{{" + k + "}}", str(v))
assert "{{" not in tpl, tpl[tpl.index("{{"):tpl.index("{{") + 40]
open(os.path.join(ROOT, "docs/MILESTONE4.md"), "w").write(tpl)
print("wrote docs/MILESTONE4.md and", len(os.listdir(CH)), "charts\n")
print(headline, "\n\n", contrib, "\n\n", before_after, "\n\n", memory_tbl, "\n\n", curve_tbl)
