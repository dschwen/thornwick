# Roadmap after the design

DESIGN.md's 23 sections are implemented and tested. This plan covers what comes next:
nine workstreams, where each one stands today, the work itself, and how we'll know it's
done. Each workstream ends the way the design work did: content plus code, unit and
e2e tests, and a DESIGN.md update (§19 traceability rows, §23 decisions).

Sizes are rough: **S** is one session, **M** is two or three, **L** is more.

**Status (2027-01-02):** all nine workstreams are implemented, tested and recorded in
DESIGN.md (§19 traceability, §23 decisions); ✅ marks each. One check is still open: a
play-through on a real phone (7; the e2e suite covers an emulated one). The "Where things
stand" table below is the starting point the plan was written from.

## Where things stand

| Area | Today |
|---|---|
| Story | Complete arc: Oljaer → Aumen → Far Lantern, the reveal at Corvin's bedside, the fall of Aumen (`q_ruin`), the finale (`q_cure`). One ending. |
| World | 3 outdoor regions, 4 interiors (cellar, crypt, Deeps, temple), 16 cosmos bodies, 4 ferry routes. |
| Quests | 15 (`q_mill` … `q_ruin`), 18 Ink dialogue files in en and de. |
| Combat | Real-time with pause, d20 rules, 12 abilities, 6 effects, 4 classes, fixed talents at levels 2 and 4, floating numbers, a filterable combat log. |
| Audio | Procedural Web Audio (music stems, ambience layers, spatial SFX) plus recorded Opus effects from `npm run audio`. |
| Assets | GLBs for the human and skeleton characters, oak, pine and rock; procedural buildings; animation clips written in `characters.ts`. |
| Touch | Pinch zoom, two-finger pan, tap to move or select. Long press is blocked (`contextmenu` is prevented) and does nothing. |
| Performance | GPU bench in `tools/gpu`; the low preset's new fog pass hasn't been measured on the 1050 Ti. |

## Order

```
 A  9 Perf baseline ──────────────┐   (cheap, protects everything after it)
 B  1 Endings ─┬─ 2 New shard ─┬──┼── 3 Side quests and NPC life
               │               │  │
 C  4 Combat depth ─ 5 Own leader, companions, levelling
 D  6 Audio pass     7 Mobile polish     8 Assets            (any time, in parallel)
```

1. **Milestone A** (S): 9, so every later change is measured against a baseline.
2. **Milestone B** (L): 1 then 2, the story spine. Side quests (3) follow each new area.
3. **Milestone C** (L): 4 then 5. New enemies for the new shard come from 4. Part
   of 5 (the creation screen and recruiting Brenna and Aldric) can come before 2,
   so that Vesk Tor and Far Lantern are written for a recruited party.
4. **Milestone D**: 6, 7 and 8 fit between the others. Each one is independent.

---

## 1. Story: choices and endings (M) ✅

**Goal.** The bedside scene becomes a real choice with three endings, as §12.4's
*Next* line already promises.

