"""Builds the Milestone 6 report from eval_out/m6/ (made by tools/m6-sweep.js).

  new_<habit>_<config>.json   v0.6 code; habit = camper | roamer | rusher; config = nolearn | none | full | camp
  old_roamer_<config>.json    v0.5 code (Milestone 5) on the same seeds
  ablation_*.json             one learned behavior off at a time (roamer, seeds 1-3)
Writes charts to docs/images/m6/charts/ and docs/MILESTONE6.md. Every number is computed here.
"""
import json, os, glob, random, collections
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "eval_out/m6")
CH = os.path.join(ROOT, "docs/images/m6/charts")
os.makedirs(CH, exist_ok=True)
HABITS = ["roamer", "rusher", "camper"]
SKILLS = ["beginner", "average", "expert"]
kd = lambda rs: sum(r["k"] for r in rs) / max(1, sum(r["d"] for r in rs))
load = lambda n: {(r["map"], r["skill"], r["seed"]): r for r in json.load(open(os.path.join(D, n + ".json")))}
share = lambda r: r["k"] / max(1, r["k"] + r["d"])


def boot(A, B, skill=None, n=4000):
    ks = sorted(k for k in A if k in B and skill in (None, k[1]))
    rnd, ds = random.Random(7), []
    for _ in range(n):
        p = [ks[rnd.randrange(len(ks))] for _ in ks]
        ds.append(kd([B[k] for k in p]) - kd([A[k] for k in p]))
    ds.sort()
    return (kd([B[k] for k in ks]) - kd([A[k] for k in ks]), ds[int(.025 * n)], ds[int(.975 * n)],
            sum(share(B[k]) > share(A[k]) for k in ks), sum(share(B[k]) < share(A[k]) for k in ks), len(ks))


N = {h: load(f"new_{h}_nolearn") for h in HABITS}
O = {h: load(f"new_{h}_none") for h in HABITS}
F = {h: load(f"new_{h}_full") for h in HABITS}
CAMP = load("new_camper_camp")
V5 = {c: load(f"old_roamer_{c}") for c in ["nolearn", "none", "full"]}
RUNS = sum(len(x) for x in [*N.values(), *O.values(), *F.values(), CAMP, *V5.values()])
SEEDS = max(k[2] for k in N["roamer"])

L = []
row = lambda *c: L.append("| " + " | ".join(str(x) for x in c) + " |")
def flush():
    out = "\n".join(L); L.clear(); return out
fmt = lambda t: (f"{t[0]:+.2f}", f"{t[1]:+.2f} to {t[2]:+.2f}", f"{t[3]} / {t[4]}")

# 1. learning alone, per habit, v0.5 vs v0.6
row("Player habit", "Code", "K/D change from learning alone", "95% interval", "Matched runs better / worse")
row(*["---"] * 5)
eff = []
t = boot(V5["nolearn"], V5["none"]); row("roamer", "v0.5 (Milestone 5)", *fmt(t)); eff.append(("roamer, v0.5", t, "all"))
for h in HABITS:
    t = boot(N[h], O[h]); row(h, "v0.6", *fmt(t)); eff.append((f"{h}, v0.6", t, "all"))
for h in HABITS:
    t = boot(N[h], O[h], "expert"); row(f"{h}, expert players only", "v0.6", *fmt(t)); eff.append((f"{h} vs experts", t, "exp"))
learn_tbl = flush()

fig, ax = plt.subplots(figsize=(9.5, 4.0), dpi=130)
for i, (lab, t, kind) in enumerate(eff):
    col = "#9aa5ad" if "v0.5" in lab else ("#2fb67a" if t[1] > 0 else "#4a90d9")
    ax.plot([t[1], t[2]], [i, i], color=col, lw=3); ax.plot(t[0], i, "o", color=col, ms=7)
ax.axvline(0, color="#333", lw=0.8, ls="--")
ax.set_yticks(range(len(eff)), [e[0] for e in eff]); ax.invert_yaxis()
ax.set_xlabel("change in kills per death from learning the player (95% interval)")
ax.set_title("Does learning the player help on its own? (green = interval above zero)")
ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout(); fig.savefig(os.path.join(CH, "learning_effect.png")); plt.close(fig)

# 2. full bot by habit and skill
row("Player habit", *[f"K/D vs. {s}" for s in SKILLS], "Level change vs. experts", "95% interval")
row(*["---"] * 6)
for h in HABITS:
    t = boot(O[h], F[h], "expert")
    row(h, *[f"{kd([r for r in F[h].values() if r['skill'] == s]):.2f}" for s in SKILLS], f"{t[0]:+.2f}", f"{t[1]:+.2f} to {t[2]:+.2f}")
