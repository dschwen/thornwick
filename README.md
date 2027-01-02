# 3dWorld

A browser-based engine for third-person, party-based fantasy RPGs: Ultima VII's living,
interactive world meets Baldur's Gate's tactical party control, rendered with WebGPU and
built for online co-op from the start. It ships with **Thornwick: A tale of the
shattered sky**. A century after the world splintered, floating shards orbit a small sun,
each turning through its own day and night. The game starts on the village shard of
Oljaer: seven scheduled NPCs, a dozen quests, a forest with wolves and bandits, and a
barrow crypt. Other shards hang in the sky, drawn at their true orbital positions, and a
dragon-winged skyship ferries the party to the city shard of Aumen, on the trail of
whoever is draining the shards' crystals.

**Read the design document first:** [docs/DESIGN.md](docs/DESIGN.md)

## Quick start (Docker only)

```sh
docker compose up --build        # or: make up
```

Open http://localhost:5173/. The main menu offers:

| Menu | Mode |
|---|---|
| New Game / Continue / Load | Single-player: the simulation runs in a Web Worker; saves live in IndexedDB |
| Join Online World | Co-op: connects to the Node server; worlds persist in SQLite (`.data/`) |
| Replay… | Plays back a command log downloaded from the in-game menu |

URL flags: `?webgl` forces the WebGL2 fallback, `?quality=low|medium|high|ultra`
overrides the auto benchmark, `?seed=42` changes the single-player world seed, and `?dev`
enables dev mode in production builds. Dev mode is on automatically under Vite.

Host ports: `CLIENT_PORT` (default 5173) and `SERVER_PORT` (default 8787).

## Controls

| Input | Action |
|---|---|
| Left click | Select own character · attack / talk / take / use / loot the target · move on ground |
| Left drag / Shift | Box-select / add to selection |
| Right click / right drag | Context menu / set formation facing |
| 1–6, Ctrl+A | Select member / all |
| WASD, Q / E, middle drag, wheel | Pan, rotate, zoom |
| C · ⌖ button | Recentre on (and follow) the last character moved; any pan lets go |
| Touch: tap · one-finger drag · pinch · two-finger drag | Click · box-select · zoom · pan the map |

The view stays near explored ground (fog of war); in dev mode, `reveal` in the console lifts it and `?fog=0` turns it off.
| Space | Pause (in co-op: vote to pause) |
| I · J · M · K | Inventory · journal · map · spellbook |
| Tab | Highlight items and usables |
| T | Tactical slow-motion |
| H · Esc | Help · menu (save, options, replay export) |
| \` · F1 · F3 | Dev console · editor (dev mode) · nav-grid overlay |

All keys can be rebound under Options → Key bindings.

## Development

```sh
make up          # content watcher + server (dev mode) + Vite client
make test        # vitest: shared, content/gameplay, server, pipeline, perf
make e2e         # Playwright against the running stack (headless Chromium)
make typecheck   # tsc across workspaces, tools and e2e
make build       # content bundle + production client + server
make content     # rebuild packages/content/dist/bundle.json once
make pipeline    # optimize assets/**/*.glb → apps/client/public/assets/
make prod        # production image (client + server on :8787)
make sh          # shell in the dev container · make install after package.json changes
```

Content (`packages/content`): YAML data, Ink dialogue, locale files and region
definitions. The `content` service rebuilds the bundle on save. The in-game editor (F1)
writes placements, nav paint and schedules back into these YAML files through the dev
server.

Blender: install `tools/blender/world_export.py` as an add-on. It imports and exports
region manifests (heightfield, painted ground splat, props, nav blocks, set-piece models).
`npm run export-region -- oljaer` bakes the procedural Oljaer shard into a manifest to start from.

Assets come from headless Blender in Docker:

```sh
docker compose --profile tools run --rm blender   # build_assets.py → assets/models/*.glb
make pipeline                                      # meshopt + KTX2 + LOD1 → apps/client/public/assets
tools/blender/test_addon.sh                        # region add-on round trip in real Blender
```

`tools/blender/build_assets.py` models, bakes (albedo, normal, AO), rigs and exports the
oak, pine, rock and the human and skeleton characters. The game uses any model listed in
`public/assets/index.json` and otherwise falls back to procedural meshes. Add
`?assets=off` to the URL to compare.

## Layout

```
packages/shared    simulation, rules, world, nav, protocol, GameHost (browser + Node)
packages/content   data YAML, Ink dialogue, locales, regions, scripts → bundle.json
apps/client        Vite + three.js WebGPU client, Preact UI, audio
apps/server        Node WebSocket server, SQLite worlds, tokens (serves the client in prod)
tools/blender      Blender region add-on, asset factory, Blender Docker image
tools/pipeline     glTF optimizer (gltf-transform, meshopt, KTX2), region baker, GLB inspector
tests/e2e          Playwright end-to-end tests
docs/DESIGN.md     architecture, systems, pipeline, roadmap, decision log
```
