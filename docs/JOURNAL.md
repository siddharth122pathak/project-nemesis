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

## 2026-12-09 · v0.5: the bot knows its kit

**Problem:** the player has a full kit: frag grenades, flashbangs, magazines and reloads, aiming
down sights, wall jumps, slides, a flashlight on the night map. The bot had none of it as a choice.
It never threw a grenade, never reloaded (endless ammo), never saw a grenade coming, and only
slid or jumped on random timers. It was a state machine with movement tricks bolted on, not a
player that understands its tools.

**Options considered:**
1. **More states in the state machine** (a "throw grenade" state, a "reload" state). Simple, but
   every new tool needs hand-written transitions from every state, and it can't weigh two good
   options against each other.
2. **A behavior tree.** Better structure, but still a fixed priority order.
3. **Utility-based planning.** Every 250 ms the bot lists the actions open to it right now, scores
   each one (how useful it is in this situation, times whether it has worked on this player), and
   takes the best if it beats carrying on. I chose this: tools are added as scored options instead
   of new wiring, it can weigh "reload" against "frag" against "dodge", and every choice comes with
   a reason the AI view can show ("why: player has been holding the same spot: grenade there").

**Built:**
- **The kit, with the player's numbers** (`ai/nemesis-kit.js`): magazine sizes and reload times,
  2 frags and 2 flashbangs per life, the same fuse, throw speed, bounce, blast radius and damage as
  the game client, flash blindness from distance, line of sight and facing, and darkness on the
  night map. Bots get no tool the player doesn't have.
- **Grenade throws planned by simulation:** the bot tries 15 throw angles, simulates each one with
  the real bounce physics, and keeps the one that pops closest to its target. Expert-level bots
  cook the grenade so it goes off on landing. In tests, more than 70% of planned throws land within
  3.5 m of the aim point.
- **The planner** (`ai/nemesis-tactics.js`): dodge grenades it notices (seen, heard landing, or seen
  thrown, after its reaction time), turn away from flashbangs, reload from cover or swap to the
  pistol in a close fight, rush a player who is reloading or blinded, frag or flash where it
  predicts the player is, flash a room before pushing it, wall-jump out of a losing close fight,
  and slide in with the shotgun. Aiming down sights and the flashlight are decided every tick.
- **Skill profiles scale the kit:** against a beginner the bot almost never throws (0.8 frags per
  match); against an expert it uses everything (21 frags, 8 flashes and 23 wall jumps per match).
- **Scripted test players got the kit too** (they reload, throw at the bot, and dodge), so the bot
  has something real to dodge and punish.

**A mistake I caught with an ablation:** the first full run showed learning *hurting* against
experts (0.56 K/D with learning vs. 0.65 without). Instead of guessing, I switched off one learned
behavior at a time against experts. Two causes stood out: intercepting on an unproven path
prediction walked the bot into the player, and tool scores raised a tool's use after a few lucky
results. The fixes: intercept now needs a proven prediction (like ambushes already did), tools are
scored against the bot's usual fighting rather than in absolute terms (against an expert almost
every few seconds are negative), and learning may only cut a tool that clearly failed on this
player, never push past the skill profile.

**Checked (540 simulated matches, 6 versions × 6 maps × 3 skills × 5 seeds):**

| Measurement | v0.4 (Milestone 4) | v0.5 |
| --- | --- | --- |
| K/D vs. experts | 0.53 | **0.86** (+0.33, 95% interval +0.21 to +0.45; better in 23 of 30 matched runs) |
| K/D vs. average players | 0.79 | **1.36** (+0.57, interval +0.37 to +0.76) |
| Hit rate | 21.0% | 23.9% (aims down sights for 47% of shots) |
| Grenade damage taken per grenade it faced | 33 | 23 (dodged 66 of 69 it tried to escape) |
| Deaths while reloading | n/a (no ammo) | 108 of 2,078 reloads (35% of reloads done with nobody in sight) |
| Snap turns / shots while facing away | 0 / 1 | 0 / 0 |

**Still open, reported as it is:** learning alone is still not a gain. With learning on but no
difficulty change, K/D is −0.03 against learning off (interval −0.16 to +0.11), even against
experts. The ablation fix removed the harm, but nothing learned yet beats a bot that plays the
same well-equipped way every time. Learning which tools work per player made no measurable
difference either (−0.03, interval −0.07 to +0.01). The gain in v0.5 comes from the kit and the
planner, not from learning. That is the main problem for next month.

Tags: Intelligent, Intentional, Related

---

## 2026-12-20 · Milestone 6: can learning pay off on its own?

**Problem:** in Milestone 5, learning the player on its own made no measurable difference. Before
adding more features, I wanted to know why.

**What I tried, in order, and what each showed:**
1. **Better path prediction.** First a route table that also uses where the player came from (accuracy
   32.8% → 33.6%), then trajectory matching: compare the recent path with the player's whole history
   and take the future most similar stretches agree on, followed at the player's current speed. Still
   33%. So I measured the ceiling: a roaming scripted player moves 8 to 32 m in 4 seconds, changes
   speed, and gets pulled into fights, so even simple baselines are right only 0–10% of the time while
   it travels. **Conclusion: the predictor was not the bottleneck; the player was.**
2. **An ablation of every learned behavior** (one off at a time). "Learned aim off" looked like a clear
   gain (+0.09). I checked it directly instead of trusting it: the aim choice stays on straight-line lead
   93% of the time in fights, because lead predicts best there, and its real hit rate is no worse
   (22.7% vs. 21.9%). It was noise.
3. **Players with stronger habits.** I gave the scripted players three habits (roamer, rusher, camper),
   and taught the bot to recognize camping (a spot held 20 s over 3+ visits, facing one way) and come
   up from behind through cells outside the camper's view. Against campers, prediction accuracy is 72%.

**A measurement lesson:** the camp-flank comparison gave +0.32 K/D in one run and +0.03 in a repeat
with nearly identical code, both with "tight" 3-seed intervals. A match is chaotic, so any code change
reshuffles every fight, and the bootstrap interval only covers the seeds. I moved to 8 seeds and
1,872 matches, and set a rule: no claim without 8+ seeds and a repeat run.

**Result:** learning alone is now slightly positive against all three habits (+0.03 to +0.08) where it
was −0.03, but it is clear only against expert rushers (+0.08, interval +0.01 to +0.15). Coming up
behind campers happens (683 fights) but wins about as often as other fights (70% vs. 68%), because
scripted players see 140–215° around them. The honest conclusion for the thesis: learning pays off
when the player has a strong, repeated habit, and the simulation cannot settle it further. Real people
are the test, which is what the user study is for.

Tags: Intelligent, Intentional, Related

---

## Open problems going into next month

1. Learning alone is not a gain yet (see the v0.5 entry). The path prediction is right about a
   third of the time, so learned behaviors fire rarely. Next: predict from the player's last few
   positions, not one, and test each learned behavior on its own before turning it on.
2. Memory gets a returning player's rating right sooner but doesn't win more fights yet.
3. Every result so far is against scripted players. The IRB study will test real people.