full_tbl = flush()
t = boot(V5["full"], F["roamer"]); te = boot(V5["full"], F["roamer"], "expert")
V5V6 = f"{t[0]:+.2f} (interval {t[1]:+.2f} to {t[2]:+.2f})"
V5V6E = f"{te[0]:+.2f} (interval {te[1]:+.2f} to {te[2]:+.2f})"

# 3. camp flanking
tc = boot(CAMP, O["camper"]); tce = boot(CAMP, O["camper"], "expert")
orig = collections.defaultdict(lambda: [0, 0])
for r in O["camper"].values():
    for k, v in (r.get("fights") or {}).items(): orig[k][0] += v[0]; orig[k][1] += v[1]
NAMES = {"campflank": "came up behind a camping player", "ambush": "from an ambush", "backstab": "ambush, from behind", "other": "any other fight"}
row("How the fight started", "Fights", "Bot won")
row(*["---"] * 3)
for k in ["campflank", "ambush", "backstab", "other"]:
    w, l = orig[k]
    row(NAMES[k], w + l, f"{100 * w / max(1, w + l):.0f}%")
camp_tbl = flush()
flanks = sum(r.get("cf", 0) for r in O["camper"].values())
fig, ax = plt.subplots(figsize=(9.5, 3.4), dpi=130)
ks = ["campflank", "ambush", "backstab", "other"]
ys = [100 * orig[k][0] / max(1, sum(orig[k])) for k in ks]
ax.barh([NAMES[k] for k in ks], ys, color=["#cc88ff", "#4a90d9", "#4a90d9", "#9aa5ad"])
for i, (y, k) in enumerate(zip(ys, ks)): ax.text(y, i, f" {y:.0f}%  ({sum(orig[k])} fights)", va="center", fontsize=8)
ax.set_xlim(0, 100); ax.invert_yaxis(); ax.set_xlabel("% of fights the bot won")
ax.set_title("Against camping players: fights won, by how the fight started")
ax.spines[["top", "right"]].set_visible(False)
fig.tight_layout(); fig.savefig(os.path.join(CH, "camp_fights.png")); plt.close(fig)

# 4. per-feature ablation (seeds 1-3, roamer)
AB = []
for f in glob.glob(os.path.join(D, "ablation_*.json")): AB += json.load(open(f))
idx = {(r["f"], r["map"], r["skill"], r["seed"]): r for r in AB}
keys = sorted({(r["map"], r["skill"], r["seed"]) for r in AB})
sub = lambda f: {k: idx[(f,) + k] for k in keys}
FEAT = {"aim": "learned aim", "danger": "avoid death spots", "intercept": "intercept / ambush", "look": "look where the player will appear",
        "patrol": "patrol where the player goes", "plans": "fight-plan learning", "search": "search learned spots", "threats": "pre-aim kill spots", "tools": "tool learning"}
row("Learned behavior switched off", "K/D change vs. all learning on", "95% interval")
row(*["---"] * 3)
for f in FEAT:
    t = boot(sub("none"), sub(f)); row(FEAT[f], f"{t[0]:+.2f}", f"{t[1]:+.2f} to {t[2]:+.2f}")
abl_tbl = flush()

# 5. prediction accuracy
ph = lambda Dd: sum(r["ph"] for r in Dd.values() if r.get("ph") is not None) / max(1, sum(1 for r in Dd.values() if r.get("ph") is not None))
row("Player habit", "Path prediction right (within 6 m, 4 s ahead)")
row(*["---"] * 2)
row("roamer, v0.5", f"{100 * ph(V5['none']):.0f}%")
for h in HABITS: row(f"{h}, v0.6", f"{100 * ph(O[h]):.0f}%")
pred_tbl = flush()

tpl = open(os.path.join(ROOT, "docs/MILESTONE6.template.md")).read()
rep = dict(RUNS=f"{RUNS:,}", SEEDS=SEEDS, LEARN=learn_tbl, FULL=full_tbl, CAMP=camp_tbl, ABL=abl_tbl, PRED=pred_tbl, V5V6=V5V6, V5V6E=V5V6E,
           CAMPFX=f"{tc[0]:+.2f} (interval {tc[1]:+.2f} to {tc[2]:+.2f})", CAMPFXE=f"{tce[0]:+.2f} (interval {tce[1]:+.2f} to {tce[2]:+.2f})", FLANKS=f"{flanks:,}")
for k, v in rep.items(): tpl = tpl.replace("{{" + k + "}}", str(v))
assert "{{" not in tpl, tpl[tpl.index("{{"):][:40]
open(os.path.join(ROOT, "docs/MILESTONE6.md"), "w").write(tpl)
print(learn_tbl, "\n\n", full_tbl, "\n\n", camp_tbl, "\n\n", abl_tbl, "\n\n", pred_tbl, "\n", rep["V5V6"], rep["V5V6E"], rep["CAMPFX"], rep["CAMPFXE"], RUNS)
