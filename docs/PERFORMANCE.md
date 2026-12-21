# Performance Testing: CPU Profiling of the Nemesis Bot AI

Siddharth Pathak · Full Sail CSMS capstone · 20 Dec 2026

## I. What was profiled, and why CPU

Nemesis Engine runs inside LAB ARENA, a browser shooter. The browser (three.js) only draws the game;
**every bot decision runs on the Node.js game server**, 20 times a second, in the same thread that
moves players and sends network updates. If one server tick takes longer than its 50 ms budget, every
player in the room feels it as lag, so **CPU time per tick** is the resource that matters most. Memory
was checked as well, because a bot that learns all match long could slowly fill the server's heap.

The project's "IDE and engine" are Visual Studio Code and Node.js 22 (V8 12.4). The profilers used were:

1. **V8's sampling CPU profiler**, through `node --cpu-prof` (writes a `.cpuprofile` that Chrome
   DevTools can open) and `node --prof` with `node --prof-process`, which prints the summary and the
   "bottom-up" table shown in Figs. 1 and 2 [1].
2. **A tick benchmark I wrote**, `tools/perf-bench.js`. It runs the real bot code with 1, 4 or 8 bots
   against scripted players for 2,400 ticks (120 s of play) and times every tick with
   `performance.now()`. It reports the average, the slowest 1% (p99), the worst tick, and the first tick
   of the match. The first 10% of ticks are left out of the averages so JIT warm-up doesn't count.
3. **A memory soak test**, `tools/perf-memory.js`. A 60-minute match with 4 bots and 2 players, with
   garbage collection forced every 30 simulated seconds (`--expose-gc`) before reading the heap, so the
   curve shows memory that is really kept, not garbage waiting to be collected.

Every number below is from those tools, and the raw data is in `eval_out/m7/`.

## II. Findings before any changes

The average was fine: 0.44 to 0.76 ms per tick with 8 bots, about 1–2% of the budget. The averages hid
three real problems, though:

- **Spikes.** With 8 bots on Monastery, the slowest 1% of ticks took 17.6 ms and the worst took 23 ms.
  On Districts the worst tick took 26 ms, more than half the budget in a single tick.
- **A hitch when a match starts.** The first tick took 38 ms on Killhouse, 118 ms on Districts and
  190 ms on Monastery. The bot's navigation grid (86,000 cells on Districts) was built the first time
  a bot needed it, which stalled the whole server, including other rooms, for up to four ticks.
- **Where the CPU went** (Fig. 1, and the flame graph in Fig. 5):

| Function | Share of CPU | What it does |
| --- | --- | --- |
| `segmentBlocked` (world.js) | 20.2% | line of sight: is a wall between two points? Called for every bot looking at every player, every tick |
| `path` (nemesis-nav.js) | 11.3% | A* route planning |
| `edges` (nemesis-nav.js) | 10.0% | the moves available from one grid cell, recomputed every time A* visited it |
| `FindOrderedHashSetEntry` / `HashMapEntry` (V8 built-ins) | 9.3% | hash lookups inside A*'s `Map` and `Set` bookkeeping |
| garbage collector | 11.8% | cleaning up short-lived arrays |

![prof before](images/m7/prof_before.png)

*Fig. 1. `node --prof-process` output before the changes: 8 bots on Monastery for 120 s.*

## III. Changes made

1. **Line of sight with a cheap reject first.** `segmentBlocked` tested every collision box on the
   map (417 on Monastery) and built three small arrays per box per call. It now skips any box outside
   the segment's bounding box with six number comparisons, and does the slab test with plain numbers
   and no allocation. I checked it against the old version on 120,000 random segments over 6 maps:
   **0 different answers**. A long sight line on Monastery is about **28× faster** (1,067 ms vs. 38 ms
   per 300,000 calls).
2. **A* edges computed once and packed.** The grid never changes after it is built, so each cell's
   moves are now worked out once when the grid is built, and stored in typed arrays (a start offset per
   cell, then neighbor, cost and move type). The first version cached them as one small JavaScript
   array per edge. That was fast, but the memory soak test showed the heap jump from 8 MB to 63 MB.
   The packed version keeps the speed at the old memory cost (Fig. 5).
3. **A* without hash maps.** The search state (cost so far, came-from, open and closed) moved from
   `Map` and `Set` objects to typed arrays allocated once per grid and reused, marked with a search
   number instead of being cleared between searches. On 360 random routes over 6 maps, every route has
   exactly the same cost as before, and A* takes **288 ms instead of 907 ms**.
4. **Navigation grids built at server start.** All 11 grids are built before the server accepts
   players (343 ms once at startup), so the first tick of a match no longer stalls.

The simulated matches play out **identically** before and after (same kills, deaths, shots and hits in
every test match), so the changes are speed-only. All 32 automated tests pass.

## IV. Results after the changes

| Measurement (8 bots unless noted) | Killhouse before → after | Districts before → after | Monastery before → after |
| --- | --- | --- | --- |
| Average tick | 0.44 → **0.16 ms** | 0.75 → **0.22 ms** | 0.76 → **0.26 ms** |
| Slowest 1% of ticks | 7.1 → **2.7 ms** | 8.5 → **3.2 ms** | 17.6 → **5.6 ms** |
| Worst tick | 11.8 → **4.8 ms** | 26.2 → **10.3 ms** | 23.1 → **8.0 ms** |
| First tick of a match (1 bot) | 38 → **7 ms** | 118 → **10 ms** | 190 → **27 ms** |
| Ticks over the 50 ms budget | 0 → 0 | 0 → 0 | 0 → 0 |