**Work**
- At `q_shadow` 80, Sefa's dialogue (`sefa.ink`) branches on a new flag,
  `sefa_choice`:
  - **Help her** (today's path): `q_cure`, with Corvin recovering and the light
    going home.
  - **Confront her**: a fight in the Lantern's top room. Sefa uses frost and ward
    spells and leaves at 30 % HP, so she is never killed. The party takes her satchel
    and returns the light to the crystals by force, but Corvin dies. The orbits
    settle; Sefa becomes a recurring absence.
  - **Let her finish**: she keeps draining. A story event chain (`sky_fails_1..3`)
    lets a second rock fall on Far Lantern. This is a bad ending, with a cutscene,
    credits and a reload prompt.
- A new quest `q_epilogue` for each ending: a short walk through the changed world, in
  which key NPCs (Tam, Rook, Maelis, Saffa, Ithren) react through flag-gated Ink knots.
- Three epilogue cutscenes in `cutscenes.yaml` built from the existing shot types
  (`look`, `sky`, `fade`, captions). Plus an ending screen that shows the party, days
  taken and choices made.
- A region state `far_lantern.fallen` for the bad ending, reusing craters and ruin.

**Tests**
- `story.test.ts`: each branch reaches its end flag headless; all three endings
  survive a save and reload mid-epilogue.
- An e2e that drives the confront fight far enough for Sefa to leave.
- Locale: every new line exists in en and de (the existing locale test).

## 2. A new shard: Vesk Tor (L) ✅

**Goal.** A fourth island that breaks the pattern. For once the player arrives
*before* Sefa. It also stretches the region and asset tools on a new biome.

**Setting (placeholder, open to change).** Vesk Tor is a cold mining shard on a
wide orbit between Aumen and Far Lantern: terraced ice-cut quarries, a guild hall, and
a crystal that the Miners' Guild guards jealously inside the mountain. Aumen's
refugees reach it after the fall, which sets off trouble between the refugees and
the guild.

**Work**
- **Cosmos:** a body and its orbit in `cosmos.yaml`, a ferry route from Aumen's
  docks, a baked sky proxy.
- **Region:** `regions/vesk_tor.yaml`, a new `snow` terrain palette and splat, frozen
  water, wind and snow weather (the weather system already has rain; snow is a new
  particle preset), and pine-only vegetation.
- **Interiors:**
  - *The Deep Cut*, a 64 m mine: ore carts, collapsed galleries, ice crawlers.
  - *The Guild Vault*, 32 m, where the crystal is kept.
- **Story leg:**
  - Odric's ledger gains a second line, a stop at Vesk Tor.
  - The witnesses are the guild master, a refugee child, and a vault guard Sefa bribed.
  - If the player reaches the vault within a set number of story steps, they catch
    Sefa mid-drain. That scene introduces her early, and the fight can't be won (she
    teleports out). It also seeds the confront ending in 1.
- **NPCs:** 6–8 with schedules, barks and Ink dialogue in en and de.
- **Assets:** see 8 (mine props, cart, ice rocks).

**Tests**
- Content build, with the region hash verified between host and client.
- Navigation reachability from spawn to every portal and quest target (there is a
  reachability helper in `navigation.test.ts`).
- The ferry voyage to Vesk Tor in the shards test.
- An e2e that boots into `vesk_tor` and checks the fog grid and a dungeon portal.

## 3. Side quests and NPC life (M, then S per area) ✅

**Goal.** Two or three side quests per settlement, and towns that react to what has
happened.

**Work**
- **Quests (about 10):**
  - *Oljaer:* a lost-lamb escort at dusk, the miller's water wheel (a lever puzzle),
    a fishing contest.
  - *Aumen after the fall:* dig out a trapped family (timed, with rubble you can
    interact with), a looter gang in the burnt quarter, and Tovin's list of the missing
    (a fetch-and-witness chain).
  - *Far Lantern:* a broken lens gear (crafting), the lamplighter's night round.
  - *Vesk Tor:* a strike between guild and refugees (the player picks a side, and
    `factions.yaml` reputation follows), and an ice-crawler nest.
- **NPCs that react:**
  - Barks, schedules and shop stock can carry a `when: {flag|quest}` condition. We
    check the schema first and add `when` to barks and schedules where it's missing.
  - After `q_ruin`, Aumen's survivors use new schedules (queueing at the docks, a
    soup line).
  - NPCs comment on the party's deeds ("you're the ones who cleared the cellar").
- **Journal:** side quests go in their own tab, and finished quests collapse.

**Tests**
- One headless quest run per new quest in `gameplay.test.ts`.
- A bark-condition unit test.

## 4. Combat depth (M) ✅

**Goal.** Fights that ask for tactics rather than focus-fire.

**Work**
- **Status effects** (`effects.yaml` plus their handling in `combat.ts`): poison
  (damage over time), burning, stun (loses a round), slow, fear (flees for N rounds),
  bleed. Each effect gets an icon and a shader tint on the character.
- **Enemy roles:** a `role` field on creatures drives the AI.
  - *brute:* today's behaviour.
  - *caster:* keeps at range and kites.
  - *flanker:* goes for the back line.
  - *skirmisher:* flees at low HP and returns.
  - *support:* heals and buffs allies.
  - *swarm:* weak, and comes in numbers.

  The AI chooses targets with a small scoring function (threat, distance,
  vulnerability), which is deterministic and seeded from the combat RNG.
