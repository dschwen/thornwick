# 3dWorld — Engine Design Document

> A browser-native engine for third-person, party-based fantasy RPGs in the tradition of
> *Ultima VII* (a living, fully interactive world) and *Baldur's Gate* (tactical party control),
> rendered with modern real-time 3D (WebGPU, PBR, dynamic lighting) and built to support
> online co-op from day one.

| | |
|---|---|
| Status | Living document. Milestones M1–M10 implemented (see §21, §23) |
| Last updated | 2026-12-31 |
| Scope | Engine for a shattered-world fantasy RPG: shards orbiting a small sun (§8.7), and the story set on them (§12.4) |

---

## Contents

1. [Vision & pillars](#1-vision--pillars)
2. [Scope & non-goals](#2-scope--non-goals)
3. [Technology stack](#3-technology-stack)
4. [Repository layout](#4-repository-layout)
5. [Architecture overview](#5-architecture-overview)
6. [Simulation core](#6-simulation-core)
7. [Networking](#7-networking)
8. [World model](#8-world-model)
9. [Navigation & movement](#9-navigation--movement)
10. [Rendering](#10-rendering)
11. [Gameplay systems](#11-gameplay-systems)
12. [Content, data & scripting](#12-content-data--scripting)
13. [Blender asset pipeline](#13-blender-asset-pipeline)
14. [Tools & editor](#14-tools--editor)
15. [UI & input](#15-ui--input)
16. [Audio](#16-audio)
17. [Persistence & save games](#17-persistence--save-games)
18. [Docker, build & deployment](#18-docker-build--deployment)
19. [Testing strategy](#19-testing-strategy)
20. [Performance budgets](#20-performance-budgets)
21. [Roadmap](#21-roadmap)
22. [Risks & open questions](#22-risks--open-questions)
23. [Decision log](#23-decision-log)

---

## 1. Vision & pillars

**The player directs a small party through a hand-crafted world that keeps living
whether or not they are looking.** Every pillar below is a feature test. If a system
doesn't serve one of them, it waits.

1. **A world of real things.** Every visible object is a simulated entity: bread can be
   eaten, a chair moved, a crate stacked on another crate to reach a window, a key hidden
   in a sack inside a chest. (U7's defining trait.)
2. **A world that lives on a clock.** NPCs have homes, jobs, meals and bedtimes. Shops
   close at night. Guards change shifts. The player learns the town by watching it.
3. **Tactical party control.** Box-select, formations, real-time-with-pause combat,
   per-character AI scripts. The camera is a high, rotatable tactical view (BG-style).
4. **Conversation as exploration.** Dialogue is branching *and* keyword-driven. Learning a
   name or a rumour unlocks new topics with everyone who might know about it.
5. **Modern presentation, browser convenience.** PBR, dynamic lights and shadows, day/night,
   weather. It loads from a URL in seconds and runs on an integrated-GPU laptop.
6. **Together if you like.** The same world can be played solo or in small co-op groups
   (2–6 players, each with a party), with no separate "multiplayer mode" codebase.

## 2. Scope & non-goals

**In scope**: the engine (simulation, networking, rendering, tools, pipeline) and the
game it is built for: an original **shattered world** of floating shards orbiting a small
sun (§8.7), starting on the village shard of Oljaer, with its story (§12.4). The first
shards (Oljaer with its forest, bandit camp, wolf den and barrow crypt; the city shard of
Aumen) drive and validate every system. All names, art and lore are original.

**Non-goals (for now)**
- MMO scale. The target is ≤ 6 players per world instance (§7.8 describes the path beyond).
- Twitch action combat, physics-driven gameplay, ragdolls.
- Fully procedural worlds. Procedural tools support hand authoring (terrain noise,
  scattering), but they never replace it.
- A visual node-based scripting editor. Scripts are TypeScript.
- Native/mobile builds. Mobile browsers are a stretch target only.

## 3. Technology stack

| Concern | Choice | Notes / alternatives considered |
|---|---|---|
| Language | **TypeScript** (strict) everywhere | One language for client, server, tools and content scripts |
| Monorepo | **npm workspaces** | `@world/shared`, `@world/client`, `@world/server`. Moving to pnpm/turbo is easy later |
| Client build | **Vite** | HMR, worker bundling, asset hashing |
| Renderer | **three.js `WebGPURenderer`** (r188+) | WebGPU with automatic WebGL2 fallback. Shaders in **TSL** compile to WGSL *and* GLSL. Babylon.js is more batteries-included but less flexible. A raw WebGPU engine is too much yak-shaving |
| Simulation | Own **ECS** in `@world/shared` | Plain-object components → trivial save/replicate. Storage can be swapped for SoA later |
| Navigation | Own **grid A\*** (sim) | Deterministic and patchable at runtime. Recast optional, client-side only (§9) |
| Physics | **Rapier** (WASM), *when needed* | Only for projectile arcs, thrown items and camera collision. The sim does not depend on rigid-body physics. Camera collision needed it: `render/camcollide.ts` loads `@dimforge/rapier3d-compat` on demand (off the start-up path) and builds a static world per region (terrain trimesh, sight-blocking wall cells, Blender `COL` boxes); the camera lifts over a wall, then pulls in. Projectile arcs stay closed-form and hits are decided by the sim's line of sight |
| Server | **Node 22** + **ws** | Same `GameHost` class as the single-player worker |
| UI | **DOM overlay**. Plain DOM in M1, **Preact + signals** from M2 | Inventory/dialogue/journals are far better in HTML/CSS than in WebGL |
| Dialogue | **Ink** (inkjs) | Proven narrative scripting; keyword layer on top (§11.4) |
| Assets | **glTF 2.0** + **KTX2/Basis** + **Meshopt** | Via `gltf-transform` in the pipeline |
| Audio | Web Audio API | Spatial panner nodes, music stems |
| Persistence | **IndexedDB/OPFS** (client), **SQLite** → Postgres (server) | Diff-based saves (§17). Save data goes to OPFS where the browser has it (IndexedDB holds the metadata and is the fallback); the server uses SQLite, or Postgres when `DATABASE_URL` is set (`apps/server/src/pgstore.ts`, compose profile `postgres`) |
| Tests | **Vitest** (unit/sim), **Playwright** (visual/e2e) | Both run in Docker |
| Containers | **Docker** + **Compose** | dev / build / prod targets from one Dockerfile |

## 4. Repository layout

```
/
├── docs/DESIGN.md            ← this document
├── Dockerfile                ← targets: dev, build, prod
├── docker-compose.yml        ← dev stack (client+server), prod profile
├── Makefile                  ← make up / test / typecheck / prod
├── packages/
│   └── shared/               ← @world/shared: runs in browser AND Node
│       ├── src/math.ts           deterministic math, PRNG, noise
│       ├── src/ecs.ts            entity/component store
│       ├── src/components.ts     component types
│       ├── src/world/            terrain, navgrid, worldgen (static world)
│       ├── src/sim/              Simulation, commands, systems
│       ├── src/net/              protocol, GameHost
│       ├── src/content/          starter content (moves to /content data files)
│       └── test/
├── apps/
│   ├── client/               ← @world/client: Vite + three.js
│   │   └── src/
│   │       ├── main.tsx          boot, wiring, frame loop
│   │       ├── sim.worker.ts     single-player GameHost
│   │       ├── net/              Transport (worker | WebSocket)
│   │       ├── state/            ClientWorld (replicated mirror + interpolation)
│   │       ├── render/           engine, terrain, props, actors, camera, overlays
│   │       ├── input/            controller (input → Commands)
│   │       └── ui/               Preact UI (HUD, panels, dialogue, console)
│   └── server/               ← @world/server: Node, ws, static hosting in prod
├── tools/blender/            ← exporter add-on & scripts (M6)
├── assets/                   ← source .blend files, textures (LFS)
└── content/                  ← data: items, NPCs, dialogue, quests (M4)
```

**Dependency rule:** `shared` imports nothing from `client` or `server`, and nothing
DOM- or Node-specific beyond timers. `client` never imports `server` and vice versa.

## 5. Architecture overview

```
          ┌─────────────────────────── Browser main thread ────────────────────────────┐
          │                                                                             │
 input ─► │ Controller ──Command──► Transport ─────────────┐        ┌─► Renderer (rAF)  │
          │                                                │        │   three.js WebGPU │
          │ HUD/UI (DOM) ◄── ClientWorld (mirror, interp) ◄┼────────┘                    │
          └────────────────────────────────────────────────┼────────────────────────────┘
                                   local: postMessage      │      remote: WebSocket
          ┌────────────────────────────────────────────────▼────────────────────────────┐
          │  GameHost  (Web Worker in single-player  |  Node process for online play)   │
          │   ├─ sessions, validation, command queue                                    │
          │   ├─ Simulation (fixed 20 Hz tick)                                          │
          │   │    ECS world · static world (terrain, nav, props) · systems             │
          │   └─ replication: full snapshot on join, deltas per tick                    │
          └─────────────────────────────────────────────────────────────────────────────┘
```

**Core rules**

1. **The simulation is authoritative and lives in exactly one place.** In single-player that
   place is a Web Worker. Online, it is the server. The client never mutates game state.
2. **Commands are the only input to the simulation.** UI, AI helpers, replays, tests and
   remote players all produce the same `Command` objects.
3. **Rendering is a view.** It reads `ClientWorld` and the static world. It may predict
   cosmetic things (move markers, footstep sounds), never gameplay.
4. **The static world is rebuilt, not transmitted.** Terrain, props and nav are produced
   from a seed plus content files on every machine. Only dynamic state crosses the wire.
5. **Fixed-step simulation, variable-step rendering.** 20 Hz sim, render at display rate,
   interpolating between snapshots.

## 6. Simulation core

### 6.1 Tick

- `TICK_RATE = 20` (50 ms). RPG pacing doesn't need more, and it keeps bandwidth and
  server CPU low.
- `GameHost.update()`: drain command queue → `netTick++` → `Simulation.step()` →
  broadcast delta.
- `netTick` advances even while paused; `Simulation.tick` does not. That keeps client clock
  estimation stable through pauses.
- Bounded catch-up (max 5 ticks) prevents a spiral of death after a stall.

### 6.2 ECS

- Entities are integers; components are plain JSON-compatible objects (`components.ts`).
- `World.query(a, b, …)` iterates the first store and filters. Fine up to tens of thousands
  of entities. If profiling demands it, switch storage to typed-array SoA behind the same
  API.
- **Systems** are functions over the world, run in a fixed order:

  | Order | System | Rate |
  |---|---|---|
  | 1 | commands (applied by host) | every tick |
  | 2 | schedule (NPC daily routines) | every 10 ticks |
  | 3 | AI / combat decisions (M5) | every tick, budgeted |
  | 4 | movement (path following) | every tick |
  | 5 | separation (agent avoidance) | every tick |
  | 6 | triggers / interactions (M3) | every tick |
  | 7 | replication (dirty tracking) | every tick |

- **Dirty tracking:** systems call `markDirty(e)` (today implicitly in `Simulation`). Only
  dirty entities are serialised in a delta.

### 6.3 Determinism policy

Full lockstep determinism is **not** required. The server is authoritative and replicates
state. Two narrower guarantees are required:

1. **Static world generation is bit-exact** across engines (V8, SpiderMonkey,
   JavaScriptCore). Generation code may only use integer ops, `+ - * /`, `Math.sqrt`,
   `Math.floor`, `Math.imul`. Not `sin/cos/exp/pow`, which are not guaranteed
   correctly-rounded, and not `Math.hypot`. Authored data (village layout) is literal numbers.
   Angles on islands use `detSinCos` / `detAtan2` / `detLen` (`math.ts`): polynomials of
   exactly rounded operations. **Enforced** in three ways:
   - same seed ⇒ identical arrays (unit test);
   - pinned golden region hashes (`determinism.test.ts`);
   - `crossengine.spec.ts` in CI, where Chromium, Firefox and WebKit each rebuild every
     region (`hashcheck.html`, no GPU needed) and must match the Node server's hashes
     (`GET /api/worlds/:id/hashes`).
2. **Sim is reproducible on one engine** given a seed and a command log. That enables
   replays, bug repro and server-side regression tests. All randomness comes from seeded
   `mulberry32` streams owned by the simulation, never `Math.random()`.

### 6.4 Commands

```ts
type Command =
  | { t: 'move'; ids: number[]; x: number; z: number }
  | { t: 'stop'; ids: number[] }
  | { t: 'pause'; paused: boolean }
  | { t: 'dev'; op: DevOp }                          // dev only (advanceTime, place, paint…)
  // also: use, useWith, pick, take, moveItem, consume, push, attack, cast, talk,
  // say(keyword), buy, sell, craft, rest, setAi, setLeader, tactical, options, save
  // — see packages/shared/src/sim/commands.ts
```

The host validates everything: ownership, finite numbers, array caps, rate limits. An
invalid command is dropped silently. Logging it is fine, but a bad command must never
crash the host.

### 6.5 Time

- 1 real second = 1 game minute by default (a day = 24 real minutes; configurable per world).
- Clock state lives in the sim (`minutes`) and is replicated in every snapshot.
- Calendar (days, seasons, moon phases) is derived from `minutes`. Weather is a seeded
  Markov chain sampled per game hour (M7).

## 7. Networking

### 7.1 Topology

**Authoritative server with a listen-server single-player mode.**

- *Single-player:* `GameHost` runs in a **Web Worker** and talks over `postMessage` with
  structured-cloned `ServerMsg`/`ClientMsg`. Zero latency, works offline, and keeps
  sim spikes off the render thread.
- *Online co-op:* the same `GameHost` runs in Node and talks over **WebSocket** (JSON in
  M1, binary from M3). One process hosts one world instance.
- The client chooses with a URL parameter today (`?server`). A lobby comes in M5.

Peer-to-peer/WebRTC was rejected: NAT pain, trust issues, and an authoritative world clock
is needed anyway for schedules and persistence.

### 7.2 Protocol (v1)

```
C→S  hello { protocol, name }
C→S  cmd   { cmd: Command }
S→C  welcome { protocol, playerId, seed, tickRate }
S→C  snap  { tick, minutes, paused, full, entities: EntityState[], removed: id[], players }
S→C  error { message }
```

- `PROTOCOL_VERSION` is checked on hello. Mismatch ⇒ error, no session.
- **Join:** welcome → client builds static world from `seed` → full snapshot → deltas.
- `EntityState` holds only *replicated* fields. Paths, schedules, AI memory and inventories
  of distant containers stay server-side.

### 7.3 Replication

| Phase | Mechanism |
|---|---|
| M1 (now) | Full snapshot on join; per-tick delta of dirty entities (whole `EntityState`) to every client |
| M3 | Per-component deltas; quantised positions (cm, uint16 yaw); **binary encoding** (DataView schema, or msgpack as an interim) |
| M3 | **Interest management:** clients receive entities within their parties' region cells (≈ 96 m radius) plus "global" entities (party, quest NPCs). Entering/leaving interest ⇒ spawn/despawn messages |
| M5 | Priority accumulator per client for bandwidth caps (combat > nearby NPCs > ambient). Done: each delta has a byte budget (`byteBudget`, default 2 KB per tick); updates are sent by accumulated priority (party 8, fighting 6, within 30 m 4, the rest 1), and an update that does not fit waits and gains priority until it goes |

Bandwidth target: **< 10 KB/s per client** in a busy town scene after M3.

### 7.4 Client interpolation

- `ClientWorld` keeps a short sample history per entity.
- Server-time estimation: `baseTime = min(arrival − tick·dt)`, drifting slowly upward. The
  client renders at `serverTick − 2.5` ticks (~125 ms) and interpolates linearly (angles
  via shortest arc).
- An entity that was idle and starts moving gets its old pose pinned at `tick − 1`, so the
  interpolation spans one tick rather than the whole idle gap.

### 7.5 Prediction

Click-to-move RPGs tolerate latency well. **No gameplay prediction.** Cosmetic feedback
is immediate: move marker, selection, acknowledgement voice line. A party member starts
walking after one RTT, which at < 150 ms feels responsive. If needed later, *path preview
prediction* (client computes the same A* path from the same nav grid and starts walking
visually) is possible because the nav grid is identical on both sides.

### 7.6 Shared time & pause in co-op

- Solo session (1 player): pause and time skip are instant.
- Co-op: **pause requests become votes** (M5). Combat uses a *"tactical slow-mo"* option
  (e.g. 25 % speed while any player holds the tactical key) instead of hard pause.
  Dialogue with an NPC pauses nothing; other players see a speech bubble.
- Resting/sleeping requires all parties near a bed/campfire (classic co-op solution).

### 7.7 Security

- Never trust the client: ownership checks, numeric sanity, list caps, per-connection
  message rate limit (60/s), 16 KB max payload. All of that is implemented.
- Interaction range and line-of-sight checks on `use/pickUp/talk` (M3).
- Server-side command log per session for abuse investigation and replays.
- Auth: anonymous in M1; signed session tokens (JWT) with an account service in M5.
  Both are in place (`apps/server/src/accounts.ts`, `auth.ts`):
  - **Anonymous:** a world-bound HMAC token `v1.<playerId>.<sig>` kept in the browser
    per world.
  - **Accounts:** `POST /api/accounts` registers a name and password (scrypt, salted;
    names unique regardless of case) and `POST /api/sessions` signs in. Both return an
    HS256 JWT (`sub` = account id, 30 days), and `GET /api/me` checks a bearer token.
    Sign-ins are limited to 10 a minute per address. Accounts live in the store's meta
    table, so SQLite and Postgres hold them alike.
  - A JWT presented in `hello` makes the account id the player id in **every** world, so
    the party follows its owner to another browser or device. *Open to co-op* uploads
    a signed-in player's game under their account.
  - The main menu's online tab has the sign-in / create-account form. Without an
    account, play stays anonymous as before.

### 7.8 Scaling path (beyond the 6-player target)

One Node process per world instance; a tiny matchmaker maps `worldId → process` ✅
(`apps/server/src/matchmaker.ts`). The server process is the matchmaker: it keeps the
sockets, the store and the accounts, forks a world process on the first join, settles
identities before forwarding a `hello`, writes its autosaves, and stops it with a final save
after it sits empty. A world that crashes drops only its own players. Large
worlds can be split into **region shards** with entity hand-off at boundaries ✅
(`REGION_SHARDS`, e.g. `oljaer,crypt,tavern_cellar|aumen,aumen_deeps,aumen_temple|far_lantern`;
off by default):
- One process per group of regions (`world#n`); regions no group names go to the first.
- A party that ends up in another shard's region (portal, ferry, teleport) is detached
  with everything it carries and the player's keywords and flags, and the owning shard
  restores it. The matchmaker moves the connection and replays its `hello` there, so the
  client gets a fresh `welcome` and full snapshot on the same socket.
- World flags and quest stages are published on change and applied by every other shard;
  the first shard keeps the clock. A shard starting late asks the others for the lot.
- The matchmaker keeps a directory of which shard holds each party, so a returning player
  lands where their party is. The shards' saves are stored together in the world's save,
  with the layout they were written under and the whole save the split started from (a
  shard with no save of its own starts there).
- A world opened unsplit, or under another layout, merges its shard saves into one first
  (`mergeShardSaves`): each region's entities from the shard that owned it, each party
  from the shard that holds it, and authored entities keep their ids.
- Regions are the unit, because the world already crosses between regions only through
  portals and ferries: there are no seamless region edges to hand entities across.

## 8. World model

### 8.1 Two layers

| Layer | What | Source | Networked |
|---|---|---|---|
| **Static** | Terrain heights, splat maps, buildings' shells, trees, rocks, nav grid, authored sites | Seed + content/Blender export; rebuilt on every machine | No (hash-verified) |
| **Dynamic** | Characters, items, doors, containers, light sources that can be carried, corpses, quest state | Simulation (ECS) | Yes |

Static objects can become dynamic when the player interacts with them: chopping a
tree spawns logs and patches the nav grid. Doing that sends a small "static override"
record that is saved and replicated like any other state. Trees do this today:
- A party member with an axe (`tool: axe`, a hatchet from the smith or a war axe) can
  *Fell tree* from the right-click menu.
- The tree becomes a stump and two logs, and its trunk cells open in the nav grid.
- The override is the flag `felled:<region>:<prop index>` (`world/felling.ts`). It is
  saved, replicated through the journal, and re-applied whenever that region's static
  world is built, on the host and on every client.

### 8.2 Space & streaming

- Units: metres, Y up. The ground plane is X/Z. Characters are ~1.7 m.
- The world is divided into **regions** (256 m × 256 m, M1's whole map is one region),
  each subdivided into **chunks** (64 m) for rendering and streaming.
- Client streams chunks around the camera focus: hi-detail ring (≤ 1 chunk), low-detail
  ring (impostor trees, merged buildings), beyond = fog/horizon card.
- Server keeps *active* regions (any party within 1 region) at full tick rate and
  *dormant* regions on a coarse schedule simulation (§8.5).

### 8.3 Terrain

- Heightfield at 1 m spacing per region, `Float32`, bilinear queries.
- M1 generates from seeded fBm + rim mountains + flattened village plateau.
- Since M6, heightfields can be **authored in Blender** and exported in the region
  manifest (Float32, base64; §13.2). `export-region` turns the generator into a starting
  point for that.
- Ground layers (`@world/shared` `ground.ts`): grass base plus four weights — dirt path,
  sand, rock, snow. They come from slope, height and path rules, or from a **splat map**
  painted in Blender (manifest `splat`: RGBA bytes, one texel per terrain vertex).
  `export-region` bakes the rules into a splat for painting. The splat is visual only and
  excluded from the world hash, so repainting never desyncs peers.
- Water: a global level per region plus authored water bodies (rivers as spline meshes).
  Shards have no water table; their water is authored on the island (`island.ponds`,
  `island.rivers`). A pond is a carved bowl with its surface just under the lowest point
  of its rim. A river is a polyline resampled every metre. Its level starts at its
  source pond (or 0.35 m under the ground) and only falls downstream, and its banks widen
  with the cut, so a rise in the ground becomes a little valley. With `fall` it runs on to
  the rim and pours off the shard as a curtain into the sky (Oljaer's brook). Water cells
  are blocked in the nav grid, and ponds and rivers are both part of the world hash.

### 8.4 Objects are entities (the U7 rule)

Every item has an `Item` component (`def`, `qty` for the stack, `cond` for condition) and
a location that is one of:

- `Transform { region, x, z, yaw, level? }`: lying around, rendered, pickable.
- `Contained { parent: Entity }`: nested arbitrarily (bag → chest → cart).
- `Equipped { owner: Entity, slot }`.

Containers have `Container { maxWeight, maxBulk }`; a chest's lock (`locked`, `keyId`) is
on its `Usable`.
Weight and volume are enforced, and items have both. Moving an item is a `move item`
command validated for reach (≤ 2 m, line of sight) and capacity.
- **Characters carry by Might:** the limit is 20 + 3 × Might (`carryLimit`). It is
  computed from current Might, so level-ups and effects (an *ox draught*, +4 Might for
  ten minutes) count at once.
  - Over the limit a character is **burdened** (speed × 0.55). Past 1.5 × the limit they
    are **overloaded** (× 0.2) and cannot pick up more (`err.too_heavy`).
  - Volume (bulk 30 per pack) is a hard limit; bags add room but not strength.
  - The paper doll shows *Carrying: load / limit* with the state, and the party bar
    flags burdened members.
- Chests and other containers have fixed limits on both weight and volume.
- **Condition** (`cond`, 0–1; absent means as new) applies to weapons and armour. A weapon
  loses 0.4 % per hit it lands, and each armour piece 0.3 % per hit its wearer takes.
  - Below 50 % the piece is **worn**: −1 to hit with the weapon, −1 defence from the armour.
  - At 0 it is **broken**: a broken weapon fights like a fist, and broken armour gives
    nothing. The owner is told when a piece breaks.
  - Merchants pay by condition (at least a tenth, for the metal). Smiths (`repairs: true`,
    Brannoc's smithy) mend a piece back to new for half the value of the wear.
  - The inventory marks worn (!) and broken (✖) gear, and the tooltip gives the
    percentage.
- Shops buy and sell through a shop window. Merchants keep opening hours, and buy at a
  fraction of the price they sell at.

Usable world objects (doors, levers, beds, ovens, wells, bells) carry a `Usable` component
pointing at a script handler (§12.3). "Double-click to use" is the universal verb, as in U7,
with a radial context menu for alternatives (look, take, talk, use with…).

### 8.5 NPC schedules & off-screen life

- `Schedule { entries: [{ hour, place, activity, roam }] }`. **Implemented in M1** (six
  villagers with homes, workplaces, meals, tavern evenings, bedtimes).
- Places reference authored **sites** or building doors by ID. In M3, activities bind to
  **smart objects** (a bed says "sleep here", an anvil says "work here" with an animation
  and facing).
- Off-screen (dormant region): no path following. On each schedule change the NPC is
  teleported to the target if the trip would be finished by now. When the region wakes,
  everyone is placed consistently. Cost is O(NPCs) per game hour.

### 8.6 Interiors and multi-level

- Buildings are authored as **shell + interior** with floors as separate *levels*.
- Each building has a **roof group** (and upper-floor groups). When a party member is
  inside the building's interior volume, the client fades/cuts away the roof and upper
  floors (dithered alpha to avoid sorting issues). Each `BuildingVisual` keeps its `roof`
  group and a fade uniform for this.
- Houses have **windows**: real openings in the walls, one row per floor, spaced along
  each wall clear of the corners and the door.
  - Each has a frame (mullion, transom, head, sill) and shutters in a colour per house,
    and many have a flower box.
  - The glass is one merged mesh per house that glows warm from inside at night.
  - **Dressing**, deterministic per building: a stone plinth, a timber band under the
    eaves (and between floors), a door frame and step, and outside a bench, a woodpile
    or barrels. The tavern and the smithy get hanging signs.
- Navigation supports multiple **nav layers** (ground, floor 1, cellar) linked by
  stair/ladder/door **portals**. Positions gain a `level` field.
  - A region's `levels` list adds layers over its ground. Each is an ascii map in 1 m
    cells (`.` floor, `#` wall, `=` railing, ` ` open air) at a height above the floor of
    the building it belongs to. Oljaer's tavern has a loft (level 1) up a flight in its
    corner.
  - `Transform.level` (absent = ground) is replicated as `lv` and saved with the entity.
    Placements take a `level`, and a portal's destination can name one, so stairs inside
    a region are portals too.
  - The sim works per **space** (`region#level`, `sim/space.ts`): each space has its own
    nav grid and spatial hash, and pathing, separation, reach, line of sight and dialogue
    range all stay within one space.
  - The client draws a level's floors, inner walls and railings. While the party is below
    a level, inside its building, the level and everything on it hide with the roof.
    Clicks land on the level's floor, and the camera follows the leader's floor height.
- Dungeons are separate regions reached through portals (no seamless caves at first).

### 8.7 The shattered world: cosmos, shards & ferries

The world broke a century ago. What is left are **shards**, islands of rock and soil from
a few metres to a whole city across, each in its own orbit around a **small central sun**
(radius 160 m, at the focus of every orbit) inside one shared blue sky. There is no
planet underneath: beyond a shard's edge is sky, above and below.

**Orbits** (`packages/shared/src/world/cosmos.ts`, data in `content/data/cosmos.yaml`):

- Inertial frame: Y up, the mean orbital plane is XZ, sun at the origin. Each shard has
  Kepler elements `a, e, i, node, peri, m0` (degrees). Positions come from Kepler's
  equation (Newton iterations on the eccentric anomaly); the sun's μ is set by its
  reference orbit (`sun.orbit` 6000 m, `sun.year` 24 days), so the third law holds for
  every shard.
- Neighbouring shards are **co-orbital**: the same `a` (so the same period, no secular
  drift) and the same perihelion longitude (`peri = −node`), differing in `e`, `i` and
  `m0`. Relative to each other they trace small closed loops once a year. The sky
  therefore repeats every 24 days, and a test checks that no two inhabited shards come
  within 98 m of each other over a whole year.
- Far shards (Far Lantern, Emberwild, the Glass Spire) sit on other orbits and are
  specks of light, but are simulated the same way.
- **Vesk Tor** (ROADMAP 2) is the cold mining shard on a wide orbit (a = 6.8 km)
  between Aumen and Far Lantern. It has a 30 h day and high latitude, so long pale
  nights. The Skua (Captain Ysra) flies there from Aumen's docks in 11 h for 200 crowns,
  and Dunmore the harbourmaster sends it back. The region is `climate: cold`:
  - the weather slot that rains elsewhere snows there (`snow`, and `blizzard` for a
    storm);
  - snow lies over the ground except on paths and cliffs;
  - ponds freeze over a flat bed, as walkable ice;
  - only pines grow.

  Two interiors: **the Deep Cut**, a 64 m mine under the Long Quarry (a crater-cut pit)
  with ice crawlers, the Miners' Guild's breakaway crew and a rime shade; and **the
  Guild Vault**, 32 m, with the heart-stone.

**Spin, day and night.** Day and night happen because each shard **turns away from the
sun**. Each shard spins about an axis lying near its local horizontal plane, set by
`spin.latitude` (L_local = (0, sin λ, −cos λ)) and tilted against its orbit normal by
`spin.obliquity`. The sidereal rate is w = 2π(1/P_solar + 1/T_orbit), so `spin.day`
is the *solar* day. Oljaer has a 24 h day; other shards do not.
`localTime(shard, t)` gives the hour from the sun's direction in the shard's frame
(12 − atan2(s·W, s·N)·12/π), and `spin.phase` sets the hour at t = 0.

**Simulation time is per shard.** The world clock (`sim.minutes`) is global. Schedules,
timed placements, shops and Ink's `hour()` use **the local solar hour of the region the
actor is in** (`sim.hourIn(region)`). Aumen's market can be closed while it is morning
on Oljaer.

**Islands.** Overworld regions on a shard use the `shard` generator: an outline
(256 samples of a wobbled radius), relief, a flattened plateau for the settlement, and
`VOID_HEIGHT` (−60 m) outside the outline. The nav grid blocks everything within 1.5 m
of the edge, so parties cannot walk off. A shard has no water table
(waterLevel −1000). Island terrain ignores the per-world seed, so baked proxies
(§10.8) always match.

**Ferries.** Skyships, sailboats with dragon wings, are the only way between shards.
Routes (`content/data/routes.yaml`) name two docks, a fare and the crossing time.
Ink's `sail(route)` external takes the fare from the party, moves it to the
destination dock, advances the world clock by the crossing time and sends a `voyage`
event. The client plays the voyage (§10.8). Authority stays with the host: a voyage is
an ordinary region change.

**Crystals.** Every shard holds a **heart-stone**, a crystal set by the wizards after
the splintering to hold it on its orbit, sized to the shard
(`crystal_small` … `crystal_large`). Some are hidden (Oljaer's is behind the Warden's
hall in the barrow), some are public (Aumen's is the monument in the city plaza). The
orbits are starting to fail. The rubble of three small shards that collided
(`kind: debris`) now drifts near Oljaer; it is the only exception to the no-collision
test.

**Orbital decay and repair.** Orbits change only through **story events** (§12.5),
never on a timer of their own. A `drift` action `{orbit, drift: e, days}` grows a
shard's eccentricity by up to `e`, approaching it with time constant `days` from the
event's moment. The backstory drifts are start events dated before the game begins:
Oljaer +0.012, Aumen +0.003 and Far Lantern +0.01. The period is left alone on
purpose: changing `a` would make neighbours drift apart for good and break the ferry
routes. Changing `e` widens each shard's yearly loop, so it visibly wanders from its
place (Oljaer and Aumen's gap moves by tens of metres) while staying in reach. A
`collide` action `{orbit, collide: target, hours}` drives a shard into another one:
it falls from its orbit onto the contact point on the side it came from (u² easing
over `hours`), then shatters into a tumbling debris field and a dust cloud. Every
orbit is a pure function of content, the clock and the event flags, so the sky costs
no bandwidth. When a crystal is made whole, the replicated flag
`crystal_<shard>_restored = <minute>` makes its drifts settle back over 3 days
(`Cosmos.restore`). Each `Simulation` owns its `Cosmos`, so one world's repair
never moves another world's sky, and clients apply the same flags from the journal.

## 9. Navigation & movement

### 9.1 Why a grid

The sim uses a **1 m walkability grid with 8-way A\*** and greedy line-of-sight string pulling:

- Deterministic and identical on server and client, which allows path preview and debug overlays.
- Trivially **patchable** at runtime: doors open/close, crates pushed, barricades built.
- Matches the item/obstacle granularity of a U7-style world.
- Simple to serialise as part of static overrides.

Recast/Detour (`recast-navigation-js`) remains an option for the client (e.g. smoother
cosmetic paths) but is not used in the authoritative sim.

### 9.2 Improvements

| Need | Approach | Status |
|---|---|---|
| Doors | Cell state `CLOSED` (pathable, not walkable) / `LOCKED` (blocked) / `OPEN`; a door may cover a footprint of cells (`radius`) so wide gates seal their opening. Movement auto-opens unlocked doors on the way and keeps them open while occupied | ✅ |
| Larger maps | **HPA\*** (`world/hpa.ts`): 16 m clusters, one transition per walkable border run, exact intra-cluster costs; paths longer than 48 cells search the abstract graph and refine per hop. Doors/blockers dirty their cluster, which is rebuilt lazily. Tested against flat A* (same reachability, ≤ 1.3× length). Plus the per-tick path budget | ✅ |
| Multi-level | Nav layers within a region (`levels`, spaces `region#level`, §8.6: the tavern loft) and separate regions joined by portals (barrow entrance ↔ crypt exit), each with its own grid | ✅ |
| Dynamic obstacles | Stacked dynamic blocks (crates, carts) over the static grid | ✅ |
| Crowds | `SpatialHash` for separation and interest queries | ✅ |
| Clearance | Lazy Chebyshev distance field to static obstacles; `needFor(radius)` margin cells. Creatures with radius > 0.5 m (the Hollow Warden) path only where they fit, keep off walls and cannot pass 2 m doorways | ✅ |

### 9.3 Formations

The group move command places the leader at the target and members in a staggered V
behind them, aligned with the travel direction, each slot snapped to the nearest
walkable cell (M1). Formations are selectable (V, line, column, wedge, loose), and
right-drag rotates the formation to face the drag direction (BG-style). Group moves
**keep formation**: each member's speed is capped at the slowest member's pace
(`Mover.speedCap`), and any later single order clears the cap.

## 10. Rendering

### 10.1 Pipeline

- `THREE.WebGPURenderer` (WebGPU, falls back to WebGL2 automatically; `?webgl` forces it).
- HDR linear pipeline → ACES filmic tone mapping (AgX under evaluation) → sRGB output.
- Post stack via `THREE.RenderPipeline` + TSL nodes (M7): GTAO, bloom (lanterns, spells),
  depth-of-field for dialogue close-ups, colour grading LUT per region/time of day,
  FXAA/TAA.
  - Grading: `data/grades.yaml` defines looks (village, city, ruin, lantern, crypt,
    temple). Each has settings for day, golden hour and night: lift, gamma, gain,
    contrast, saturation and split toning.
  - The client bakes each setting into a 17³ 3D LUT (`render/lut.ts`). The post chain
    runs `lut3D` on the display-referred image with the region's three LUTs and blends
    them by the sun's height (eased).
  - Regions choose with `grade:`; a region state can change it (ruined Aumen turns
    `ruin`). Dungeons default to `crypt`, the rest to `village`.

### 10.2 Lighting & shadows

- One **sun/moon directional** light driven by the world clock. The shadow frustum
  follows the camera focus (M1). **Cascaded shadow maps** (3 cascades) in M7.
- Hemisphere ambient lerped day ↔ night, plus fog colour matched to sky (M1).
- **Many local lights** (torches, hearths, spells): three.js WebGPU's clustered lighting
  via TSL. Budget: ≤ 64 visible local lights, ≤ 4 shadow-casting point lights (nearest to
  party). Lanterns already light at dusk in M1. The renderer uses `ClusteredLighting`
  (Forward+, 32 px tiles × 24 depth slices; it works on the WebGL2 backend too), and the
  nearest lights are lit from a pool of 24 / 48 / 64 at medium / high / ultra. A game
  that starts at low quality keeps plain forward lights (a pool of 3): at that count
  the cluster pass costs more than it saves, and on CPU rasterizers its shaders stall
  start-up. `?clustered=0|1` overrides either way. The pool fills nearest-first, and its
  first slots cast shadows (512² cube maps): 0 / 1 / 2 / 4 point-light shadows at low /
  medium / high / ultra. Idle slots stop re-rendering their maps.
- Interiors: light probes, so interiors are not flat. *Built at runtime, not in
  Blender* (`render/probe.ts`): one `LightProbeGrid` of 3×2×3 L2 SH probes moves to the
  building the party leader is in and is baked there, capturing hearth and lamp light,
  daylight through the door and the wall colours. It is re-baked each game hour while the
  party stays. Inside, it takes over most of the hemisphere ambient (eased). Baking in the
  engine sees the live lights and time of day, which a Blender bake could not.

### 10.3 Materials

- glTF PBR metal/rough. Shared material library so instances batch.
- Stylised-realistic art direction: slightly saturated, painterly textures, readable
  silhouettes from a high camera angle. Placeholder low-poly flat-shaded in M1.
- Custom TSL materials for terrain (splat blend + triplanar on cliffs + macro variation),
  water (depth fade, normal-map scroll, shore foam), and foliage (wind sway in vertex
  stage).

### 10.4 Terrain & vegetation

- Terrain is a **quadtree** of 32×32-cell node meshes (`TerrainView`). Leaves are 32 m at
  1 m spacing, and each level up doubles the spacing. Each frame a node splits while the
  camera focus is within 1.5× its size. **Skirts** hang from every node edge, so
  neighbours at different levels never show cracks. Dungeons always draw leaves.
  Colour is blended per vertex from the four ground-layer weights (painted splat or
  rules, §8.3), with TSL noise for close-up detail.
- Trees/rocks/props: `InstancedMesh` per prototype part per 64 m chunk, with LOD0/LOD1
  swapped by chunk distance. Authored GLBs from the asset library (§13.2) replace the
  procedural stand-ins whenever `assets/index.json` lists them.
- Beyond 1.8× the LOD distance, trees become **octahedral impostors** (`render/impostor.ts`).
  - Baking: once per prototype, the tree is rendered from 8×8 hemi-octahedral directions
    into albedo and normal atlases (viewport per cell, mip-mapped).
  - Drawing: one instanced quad per tree. The vertex shader picks the cell nearest the
    camera in the tree's yawed frame and orients the quad exactly as that view was baked.
  - Lighting: the fragment shader lights the baked albedo with the baked normal, so
    impostors follow the day cycle.
- Grass: GPU-instanced blades generated in a compute pass around the camera (WebGPU only;
  WebGL2 gets cards). `render/grass.ts`: a toroidal grid of slots (72 m tile, ~26k blades
  at high) follows the focus. When the focus moves a slot, a compute pass gives every slot
  its world cell, with a jitter, turn and height hashed from that cell, ground height from a
  terrain texture and growth from a density map, and fades blades out at the tile's
  edge. The vertex stage adds wind sway. WebGL2 keeps the merged blade cards per chunk
  (`?grass=gpu|cards` overrides).

### 10.5 Characters

- Skinned glTF, one shared humanoid skeleton (Blender rig, Mixamo-compatible bone names
  so animations retarget).
- Modular equipment: armour pieces as skinned meshes bound to the same skeleton,
  swapped at runtime when gear changes (visible equipment is a must).
  - `armourMesh` builds body armour, robes, helms and boots. Each part is fitted to the
    box of the body vertices its bone carries, so it sits on any body, procedural or
    authored.
  - The parts are skinned to the body's `Skeleton`, rigidly or with blended weights: a
    robe's hem and the tassets follow the thighs. One draw per piece.
  - Weapons and shields stay rigid attachments on the hands.
- Animation graph: locomotion blend space (idle/walk/run by speed), upper-body layer for
  actions (attack, cast, use), additive hit reactions, IK foot placement on slopes.
  Every base clip (idle, walk, work, pray, sleep, die) is split into a lower-body action
  (root, hips, legs) and an upper-body action. An attack or cast plays on the upper
  layer only: the base's upper half fades out while it plays and fades back in, in step
  with the legs, when it ends. The walk keeps the legs meanwhile. The hit clip is made
  additive (`makeClipAdditive`) and lies on top of whatever plays.
  Foot IK (`applyFootIk`) runs after the mixer for bipeds within 25 m of the focus: the
  hips drop to the lower foot's ground, then each leg is re-solved as a two-bone chain
  (law of cosines) so both feet meet the terrain. It is undone before the next mixer
  update, so poses never drift.
- Crowd budget: ≤ 60 animated characters on screen. Distant characters animate at reduced
  rate (every 2nd/4th frame).

### 10.6 Tactical readability

- Selection rings, hover rings (M1); path preview line; AoE spell templates as projected
  decals; formation ghost on right-drag.
- **Occlusion:** characters behind walls get a silhouette outline (stencil/depth-test
  pass). Occluding roofs and walls near the camera-to-party line fade with screen-door
  dithering. Each frame, a building whose box the segment from the camera to the focus
  crosses (and which the focus is not inside) fades its roof to 35 % and swaps its
  merged walls to a dithered copy of their material.
- Optional "highlight interactables" key (Tab) outlines usable objects and items.

### 10.7 Quality tiers

`low / medium / high / ultra` presets adjust shadow resolution & cascades, AO, grass
density, view distance, pixel ratio, and animation LOD. Auto-detected from a 3-second
benchmark at first launch.

### 10.8 Sky, shard proxies & voyages

- **Sky dome** (`render/sky.ts`): a TSL gradient from zenith to horizon, continuing
  into a deeper *abyss* below the horizon, since there is sky under the shard too. It
  draws the sun's disc and halo in the direction the cosmos gives in the current
  shard's frame, and stars at night. When the sun is below the local horizon it can
  be seen *beneath the island's edge*. Camera far plane: 5000 m.
- **Proxies.** Every other shard is drawn **at its true position and orientation** in
  the viewer shard's frame (`Cosmos.sky(viewer, t)` → relative position, rotation, sun
  direction). The content build bakes each proxy (`world/proxy.ts`): outline
  (48 angles), 6 rings of heights, houses and tree clumps. The client merges each proxy
  into **one vertex-coloured mesh** (top, rim, rocky underside) and lights it with a
  TSL lambert using *that shard's own* sun direction, so a shard in its night is dark
  in your day. Distance haze is min(0.85, 1 − e^(−d/9000)). Proxies beyond 3800 m are
  pulled in and scaled to keep their angular size inside the far plane. One draw per
  shard.
- **Island rims.** Terrain vertices outside the outline snap onto the rim at every LOD
  (heights sampled just inside), and a rocky underside hangs beneath. The tactical
  camera keeps its focus over the island and can tilt up (middle-drag) to look out at
  the sky and the other shards.
- **Voyage transition** (`render/voyage.ts`, `game.ts`): over 16 s the chase camera
  eases out of the tactical view and follows the ship along a curve in the *origin*
  shard's frame, switches exactly into the *destination* frame at the midpoint (the
  path is continuous in inertial space), and lands at the destination dock, easing
  into the new tactical view. The clock time-lapses across the crossing.
  - The origin scene is dropped once it is out of view (t > 0.18).
  - The destination region is built **one step per frame** during the flight (regions
    are built lazily and checked against the welcome's `regionHashes`).
  - The scene swaps at t ≥ 0.7. If the destination is not ready, the flight holds at
    t = 0.8.
- **Skyship** (`render/skyship.ts`): one merged hull, sail and dragon-prow geometry,
  plus two wing pivots that beat in flight and fold at the mooring.

## 11. Gameplay systems

### 11.1 Party & control

- **Your own leader.** A new player builds a leader on the creation screen (name, class,
  colour, attributes by point-buy: each starts at 10, 8–17, one point a step up to 14
  and two above, 16 points to spend; `rules/build.ts`) and starts alone with the class's
  kit. The host validates the build (§7.7) and falls back to a default one under the
  player's name. The build travels in `hello` and in the replay log.
- **Companions are found in the world.** Brenna (ranger, on Oljaer's path to the wolf
  woods), Aldric (warrior, Rook's tavern, once the cellar is cleared), Corin (priest,
  Aumen's dark monument, later the docks camp) and Selka (mage, Far Lantern, once
  Ithren has named the thief) are NPCs (`companion: true`) recruited in Ink with
  `recruit(cls)`, like Tam and Brisk. A recruit keeps look, attributes and gear, takes
  the party's average level and leaves their schedule behind.
- **At most four**: the leader and three more (`MAX_PARTY`). `dismiss` sends a companion
  away; they wait where they stand with their conversation back and can be asked again.
  The leader never leaves. The party is ordered by when each joined (`owner.joined`).
- **Approval.** Ink's `approve(companion, n)` moves the player flag `approval_<id>`; at
  −5 the companion walks out and `left_<id>` keeps them from rejoining.
- A world can start with the **written company** instead (`start: 'company'`: the four
  of `party.yaml`, whose world placements are then removed): tests, and replays from
  before the change. A companion already in someone's party is never placed again, not
  even by a region-state swap.
- Selection: click, Shift-click, box drag, 1–6 hotkeys, select-all (M1).
- Per-member **AI script presets** (BG-style): *Passive*, *Defend leader*, *Ranged
  support*, *Healer (heal < 40 %)*, *Aggressive*. Editable as small TS rule lists later.
- Party inventory is per character (U7-style) with a shared "party view" UI to drag between.

### 11.2 Combat: real-time with pause

- Built on **rounds** of 6 game seconds, subdivided into an initiative order; actions take
  a number of *segments*. That gives BG's feel: real-time motion, discrete action cadence.
- Pause (solo) / tactical slow-mo (co-op) at any time; orders are queued per member:
  Shift-click (or Shift-drag) adds a move after the current one (`mover.queue`, up to 16
  waypoints), and a plain order replaces the queue.
- Auto-pause options: enemy sighted, member low HP, spell finished, round end.
  Each is a per-player switch in Options (the `options` command), and the sim emits an
  event for each: `sighted`, `lowhp` (a member drops below 30 % HP), `spelldone` (a
  spell or ability goes off), `round` (a round ends during a fight). Solo hosts pause on
  the ones the player turned on.
- Rounds: at every 6 s boundary each fighter rolls **initiative** (d6 + weapon speed ÷ 3 −
  Finesse modifier, a segment 0–9), and their next action waits for that segment of
  the round. Within the round, actions take their weapon's or ability's segments.
- Deterministic resolution in `rules/` using the sim's seeded RNG; all rolls logged to a
  combat log the UI displays.
- **Status effects** (ROADMAP 4) are data in `effects.yaml`. Beside the modifiers
  (attack, defense, damage, Might, speed, regen) an effect can carry **stun** (the
  fighter loses its actions, and its next action waits for the stun to end), **fear**
  (it runs from whoever frightened it), **taunt** (it fights whoever taunted it) and
  **harmful** (what Cleanse removes, and what monsters don't re-apply on a target that
  already has it). Each active effect remembers its source. The effects: poisoned,
  burning and bleeding (damage over time), stunned, snared, chilled and frostbitten
  (slow), feared, taunted, and the good ones: blessed, warded, evasive, sheltered. A
  coloured ring at the fighter's feet shows the strongest status.
- **Enemy roles.** Each creature has a `role` and the AI plays it:
  - *brute* (default): closes in on the nearest foe, or on whoever hit it last.
  - *caster*: keeps 4 m away, casts when a spell is ready and the target in range,
    holds its ground while spells cool down.
  - *flanker*: goes for the soft target. Targets are scored by distance, armour
    (defense) and missing HP, so the mage behind the warrior wins over the warrior.
  - *skirmisher*: below 35 % HP runs for 6 s, then returns.
  - *support*: heals or wards a hurt ally within 10 m before it attacks.
  - *swarm*: when one is struck, its packmates within 10 m join the fight.
  Any role lets a cast finish, obeys a taunt, and leashes home past 30 m.
  Creatures also carry `tags` (undead), which abilities can target with `only`.
- **Abilities that shape the field:** `blink` (teleport to a point), `leap` (jump back
  from the nearest foe), `chain` (jumps to more foes within 5 m), `wall` (raises a line of
  ice blocks, usables that block movement, which melt after `wallSeconds`; a cell anyone
  stands on is left open), `cleanse`, and point-targeted area effects (taunt, turn undead,
  firebomb). The class kits gain three each: warrior taunt, shield bash and second wind;
  ranger poison arrow, snare and disengage; priest cleanse, turn undead and sanctuary;
  mage chain spark, blink and ice wall. Monster abilities: frost bolt, mend, dark ward,
  venom bite and firebomb.
- **Terrain:** outdoors, an attacker standing 1.5 m or more above its target gets +1 to
  hit. A ranged attack whose line passes a blocked cell (a wall, a rock, a crate) near
  the target does half damage: the target is in cover.
- **Bestiary** (ROADMAP 4): bone priest (support, crypt), looter and looter slinger
  (skirmisher and flanker), ice crawler (swarm), rime shade (caster), and the Miners'
  Guild's enforcer (brute with shield bash), sapper (flanker with firebombs) and medic
  (support). These last five are for Vesk Tor (ROADMAP 2). Existing creatures got roles:
  wolves and rats swarm, bandits skirmish, bandit archers flank, skeleton archers cast.

### 11.3 Rules module

A pure, swappable module (`packages/shared/src/rules/`, M5):

- Six attributes, derived stats, skills, levels, classes-as-templates, feats/talents.
  Talents (`data/talents.yaml`) are permanent perks (attack, defense, damage, hit
  points, skill ranks), shown on the character sheet. Each class offers a **choice of
  two** at levels 2, 4, 6 and 8 (`classes.yaml` `choices`); an open choice waits on the
  character (`picks`, a badge on the portrait) until the player takes one
  (`learnTalent`, earliest level first). Every level also brings a **skill point**
  (`trainSkill`: +1 rank, at most level/2 + 2).
- The level cap is **10** (`MAX_LEVEL`); XP to reach level *n* is 40·n·(n−1) (2240 for level 8), shared among the party, so the
  main story, worth a few thousand XP for a party of four, ends around level 8.
- `check(actor, skill, difficulty)`, `attack(attacker, defender, weapon)`,
  `applyEffect(target, effect)`; effects are data (duration, stacking, modifiers). Each
  also takes the random stream (or, for effects, the time), so the module stays pure.
- **License note:** use an original ruleset or the SRD 5.1 (CC-BY-4.0) with attribution.
  Do not reuse proprietary rules text or names from specific commercial games.

### 11.4 Dialogue

- **Ink** for branching scripts, one `.ink` file per NPC or conversation cluster.
- **Keyword layer** (U7-style): every NPC has a topic table `{ keyword → knot }`. Learned
  keywords are kept per player (`keywords`, saved with the player) and shared across all
  NPCs. Topics the
  party has *learned* appear as clickable words; others can be
  typed. Ink scripts can `~ learn("bandits")`.
- Dialogue runs server-side (authoritative quest flags); the client renders text and
  choices. In co-op, the conversing player chooses, and others can watch and vote:
  players whose leader is within 12 m see the conversation as it goes (marked
  *watching*, without the topic list). Their choice buttons cast votes, the talker sees
  the tally on each choice, and votes reset with every new set of choices.
- Bark system for ambient one-liners triggered by schedule/activity/context.

### 11.5 Quests, flags & journal

- Global and per-player flag stores (`int | bool | string`), readable from Ink and scripts
  (`flag`/`setFlag`, `pflag`/`setPflag` in Ink; `flag`, `playerFlag`, `setPlayerFlag` in
  scripts). Per-player flags are saved with the player and replicated in their journal.
- Quests as data: stages, conditions, rewards; the journal auto-writes entries from stage
  text. No mandatory quest markers. Hints come from dialogue and the journal (Ultima spirit),
  with an accessibility option to show markers.
- Quests are `main` (the Story tab) or side quests (the Side quests tab). Finished quests of
  either kind sit under Completed, folded to their title until clicked.
- **Story conditions** (ROADMAP 3). A `when` condition is a flag (set, or equal to
  `value`), and/or a quest at `stage` or further (or `complete`), and `not` inverts it. It
  can gate a bark line, a schedule entry or a line of shop stock; `conditionHolds` in
  `sim/story.ts` checks it.
  - A line whose condition holds is said 60 % of the time, so NPCs talk about a deed the
    party has done.
  - While any conditional schedule entry holds, the NPC follows only those entries, which
    makes a whole second routine. For example, Aumen's survivors queue at the dock in the
    morning and line up for soup at noon once `q_ruin` is done.
  - Conditional stock appears as soon as its condition holds.
- **Faction reputation.** A faction can name a `reputation` flag. Ink reads it with
  `rep(faction)` and moves it with `addRep(faction, n)`; each change is announced. Vesk Tor's
  strike moves `rep_guild` and `rep_refugees`.
- **Escorts.** Ink `follow(def, on)` makes the nearest creature of that def follow the party
  leader, or stop and go back to its routine. `near(def, m)` checks whether one is close to
  the speaker.
- **Side quests** (ROADMAP 3), two or three per settlement, each with a headless run in
  `sidequests.test.ts`:

  | Where | Quest | Shape |
  |---|---|---|
  | Oljaer | The Lost Lamb (Tam) | Escort the lamb home from the wolf woods |
  | Oljaer | The Miller's Wheel (Edda) | Lever puzzle: three sluices; the outer two up and the middle one down |
  | Oljaer | The Fishing Contest (Rook) | Fish the pond for two trout; a ghost carp, which bites only at night, wins first prize |
  | Aumen (ruin) | Under the Rubble (Nell) | Timed: clear three rubble heaps within two hours (story event `trapped_timeout`) |
  | Aumen (ruin) | The Burnt Quarter (Odric) | Kill three looters in the burnt streets |
  | Aumen (ruin) | Tovin's List | A chain: a witness, a locket by the crater, and Bel alive on Vesk Tor |
  | Far Lantern | The Lens Gear (Ithren) | Crafting: cast a brass gear at a forge |
  | Far Lantern | The Night Round (Ithren) | Light four lamps between 20:00 and 02:00 local time |
  | Vesk Tor | The Strike (Orrin / Vane) | Pick a side: reputation moves, and the refugee outcome adds furred cloaks to Marra's stock |
  | Vesk Tor | The Crawler Nest (Tesk) | Kill five ice crawlers in the Deep Cut |

### 11.6 Interaction verbs

`look`, `use` (double-click), `take`, `drop`, `give`, `talk`, `attack`, `cast`, `lockpick`,
`push`. Each maps to a command and, server-side, to a handler chosen by the target's
components and scripts.

- `push` moves a pushable thing one cell along the main axis away from the pusher. A crate
  pushed against another crate climbs on top (`usable.stack`, up to 3 high, saved and
  replicated), and a crate with another on it won't budge.
- A usable with `reach: n` (a high window) can only be used while a stack of n crates stands
  within 1.8 m of it. The example from §1 is in Oljaer: the loft window behind the tavern
  opens onto the loft (nav level 1), and the two yard crates stack beneath it.

### 11.7 Economy, crafting, survival-lite

- Shops with schedules (open hours) and per-merchant stock that restocks over time:
  each game day every listed line refills to its listed quantity, while goods the party
  sold the merchant stay on the shelf.
- A merchant with the shop window open stays at the counter while the party stands
  within 6 m. Without that, they would roam off or walk to their next hour's place and
  buys would fail for lack of reach. The wait ends when the shop's hours end or after
  three minutes.
- Simple crafting from world objects (flour + water at an oven → bread) via recipes on
  usable objects.
- Food matters lightly (well-fed buff, not starvation micromanagement); configurable per
  world.

## 12. Content, data & scripting

### 12.1 Data files

- `/content/**/*.yaml`: items, NPC definitions, schedules, shops, loot tables, quests,
  spells. Each file validated against a **Zod** schema at build time. On start the
  server checks the compiled bundle again (schema, cross-references, and that the hash
  still matches the contents) and refuses to run on a stale or edited one.
- Stable string IDs (`bread`, `npc_edda`, `q_mill`). Never numeric IDs in content.
- Content is compiled into a single versioned bundle (`content-<hash>.json`) that both
  server and client load. The server loads `dist/content-<hash>.json` and checks that the
  contents hash to the name; the client imports the same bytes (`dist/bundle.json`). The hash is part of `welcome`, and a
  client whose bundle differs refuses the session (static-world verification).

### 12.2 Localisation

All player-facing text goes through string keys (`ui.export_party`, `item.long_sword`,
`msg.sold`) with
`/content/locale/<lang>.yaml`. Ink files are per-locale. M1 hard-codes English names.

- Stories live in `dialogue/<lang>/<id>.ink`. A player hears their own language and falls
  back to English. A translation must answer exactly the English story's topics (the
  content build checks this), because the topic table and saved Ink state are shared.
- Keyword markup is `[[id]]` or `[[id=shown word]]`: the id is what the party learns, the
  word is what the player sees. Topic buttons and the journal show `kw.<id>` from the
  locale file, and a typed word matches a topic by its id or its name in the player's
  language (case and accents folded, ß → ss).
- German so far: the whole UI, all topic names, and Edda's dialogue
  (`dialogue/de/edda.ink`). The other stories fall back to English.

### 12.3 Scripting

- Content scripts are **TypeScript modules** in `/content/scripts`, compiled with the
  rest, executed only by the host. Example handler signature:
  `export function onUse(ctx: ScriptContext, self: Entity, user: Entity): void`.
- `ScriptContext` exposes a **narrow API** (spawn, move item, set flag, start dialogue,
  play effect, schedule callback). Scripts never touch the ECS directly, which keeps them
  replicable and save-safe.
- **Modding:** scripts load from user packs inside a QuickJS-WASM sandbox with the same
  API (`sim/mods.ts`, `loadMods`).
  - A pack is plain JavaScript that calls `register(id, (ctx, args) => …)`. A built-in id
    is replaced, and `ctx.base(args)` still reaches the original; new ids are reached
    through `ctx.after`.
  - The sandbox has no clock, `Math.random`, network or host globals; `ctx.rng()` is the
    world's stream, so hosts stay deterministic.
  - Each pack gets a 16 MiB heap and an instruction budget: a runaway call is stopped
    after about 50 ms and falls back to the built-in.
  - The server loads every `*.js` in `MODS_DIR`. QuickJS (about 0.5 MB of WASM) is
    fetched only when a pack is present.

### 12.4 Setting & story

**Backstory.** A century ago a magical catastrophe, *the splintering*, broke the world
into shards. Every wizard alive worked together to sink a crystal into each shard,
fixing the shards on stable orbits around the small sun. That has held ever since.

**No compass.** The shards drift round a sun, so nobody says "north". Directions
are given by landmarks: past the chapel, the hill above the mill, the woods below the
barrow hill, the pond past the tavern, the Ropewalk quarter, the lower face. A content
test rejects compass words in player-facing text.

**Inciting situation.** Lately the orbits have begun to fail, and several small,
uninhabited shards have collided. Something is wrong with the stabilization. The
player's party wakes on **Oljaer**, a small village shard, and first has to find a way
off it: Captain Maelis's skyship *Wyrmwind*, for a 150-gold fare (`q_passage`).

**The main thread (`q_shadow`, "The Thief of Light").** Someone is draining the
shards' crystals and is always **one step ahead**. On every shard the player reaches,
the culprit has *just* been there. Each shard's quests revolve around the drained
crystal, **clues** and **witnesses**, and each witness adds a little to who the thief
is and why. The rule for writing them:

1. The crystal is found drained (`crystal_<shard>_seen`), which teaches the
   `stranger` keyword.
2. Two or three locals each saw one thing: an appearance, a habit, a purchase, a slip
   of the tongue (`w_<npc>` flags). Nobody has the whole picture.
3. One witness gives the next destination (`trail_<shard>`), usually someone at the
   docks.

| Shard | Crystal | Witnesses | Learned |
|---|---|---|---|
| Oljaer | Hidden behind the Warden's hall in the barrow; drained, which is why the Warden woke | Tam (a small hooded figure off the barrow hill at dawn, a violet light in her hands); Rook (a young girl in a hood, paying in Aumen silver, coughing, curious about the Warden's stone); Maelis (flew her to Aumen; "tell no one I came home") | She is young, from Aumen, and ill or close to someone who is |
| Aumen | The plaza monument, four times a man's height; dark for four nights | The monument guard (saw her drain it with her hands); Saffa (sold her every remedy for the wasting sickness, paid in raw crystal); Odric (the ledger: "S. Vey", to Far Lantern) | Her name, her purpose (a cure), the next shard |
| Vesk Tor (ROADMAP 2, `q_vesk`) | In the Miners' Guild vault inside the mountain, behind an iron door | Harrow Vane, the guild master (nobody has been in since the assay); Pip, a refugee child from Aumen (saw the grey lady go up with the guard at night); Ketter, the vault guard (bribed with a crystal chip, owns up once Pip has told, and opens the vault) | For once the party can arrive first. Odric's ledger has her booked on the Skua, paid ahead. If the vault is entered before Sefa has been met at the bedside, she is at the heart-stone mid-drain; she cannot be beaten there and vanishes at 80 % (`yieldAt`), leaving it half-lit. She remembers it at the bedside. Later, the stone is dark |
| Far Lantern | At the foot of the Lantern, the wizards' tower; the first she drained (her own home's), tear-streaked | Hesk (flew her out, satchel held "like a baby"); Ithren the lamplighter (who she is: Sefa Vey, daughter of Corvin Vey, the last wizard); Sefa herself | The motive, the wasting, and that crystal-light only feeds it |

**The reveal (Far Lantern, `q_shadow` 60–80).** The thief is a **young sorceress**,
Sefa Vey. She drains the crystals to save her **dying father**, Corvin Vey, the
youngest of the wizards who set the crystals and the last one alive. Every wizard
bound a thread of himself into his crystal, and over a century the threads pulled them
thin: *the wasting*. Crystal-light eases it for a day and feeds it for a week, so she
has to keep stealing. She is not cruel, only desperate, and she knows about the
collisions. The player learns her motive from witnesses before meeting her at her
father's bedside.

**The finale (`q_cure`, "A Cure Without Light").** Ithren gives the wizards' own
alternative: *cut the thread instead of feeding it*. The cure needs three things, each
of which sends the player back across the shards they have visited:

- **Starglass dew** from the Lantern's lens, which forms only between 22:00 and 04:00
  *Far Lantern time* (local solar time matters).
- **Heartsease**: Saffa in Aumen kept one root back from the crate Sefa bought.
- **The Warden's ash** from his urn in Oljaer's barrow. The Warden was one of the
  wizards, and the urn opens only once he is laid to rest.

Sefa brews the cure, Corvin recovers, and she sends the stolen light home to its
crystals. Every drained crystal is restored and the orbits settle (§8.7).

**The choice and the three endings (ROADMAP 1).** At the bedside (`q_shadow` 80) Sefa
asks what the party means to do, and the answer is final (flag `sefa_choice`):

- **help** her: the cure above. It ends in `ending_help` and the cutscene
  `epilogue_help`.
- **force** the light from her: she runs for the Lantern and fights on the green
  (creature `sefa_fury`, a caster with frost bolt and dark ward, `q_shadow` 85). At 30 %
  HP she yields instead of dying (`CreatureDef.yieldAt` and `onYield`, whose script runs
  from the timer queue). She drops her satchel and flees into the drift, and without the
  light Corvin dies. Using the satchel pours the light back into the crystals
  (`q_shadow` 95, `ending_confront`, cutscene `epilogue_confront`). Sefa is never killed.
- **leave** her to it: the bad ending. The story events `sky_fails_1..3` loosen Far
  Lantern's orbit and drive the Needle, a splinter on the Lantern's ward, into the
  shard over six hours. The cutscene `lantern_falls` is not skippable. Far Lantern
  takes the region state `fallen` (a crater where the tower, the house and the green
  stood, only the pier left), and `ending_fallen` is set.

`q_epilogue` follows the two good endings (stage 10 or 20): a walk through the changed
world in which Tam, Rook, Maelis, Saffa and Ithren each have an `epilogue` knot gated
on the ending. Telling Ithren closes it (100). The bad ending is stage 30, complete at
once. The client's **ending screen** shows the party, the days taken and the choices
made (Sefa, the cellar rats, Aumen's fall, the companions, side quests completed). It
appears when the epilogue completes during play, with "Play on", or whenever a world
where Far Lantern fell is entered, with the way back to the menu and its saves.
*Next:* more shards between Aumen and Far Lantern with their own witness legs.

**The fall of Aumen (`q_ruin`, "The Bound Rock").** Finding Sefa at her father's bedside
(`q_shadow` 80) is the moment her draining costs a city. The Anvil, a dead rock held by
the same old ward, slips its hold and falls into Aumen's east quarter over eight hours.
The player watches it from wherever they stand, in the cutscene `anvil_falls` (§12.5).
Aumen becomes a ruin: a crater, burnt-out shells, rubble in the streets, and the
survivors camped at the docks, where the ferries still land and Saffa still has her
heartsease, so the finale stays reachable. Tovin, the city archivist, is writing down
who got out. At the bottom of the crater the impact has opened **the Deeps**,
wizard-cut tunnels a century old, and below them **the Founders' Temple** in the belly
of the shard. There the Concord's tablet says what the binding was: every heart-stone
holds every other, and *what is drawn from one is drawn from all*. The thief is pulling
down the whole sky, not just one shard.

### 12.5 Story events, cutscenes and region states

Spectacle in the world is scripted from the story, not simulated. Three kinds of content
work together:

- **Story events** (`data/events.yaml`): `{id, when, delay, actions}`. `when` is
  `{start: true}`, `{quest, stage}` and/or `{flag}`. An event fires once, the first time
  its condition holds, and stamps the replicated flag `event_<id>` with the game minute
  (start events use 0). Its actions follow `delay` minutes later:
  - `orbit … drift` and `orbit … collide`: computed by every `Cosmos` from the flag
    (§8.7), so host and clients agree without extra messages;
  - `region … state`: puts a region into another state (below);
  - `flag`, `message`, `script`;
  - `cutscene`: sends `{t: 'cutscene', id}` to every player.

  The host stamps `event_<id>_done` once the actions have run, so a save never runs
  them twice. Events chain through their flags: `aumen_struck` waits on
  `event_anvil_loosed`.
- **Cutscenes** (`data/cutscenes.yaml`): a list of shots, each `{dur, text, speaker,
  look, sky, shake, flash, fade, sound}`. A `look` shot moves the tactical camera. A
  `sky` shot `{watch, event, from, to, fov}` stands the camera at the rim of the
  viewer's own shard, turns it to the watched shard through a narrow lens (widened to
  frame the shard and its surroundings), and time-lapses the cosmos from `from` to `to`
  minutes after the event's actions began. The client keeps that virtual time apart
  from the world clock, so the impact plays the same in every viewer's sky and the
  real world isn't skipped ahead. The overlay has letterbox bars, captions, fades, a
  flash and a Skip button (Esc/Space). The world pauses while a solo player watches;
  in co-op it runs on. Cutscenes play on the wall clock, so a slow frame never
  stretches one.
- **Region states** (`regions/states/<region>.<state>.yaml`): a whole region
  definition with `replaces` and `state`. While the flag `region_<id>` names the
  state, it takes over the region's id, so portals, saves and ferry routes still
  resolve. `setRegionState`:
  1. rebuilds the static world from the state's definition (seed and generation as
     ever, so every client builds the same terrain, verified by hash);
  2. destroys the old state's unowned entities and places the new state's content;
  3. moves any party caught there to the state's spawn.

  Clients rebuild the region when the flag changes, after any cutscene. The sky swaps
  the shard's proxy for the baked `<shard>@<state>` proxy once the impact has
  happened. On load, `rebuildRegionStates` builds each region in the state its flag
  names before entities are restored.

  Islands gained two fields for this:
  - `craters [{x, z, r, depth}]`: a bowl with a thrown-up rim, no houses inside;
  - `ruin`: the share of town houses left as roofless, soot-dark shells.

  The ruin roll is a hash of the lot, not the town's random stream, so the intact
  town is bit-identical and survivors stand where they stood.

Placement ids are global (saves and scripts name entities by them), so the content
build rejects an id used twice across all regions and states.

## 13. Blender asset pipeline

### 13.1 Conventions

- One `.blend` per asset family (`props_village.blend`, `char_human.blend`) plus
  **level files** per region (`region_oljaer.blend`) that *link* assets.
  - The asset factory writes the family files to `assets/blend/`: each asset is a
    collection marked as a Blender asset, with its baked textures packed in.
  - `tools/blender/make_level.py` imports a region manifest and makes every prop of a
    family kind an instance of that asset's collection. The collection is linked, with
    a path relative to the level file, not copied.
  - `tools/blender/test_level.sh`, run in CI after the asset build, builds
    `region_oljaer.blend` and checks it after reloading: 1099 props, all linked
    instances that evaluate. It then exports the manifest unchanged.
- Scale 1 unit = 1 m, +Z up in Blender (exporter converts to +Y up), origins at the base.
- Collections: `LOD0`, `LOD1`, `COL` (simple collision boxes), `NAV_BLOCK`, `ROOF`,
  `FLOOR_1`…, `INTERIOR_VOLUME`.
- **Custom properties** on objects drive engine data:
  - `entity = "npc.edda_miller"`: spawn a dynamic entity from content defs.
  - `site = "forge"`: register a named site.
  - `usable = "door"`, `container = "chest_small"`, `light = "torch"`.
  - `nav = "block" | "walk" | "door"`.

### 13.2 Tooling

- `tools/blender/world_export.py` (Blender 4.2+ add-on, sidebar → *Thornwick*; also
  usable headless with `blender -b file.blend -P world_export.py`). Collections
  `Terrain`, `Props`, `NavBlocks`, `Models`:
  1. Ray-casts the terrain meshes on a 1 m grid → Float32 heightfield (base64).
  2. Props (custom property `kind`, optional `radius` for nav blocking), nav-block
     bounding boxes, and set-piece models (each exported as GLB at the origin; the
     placement goes into the manifest).
  3. Writes `packages/content/regions/<id>.manifest.json`; a region YAML uses it with
     `generator: manifest`. **Import** loads a manifest back for editing.
  4. The §13.1 conventions are honoured as written:
     - Custom properties on any object are markers, not exported as props:
       - `entity` (`npc.x`, `creature.x`, `item.x`);
       - `site`;
       - `usable` (`def` overrides its model) and `container`;
       - `light` (`torch`, `lantern`, `brazier`, `candle`, `crystal`; `always`);
       - `nav` (`block` / `walk` / `door`).

       The content build folds them into the region's placements (ids
       `<region>_<object>`), sites, lights and nav overrides (`world/markers.ts`).
     - `LOD0` holds set pieces like `Models`. In `LOD1`, a twin named `<name>_lod1` is
       exported as `<name>.lod1.glb`. The pipeline uses it instead of simplifying, and the
       client switches to it at 60 m.
     - `COL` boxes block nav and sight and keep the camera out (§3). `NAV_BLOCK` is
       `NavBlocks`.
     - `ROOF` and `FLOOR_<n>` set pieces hide while the party is in an `INTERIOR_VOLUME`
       box under them.
     - Import brings every marker and collection back. The headless test
       (`tools/blender/test_addon.sh`, run in CI) places one of each, exports, re-imports, exports again and
       checks the result from the Node side.
- `npm run export-region -- valley` bakes a procedural region into a manifest (the
  starting point for hand-authoring it in Blender). A test proves the round trip: a
  baked valley rebuilds through the manifest loader to identical heights, props and nav.
- `npm run pipeline` (`tools/pipeline/optimize.ts`, gltf-transform + meshoptimizer):
  dedup → instance → flatten → join → weld → simplify → resample → prune → meshopt
  (reorder, quantize, `EXT_meshopt_compression`), writing `<name>.glb` and a 25 %
  `<name>.lod1.glb` to `apps/client/public/assets/`. Textures become **KTX2/Basis**
  (`KHR_texture_basisu`, via `ktx2-encoder`): UASTC + RDO for normal maps, ETC1S for colour,
  full mip chains. Skinned models keep their node hierarchy. `index.json` lists every
  optimized model. `--check` fails when a model breaks its budget (20 k triangles / 1.5 MB).
- **Asset factory** (`tools/blender/build_assets.py`, headless Blender 4.5 in the `blender`
  compose service; `docker compose --profile tools run --rm blender`). It models assets
  procedurally with modifiers (Skin, Subdivision, Displace, Decimate). It bakes in Cycles:
  bark and stone albedo, a high-to-low-poly normal map for rocks, and ambient occlusion
  into character vertex colours. It rigs characters and exports GLB to `assets/models/`
  (gitignored; the optimized outputs in `public/assets` are committed).
  `preview.py` renders check images, and `tools/pipeline/inspect.ts` dumps GLB structure.
  Outputs: oak, pine, rock, `character_human`, `character_skeleton`.
- Client asset library (`render/assets.ts`): GLTFLoader with MeshoptDecoder and
  KTX2Loader. A vite plugin copies three's Basis transcoder into `public/basis`. The
  library is preloaded once, before the first world is built. `?assets=off` forces the
  procedural look.
- Splat painting: Import gives the terrain a float `Splat` colour attribute
  (R path, G sand, B rock, A snow) to paint in Vertex Paint. On export it is sampled at
  every ray hit and blended across the hit polygon's vertices.
- Dev: `content` compose service rebuilds the bundle on YAML/Ink/locale changes; the
  server and Vite reload.

### 13.3 Characters & animation

- Shared clip vocabulary (`idle`, `walk`, `run`, `attack`, `cast`, `hit`, `die`, `sleep`,
  `work`, `pray`) played through `THREE.AnimationMixer` with cross-fades and one-shots.
- The reference setting uses **procedural rigs** (human, skeleton, wolf). Joints are
  `THREE.Bone`s, and all parts are merged into one rigidly weighted `SkinnedMesh` with vertex
  colours, so a character is one draw call per pass.
- **Authored characters** (`character_<model>.glb` from the asset factory) take precedence.
  - Smooth Skin-modifier bodies, weighted per limb segment and blended at the joints.
  - Bones carry the procedural joint names and positions. Every bone points straight up
    with roll 0, so glTF rest rotations are identity and the same clips, equipment
    attachments and ghost silhouettes apply unchanged.
  - A `_TINT` vertex attribute marks the torso (1, armour or character colour) and the
    legs (0.5, character colour); a TSL node does the recolour.
  - Clips inside a GLB override the built-in ones by name.
- Root motion is *not* used. The sim moves characters, and animation speed matches velocity.
  Above 4.6 m/s a character plays `run` instead of `walk`.

### 13.4 Authored bodies, creatures and props (ROADMAP 8) ✅

- **One set of clips.** The keyframes live in `apps/client/src/render/clipdata.ts`.
  `tools/blender/export_clips.ts` writes them to `tools/blender/clips.json`, and
  `build_assets.py` bakes them into every rig as Blender actions (NLA tracks, exported in
  ACTIONS mode, keyed channels only). The GLB and the procedural fallback therefore
  animate identically. A test fails if `clips.json` falls behind `clipdata.ts`.
- **Parametric bodies.** `rig_layout(height, build)` places the joints, and
  `body_graph(skeleton, height, build)` grows the Skin-modifier body. Variants:
  - `human` and `skeleton`;
  - `warden`: taller and broader, with pauldrons, a breastplate and a spiked crown;
  - `shade`: a hooded robe.
- **Sockets.** Each body also carries non-deforming `socket_handR|handL|head|spine|hips`
  bones at those joints. The client hangs weapons, shields and armour on a socket when the
  body has one, else on the joint itself.
- **Creatures.** `creature_wolf`, `creature_rat` and `creature_crawler` are skinned
  quadrupeds (joints `body`, `head`, `tail`, `legFL…legBR`) with the quadruped clips.
  - The hollow warden uses `warden` and the rime shade `shade`; both crawlers use
    `crawler`.
  - Without their GLBs, warden and shade fall back to the procedural skeleton and the
    crawler to the wolf rig.
- **Props.** A usable or ground item whose def has a `prop_<def>.glb` draws that instead
  of the procedural shape. This covers the mine cart, rails and ore at the Deep Cut, the
  lens gear, and the refugee tents at Vesk Tor and in the Aumen camp.
- **Building kits.** There is one kit per culture: `kit_timber` (Oljaer), `kit_stone`
  (Aumen), `kit_plaster` (Far Lantern) and `kit_ice` (Vesk Tor). A region's `culture`
  field picks the kit (the default is ice on a cold shard, otherwise timber).
  - So far the kits supply the corner posts (scaled to wall height) and the door lintels.
  - Walls, windows and roofs are still generated to fit each house's footprint.
- **Portraits.** `--portraits` renders a 128 px Cycles head shot of each class from the
  human body. The pipeline copies them to `assets/portraits/`, and the creation screen
  shows the chosen class's portrait.
- **Budgets.** `npm run pipeline -- --check` applies per-kind limits:
  - characters: 12k triangles, 400 KB;
  - creatures: 8k triangles, 300 KB;
  - props: 4k triangles, 200 KB;
  - kits: 3k triangles, 150 KB;
  - everything else: 20k triangles, 1.5 MB;
  - a LOD1 over 500 triangles may keep at most 70 % of them.

  The index records each rig's clips, and the pipeline tests check every shipped model
  against these limits.
- **Lineup.** `BENCH_LINEUP=1 tools/gpu/bench.sh` stands one of each body by the Vesk Tor
  mine carts on the real GPU and saves `lineup.png`.

## 14. Tools & editor

1. **Debug overlays** ✅ F3 nav grid, path preview line, AoE preview, formation ghosts.
2. **Dev console** ✅ (`` ` ``): `give`, `spawn`, `tp`, `time`, `flag`, `quest`, `heal`,
   `kill`, `god`, `export`, `quality`, `nav`, `fps`. Console commands are privileged `dev`
   Commands; hosts without dev mode reject them.
3. **In-engine editor** ✅ (F1, dev mode): palette of creatures/items to place, select /
   move / delete, nav paint (block/clear), NPC schedule editor, region export. The dev
   server's `POST /api/dev/region` writes placements, nav overrides and schedules back into
   `regions/<id>.yaml` / `data/creatures.yaml` (YAML document API, so comments survive).
   Blender stays the source of truth for static geometry.
4. **Replay viewer** ✅ Esc menu → *Replay ⤓* downloads the command log; main menu →
   *Replay…* plays it back in the worker at 0.5–4× speed. Replays reproduce the state hash.

## 15. UI & input

- DOM overlay above the canvas. **Preact + @preact/signals** from M2 binding to a reactive
  view of `ClientWorld`. Windows are draggable (inventory bags open as separate windows, as
  in U7), with a parchment/wood theme in CSS.
- Screens: HUD (party portraits, clock, combat log), inventory/paper doll, container
  windows, dialogue panel (portrait + text + keywords), journal, map (auto-mapped
  fog-of-war), spellbook, options.
- **Input mapping** layer: actions → bindings, rebindable. Keyboard and mouse, and a
  **gamepad** (standard mapping) with a cursor-free *soft-lock* mode (`input/gamepad.ts`):
  - the camera's focus is the cursor;
  - the nearest interactable thing is locked on, highlighted and named, and the D-pad
    cycles the lock;
  - A does what a left click would, or moves the selection to the focus if nothing is
    locked;
  - left stick pans, right stick turns and zooms;
  - B backs out (Esc), X opens the context menu, Y the inventory;
  - LB/RB step through the party, LT selects all, RT pauses;
  - while a window is open, the D-pad walks its buttons and A presses.

  The last device used owns the hover.
- **Camera follow:** a move order makes the view follow the character that leads it; any
  pan (keys, stick, two-finger drag, a map or portrait glide) lets go, and *recenter* (C, or
  the ⌖ HUD button) follows the last character moved again. Zooming keeps following.
- **Touch:** a tap is a left click and one finger drags a selection box; two fingers pinch
  to zoom and, once the point between them has moved 20 px, drag the map. Lifting the
  fingers after a gesture does nothing else. The page itself never pinch-zooms
  (`touch-action`); a trackpad pinch (Ctrl+wheel) zooms the view.
- **Phones and tablets** (ROADMAP 7; `input/touch.ts`, `mobile.ts`):
  - **Long press.** A finger held 450 ms with less than 10 px of travel opens the
    right-click context menu, with a short vibration where supported. Lifting it then
    does not click. Event timestamps, not timer order, decide whether it was really held.
  - **Pause.** A quick two-finger tap (under 320 ms, still, no pinch) pauses or resumes,
    alongside the HUD button.
  - **Items.** A finger drag moves an item as a ghost and drops it on the nearest
    `data-drop` element: a pack, a bag, an equipment slot, a member's tab or portrait, or
    the ground. Held still, an item opens its menu.
  - **Layout.** Under `pointer: coarse`:
    - targets are at least 44 px;
    - the log starts folded;
    - the party is a row at the bottom left that scrolls sideways with snap;
    - the ability bar sits at the bottom right;
    - AI pickers leave the portraits.

    Every edge respects the safe-area insets (`viewport-fit=cover`). The title and
    creation screens scroll when taller than a landscape phone. Held upright, a hint
    suggests turning the device.
  - **Quality.** A touch-first device (coarse pointer and touch points) starts on *low*,
    and the first-launch benchmark may raise it to *medium*, no higher.
  - **Still to do.** A run on a real phone over `http://<lan-ip>:5173`: emulation covers
    layout and input, not a mobile GPU or thermal throttling.
- Accessibility: UI scale, dyslexia-friendly font option, colour-blind-safe selection colours,
  subtitle sizing, "hold" vs "toggle" options, reduce motion.

Implemented: HUD (clock, region, co-op players/votes, renderer stats), party portraits
with HP/MP, effects and AI preset, formation picker, ability bar with cooldowns and
targeting, a filterable log, toasts, hover tooltips, context menus, paper-doll inventory with
drag-and-drop (equip, bags, other members, ground), container/corpse windows, shop,
crafting, dialogue (keywords, typed topics, Ink choices), journal (active/completed/
known topics), auto-mapped fog-of-war map with quest hints, spellbook, options
(quality, volumes, language, accessibility, "hold" vs "toggle" tactical key), rebindable
keys. Panel headers drag their windows. The current bindings are listed in README.md.

### 15.1 Fog of war

Panning must not spoil what the party has not found. Each region is a grid of cells:
8 m outdoors, 4 m in dungeons (`world/fog.ts`, shared by server and client).

- **Explored (server):** twice a second on the host's network clock (so also while
  paused), every living party member reveals the cells it sees. Outdoors that is a 24 m
  radius; in dungeons 16 m, and walls and closed doors stop it (`NavGrid.sightClear`,
  sampled at five points per cell). Co-op players share what any party explores. The grid
  is one bit per cell, kept in the player's record, saved with it (base64), carried
  across region shards in the hand-off, and sent to its player only: whole on join, then
  just the new cells. A player who leaves a persistent world keeps their record
  (keywords, own flags, map) for when they come back.
- **In sight (client):** four times a second, the same sight rules from every party in
  the region. A byte per cell (never seen / seen before / in sight now) is uploaded as a
  texture.
- **Shroud:** a screen pass rebuilds each pixel's ground position from the depth buffer
  and looks it up: never seen is black, seen before is dimmed and greyed, in sight is
  untouched. It runs before bloom in the post chain, and as its own pass on *low* (which
  has no post chain). The sky and anything off the grid are left alone; cutscenes and
  voyages show everything.
- **What is drawn:** creatures only in sight; items and usables once their ground is
  explored; the player's own party always. Hidden views cannot be picked. The map panel
  follows the same rules.
- **The map turns.** A shard has no north, so the map panel can be turned in 45° steps
  (⟲ ⟳), or set to *turn with the view* so what the camera looks at is at the top. Both
  are saved in the settings. Clicks are mapped back through the turn (`ui/mapTurn.ts`).
- **Camera leash:** pans and glides stop 12 m past explored ground, sliding along the
  edge; following a character is never held back.
- Dev: `reveal [region]` in the console (`revealMap`), and `?fog=0` to turn it all off.

## 16. Audio

- Web Audio graph: master → {music, ambience, sfx, voice} buses with per-bus volume
  (four sliders in Options).
- Spatial `PannerNode` (`panningModel: 'HRTF'`) for SFX at world positions; distance culling.
- **Ambience by region × time-of-day × weather** (birds by day, crickets at night, rain).
- Music: layered stems crossfaded by state (explore / town / tension / combat).
  The stems (pad, melody, drums, drone) are generative. The state is *combat* while the
  party fights, *tension* in crypts and regions marked `music: tension`, *town* while
  two or more houses stand within 28 m of the focus, and *explore* otherwise. Each state
  has its own stem mix, crossfaded over 0.4–3 s.
- **Place and state** (ROADMAP 6; `audio/themes.ts`, pure and unit-tested):
  - **Region themes.** Each region has a mode, root, tempo, progression, pad and lead waves,
    melody density and a drum level for the generative stems:

    | Region | Theme | Sound |
    |---|---|---|
    | Oljaer | pastoral | ionian, unhurried |
    | Aumen | lively | mixolydian, quick, drums |
    | Aumen after the fall, fallen Far Lantern | mournful | aeolian, slow, thin |
    | Far Lantern | airy | lydian, high, open |
    | Vesk Tor | cold | aeolian, low root, long gaps |
    | Crypts and mines | deep | phrygian, sawtooth pad |

    Chords are triads on scale degrees. A new theme takes effect at the next bar.
  - **Boss motifs.** In combat with the Hollow Warden or Sefa within 40 m, her or its
    motif (a fixed eight-step line) replaces the random melody.
  - **Footsteps by surface.** Creatures walking within 14 m of the focus step once per
    stride (0.75 m). The surface is:
    - stone underground;
    - wood inside a building footprint or on an upper nav level;
    - water in a pond or brook (cold ponds are ice, so stone);
    - otherwise the splat: snow, then rock or path as stone, else grass.
  - **Story stingers.** A finished quest (distinct from the stage chime), level up, and a
    reveal phrase opening every cutscene, in addition to the shot sounds the cutscenes name.
  - **Ambience layers** on top of wind, birds, crickets, drips and rain:
    - harbour swell with gulls within 45 m of a dock or pier;
    - forge roar and anvil within 16 m of a forge;
    - crowd murmur in towns (quieter at night, none in ruins);
    - wind whistling in the ice on cold shards.
  - **Ability sounds.** An ability may name a `sound`: frost, spark, blink, shout, bash,
    fire, venom or holy. All but holy, and the five footsteps, are also recorded effects.
- Assets: Opus in WebM/Ogg, with AAC fallback for Safari if needed.
  - `npm run audio` (`tools/audio/build.ts`) synthesises the recorded effects offline:
    chop, push, coins, bell, door, the voice murmur under NPC lines, five footsteps and seven
    ability sounds.
  - They are encoded with libopus (`opusscript`, WASM) at 64 kbps and muxed into Ogg
    (RFC 7845, own page writer with CRC): written to
    `assets/audio/` with an `index.json` (18 sounds, about 140 KB).
  - The client decodes what `canPlayType` accepts and plays those buffers (with a
    little pitch spread). Every other sound, and every sound in a browser that cannot
    decode Opus, comes from the live synth.
  - Chromium, Firefox and WebKit all decode them (`crossengine.spec.ts`), so no AAC copy
    is needed.
  - Tests decode the stream back and check CRCs, granule positions and that builds
    are byte-identical.

## 17. Persistence & save games

- **Diff-based saves:** a save = `{ worldSeed, contentHash, minutes, flags, dynamic
  entities that differ from their authored state, static overrides, player parties }`.
  Unchanged authored entities are not stored, so saves stay small (tens of KB) even in
  huge worlds.
- Format: JSON → gzip (CompressionStream) → IndexedDB/OPFS (single-player) or SQLite rows
  per world (server; Postgres when hosted).
  - Single-player save data is a file `saves/<id>.json.gz` in the Origin Private File
    System; IndexedDB keeps the metadata the load menu lists and is the fallback where
    OPFS writes are missing. Saves written before OPFS still load.
  - The server store is SQLite by default. With `DATABASE_URL` it is Postgres: rows are
    loaded at start, reads stay synchronous, and writes go behind in order and are
    flushed on shutdown.
- `saveVersion` + **migration functions** per version bump. Content ID renames are
  handled via an alias table (`data/aliases.yaml`: old → new region, item, creature and
  quest ids, applied before a save is restored; the original village region `valley` is
  now `oljaer`).
- Single-player save/load is just "serialise the worker's sim". In co-op the host world
  persists continuously (autosave every 5 game minutes and on last player leaving), and
  each player's party can also be exported as a portable character file. The pause menu's
  **Export party** downloads the party with its gear and levels (`exportParty`);
  **New game with a party file…** on the main menu starts a world with that party at the
  start spawn (`importParty`), dropping anything the content no longer knows. A party
  file is part of a replay, so replays of such games stay exact.

## 18. Docker, build & deployment

**Everything runs in containers. No local Node install required.**

| Target | Purpose |
|---|---|
| `dev` | Toolchain image (Node 22 alpine, deps installed). Source bind-mounted; runs Vite and `tsx watch` with hot reload. Runs as the `node` user so files stay owned by the host user |
| `build` | Copies source, runs **typecheck → tests → build**. A failing test fails the image |
| `prod` | ~180 MB: bundled server (`esbuild`) + static client + the QuickJS WASM for mods (`MODS_DIR`). One port serves the client, `/ws` and `/healthz`; Docker `HEALTHCHECK` included |

- `docker compose up` → client `:5173`, server `:8787` (host ports configurable via
  `CLIENT_PORT`/`SERVER_PORT`). Vite proxies `/ws` to the server container.
- `docker compose --profile prod up --build game` → production build on `:8787`.
- `make test | typecheck | build | sh | install | prod` wrap the above.
- `node_modules` lives in a named volume (musl binaries never leak into the host tree).
  After changing dependencies: `make install`.
- **CI** ✅ (`.github/workflows/ci.yml`): builds the `prod` target (which runs content
  build → typecheck → unit tests → client/server builds), smoke-tests the image
  (`/healthz`, `/api/worlds`, static client), runs the Playwright suite against the dev
  stack, and syntax-checks the Blender add-on. Pushing to GHCR is left to the deployment.
  Jobs run on GitHub-hosted runners by default; the repo variable `CI_RUNNER=self-hosted`
  moves them to a self-hosted runner (verified green: run 52995003334).
- `REGION_SHARDS` (server and `game`) splits worlds into region shards (§7.8); unset, one process per world.
- Services: `content` (bundle watcher), `server` (dev mode, writes worlds to `.data/`),
  `client` (Vite), `game` (prod profile, `/data` volume), `e2e` (Playwright profile).
- **Hosting:** any container host (Fly.io, a VPS with Caddy for TLS). WebSockets need
  sticky routing only when one world spans multiple processes (not planned).
- Blender runs in a container (`tools/blender/Dockerfile`: Ubuntu 24.04 with Blender
  4.5 LTS, `tools` profile), so asset builds and the add-on round-trip test are
  reproducible. CI runs both.

## 19. Testing strategy

| Layer | Tooling | Examples |
|---|---|---|
| Unit | Vitest | noise determinism, A* correctness, ECS queries, quantized glTF attributes converted to WebGPU vertex formats |
| Design traceability | Vitest | every numbered section of this document is cited by a test that exercises it (exemptions listed with reasons); the dependency rule of §4; §18's targets, services, profiles and make targets |
| Simulation | Vitest, headless | party reaches target, ownership enforced, NPCs go home at night; plain-JSON components and dirty-only deltas; 600 fuzzed bad commands dropped without a crash; dormant regions standing still; rules odds, purity and xp levels; drop, give and take; blockers on the dynamic nav layer, doors that will not close on someone, wide gates, every formation shape and facing, crowd separation; the story's witness, day/night and Warden conditions; 20 Hz tick, net tick running through a pause, bounded catch-up, game clock; dormant-region NPCs arriving after their walking time; gear wear and repair; status effects (poison ticks, stun, fear, taunt, cleanse), enemy roles on fixed seeds (caster kiting, skirmisher retreat, support healing, swarm calls, flanker targeting), blink, leap, chain and ice walls, high ground and cover, and a role fight that ends in the same state twice |
| Host/protocol | Vitest with stub links | welcome → full → delta; disconnect cleanup; version mismatch |
| Content | Vitest | bundle rebuild hash, every placement/schedule place reachable, buildings enterable, dialogue has required topics, locked gate seals the warden room |
| Gameplay | Vitest, headless host | own leader and companions: point-buy refusing illegal builds, a lone leader with the class kit, Brenna joining for the asking and Aldric after the cellar, dismiss and rejoin, a companion leaving on low approval, no second copy after a region-state swap or in a company start, the party order through a save, a leader game replayed; talent choices and skill points on level-up; fog of war explored around the party and sent as it grows, walls hiding the crypt's far side, co-op sharing, saved with the player and kept for a returning player, the dev reveal; quests through keywords and choices, scripts, crafting, shops, resting, portals, combat/XP, auto-pause, spells, save round-trip, co-op pause votes; the three endings headless (help, confront with Sefa yielding at 30 % and Corvin dying, let-her-finish with the Needle falling), each through a save and reload mid-epilogue; Vesk Tor: snow for rain, snowy ground, pines only and walkable ice, the Skua both ways, the vault witnesses in order, catching Sefa mid-drain before the bedside and finding the stone dark after it, and the Deep Cut tally book |
| Golden | Vitest | static-world hash per seed (catches accidental worldgen changes) |
| Replay | Vitest | recorded command logs must yield identical end-state hashes |
| Render LOD | Vitest | quadtree covers the region exactly once, leaves near focus, skirts below edges, grid heights match; impostor cell mapping round-trips over the hemisphere; hair palette stays natural |
| Pipeline | Vitest | meshopt optimizer output; KTX2 encoding (mips, basisu); procedural → manifest round trip; baked splat reproduces the rules, and painting overrides them without changing the hash |
| Blender | headless Blender + Node verifier | region import → add model, nav block, painted clearing → export → verify heights, props and splat; asset factory build + pipeline budget check; per-kind budgets (character, creature, prop, kit) and the LOD1 ratio, every shipped model within them, every rig carrying the ten clips, `clips.json` in step with `clipdata.ts`; `BENCH_LINEUP=1` GPU screenshot of every body |
| Client state | Vitest | snapshot interpolation: 2.5-tick delay, shortest-arc turns, idle-start pinning, server-clock estimate; walk rate following ground speed, the full clip vocabulary; no extrapolation past the last snapshot (§7.5); one shared material per look (§10.3); two-finger pinch and pan steps, ground metres per pixel; long press and two-finger tap thresholds, touch drop targets, the phone's starting and top quality; fog grids (bits, base64, resized regions refused) and sight (radius, walls) |
| Server | Vitest | region shards: a party handed to the shard owning its new region with the same identity and its connection, a world flag crossing shards, the lobby counting both, one save holding both shards, a returning player routed to their party's shard, and the split world reopened whole with the shard saves merged (each party once, where it was, the shared flag kept); matchmaker: every world in its own process, routing by world, identities settled by the matchmaker, saves on shutdown, a crashed world dropping only its players; versioned `content-<hash>.json` loaded only when its name matches its contents; content bundle re-checked on start (bad types, dangling references, stale hash refused); six players each with a party and a seventh turned away; a newcomer starting with the leader they built; editor write-back to YAML keeping comments and hand-written layout; token auth, accounts and JWTs (expiry, forgery, `alg: none`), rate limit, SQLite world persistence, party restore by token or account |
| Visual/e2e | Playwright (Docker, SwiftShader WebGL) | menu + language switch; single-player dialogue/inventory/save/load; world interaction (take from the ground, use the well, loot a chest, buy and sell, carry weight); two-client co-op with pause voting; account sign-up and sign-in on a second browser profile; a tour of every panel by key, the dev console, nav overlay, Tab highlight, quality presets and light pools, occlusion fade, interior probes, editor export, replay download, and first-launch auto quality; the view following the last character moved, letting go on a pan, recentring by key and HUD button, touch pinch in and out that keeps following, and a two-finger drag that pans without a box, a move or a tap; fog of war: the shroud under and away from the party, far creatures and things not drawn, the camera held near explored ground, and a reveal that dims far ground, shows things there and lets the view go further; with region shards on, a party crossing into another shard; the creation screen building a leader by point-buy, Brenna joining in dialogue, a level-up badge opening a talent choice and a skill point, and a companion parting ways; the confront fight at the Lantern until Sefa flees; booting into Vesk Tor with its own fog grid and going down the Deep Cut; the journal's Side quests tab and folded finished quests; a long press opening the context menu (a short tap not), a two-finger tap pausing and resuming; and a `mobile` project (Pixel 5 held sideways) starting a game from the title screen by touch, checking 44 px targets, the folded log, the party row and the low preset, and dragging an item between members with a finger |
| Audio | Vitest | surfaces under a step (house, pond, brook, meadow, path, snow, ice, crypt) and stride pacing; a distinct theme per settlement and a mournful Aumen after the fall; triads in key; boss motifs for real creatures; ambience layers by place; every synth case listed and every listed sound synthesised; every name played by the client, the sim's sound events, abilities, footsteps, stingers and cutscene shots has a synth or recorded source |
| Side quests | Vitest (headless host) | each of the ten side quests played to its end; the lamb following the leader home; both outcomes of the rubble timer; story conditions (flag, value, stage, complete, not); a deed bark said only once the deed is done; Aumen's survivors switching routine after `q_ruin`; conditional shop stock appearing; reputation moving with the strike |
| Performance | Vitest + Playwright `renderer.info` | sim tick time for a 4-player world; draw calls and frame time in the village |
| Real GPU | `tools/gpu/bench.sh` (Playwright + NVIDIA userspace in Docker) | frame rate with and without vsync, draws, triangles and main-thread time per backend and preset at 1080p, in four scenes (village with and without fog, crypt, Aumen ruin); `bench:compare` against `bench/baseline.json`, whose comparison rules are unit-tested |

## 20. Performance budgets

Reference device: integrated-GPU laptop (e.g. Intel Iris Xe / Apple M1), Chrome, 1080p.

| Budget | Target | Measured: real GPU (GTX 1050 Ti, 1920×1080, village, `tools/gpu/bench.sh`, 2027-01-01); CI rows on SwiftShader |
|---|---|---|
| Frame rate | 60 fps (high preset on M1-class, medium on Iris Xe) | ✅ 60 fps with vsync on every preset on WebGPU and WebGL2, p99 ≤ 19.4 ms (20 s runs). Ultra is meant for newer GPUs than the 1050 Ti, so its numbers are informative, not a target |
| Draw calls | < 500 | ✅ low 212, medium 226, high 227, ultra 235. Measures: 3 cascades with the far two drawing only big casters and redrawing only when the camera moves; static parts of buildings, the loft level, lanterns and usables merged into one mesh each, with metal fittings in a second; held weapons and small ground items cast no shadow; point-light shadows redraw only when something moves near the light. CI asserts the SwiftShader count |
| Triangles | < 1.5 M visible | ✅ low 0.72 M, medium 0.96–0.97 M, high 1.09–1.11 M, all passes counted; ultra 1.71–1.75 M (ultra targets newer GPUs, §23). Trees come in 64 m chunks (§10.4), detailed within 40 m (low) / 45 m (medium) / 50 m (high) / 90 m (ultra) and impostors from 1.8× that. Near trees cast shadows through procedural stand-ins on a shadow-only layer. The sun's shadow box is fitted to the camera's view of the ground, and cascades end at 100 m |
| Main-thread JS per frame | < 4 ms | ✅ Median frame callback with vsync (Ryzen 7 5700X, quiet machine, 20 s runs): low 2.3–2.6 ms, medium 3.2–3.5 ms, high 3.4 ms, ultra 3.7–3.8 ms. Game logic is 0.4 ms; the rest is three.js scene traversal and submission per pass. Runs with other heavy jobs on the machine read up to 1 ms higher |
| Sim tick (worker or server) | < 5 ms at 200 active actors | 0.3–0.7 ms at 202 entities, 4 players ✅ (asserted) |
| Initial download | < 15 MB to first playable frame; rest streamed | production client measured by `tools/pipeline/budget.ts` ✅ (asserted in the image build) |
| Time to first frame | < 5 s on broadband | 1.0–1.3 s from navigation to the first full in-game frame on the GTX 1050 Ti (menu 0.3 s, New Game to frame 0.7–0.9 s; dev server, local) ✅ |
| Memory | < 1.5 GB GPU, < 500 MB JS heap | JS heap 65 MB ✅. GPU memory estimated from scene resources at 1080p (geometry, textures, render targets, shadow maps, impostor atlases): 145 MB high, 324 MB ultra (~600 MB at 2× pixel ratio) ✅ |
| Network | < 10 KB/s per client steady state | 3.9 KB/s with the party moving ✅ (asserted) |

**Baseline by scene (ROADMAP 9, 2027-01-02).** `tools/gpu/bench.sh` now runs four
scenes: the village, the village with the fog of war off (`?fog=0`), the crypt, and
Aumen in ruin (`regionState` dev op). With vsync every scene holds 60 fps on every preset
and both backends (p95 ≤ 23 ms). Without vsync, median / p95 frame time in ms on the GTX
1050 Ti at 1080p:

| Scene | Backend | low | medium | high | ultra |
|---|---|---|---|---|---|
| village | WebGPU | 5.9 / 9.8 | 8.8 / 13.9 | 10.1 / 12.1 | 11.6 / 21.0 |
| village, no fog | WebGPU | 6.1 / 9.7 | 8.5 / 13.6 | 10.1 / 12.4 | 12.7 / 24.7 |
| crypt | WebGPU | 2.6 / 6.0 | 6.3 / 13.8 | 7.9 / 20.6 | 9.7 / 21.4 |
| Aumen ruin | WebGPU | 3.6 / 8.1 | 9.2 / 15.3 | 10.0 / 19.4 | 13.3 / 21.7 |
| village | WebGL2 | 3.0 / 6.3 | 6.5 / 10.2 | 8.3 / 11.9 | 9.8 / 12.3 |
| village, no fog | WebGL2 | 3.8 / 10.4 | 6.5 / 11.9 | 8.3 / 12.1 | 9.7 / 12.9 |
| crypt | WebGL2 | 2.2 / 3.8 | 6.7 / 7.9 | 8.7 / 10.7 | 9.8 / 11.5 |
| Aumen ruin | WebGL2 | 3.4 / 5.2 | 7.2 / 11.7 | 9.3 / 10.4 | 10.7 / 12.2 |

The fog-of-war shroud pass costs nothing measurable: on low the fog-on medians are
within noise of fog-off (both backends), and a quiet re-run of WebGPU high gave 10.1 ms
both ways (the first full run showed 11.8 against 9.2 while other jobs shared the CPU;
the quiet pair replaced it). So the pass stays a separate full-screen pass. The numbers
live in `bench/baseline.json`; `npm run bench:compare [fresh.json]` warns about any row
more than 10 % slower in median (and p95 when uncapped). It is a soft, local check: CI
has no GPU, and a shared desktop GPU is noisy.

## 21. Roadmap

| # | Milestone | Content | Status |
|---|---|---|---|
| **M1** | **Foundation** | Monorepo, Docker dev/build/prod, shared sim (ECS, terrain, nav grid, A*), GameHost in worker *and* server, protocol v1, snapshot interpolation, WebGPU renderer with fallback, chunked terrain, instanced props, village, day/night & lanterns, tactical camera, selection & formation moves, NPC daily schedules, HUD, nav debug overlay, tests | ✅ |
| **M2** | **Characters & UI** | Animated procedural rigs (AnimationMixer clips, skinned single-draw bodies, upper-body action layer, additive hit reactions), Preact UI shell, dev console, golden + e2e tests in CI, per-player party colours | ✅ |
| **M3** | **Living objects** | Item/container/equipment model, use/take/drop/use-with, doors in nav, hollow buildings with roof dither fade (and roof/wall fades for buildings between the camera and the party), region portals, nav layers within a region (the tavern loft), crate stacking to reach a high window, binary protocol + interest management, save/load (IndexedDB/OPFS + SQLite/Postgres) | ✅ |
| **M4** | **Conversation** | Ink integration, keyword topics, global and per-player flags, quests & journal, barks, shops, co-op watching and choice votes | ✅ |
| **M5** | **Combat** | Hearth & Steel rules, RTwP, abilities/spells with AoE decals, party AI presets, auto-pause, co-op pause voting, combat rounds with initiative, all four auto-pause triggers, token identities and JWT accounts, world lobby, line of sight for reach, per-client bandwidth caps (priority accumulator) | ✅ |
| **M6** | **Pipeline & editor** | Blender region add-on (heightfield, props, nav blocks, models, §13.1 markers and collections; import + export), gltf-transform/meshopt pipeline with LODs (hand-made LOD1 honoured), in-engine editor with write-back to YAML | ✅ |
| **M7** | **Presentation** | CSM (ultra), pooled point lights with up to 4 point-light shadows, Rapier camera collision, post stack (GTAO, bloom, grading, FXAA), noise-detailed terrain, TSL water, wind grass, weather (clear/overcast/rain/storm/fog with lightning, rain streaks, wind, rain and thunder audio), procedural audio and music, quality tiers with auto-benchmark | ✅ |
| **M8** | **Vertical slice** | Oljaer village shard (village, forest, bandit camp, wolf den, hermit) + barrow crypt + the tavern cellar; 11 quests (incl. rats in the cellar), 7 NPCs with schedules, EN + partial DE | ✅ |
| **M9** | **Shattered world** | Cosmos (Kepler orbits, per-shard spin and local solar time), island terrain and nav, baked shard proxies, sky dome, skyship ferries with a streamed voyage transition, the city shard of Aumen, shard crystals and the first two legs of the main quest | ✅ |
| **M10** | **The trail** | Far Lantern shard (the Lantern tower, the Vey house), the Lantern packet route, orbital decay of drained shards and their repair, the sorceress reveal, and the alternative-cure finale | ✅ |

## 22. Risks & open questions

| Risk | Mitigation | Status (2026-12-31) |
|---|---|---|
| WebGPU driver variance / bugs | WebGL2 fallback path tested in CI (`?webgl`); avoid compute-only features for gameplay-critical visuals | ✅ every e2e run uses the WebGL2 backend (`tests/e2e/helpers.ts`); no gameplay depends on compute |
| Scope explosion ("general engine") | Every feature must ship in the reference setting first; the engine is extracted from real use | ✅ every engine feature since M9 (cosmos, islands, proxies, voyages, decay) was built for the shattered-world story and is exercised by its quests |
| Content production cost (art) | Strong conventions, modular kits, instancing; art direction tolerant of stylisation | ✅ procedural and headless-Blender assets, merged static meshes, instanced trees and impostors |
| Co-op pacing (pause, dialogue, rest) | Decided early (§7.6); prototype with two players in M5 | ✅ pause voting covered by `coop.spec.ts` |
| JSON replication cost | Binary protocol + interest management in M3, before content scales | ✅ MessagePack codec (`net/codec.ts`), interest radius, priority accumulator under a per-tick byte budget; 4.9–6 KB/s per client measured |
| Static world drift between client/server | Determinism rules (§6.3) + static-world hash in `welcome` (M2) | ✅ `regionHashes` in welcome, checked as each region is built lazily; shard terrain ignores the world seed so proxies match |
| Large worlds & memory | Regions joined by portals, 64 m render chunks with LOD; HPA* if regions outgrow 256 m | ✅ HPA* in `navgrid.ts` (Aumen is 448 m); regions built only when first visited |
| Frame rate unverified on real GPUs | §20 targets are measured on reference hardware | ✅ measured on a GTX 1050 Ti (roughly Iris Xe / M1 class in FP32 throughput). The first real-GPU run found and fixed a WebGPU-only bug: quantized character models had no WebGPU vertex format and were not drawn. It also cut triangles 6.2 M → 0.5–0.8 M. Reproduce with `tools/gpu/bench.sh` (NVIDIA userspace matched to the *loaded* kernel driver, in a container, so it keeps working after a driver update that awaits a reboot) |

**Open questions**

1. ~~Target group size for co-op~~ Decided for now: at most **6 players per world, each
   with a party of four that can grow to six** (§11.1). `MAX_PLAYERS` in the
   host turns a seventh player away; players rejoining with their token are always let
   back in. Raise it after measuring the network and tick budgets (§20) at that size.
2. ~~Ruleset~~ Decided: original *Hearth & Steel* rules (§11.3), so there are no licensing ties.
3. Hosting model: today players **self-host** with the shipped Docker image, and the
   lobby already lists many worlds per server. A central service would only add
   accounts and discovery on top. *Still the owner's call.*
4. ~~Open single-player to co-op~~ Done: the pause menu's **Open to co-op** uploads the
   running game as a new server world (`POST /api/worlds` with `save`). The server
   checks that the save loads, gives the uploader's party a proper token identity, and
   hands back that token, so the player continues online with the same party while
   friends join from the lobby (`opencoop.spec.ts`).

## 23. Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-12-31 | three.js WebGPURenderer + TSL | Modern API with built-in WebGL2 fallback; large ecosystem |
| 2026-12-31 | Authoritative host; worker for single-player | One code path for solo and co-op; offline play; sim off the main thread |
| 2026-12-31 | Server-replicated state, not lockstep | Robust to engine float differences and late joiners; simpler for persistence |
| 2026-12-31 | Static world rebuilt from seed/content | Near-zero join bandwidth; requires determinism rules for generation |
| 2026-12-31 | Grid A* in the sim instead of Recast | Deterministic, patchable for doors/items, shareable with client |
| 2026-12-31 | 20 Hz tick, 1 game minute per real second | RPG pacing; low bandwidth/CPU; a day is 24 real minutes |
| 2026-12-31 | DOM UI overlay | Text- and window-heavy RPG UI is cheaper and more accessible in HTML/CSS |
| 2026-12-31 | Docker-first workflow (dev/build/prod targets) | Reproducible toolchain; prod build gated on typecheck + tests |
| 2026-12-31 | Server host port defaults to 8787 | 8080 is commonly occupied on dev machines |
| 2026-12-31 | Regions + portals instead of multi-level nav grids | Dungeons are separate regions with their own grid and lighting mode; portals are ordinary usables. Floors inside one building later became nav layers (below) |
| 2026-12-31 | HPA* for long paths, flat A* for short ones | Short paths stay optimal and cheap; long cross-region paths cost a fraction of the expansions |
| 2026-12-31 | Procedural rigid rigs merged into one SkinnedMesh | No character art needed for the slice; one draw call per character; same clip names as future glTF characters |
| 2026-12-31 | AI think cadence derived from the clock (`entity % 10` phase) | No per-entity timer to save, so untouched authored creatures round-trip saves without drift |
| 2026-12-31 | Authored entities saved as diffs | Saves stay small; content updates flow into old saves for untouched objects |
| 2026-12-31 | Ink choices at knot level, keywords as `[[kw]]` markup | Ink's compiler requires diverts for choices inside conditionals; markup keeps keyword teaching in the writer's hands |
| 2026-12-31 | Opaque HMAC tokens for anonymous play, JWT accounts on top | Rejoining needs no user database. Accounts (§7.7) add one identity across worlds and devices, kept in the existing store |
| 2026-12-31 | e2e via host networking on `localhost` | Keeps the page a secure context (WebGPU, `crypto.randomUUID`, CompressionStream) |
| 2026-12-31 | Assets generated by scripts in headless Blender | Reproducible, reviewable as code, and runnable in CI. Artists can replace any GLB by name without touching the engine |
| 2026-12-31 | Authored bones point up with roll 0 | glTF rest rotations become identity, so procedural clips drive authored skeletons directly |
| 2026-12-31 | Quadtree terrain with skirts instead of stitched LOD seams | No index variants per neighbour combination; skirts hide cracks at a few extra triangles |
| 2026-12-31 | Impostors pick the nearest atlas view, no blending | One texture fetch per atlas; the quad uses the cell's exact bake basis, so the image never shears |
| 2026-12-31 | Splat maps are per-vertex and visual-only | Matches the 1 m terrain mesh, needs no texture fetch, and keeps painting out of the world hash |
| 2026-12-31 | Weather as a pure function of seed + clock | Every host and client agrees with zero bandwidth; it affects gameplay (rain: −1…−3 ranged to-hit, fog: shorter sight), so it must be deterministic |
| 2026-12-31 | Co-orbital neighbouring shards (same `a`, same perihelion longitude) | Equal periods mean no secular drift: neighbours stay in view, never collide, and the sky repeats every year |
| 2026-12-31 | Per-shard local solar time from the cosmos, one global clock | Schedules follow each shard's own day while saves and networking keep a single time value |
| 2026-12-31 | Baked proxies, one draw per shard, lit by the shard's own sun | Distant shards are cheap, and their day and night match the cosmos rather than the viewer's |
| 2026-12-31 | Voyage swaps scenes at a frame switch in mid-flight | The path is continuous in inertial space; the destination streams in while it is still a speck |
| 2026-12-31 | Orbital decay grows eccentricity, never the period | Drained shards visibly wander yet stay reachable; a period change would drift neighbours apart and strand ferry routes |
| 2026-12-31 | Orbital changes and city ruins are story events, not simulation | Collisions are the plot's biggest beats: scripting them makes them land on cue, replicate as flags, and stay deterministic |
| 2026-12-31 | Region states replace a region under its own id | Portals, saves, routes and scripts keep working; the static world is rebuilt from seed and verified by hash like any other |
| 2026-12-31 | Rapier only on the client, only for the camera, loaded lazily | Camera collision is presentation: the sim stays deterministic on its grid, and the WASM costs nothing until a region is shown |
| 2026-12-31 | Postgres store reads from memory, writes behind | Keeps the store interface synchronous like SQLite's, so the world manager is the same over either; a server's worlds fit in memory |
| 2026-12-31 | Nav layers as spaces `region#level` | Every system that asked "same region?" now asks "same space?"; region-wide things (interest, story, saves) are unchanged |
| 2026-12-31 | One Cosmos per Simulation, driven by replicated flags | Crystal repair is world state: one server's worlds don't share a sky, and clients agree via the journal |
| 2026-12-31 | Open to co-op by uploading the save | Reuses save/load and token identities; no live migration protocol is needed, and the server validates the save before it becomes a world |
| 2027-01-01 | Colour grades baked to 17³ LUTs, three per look blended by sun height | Artists tune a few numbers per region in YAML; the post pass is three texture lookups, and day, dusk and night blend smoothly |
| 2027-01-01 | Armour skinned to the body's skeleton and fitted to per-bone extents | Pieces deform with every clip and foot IK, and the same code dresses procedural and authored bodies |
| 2027-01-01 | Mods in QuickJS-WASM with a JSON bridge and a deterministic instruction budget | Same ScriptContext as built-in scripts; no clock or Math.random keeps hosts deterministic, and a budget (not wall time) keeps runaway mods from stalling the tick reproducibly |
| 2027-01-01 | GPU benchmark in a container with NVIDIA userspace unpacked from Launchpad at the host driver's exact version | Measures real-GPU frame rates without installing anything on the host, and keeps working when the archive moves on to a newer driver build |
| 2027-01-01 | Shadow-only proxy layer for trees; point-light shadows on demand | Shadow passes drew every detailed tree again and were the bulk of the triangles and main-thread time; soft shadows at the tactical camera don't need the detailed mesh, and lanterns rarely have anything moving near them |
| 2027-01-01 | Ultra targets newer GPUs than the reference tier | Budgets are set for low/medium/high on integrated-class GPUs. Ultra (2× pixel ratio, cascades, 4 point shadows) may exceed them on old cards like the dev machine's GTX 1050 Ti |
| 2027-01-01 | World processes forked from the server's own entry | One file in production (the esbuild bundle); `THORNWICK_WORLD_PROCESS` picks the role. Sockets stay in the matchmaker and messages cross IPC, so a world can restart without its clients reconnecting to a new port |
| 2027-01-01 | The rules module takes plain data and an explicit random stream | `check(actor, skill, difficulty, rng)`, `attack(attacker, defender, weapon, rng)` and `applyEffect(target, effect, now)` stay pure and deterministic; the sim builds their arguments and applies the results |
| 2027-01-01 | Region shards hand off at region changes, not at coordinates | Regions only meet through portals and ferries, so a whole party moves at one instant. World flags and quests are small and change rarely, so every shard keeps a full copy instead of asking an owner |
| 2027-01-02 | Fog of war explored on the server, shrouded in a screen pass | The server decides what was seen, so the map survives browsers, saves and shards and cannot be edited locally; a depth-based pass covers terrain, props, grass and water on every preset without touching their materials (many are classic materials that are faded at run time) |
| 2027-01-02 | Players who leave a persistent world keep their record | Keywords, own flags and the explored map were lost on disconnect; a save already restored offline players, so keeping them live changes nothing else |
| 2027-01-02 | GPU baseline checked locally, softly | CI has no GPU; frame times on a shared desktop GPU move by a few ms with other load, so a fresh run is compared at 10 % and warns instead of failing |
| 2027-01-02 | The player builds the leader; companions are found in the world (ROADMAP 5, user decision) | The party is the player's own story, Baldur's Gate style. The written four keep their personalities as recruitable NPCs, and the old start survives as `start: 'company'` for tests and old replays |
| 2027-01-02 | Party order by join sequence, not entity id | World NPCs have lower ids than a leader spawned at join, so a recruit would have sorted ahead of the leader |
| 2027-01-02 | Talent choices wait for the player instead of being picked automatically | A level-up is a decision; AI-controlled companions keep their open picks until the player looks, and nothing in combat depends on them being taken |
| 2027-01-02 | Sefa yields instead of dying; the bad ending ends the game | The story needs her alive for every ending, so a fight's end is data (`yieldAt`), not a scripted boss phase. Letting her finish destroys the shard the finale lives on, so that world offers only a reload |
| 2027-01-02 | Enemy behaviour by role, not by script | Six roles cover the creatures so far and the AI reads `role` from data, so new creatures need no code; bosses keep their own scripted phases |
| 2027-01-02 | Climate is per region, weather stays per world | One seeded weather slot for the whole drift keeps every host and client in agreement; a cold region reads the same slot as snow, so Vesk Tor gets its own weather without any new state |
| 2027-01-02 | Story conditions on barks, schedules and stock; a held conditional schedule replaces the whole routine | One condition type in data covers NPCs reacting to deeds without new Ink or scripts. Replacing the whole routine lets a disaster change someone's day, instead of patching one hour at a time |
| 2027-01-02 | Region themes and surfaces live in a pure module | What the audio says about a place is data and small functions (`themes.ts`), tested without Web Audio. `audio.ts` stays the only code that touches an AudioContext |
| 2027-01-02 | Touch gestures judged by event timestamps | Timers and input events can be handled out of order on a busy main thread, which is common on phones and in software rendering; the times the browser stamped on the events are what the finger did |
| 2027-01-02 | Engine clips baked into the authored rigs from one source; every new model falls back to a procedural rig | `clipdata.ts` → `clips.json` → Blender keeps authored and procedural animation identical, and a missing GLB never breaks a creature. Building kits start with posts and lintels; walls and roofs stay generated to fit each footprint |
| 2027-01-02 | Directions by landmark, and a map that turns | A world of shards round a sun has no north: compass words in dialogue broke the setting, and a map fixed to world axes implied one. Landmarks are also easier to follow on screen |