![tick time](images/m7/tick_time.png)

*Fig. 2. Bot AI time per tick before and after, with 8 bots and 4 scripted players.*

![first tick](images/m7/first_tick.png)

*Fig. 3. The first tick of a match. Before, it was over the 50 ms budget on Districts and Monastery.*

![scaling](images/m7/scaling.png)

*Fig. 4. Average cost per tick as bots are added. Cost grows close to linearly with the number of bots.*

![flame before](images/m7/flame_before.png)
![flame after](images/m7/flame_after.png)

*Fig. 5. Flame graphs from the V8 CPU profiles, starting at the game loop (width = share of CPU time).
Before: line of sight (red) and A\* (orange) dominate. After: the left block is the one-time grid
build at startup, and per-tick time is spread across the bot's actual decisions.*

![prof after](images/m7/prof_after.png)

*Fig. 6. `node --prof-process` after the changes, for the same run. The total is down from 1,398 to 945
samples even though this run also builds all 11 navigation grids once.*

**Memory (Fig. 7).** Over a 60-minute match, the heap after garbage collection goes from 8.3 MB to
about 12 MB and then levels off, both before and after. The growth in the first minutes is the bot
filling its fixed-size buffers: 15 minutes of each player's positions (900 entries per map), the route
tables, and the heat maps. These are all capped or decaying, so there is no leak. The two lists that
do grow without a cap are the per-kill event list used for measurements (about 300 entries an hour)
and the shot-time lists, which come to under 1 MB over a long session.

![memory](images/m7/memory.png)

*Fig. 7. JavaScript heap after garbage collection during a 60-minute match.*

**What's left.** Grenade planning (`planThrow` simulates 15 throws, about 17% of the remaining CPU)
is now the largest per-tick cost. It already runs at most once every 0.8 s per bot, and its worst
case is well inside budget, so I left it. Spreading those 15 simulations over several ticks is the next
step if more bots are needed.

## V. Questions

**What CPU, GPU or memory improvements were made in the last major version release?**

*Of the runtime (Node.js 22, which this project runs on).* Node.js 22.0 updated V8 to 12.4 and turned
on V8's **Maglev** compiler by default [2]. Maglev is a mid-tier JIT between Sparkplug and Turbofan
that produces optimized code faster, which mainly helps short-lived programs [3]. Node.js 22.9 then
**switched Maglev off by default again** on the 22.x line, because it caused crashes and
miscompilations with V8 12.4 that could not easily be backported [4]. So on this project's Node
22.22.1, Maglev is off, and the gains in this report come from the code, not the runtime. Node 22 also
raised the default stream buffer (highWaterMark) from 16 KiB to 64 KiB, which cuts per-chunk overhead
for streaming I/O [2].

*Of this project.* The previous release (v0.6) added trajectory matching, whose history buffer is capped
at 900 positions per map so it cannot grow. This release (v0.7) is the work above: 64–71% less
average CPU per tick, 59–65% lower worst ticks, and no match-start stall, at the same memory.

**What are some best practices for my IDE and runtime to optimize CPU and memory?**

- **Profile, don't guess.** In VS Code, the JavaScript debugger can record a CPU profile and open
  `.cpuprofile` files directly. From the command line, `node --cpu-prof` and `--prof` do the same [1].
  Here the average looked fine and only the profile showed the problems.
- **Measure the tail, not only the average.** Players notice the worst tick, not the mean. The p99 and
  worst-tick numbers were what found the problems.
- **Avoid allocating in hot loops.** Small arrays created per call, like `[o, d, mn, mx]` in the line
  of sight test, are cheap one at a time but add up to garbage-collection time (11.8% here). Typed
  arrays reused across calls avoid this.
- **Precompute what never changes.** The map does not change during a match, so the grid, its edges
  and its connectivity are computed once.
- **Do expensive one-time work at startup**, not on the first request.
- **Keep object shapes consistent** so V8 can optimize property access. `LoadIC_Megamorphic` in the
  profile marks call sites that see too many different object shapes.
- **Check memory after a forced GC** over a long run when looking for leaks, and cap every buffer
  that grows with play time.
- **Keep the event loop free.** Anything slow either gets split across ticks or moved to a worker
  thread, because a Node server runs everyone's game on one thread.

**What are the limitations of my mobile devices?**

LAB ARENA is built for desktop browsers, with mouse and keyboard and an aim that relies on
mouse-speed flicks. The bot AI runs on the server, so a phone's CPU never runs it, and the bot's
cost per tick is the same whatever device the player uses. The limits that would matter on a phone
are on the client: mobile GPUs and thermal throttling limit the three.js renderer (the client already
steps its quality tier down when it drops below 50 FPS), mobile browsers give a page less memory
and can unload a background tab, and a phone has no mouse, so the human turn-speed limits the bot is
held to would need retuning for touch aiming. Supporting phones is out of scope for the capstone.

## References

[1] Node.js, "Profiling Node.js applications," Node.js documentation. [Online]. Available:
https://nodejs.org/en/learn/getting-started/profiling

[2] Node.js, "Node.js 22 is now available!," Apr. 2024. [Online]. Available:
https://nodejs.org/en/blog/announcements/v22-release-announce

[3] V8 team, "Maglev: V8's fastest optimizing JIT," V8 blog, Dec. 2023. [Online]. Available:
https://v8.dev/blog/maglev

[4] Node.js, "Node.js 22.9.0 (Current)," Sep. 2024. [Online]. Available:
https://nodejs.org/en/blog/release/v22.9.0