- **New abilities (about 12, 3 per class):**
  - *warrior:* taunt, shield bash (stun), second wind.
  - *ranger:* poison arrow, snare (slow), disengage.
  - *priest:* cleanse, sanctuary (an area ward), turn undead (fear).
  - *mage:* chain spark, blink, ice wall (blocks the nav grid for 3 rounds).
- **Terrain in combat:** high ground gives +1 to hit and cover halves ranged damage,
  both read from the nav grid and its props.
- **Bestiary:** about 8 new creatures spread over the roles (cultist caster, ice
  crawler, looter skirmisher, guild enforcer and others), used by 2 and 3.

**Tests**
- Rules unit tests for each effect and each new ability.
- AI role tests on fixed seeds (the caster keeps its distance, the skirmisher flees).
- The determinism test still matches when effects are active.

## 5. Your own leader, companions found in the world, levelling (L) ✅

**Goal.** The player creates the leader and starts alone. The four written companions
are met, recruited and lost during the game, in the way of Baldur's Gate. On every
level the player makes a choice. *(Decided 2027-01-02: own leader, companions found in
the game.)*

**Creation screen** (after *New game*):
- The player sets a name, class, portrait (from a set generated by the Blender
  pipeline), colour, and attributes by point-buy (27 points, as in §11.3's 3–18
  range).
- Each class has a starting kit (the gear lists from `party.yaml` move to
  `classes.yaml`).
- In co-op, every player who joins creates their own leader. Companions belong to
  whoever recruits them and can be handed over.

**Companions** (`party.yaml` becomes `companions.yaml`). Aldric, Brenna, Corin and
Selka become NPCs placed in the world, each with an Ink recruitment scene, a
`joins` condition, and a personal hook. These placements are placeholders, open to
change:

