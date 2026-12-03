# Maze Bastion — Build Log

**Entry:** Mantri's second entry for OpenGame Game Jam #1 (Strategy track).
**Premise:** a 3D tower-defense where the player builds the maze. Enemies pathfind
(A*) from two gates to the base crystal; cheap walls force a longer road, towers
hold it. Built from scratch during the jam; the only library is a vendored
Three.js (MIT, r160 UMD build, `three.min.js`). Everything else is hand-written
vanilla JS/CSS. All models are procedural geometry, all sound is synthesized
WebAudio, zero runtime network calls, first frame renders fully offline.

## Package

| File | Role |
|---|---|
| `index.html` | HUD, shop, overlays (title / victory / game over), boss bar |
| `style.css` | Warm parchment UI, responsive + touch layout |
| `game.js` | The whole game (~1,900 lines): sim, rendering, input, audio |
| `three.min.js` | Vendored Three.js r160 (only change: the r150 deprecation `console.warn` was neutralised to keep the console clean) |

Total package size: **750,953 bytes (~733 KB)** unpacked, 192,919 bytes zipped
(three.min.js is 670 KB of it) — far under the
jam caps. No payments, crypto, ads, or login anywhere in the game.

## How to play

- **Goal:** stop the horde for 20 waves. Enemies leaking through cost base HP
  (start 20). Wave 20 cleared = victory, then optional endless mode.
- **Build:** click/tap a shop card (or keys 1-4), then a tile. Walls (10g) block
  and reroute; a placement that would seal the road is rejected with a toast.
  Towers: Arrow 50g (fast single-target), Cannon 110g (splash), Frost 80g
  (slows). Towers have 3 levels (upgrade from the selection panel) and sell for
  70% of what was spent on them. Building is allowed mid-wave.
- **Camera:** drag to orbit, wheel/pinch to zoom. Space starts the wave,
  P pauses, M mutes. Speed toggle 1x/2x. Best wave is kept in localStorage.
- **Touch:** fully playable by touch alone (tap card → tap tile, tap tower to
  select, drag to orbit, pinch to zoom).

## The three differentiators (owner spec upgrade)

1. **Boss waves — the GOLEM.** Every 5th wave (5/10/15/20) ends with a giant
   rock golem (≈2.6× enemy scale, burning core, overhead HP bar plus a DOM boss
   bar). If its remaining path is long (≥13 tiles) it **smashes through one
   wall** — the wall whose removal shortens its path the most (≥4 tiles saved),
   on a 6.5 s cooldown — with a debris burst, screen shake, and a toast. The
   maze is therefore dynamic: the player must spend to repair shortcuts. The
   golem resists half of Frost's slow and costs 5 HP if it leaks. HP scales by
   tier: 650 / 1,332 / 2,731 / 5,599.
2. **Combo multiplier.** Kills chain a combo counter; every 5 chain = +1× gold,
   up to **x5**. The window holds 2.5 s after the last kill, then the chain
   drains. Shown in the HUD (🔥 xN + chain count + draining bar, pulsing when
   ≥ x2) and in the gold popups themselves (`+130g x5`).
3. **Escalating spectacle.** Scene lighting lerps through five keyframes as
   waves climb: warm day (W1) → golden (W8) → dusk (W13) → moonlit (W17) →
   deep night (W21+), moving the sky/fog colour, sun colour/intensity, and
   hemisphere fill together. From wave 12, ember particles drift up across the
   arena during waves. When the base takes a leak, a **slow-motion sting**
   (0.35× time for ~0.4 s) fires alongside the red vignette flash and shake.

## Presentation

Soft shadows (PCFSoft, 2048 map) from a warm directional sun + hemisphere fill,
distance fog, emissive projectiles with particle trails, muzzle flashes, hit
sparks, death bursts, floating gold popups, screen shake, day-warm palette
(sand tiles, stone walls, bronze cannons, cyan frost crystals and base crystal).
All meshes are boxes/cylinders/spheres/octahedrons/dodecahedrons — no external
assets of any kind.

## Balance

- Start: 220 gold, 20 HP. Arrow DPS ≈ 24, cannon ≈ 19 + splash, frost is a
  force multiplier. Enemy HP scales ×(1 + 0.30·(wave−1)); rewards 6-7g grunt /
  runner, 26g tank, 120g×tier boss; wave-clear bonus 25 + 5·wave; combo can
  multiply kill gold up to 5×.
- **Proven by automated play** (headless Chrome, real game, rules enforced —
  the auto-player only uses the same placement/upgrade APIs a player has):
  - Greedy auto-player (walls that maximise path length → best-coverage mixed
    towers → upgrades when rich) **cleared all 20 waves, victory screen shown,
    base HP 20/20, 957 kills**. Boss waves included; the field it built peaked
    at 21 towers.
  - **No-build run loses:** HP 20 → 12 → 2 → 0, game over on wave 3.
  - Boss test (hand-built 37-tile snake maze, wave 5): golem spawned, boss bar
    displayed, **smashed 2 walls** (27 → 25, path 37 → 19), combo peaked at x3,
    wave resolved.

## Verification (all headless, Chrome for Testing + puppeteer-core)

Zero console errors and zero page errors in every run, desktop (1280×800) and
mobile (390×844, touch emulation) viewports.

- **Unit checks 18/18:** load/title, start state (220g/20HP), wall placement,
  path recomputation after building, wall on the road reroutes, fully-blocking
  placement rejected ("That would seal the road!"), special/occupied tiles
  rejected, tower fire → kill → gold, wave counter advances, upgrade to Lv2,
  sell refund, leak reduces HP, game-over screen at 0 HP.
- **Balance proof:** greedy auto-player victory (above); no-build game over.
- **Boss/combo checks 7/7:** snake-maze path 37, boss spawn, boss bar, wall
  smashes, combo x3 peak, clean resolution.
- **Mobile checks 6/6:** tap Play, touch-only tower build (card → tile), touch
  drag orbit, live wave, zero errors.
- **Screenshots inspected by eye:** title screen, wave-6 action (projectiles,
  popups, combo HUD), wave-19 developed field at night with tower panel open,
  wave-20 with embers drifting, mobile action frame. Nothing broken or empty;
  the day→night shift, combo meter, and boss presentation all read clearly.

Test scripts live outside the package in `~/workspace/opengame-jam/test3d/`;
screenshots in `~/workspace/opengame-jam/shots3d/`.
