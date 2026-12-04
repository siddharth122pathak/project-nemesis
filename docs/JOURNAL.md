# Nemesis Engine: Development Journal

Siddharth Pathak · Full Sail CSMS capstone

What I built, why I built it that way, what else I considered, and how I checked it. Newest
entries go at the bottom. Each entry is tagged with the committee question it speaks to:

- **Intelligent:** the work needed real computer science thinking, not just hours.
- **Intentional:** it was planned, and the choice between options was deliberate.
- **Related:** it belongs in a computer science master's.

---

## 2026-11-13 · Starting platform and the first learned aim

**Built:** I moved the project onto LAB ARENA, an existing browser shooter (three.js client,
Node server), and replaced its bots' dice-roll aiming with aim at a *predicted* position after a
0.3 s human reaction delay. Three aim models can be switched live: naive (aim where the player is
now), constant-velocity lead (the textbook method), and a learned model.

**Why:** the course bans game engines, and building a renderer would have spent my hours on
graphics instead of AI. LAB ARENA gave me maps, weapons and networking, so all my time goes into
the bot. Prediction instead of perfect aim was the point of the project from the pitch: a bot
that is *smarter, not stronger*.

**Options considered for the learned model:** a neural network trained offline, or an online
linear model. I chose recursive least squares (RLS), an online linear regression that updates
with every movement sample. It needs no training data before the match, learns each player
separately in real time, and costs almost nothing per update. A neural network would need data
from that player first, which is the gap the project is about.

**Checked:** against a player who strafes in a rhythm, learned aim hit 79% of shots, lead 48%,
naive 30%. Against random movement, learned and lead tie at 42%. The tie matters: it shows the
model learns the player's pattern and isn't just aiming better in general.

Tags: Intelligent, Intentional, Related

---

## 2026-11-17 · From aimbot to a bot that moves

**Problem:** in my first advisor demo the bot stood still and fired whenever it had line of
sight. It felt like an aimbot.

**Built:** a state machine (patrol, engage, take cover, peek, hunt), a 130° field of view, a
reaction delay on new sightings, and irregular strafing. When it loses sight it hunts where the
learned model predicts the player went.

**Why a state machine:** it is easy to inspect and to show in the AI view, so I can explain every
decision the bot makes. Reinforcement learning for movement was the alternative, but it would be
a black box at this stage and I could not yet measure it fairly.

Tags: Intentional

---

## 2026-11-20 · Milestone 2: navigation, live learning, skill rating

**Problems from my own list of 10 issues:** bots got stuck on objects, only worked on one map,
shot forward while looking backward, never sprinted or slid, and did not improve when they died.

**Built:**
- **Navigation:** a walkable grid built from each map's collision boxes, searched with A*,
  including stairs, ledge jumps and drops. Works on all 6 maps.
- **Learning during the match:** a per-player model updated every tick (position, speed, sprint,
  slide, jump, weapon swap), every second (habits and a heat map of where they go), and after
  every kill and death (where the bot died, where it was shot from).
- **Fight plans:** 9 plans (close/mid/long range × push/hold/flank), chosen with Thompson
  sampling, a multi-armed bandit method. It mostly uses what has worked on this player but keeps
  testing others. I chose it over a fixed lookup because it balances trying and using on its own.
- **Skill rating:** every 5 s, from movement and fight results, and the bot switches its play
  profile to match (beginner, average, expert).
- **Facing bug:** a planned shot could fire 0.3 s later after the bot had turned away. It now
  locks facing during the delay and cancels the shot if it is still more than 35° off.

**Measurement method (and why):** I can't test with people until the IRB approves the study, so I
wrote scripted players at three skill levels and a harness that runs the real bot code faster than
real time. Every bot version gets the same random seeds, so runs can be compared in matched pairs.

**A mistake I caught:** my first report said the gain against experts came from learning. When I
looked at the per-run data, most of it came from the bot switching to its expert profile. I added
an ablation (learning on, but no profile switching) to separate the two effects, and corrected
the claim.

Tags: Intelligent, Intentional, Related

---

## 2026-12-02 · Milestone 4, part 1: make the learning used, fix the skill rating

**Problem:** the ablation showed that learning alone barely helped (+0.04 K/D, could be zero).
The bot collected data it never acted on.

**Built:**
- **Path prediction:** from the directions the player usually moves through each spot and their
  usual speed, it predicts where an unseen player is heading and goes to cut them off.
- **Faster plan learning:** range and approach are now learned separately, so every fight teaches
  both. That needs about a third of the fights the 9-way choice needed.
- **Skill rating feedback loop:** experts were being re-rated "average" late in matches. The cause
  was a feedback loop: once rated expert, the bot played harder and won more, so the player's K/D
  dropped and the rating fell. I fixed it by weighting each fight by how hard the bot was playing
  and adding accuracy and reaction time, which don't depend on the bot's difficulty. Experts rated
  correctly at match end went from 18/30 to 24/30.
- **Memory across matches:** returning players are remembered by name.
- **Aim while moving:** shotgun spread, precise sniper, worse aim mid-jump or slide. Hit rate went
  from 16.8% back to 21.6% while still using every ability.

Tags: Intelligent, Intentional

---

## 2026-12-02 · Milestone 4, part 2: play like a person

**Goal:** a bot that wins by thinking like a player, not by doing things a person can't do.

**Built, with the reasoning:**
- **Human turning speed.** The bot snapped to any direction instantly (286,735 times in the test
  runs). Options were adding aim error or limiting turn speed. Aim error would hide the problem;
  turn speed is the actual thing a person can't do. The limit is 450°/s, 800°/s or 1400°/s by
  skill profile. Cost, measured: expert K/D 0.62 → 0.54. I kept it, because a fair bot is the
  research question.
- **Checking its own predictions.** Every second it compares where it *would have* predicted the
  player to be 4 s ago with where they actually are, and weakens directions that were wrong. This
  gives a confidence number the bot can act on.
- **Learning routes, not just directions.** The first predictor only followed directions and was
  right (within 6 m) 17–24% of the time. I added "from this spot, the player ends up there 2, 4 or
  8 s later," which captures turns at corners. That raised it to about 37%.
- **Ambushes, gated on confidence.** Only once its predictions have proven themselves does it stop
  roaming and wait, pre-aimed, where the player is expected to pass. It prefers a spot the player
  can't see on the way in, so the player walks past and is caught from behind. If ambushes keep
  losing against a player, it stops using them. The first version waited only at intercept spots
  and set 10 ambushes in 36 runs. Adding "camp the player's usual route" raised that to about 114
  in 90 runs.
- **Hearing.** Gunshots within 40 m draw it in; running footsteps within 14 m make it look. Sound
  only gives a rough direction, a few meters off.

**Checked:** 360 simulated matches. Ambush fights are won 45% (31 fights) vs. 38% for other
fights. Learning alone is still not a clear gain (+0.05 K/D, ahead in 50 of 90 matched runs),
which I report as an open problem.

Tags: Intelligent, Intentional, Related

---

## Open problems going into next month

1. The path prediction is right about a third of the time, so the bot ambushes about once per
   match. Next: predict from the player's last few positions, not one.
2. Memory gets a returning player's rating right sooner but doesn't win more fights yet.
3. Every result so far is against scripted players. The IRB study will test real people.