| Companion | Where | How they join |
|---|---|---|
| Brenna (ranger) | Oljaer, at the edge of the wolf woods | Early: she joins for `q_wolves` or the cellar, so a lone level-1 leader never meets the rats alone |
| Aldric (warrior) | Oljaer tavern, a discharged guard | After the cellar or the barrow; fights the Warden with you |
| Corin (priest) | Aumen temple, later the docks camp after the fall | Joins to find his missing sister (a Tovin's-list side quest, see 3) |
| Selka (mage) | Far Lantern, Ithren's former apprentice, or Vesk Tor | Joins when she learns who the thief is; divided loyalty towards Sefa in the endings |

- **Party size:** the leader plus up to three companions, so one of the four waits.
  Companions who are not in the party wait at a fixed place (the *Wyrmwind*'s deck or
  an inn) and can be swapped there.
- **Dialogue:** an approval score (`approval_<id>`, changed by choices) gives a few
  interjections in key scenes. A companion can leave if their approval drops below a
  threshold (for example, Selka if you confront Sefa).
- **Simulation:** recruitment is a `recruit` and `dismiss` command pair.
  - `recruit` checks the condition on the host, assigns ownership and puts the
    companion into the formation.
  - `dismiss` sends the companion to its waiting place with a schedule.
  - Both go through the save and the region shard hand-off, like today's party.
- **Existing content:** quests that assume four heroes at the start get retuned. The
  cellar and the wolves are balanced for the leader plus one companion, and the barrow
  for two or three. Dialogue that names the party changes to `{leader}`.

**Levelling**
- Replace fixed talents with choices. Each class gets 2 or 3 options per tier, at
  levels 2, 4, 6 and 8, in `talents.yaml` and `classes.yaml`.
- New abilities unlock at set levels, and each level gives one skill point to spend.
- A level-up badge on the portrait and a level-up panel.
- The level cap goes to 10, with XP tuned so the main story ends around level 8.
  Companions join at the leader's level minus one.

**Saves.** The save schema gains the leader's build, recruited and waiting
companions, approval scores, and talent picks. Older saves migrate: the first party
member becomes the leader and the other three count as recruited.

**Tests**
- The server validates point-buy and refuses illegal builds (§7.7).
- A headless recruit → dismiss → swap → save → reload cycle.
- The Brenna and Aldric join conditions, and a solo leader clearing the cellar with
  Brenna on fixed seeds.
- In co-op, two leaders who recruit different companions keep them across a region
  hand-off.
- The save migration from today's party.
- An e2e that creates a leader, talks to Brenna, sees her join and finds her portrait
  in the HUD.

## 6. Audio pass (S–M) ✅

**Goal.** Audio is already there; this makes it say more about place and state.

**Work**
- **Footsteps by surface:** grass, stone, wood, snow, water, taken from the terrain
  splat or the interior floor.
- **Region themes:** every region gets a mode, tempo and instrument set for its
  generative stems (Oljaer pastoral, Aumen lively and, after the fall, mournful, Far
  Lantern airy, Vesk Tor sparse and cold). A boss motif for the Warden and Sefa.
- **Story stingers:** quest done, level up, the reveal, and the cutscene sounds
  already named in shots.
- **Ambience:** more layers (harbour, forge, crowd murmur in towns, wind in the ice).
- **Recorded effects:** more of them from `tools/audio/build.ts` for the new
  abilities in 4.

**Tests**
- `audio.test.ts` covers the index and that every `audio.play(name)` has a synth or
  recorded source.
- A unit test that maps surfaces to footstep sounds.

## 7. Mobile polish (S–M) ✅

**Goal.** Fully playable on a phone or tablet over the LAN.

**Work**
- **Long press** (about 450 ms, less than 10 px of travel) opens the same context menu
  that right-click opens (examine, talk, take, use, attack), with haptic feedback where
  supported.
- **HUD scaling** under `pointer: coarse`: 44 px minimum targets, a collapsible
  combat log, a bottom action bar, and portraits in a swipeable row.
- **Drag and drop** in the inventory and equipment that works with touch.
- **Pause:** tap with two fingers to pause and resume, alongside the on-screen button.
- **Orientation and layout:** respect the safe-area insets and support landscape
  first.
- **Performance:** pick the quality preset automatically on mobile GPUs (low by
  default, with the WebGL2 fallback checked).
- **A real device run** over `http://<lan-ip>:5173`, writing down what breaks.

**Tests**
- Extend `camera-follow.spec.ts` with a long-press menu test driven through CDP touch.
- A Playwright mobile viewport project (Pixel-class emulation) that runs the smoke
  test.

## 8. Better-looking assets (M–L, ongoing) ✅

**Goal.** Replace the procedural stand-ins with Blender-built models, headless.

**Work**
- **Characters:**
  - Extend `build_character` in `tools/blender/build_assets.py` into a parametric
    body (height, build), with equipment sockets for the slots `characters.ts`
    already attaches.
  - Bake the animation clips (idle, walk, run, attack, cast, hit, die, sleep, work,
    pray) in Blender and export them in the GLB. The client already prefers GLB clips
    by name over its built-in ones.
- **Creatures:** rat, wolf, crawler, warden, plus the new ones from 4.
- **Buildings:** a modular kit (walls, roofs, windows, doors) per culture: Oljaer
  timber, Aumen stone, Far Lantern white plaster, Vesk Tor stone and ice.
  `props_village.blend` is the starting point.
- **Props** for the new areas: mine cart, rails, ore, lens gear, refugee tents.
- **Portraits** rendered from the same models for the creation screen in 5.
- **Limits:** everything stays within §20 budgets, checked by `tools/pipeline/budget.ts`.

**Tests**
- The existing Blender CI job builds everything and `verify-manifest` passes.
- Pipeline tests for the new LOD levels and budgets.
- A GPU screenshot check of the character lineup.

## 9. Real-GPU performance (S) ✅

**Goal.** A measured baseline on the 1050 Ti, kept up to date after each milestone.

**Work**
- Run `tools/gpu/bench.sh` for low, medium and high on three scenes (Oljaer village,
  crypt, Aumen ruin), with fog on and off. Ultra is measured but allowed to miss its
  budget, because it targets newer GPUs.
- Profile the shroud pass cost on low. If it costs more than 0.5 ms, fold it into an
  existing pass or drop it to half resolution.
- Record the numbers in DESIGN §20 and in a `bench/baseline.json`.
- Add a soft regression check that compares a fresh run against the baseline and
  warns when something is more than 10 % slower. It runs locally, because CI has no
  GPU.

**Tests**
- The bench output is checked into the repo.
- The comparison script has a unit test on fixture numbers.

---

## Decisions (2027-01-02)

- **Shard four** is the cold mining shard Vesk Tor (2).
- **A bad ending** ("let her finish", the sky falls) is fine as one of the three (1).
- **The player creates their own leader**, and the companions are found during the
  game (5).
