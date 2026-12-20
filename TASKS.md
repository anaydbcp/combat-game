# Combat game — feature backlog

Work through these **one at a time, top to bottom**. Finish a task fully, leave the game playable
(`npm run dev` → localhost:5173, `npm run build` passes), tick it off here, then STOP and let the user play.
The user clears Claude's context between tasks, so this file is the source of truth: keep notes under each
task about anything non-obvious that was decided or left for later.

Order = most fun first (user's call: new weapons, bandaging, enemy behaviour first).

---

## [x] 1. Weapons I — Quaternius models, no player dual-wield, the spear (done 2026-12-17)
- Sword + bow use the Quaternius Modular Weapons pack models (already downloaded in `assets/quaternius-modular-weapons/`).
- Remove dual wielding swords **for the player only** (enemies will get it in task 5).
- Spear (Quaternius model), new weapon slot:
  - LMB tap = quick poke (a short jab, NOT a stab/impale).
  - LMB hold (charge) = 3 successive pokes.
  - RMB = throw like an arrow: flies far and fast, skewers through multiple enemies and shoves them back hard;
    if it hits a wall/tree/rock with bodies on it, they're pinned to that wall and stay there until they die.
  - Spear pokes into walls get stuck (wrench to remove).
- Quick fixes bundled here (same code paths):
  - Wrenching anything out of anywhere = ONE pull (animation should look effortful), not 3.
  - Nailing an impaled enemy to a wall happens automatically when a wall is close behind them (no "RMB to nail").
  - Remove the "RUN THROUGH" and "WRENCH OUT/IT FREE" hint text.

## [x] 2. Weapons II — the hammer + gibbing (done 2026-12-17)
- Hammer (Quaternius Hammer model), new slot.
  - LMB = very slow, big-windup swing; enemies usually dodge it; a hit launches them a little.
  - LMB hold (charge) = downslam. Hitting anyone lying down (alive or dead) with it makes them explode into parts.
  - RMB = throw, huge windup. A hit launches the enemy; if they slam onto the floor they literally explode
    into chunks/parts (shards everywhere).

## [x] 3. Bandaging (player + enemies) — player part 2026-12-17; enemy healing 2026-12-18; plucking 2026-12-19 (done)
- E = bandage: player kneels, animated wrapping, physical bandages appear on the wounded body parts.
  Stops all bleeding and speeds up passive regen until wounded again (fight indefinitely if disciplined).
- Enemies bandage too: poor success on themselves, better on each other. They sit with weakened friends and
  make them more resilient (and both are vulnerable while doing it — good hammer targets).
- Impaled (non-fatally) enemies can pluck the player's sword out of themselves; teammates can pluck spears out.

## [x] 4. War parties + waves + counters (done 2026-12-17)
- Enemy parties up to 10–20. Smart squad behaviour: split into groups, fall back, flank, rotate in — never one
  clump — and tuned so a large party is still fightable (few engage at once).
- ~~Enemies can wield hammers and spears.~~ (done early, 2026-12-17 — see log)
- Seamless wave system: nicer spawn-in effect; when only a couple are left the next wave starts arriving.
- Kill and death counters on the HUD.

## [x] 5. Getting stabbed, escapes, enemy dual-wield, sword pickup (done 2026-12-19)
- Player stabbed: falls to their knees, enemy holds the blade; enemy then pulls the sword out or kicks; either way
  player ends on the ground. On the ground: Space = get up, C = roll away (picks the best escape path, gets up
  running). If the enemy's sword stays in you, you can still run (weak, no weapon) to get away and pull it out.
- Enemies held on the player's sword don't just bleed out: if the player dawdles they grab the blade and rip
  themselves off / kick the player off keeping the sword in them / kick the player off and the sword comes out
  with the player.
- Enemy dual-wield: an enemy with a second sword (pulled from themselves, or yanked out of a teammate instead of
  healing them, or a sword-less enemy stealing one) wields two, blocks a lot more. Dual stab on player can tear
  both ways and cut the player in half (death + massive blood fountain); dual slash finisher also halves.
- Player can pick up a sword from any fallen enemy that held one (not spears/hammers/bows).

## [x] 6. Gore pass (done 2026-12-17)
- Dead enemies turn subtly grey.
- Death (bleed-out or killing hit) = blood explosion.
- More dramatic splatters, including onto enemies and the player (not absurd).
- Hitting an already-wounded spot does extra damage + big blood burst.
- Blood splatters on pillars/rocks/trees/objects; pinning someone to something soaks it.
- Weapons pick up bloodstains.
- Scene blood is NEVER removed (only on page reload) — not even on player death. On death only the player's own
  body stains clear; ground/object blood and bodies stay.

## [x] 7. Air attacks + jumping (done 2026-12-19)
- Every weapon except the bow has a mid-air attack, followed by a short (~1s) cooldown so it can't be spammed:
  sword = overhead swing, hammer = strong overhead smash, spear = something unique (e.g. a plunging dive-poke).
- Better jump animation that blends seamlessly with walk/run.

## [x] 8. Ragdoll-ish falls (done 2026-12-18)
- When anyone dies or falls after being stabbed: somewhat ragdoll so bodies don't clip into the floor and falls
  look realistic. Walking into bodies must NOT push them around.

## [x] 9. Animation bug fixes (done 2026-12-19)
- Drawing the bow: the arm spins a bunch.
- Player's hand looks weirdly morphed — make it look normal.
- Plucking the sword out of someone: hand sometimes isn't on the hilt (grabs from thin air).
- When an enemy stabs you, their sword spins.

---

## Notes / decisions log
(append here as tasks are completed)

### Task 1 (2026-12-17)
- The `assets/quaternius-modular-weapons/` files are all 2 KB Google-Drive "quota exceeded" pages, NOT models. Real
  models came from poly.pizza (CC0, Quaternius): `public/models/weapons/{sword,spear,bow,hammer}.glb`, credited in
  `public/models/CREDITS.txt`. `hammer.glb` (Doublesided Hammer) is already downloaded for task 2.
- `src/weapons.js`: `loadWeaponModels()` (awaited in main.js before enemies spawn) + `FIT` table (scale / grip /
  yaw per model). `createSword()` keeps tip at 1.04 m so all old blade constants still hold. The bow's own string
  mesh is hidden and replaced by the pullable line. `createHammer()` exists (headLocal set) but is unused yet.
  Procedural meshes remain as fallbacks if a GLB fails to load.
- Player dual-wield fully removed from player.js (states lift/throw/pound/groundNail, offSword, R-pickup).
  `src/dual.js` is now unused but kept for enemy dual-wield in task 5. Enemy-side helpers (thrownOff, tossedUp,
  nailToGround, _updateAir) are still in enemy.js — useful for hammer launches.
- Wrenching = one click everywhere: wall-stuck sword (PULL_WALL timing, strain + lean back), blade in you
  (BLADE_PULLS = 1, 0.85 s strain-then-rip), enemy's own stuck sword and enemy pinning the player (one long wrench).
- Auto wall-nail: 0.1 s after a body stab, if a wall is behind them the player drives them onto it automatically.
  RMB while impaling = kick off only.
- Spear (key 3, `src/spear.js` + player.js "the spear" section): LMB poke (type 'stab', power 0.55, never
  impales, blockable), hold LMB = chamber -> release = 3 pokes (TRIPLE.windows). RMB = javelin throw at the
  crosshair (44 m/s). `LooseSpear` modes: flight / wall / ground / body. Skewers up to 3 bodies (torso/neck/head
  hits), carries them ~5 m along the ground; a wall pins them all (enemy.pin, they die there); otherwise the front
  body goes down with the spear still in it. Limb hits shove + continue. Pokes into walls stick (state
  'spearStuck': LMB pull, RMB let go). Retrieve any loose spear with LMB within 1.6 m (state 'spearPull').
  On respawn the old spear stays in the world (abandoned) and you get a fresh one.
- Enemies read spear pokes (block/back off), the charge (sidestep), and sometimes dive away from an aimed throw.
- `EnemyManager.segmentHit` `exclude` now accepts a Set.

### Task 2 (2026-12-17)
- Hammer = key 4 (`src/hammer.js` poses + `LooseHammer`; player.js "the hammer" section; HAMMER_STATES).
  LMB: SWING (1.4 s, long wind-up, reach ~1.8 m) — blunt hit + `enemy.launch()` a few metres. Enemies dodge it most
  of the time (`_defend` hammerSwing: min(0.9, 0.35 + skill·0.8)). Hold LMB: up overhead (hammerCharge), release =
  SLAM: bodies lying within 1.7 m of the impact (dead, or knocked down and still in the 'fall' phase) `explode()`;
  standing ones within 2.6 m are thrown off their feet. RMB: hurled end over end (21 m/s); the first body it hits
  is launched with `{ gib: true }` and bursts apart where it lands (or at once if already lying). Then it lies on
  the ground: LMB within 1.5 m picks it up (hammerPick). Respawn leaves a thrown hammer where it is.
- The player's arms can't reach the dirt, so the slam's impact point is max(head, 0.9 m) in front of the player.
- New damage type `blunt` in enemy.js DAMAGE (high trauma, low bleed; caved skull is often lethal; stove-in ribs).
- `src/gibs.js`: `Gibs.explode(enemy, dir, power)` freezes the skinned mesh, splits triangles by bone into ~17
  parts (head, chest, upper/fore arms, hands, thighs, shins, feet…), inside faces render as raw meat, plus meat
  chunks, bone shards, big sprays, a pool. Parts + the weapon stay forever; small chunks capped at 600.
  `enemy.explode()` disposes the enemy (manager filters it out) and emits 'gib' for shake/hitstop.
- User request mid-task: only the weapon in hand is shown — nothing slung on anyone's back (player + enemies).
- Dev-only `src/sim.js` (window.sim, loaded by main.js under vite dev): sim.start/clear/spawn/ai('idle'|'dodge'|
  'normal')/lay/kill/view/face/fight/status — use it for browser tests.
- Not done / ideas: the pickup pose doesn't crouch much; the slam leans but the head lands near the feet.

### Extra fixes (2026-12-17, asked between tasks 2 and 3)
- Arm spin: `twoBoneIK` (ik.js) now sets each arm bone's full orientation (bone along local +Y, elbow hinge on
  local Z: +Z right arm, -Z left — the rig is mirrored) and blends from the animation by joint positions + roll,
  never by slerping rotations. The bow-draw arm no longer rolls round.
- Hands: the rig's knuckle line is each finger bone's local X, palm faces -Z (thumb at -X on the right hand,
  +X on the left). `curlFingers` folds about X (was Z: fingers bent sideways = the "morphed hand").
  `gripHandle(wrist, dir)` turns a hand so its fist closes round a handle along dir (thumb toward +dir);
  `fistCenter(wrist)` = wrist + (0, 0.085, -0.03) in hand space. Player `seatHands()` / enemy `_seatHands()`
  put the weapon in the right fist and re-IK the left hand so its fist (not wrist) is on the shaft / pommel.
  Bows are gripped the same way (limbs through the fist).
- Blade spin: the sword's edge direction (which way the flat faces) no longer follows tiny sideways tip motion;
  thrusts / held-in-you / blocks keep the flat level, and swings lead with whichever edge is nearer
  (two edges) — no more rolling the blade round between cuts.
- Idle carries: spear upright like a staff, hammer hanging head-down and forward (player + enemies).
- Enemy melee kinds (`enemy.meleeKind`, `setMelee(kind)`; `this.sword` is whatever melee weapon they hold):
  MELEE_MIX sword 55% / spear 27% / hammer 18%. Spear: POKE or TRIPLE (each poke can land), reach +0.85 m,
  type 'stab' but never skewers and is blockable. Hammer: wide SWING (60% knockdown) or overhead SLAM (always
  knocks you down), reach -0.2 m (they close in). Only sword users block. Blocking a hammer with your sword
  breaks your guard (big stagger). New PLAYER_HIT.blunt; receiveAttack takes { skewer, blockable, knockDown }.
  sim.spawn(n, { weapon: 'spear' | 'hammer' | 'sword' | 'bow' }).

### Task 3 (player part) log — 2026-12-17
- E (when anything's stuck in you or bleeding) = see to your wounds: state 'bandage'. Kneel (procedural leg IK:
  right knee down, left foot planted, hips drop KNEEL_DROP; LEG_HINGE in ik.js — thigh hinge local Z mirrored,
  shin hinge local +X), weapon laid on the ground beside you. Order: pull any lodged blade out (pullBlade),
  pluck arrows, then each bleeding part in turn (max 7, worst first).
- User asked: NO arm animations for bandaging. Instead green healing motes (HealFx in bandage.js, owned by
  PlayerBody) swirl round the part for WRAP_TIME, then the bandage pops on with a green burst.
- Bandages wrap tight (user asked): built from the body's own skinned surface (snapshot) between two planes
  across the part, only triangles whose nearest capsule is that part, pushed out 5 mm, vertex-coloured red where
  the wounds are (seep). Rigidly parented to the part's bone.
- Bound wounds stop bleeding. All wounds bound + nothing stuck in you = patchedUp: regen x4 starting 1.5 s after
  the last hit (vs 7 s), green motes drift off you while it's working. Any new hit clears patchedUp.
- Moving / C / E again stops it (finished bandages stay). Knockdowns etc abort it (dropEverything).
  Enemies treat a bandaging player as vulnerable (they come for you).

### Task 3 follow-up (2026-12-17)
- User: hide the bandage meshes for now — the function (bleeding stops, regen boost) and the green particles stay.
  `makeBandageFor(job)` / `createBandage` (tight wrap from the skinned surface) are kept, just not called.

### Task 3 remainder — plucking (2026-12-19)
- Something left in a living enemy (not held by you, not nailed to a wall) gets pulled out. enemy.js: `mgr.stuckIn(e)` returns
  an item for the player's sword left in them (`player.lodged`, not held) or a spear in them (your `spearOut` or a war-thrown
  one in `mgr.thrown`, mode 'body'): pose() / entry() / len / grabAlong() / setSlide(s) / finish(pullDir) / valid().
- `_assignPluck` (every 0.5 s, from `_assignRoles` right after `_assignCare`): after PLUCK_WAIT 0.7–2 s (x (1 + weakness)) a
  sword they can get a hand to (hilt not behind them, `_canReachStuck`) = self-pluck (`ai.pluck` kind 'self'). Anything else
  (spears always, a sword in the back, someone lying down with it in them) = the nearest free teammate within PLUCK_HELP_R
  12 m whose nearest hostile is > 4.1 m away (kind 'help'; the one it's in = 'patient', holds still, and if they're down
  they stay down until it's out). Helpers/patients drop out of role assignment. A helper aborts if a hostile gets within
  PLUCK_ABORT 2.6 m before starting; a hit on helper or patient ends it; retry after 1.2–2.5 s.
- The pull is an `attack` of kind 'pluck' (`_startPluck` / `_pluckTick` / `_pluckPose`), PLUCK_SELF_TIME 1.5 s,
  PLUCK_HELP_TIME 1.75 s: reach (0–0.3), hand closed + strain, hilt trembling (to 0.5), rip along itself (to 0.7), recover.
  One-handed: left hand (right if a bow's in the left); the other hand keeps their own weapon low and out to the side
  (PLUCK_CARRY; lower when kneeling). The model's arms are short (~0.41 m shoulder to wrist), so a self-pluck grabs the
  BLADE as near the hilt as the arm reaches (`_selfGrab`); helpers take the hilt / the shaft just outside the body.
- Helpers stand at the free end of it with it by their pulling hand and walk back as it comes. A spear standing up out of
  someone on their back (`J.steep`) = kneel at their side and pull straight up. Stuck short of the spot for 2 s (a wall,
  the map edge) = pull from where they are.
- Out: `e.release(pullDir)` (both holes gush, stagger) + trauma (self 7, helped 4). Your sword: `player.swordPluckedOut()`
  drops it on the ground under where it came out (a 0.38 s fall from the hand, `swordLoose.fall`); pick it up as usual.
  Spears are let go `harmless` and clatter down (yours to pick up, or the thrower's to fetch).
- You grabbing your sword mid-pluck (L.held) cancels theirs; you win.
- sim (dev console): `sim.leaveSword(e, 'front'|'back')`, `sim.spearIn(e)`, `sim.stuck()` (impaled / pluck job per enemy).
- Tested: self-pluck from the front (blade-grab, sword drops, enemy fights on); teammate pulls a spear out of someone
  lying down (kneels beside, pulls up, spear drops); teammate pulls a sword out of someone's back; you retrieving
  mid-pluck; a 6-enemy fight with a sword + a spear left in two of them: both came out, no console errors.
- Not done / ideas: plucked swords are dropped, not wielded (task 5's dual-wield picks this up: "a second sword pulled
  from themselves / yanked out of a teammate"); helpers don't take a spear for themselves; enemies don't pluck out of the
  player (that's R / E for you); remote players' blades in enemies (online) aren't plucked.

### Task 4 log — 2026-12-17
- Party sizes: PARTY_SIZES = 1,2,3,4,5,6,8,10,12,15,20 (MAX_PARTY 20) in the Esc menu.
- 1–3 enemies: unchanged (1–2 melee with flanking slot angles, the rest archers).
- 4+ = war party (`_assignWarParty`, every 0.5 s):
  - archers: ~22% picked when the wave forms (`ai.archerPref`), plus anyone badly hurt (weakness > 0.65) or
    swordless, hang back with bows (existing archer AI: cover, peeking, spread angles).
  - 3 front-liners ('melee', 4 if you're using the bow) at flanking angles (`_meleeSlots`). They keep their place
    (big score bonus) until spent: ROTATE_TIME 12–20 s at the front or weakness > 0.4, AND a fresh fighter is near.
    Then they rotate out: `fallbackT` (back away 1.4–2.4 s), and the freshest steps in.
  - everyone else 'reserve' (`_thinkReserve`): holds a spot on a ring (RESERVE_R 6.2 m, alternate rows +1.4 m)
    in their squad's sector — squad 0 behind the front line, squads 1/2 at ±1.95 rad (flanks). Shuffles, faces you.
    Walk up to one (< 2.9 m) and it fights you only if fewer than 4 are engaged, otherwise it gives ground.
    A death within 5 m makes nearby reserves flinch back.
  - Still only ONE enemy swing in progress at a time (canAttack), so big parties stay fightable.
  - Measured: 12-party, 20 s standing still: ~1 attack/s, max 4 within 2.6 m, 59 fps.
- Waves (`_updateWaves`): next wave starts when <= min(3, max(1, round(0.2 * party))) are left (0 for parties of
  1–2, then 4 s). Later waves come from SPAWN_R 30 m out, from a new direction, a few at a time (0.32 s apart),
  squads at slightly different angles, fading in over 1.4 s (weapon appears near the end). RESPAWN_DELAY unused.
- HUD top right: WAVE · KILLS · DEATHS (#tally; kills = enemies.kills counted once per enemy in _onDeath,
  deaths counted in main on the player's 'death' event).
- sim: sim.start() turns waves off; sim.waves(true) / sim.party(n) to test them.
- Not done / ideas: squads don't coordinate a timed pincer; no spawn-in particles (just the fade, far away).


### Faction war, spectator, blood rules (2026-12-17, user requests between tasks)
- Esc menu MODE: FIGHT THEM (as before) / FACTION WAR. War: RED count, BLUE count (PARTY_SIZES chips), YOU:
  SPECTATE / JOIN RED / JOIN BLUE. Choices saved in localStorage (combat.mode/side/red/blue). Any mode or side
  change restarts the field (`enemies.reset()`); count changes add fighters at once.
- Colours (user): normal play keeps the original green clothes; only in a faction war are the jacket ('Green')
  and vest ('LightGreen') dyed a muted red / blue (FACTIONS in enemy.js). No other outfit variety (user disliked it).
- Every enemy has `foe` (the player or an enemy of the other side), chosen every 0.5 s in `_assignFoes`: nearest,
  load-balanced (4 m penalty per sword already on that target), sticky. All AI reads the foe (position,
  openings `_foeVulnerable`, defence `_defendVsEnemy`: block cuts, step off thrusts, back off mauls). Roles are
  assigned per target group (`_rolesFor`): war-party logic for 4+ on one target, else a skirmish (swords close,
  archers hang back). Enemy-on-enemy hits go through `_hitEnemyFoe` (tryBlock -> clash sparks via
  mgr.onClash; hammer smashes the guard; slam/most hammer swings knock down via kickedDown).
- One swing at a time per TARGET (foe.lastAttackedT); archers' shot spacing per faction. Arrows pass through
  allies (segmentHit skips the shooter's faction); enemy arrows don't hit a player on their side.
- Waves per faction (`_factionWave`): each side refills from its end of the arena (arena (0,0,-6), sides along
  warAngle) when it's down to its threshold.
- Spectator: player.ghost (hidden, not updated, not targeted, no collision); free camera WASD / mouse /
  Space up / C down / Shift fast (`updateSpectator` in main.js). HUD: RED n · BLUE n · FALLEN r / b.
- Joined a side: your side never targets you, but your blade still hurts them (friendly fire on).
- Blood rules (user): bleeding never kills — player blood bottoms out at BLEED_FLOOR (1); enemies at
  BLOOD_DEATH + 0.1 L (no more shock trauma from blood loss). Low blood = slower (player down to 72% speed below
  35% blood; enemy weakness from blood capped at 0.6) and fragile: enemy lethal trauma drops from 100 to 35 as
  blood runs low, and any hit at the floor kills. Pulling a blade / arrow out of yourself can't kill you.
- Killing blows burst blood everywhere (`bloodBurst` in enemy.js; player deaths from a hit too).

### Task 6 log — 2026-12-17
- Scene blood is never cleared in play: respawn and `enemies.reset()` no longer call `gore.clearGround()` (kept, unused).
  Respawn still clears the player's own body stains/wounds. Corpses stay (still capped by MAX_CORPSES = 10).
- Dead enemies go grey over PALLOR_TIME 7 s (`_startPallor`/`_updatePallor`: skin 60% to a cool grey, clothes 15%).
- Every enemy death bursts blood (`_deathBurst` in `die(cause, dir, at, burst)`, chest if no wound point); the player's
  death bursts too (`burstDone` flag avoids a double burst on a killing hit).
- Body stains moved into `src/stains.js` (`BodyStains`, host = { ready, bounds, caps, segmentHit, _snapshot }). Player
  and every enemy are droplet receivers now (enemies keep 30 stains / 6 runs). Droplets remember the body they came off
  (`Droplets.src`) instead of a self flag, so one fighter's blood lands on the next one over.
- Blood on obstacles: droplets near a world collider (2 m grid) raycast `world.arrowTargets` (28/frame budget, then
  reuse the last surface hit on that collider as a plane). Upright splats are a separate brighter family
  (`wallSplats`, WALL_BRIGHT, shaded faces read red not black) + `wallRuns` (streak decals hanging down, only on
  near-vertical faces, never below the ground). `gore.soak(point, normal, amount)` casts big stains + runs onto the
  real surface; used when an enemy is pinned (and a few more times while they hang there) and when an enemy pins you.
- Re-hitting a wound (within 9 cm, same bone): enemy trauma x1.7, bleed x1.8; player damage x1.45, bleed x1.6; both
  with a blood burst out of the old wound.
- Weapon bloodstains: `makeStainable(g, seg, reach)` in gore.js (called by createSword/Spear/Hammer) patches the
  materials with 10 stain capsules (per-pixel, noisy edge, dark red, matte, non-metal). `stainWeaponsAt(point, dir,
  type, power)` (from Enemy.receiveHit and PlayerBody.wound) finds the nearest weapon segment within reach and paints:
  stabs from the entry to the point, cuts a smear round the contact, hammer the face. Stains are never cleaned.
- Tested in browser: no errors, 60 fps with 3 enemies + ~4000 splats; blood survives a player death.
- Not done / ideas: wall runs are static (don't grow); arrows don't stain; weapon stains don't dry.

- User (2026-12-18): healing motes dialled back (smaller 0.055, ~half brightness, fewer: swirl 1 per 0.07 s, bandage-on burst 10, arrow-out burst 6, patched-up drift ~3/s). Keep them subtle.

### UI / controls / blood perf (2026-12-18, user requests between tasks)
- Esc menu rebuilt (index.html + `partyEl` markup in main.js): two panels — CONTROLS (key caps + a per-weapon
  table: left click / hold left / right click) and BATTLE (labelled rows: MODE, ENEMIES or RED/BLUE/YOU). Was
  broken: mode/side buttons squeezed into 38 px boxes with overlapping text, labels hidden under the chips.
- Spear + hammer: HOLD LMB = the throw (user). The triple poke (spearCharge/spearTriple) and the downslam
  (hammerCharge/hammerSlam/slamGround) are gone from the player; RMB does nothing for them now. Tap = poke / swing as
  before; held past STAB_HOLD_TIME it becomes `startSpearThrow(true)` / `startHammerThrow(true)`: the throw state
  freezes at THROW_AIM (0.36) of its wind-up while LMB is down (`melee.hold`), camera zooms like the bow
  (`player.throwAiming`), release lets fly; C rolls out, RMB puts it down. Enemies still dive from an aimed throw and
  treat a wound-back thrower as open. (Enemy SLAM / TRIPLE moves are untouched.) Thrown hammer still gibs.
- Weapon switching (player.js `requestWeapon` / `weaponSwitchMode` / `applyPendingWeapon`): presses are buffered
  0.8 s instead of dropped when busy; interruptible states (recover, tails of swings, held throw, bow draw) switch at
  once. Crossfade 0.25 → 0.14 s. The swap sound (audio.js weaponSwap) is still ~0.35 s long.
- Blood performance (user reversed "scene blood never removed"): `Splats` in gore.js now CLUMPS — a splat landing
  within (r.size + size) * 0.55 of one facing the same way grows it (area-ish, max 1.1 m ground / 0.7 m walls; runs
  never merge) instead of adding a decal (750 droplets → ~50 decals). Every splat/run/pool FADES: full for
  SPLAT_HOLD 75 s after it was last added to, then out over SPLAT_FADE 45 s and its slot is freed (per-instance
  `instAlpha` attribute via onBeforeCompile). Pools: a new pool within 0.55 m of a live one reuses it; > MAX_POOLS 40
  makes the oldest idle ones start fading. Body stains, weapon stains and gibs are unchanged.

### Faction war to the end, enemy healing, groups & armies (2026-12-18, user request)
- War has NO respawning (user): `_factionWave` is gone; `_checkWar` sets `enemies.result = { winner, t, left }` once a side
  has nobody standing (you count for your side while alive). Banner "RED WINS" / "NO ONE LEFT STANDING" (#banner,
  main.js updateHud), ENTER = new battle (applyMode). Winners wave now and then (Wave clip). Menu count changes don't
  top a side up once it's decided. You don't respawn in a war (`player.canRespawn`); 4 s after dying you watch as a
  ghost (body stays). Spectating no longer shows your own screen blood.
- Enemy healing (enemy.js `_assignCare` / `_thinkCare` / `receiveCare` / `endCare`, both modes): a hurt fighter
  (weakness > 0.35 or bleeding > 0.012 L/s) with no hostile within CARE_START 7 m gets the nearest healthy teammate
  (weakness < 0.3, no hostile within 5 m, not a front-liner unless 9 m clear) as a medic: patient steps 2.5 m back
  from the trouble and kneels, medic kneels at their side for TEND_TIME 4.5 s (green motes, manager-owned HealFx) ->
  every bleeding wound bound (`w.bandF` 0), trauma x0.6, +0.25 L, `hardy` x0.85 (incoming trauma multiplier, min 0.7).
  No medic free + badly hurt (and 9 m clear) = self-care: SELF_CARE_TIME 4 s, each wound 45% chance to be slowed
  (bandF 0.45), trauma x0.9. Max a quarter of a side busy as medics; 3 treatments each; care CD 18 s (6 if
  interrupted). Hostile within CARE_ABORT 3.2 m, a hit, partner down/dead = both get up. Kneeling = an opening
  (`_foeVulnerable`) and preferred targets. Kneel = procedural leg IK (`_kneelPose`, same as the player's) + model drop.
  Care partners ignore each other in `_separate` (it used to push the medic off at 1.5 m).
- Armies (war only): each side picks a style at the start, shown in the HUD — ARMY_STYLES skirmish (≤3) / WARBAND /
  ARCHER HOST / SHOCK TROOPS / SHIELD WALL: shares of bows / reserve / flankers, advance speed, and `holdUntil`
  (lines hold their ground until the strength ratio is that good, or 60 s pass). `_planArmy` splits a side into
  groups (lines ≤ 6, bows ≤ 6, a flank party, a reserve) formed up at its end: lines abreast at 12 m, bows 17.5 m,
  reserve 21 m, flankers 13 m and 11 m to one side.
- `_commandWar` (every 0.5 s, replaces per-fighter foe picking in war): lines advance as a block (anchor moves only
  when the members are in their formation slots) and charge together within ~9.5 m (or when hit first); a line
  badly outnumbered where it stands falls back onto its bows. Bows hold 7 m behind their line and focus whoever is
  nearest it (self-defence if someone's within 6 m); with odds > 2.2 and ≤ 2 enemies left they go in. Reserve waits
  6 m behind the line, commits when the lines are under 55%, odds > 1.6 after 20 s, it's attacked, or after 55 s.
  Flankers swing round to 11 m off the enemy's side then hit. Engaged fighters share out enemies near their target
  (max 3 on one) and then the usual `_rolesFor` (skirmish / war-party ring) applies. Holding fighters are role
  'reserve' with `ai.holdPos` (formation slot) and fight anyone who walks up. A group's last survivor joins the
  nearest group still fighting.
- Point-blank archers: `ai.pointBlank` (40% of bowmen, 12% of others, both modes) keep the bow up down to 2 m:
  snap draws (0.5 s) under 8 m, step back/sideways between shots, only draw steel under 2 m.
- Tested: 12 v 12 Archer Host vs Shield Wall ran ~2.5 min to RED WINS (7 left), medic pairs formed mid-battle;
  isolated test: medic walks over, both kneel, bleeding 0.03 -> 0, trauma 55 -> 33, hardy 0.85; self-care works.
- Not done / ideas: plucking blades out of teammates (task 3 remainder); groups don't pick terrain / cover as a unit;
  fight-them mode still uses the old war-party ring (no armies there).

### Thrown hammer + bludgeon wounds (2026-12-18, user request)
- Thrown hammer no longer gibs/explodes anyone (`LooseHammer.strike`, hammer.js): `applyHit(hit, { type: 'blunt',
  power: 1, force: THROWN_FORCE 2.2 })`, then `e.launch(vel)` without gib (standing: 7–9 m/s out, 4.2–5.4 up; lying:
  bounced 2.5–3.5 / 1.6–2.3). Emits 'hammerHit' { thrown, killed, severity } -> main.js: hitstop 0.18 (0.24 if it
  killed), shake 1.25, extra boneHit + kickImpact at the point. Enemy SLAM / gibs.js untouched (launch {gib} still exists).
- enemy.js `receiveHit(..., { force })` -> `_assess(..., force)`: trauma x force, bleed x (1 + 0.4·(force-1)). Blunt
  organs: skull caved (lethal 60%, 90% when force > 1.5), chest 'ribs' (+8) or with force > 1.5 a 55% folded 'chest'
  (+25 -> lethal), neck = 'spine' (35%·force, +35) else crushed 'windpipe' (+12) — no more carotid jets from a hammer,
  limbs (LIMB_ZONES) 'bone' snapped (35%·force, +6) — no femoral/brachial bleeds from blunt, belly 'spleen' (+10).
  Thrown ≈ head/neck lethal, chest ~55% lethal at full health, limbs 30–48 trauma. Broken bones are labels only (no limp).
- Bludgeon look (`_woundVisual` blunt branch, shared by the player via makeWoundVisual): a big matte purple-red
  contusion decal (gore.js `bruiseTextures`: blotchy, dark middle, petechiae, dome bump = swelling, renderOrder 2) under a
  wet `burstTextures` star split (pulped dark centre, 4–7 ragged tears, torn skin flaps, swollen-lip bump). Skull hits that
  cave in (organ 'skull', player power > 0.7, or force > 1.5) get `crushTextures` instead: a dented crater with skull
  shards and pulp. Sizes x (0.8 + 0.25·force), chest crush x1.3. Spatter decal round it = `radialSplatterTexture` (a
  ring, not a line). Streaks: 2 (3 thrown), thinner, spread across the split, half speed (seeping).
- Blood: `bluntBurst(gore, p, n, dir, amt, power, skull)` (exported from enemy.js; used by `_impactBlood` and
  PlayerBody.wound) = 7–10 sprays in a ring round the impact + back off the hammer face + heavy gobbets + mist (red haze
  when big). Player blunt wounds clot over tau 16 s (seep longer); `PlayerBody.wound({ ..., force })` accepted.
- Extra sounds on enemies: a second boneHit(1) on caved skull / folded chest / snapped bone / thrown; fleshStab for thrown.
- `sim.bludgeon(e, zone, force)` (sim.js) for testing wounds without aiming.
- Not done: player.js receiveAttack doesn't pass `force` yet (agent "throws" owns enemy thrown hammers hitting the player).
- Kill blood (user: "a faded circle that fades out slowly… an arrow headshot looks like a weird circle floating"):
  the circle was `bloodBurst`'s slow mist puff (0.65 m point sprite growing 3.2x over ~2 s, a smooth disc); at bow range
  the droplets are sub-pixel (and the main spray flies away from the shooter behind the head), so only the disc showed.
  Now: Mist shader (gore.js) breaks every puff up with per-puff noise into wisps + a speckle of fine drops, grows 1.5x
  (was 3.2x) and thins faster; bloodBurst's mist is small/fast/short (life ~0.6 s) and it adds `bloodStreams` (tight jets
  of big drops that stretch into streaks, readable at range). New `Enemy._killSpray` on any killing hit: arrow/stab
  kills blow out the far side (headshot = spray + streams + mist out the back of the skull), back-spatter + streams out
  of the entry toward the shooter, and `wound.spurt`: the killing wound pumps 6–9 (head) / 4–6 weakening, slowing
  spurts (in `_woundFx`). bluntBurst's hanging haze replaced the same way. Note: mist is also used for landing dust
  (`_landHard`, gibs) and is blood-coloured there too (unchanged).

### Task 8 log — ragdoll-ish falls (2026-12-18)
- `src/ragdoll.js` `Ragdoll(model, host)`: Verlet skeleton of 21 particles at the shared rig's joints (hips, hip joints,
  belly, chest, shoulders, neck, head centre, elbows, wrists, hands, knees, ankles, toes), fixed 1/120 s sub-steps,
  7 iterations. Rigid pelvis block + rigid chest block joined by a ball joint at the belly; spine bend/twist, neck and
  folding limits as distance ranges (from the rig's rest pose). Knees: hinge about minus the pelvis right axis (bend
  forward only, kept in plane); elbows: never bend backwards (hinge may roll with the upper arm); cone limits on the
  hips, the head, the elbows behind the back. Collides with the terrain (`heightAt` + per-particle radius) and the
  world's collider circles, with friction; inelastic. Sleeps when still (0.6 s under 6 cm/s); `impulse(point, vel)`
  / `addVelocity(vel, upper)` wake it.
- Bones are driven from the particles as rotations relative to the pose when the fall began (frame = bone direction
  + hinge), so the rig's own axes never matter. Feet are children of Root in this rig: placed at the shin ends.
- At the start it can chase the animation (drive, 1/s, held then faded): deaths follow the Death clip for ~0.5 s
  (keeps the authored fall + momentum), then go limp; ground contact stops any clipping. The fighter's root stays put
  while driven, then follows the pelvis (so pools, targeting, the camera follow the body).
- Getting up (enemy `_updateDown` rise, player 'down' rise): `beginRecover(dur)` turns + shifts the root so the clip's
  lying pose lines up with the body, then blends world rotations from the ragdoll into the reversed Death clip.
- Enemy hooks (enemy.js): `_startRag(dir, opts)` from `_fall` (every death), `kickedDown`, wall tear-off (pitches
  forward limp; the old `topple` is no longer used), landing from `air`, `launch` without gib (`_launchRag`: flies as a
  ragdoll; `_ragLand` -> `_landHard`). Hits on a lying body knock it (receiveHit -> rag.impulse; blunt hardest).
  Stopped for impale (alive), nailToGround, liftOnBlades, tossedUp. A corpse carried on a spear: root moves are
  applied to the particles. Settled corpses (deathT > 4, asleep) skip the mixer and the rag write entirely.
- Player hooks (player.js): `startRag`, knockDown (now `knockDown(dir, { hammer })`), die (pinned/topple -> forward
  push, else Death clip drive), rise recover, respawn stops it. While ragdolled the player's own collision is off.
- No collision between living fighters and ragdolls either way: walking into a body never shoves it.
- User request (same session): knocked down by a hammer (`receiveAttack` blunt + knockDown) = `down.stayDown`: you
  lie there until you move / press Space (after DOWN_MIN).
- Bugs found while testing: seeding the knee hinge from the idle (left leg turned out) made a sideways knee;
  pushing a straight joint "past the line" and capping limb straightness both made legs buzz.

### Enemy throws + healing punish (2026-12-18, user request)
- Enemy throws (enemy.js "throwing the spear / hammer" methods + EnemyManager thrownSys/addThrown/updateThrown/canThrow):
  spear / hammer wielders sometimes throw at THROW_MIN 5 – THROW_MAX 16 m (clear line, no teammate in the way, facing,
  weakness < 0.75). Chance THROW_RATE spear 0.14/s, hammer 0.09/s (x1.3 for reserves waiting their turn), per-fighter
  THROW_CD 9–15 s, any target gets at most one wind-up at a time and THROW_GAP 3.5 s between throws (1.2 s if he's down
  or kneeling). The throw is an `attack` of kind 'throw' using the player's own THROW / HURL poses slowed THROW_SLOW
  (1.55 / 1.45: ~0.7 s from wind-up to release) + the stabCharge tell; it blocks other swings at that target until the
  release. Speeds THROW_SPEED spear 27, hammer 18 m/s; aimed at the chest (lower if down / kneeling), leading, drop
  allowed, error by distance / weakness / skill.
- Flight reuses LooseSpear / LooseHammer with an owner: `sys.owner` (thrower) + `sys.player`. They never hit the
  thrower's side (spear hitSet.faction / hammer segmentHit exclude = owner), and hit the player through
  `player.hitByThrown({ kind, hit, dir, from, attacker, mesh })` (new, player.js):
  spear — sword block deflects it (it clatters down, harmless); else stab damage x1.3 + stagger, and on a torso / belly
  hit THROWN_SPEAR_LODGE 50% it goes through and STAYS IN you (`lodgeThrownSpear`: body.skewer exit wound + impaledBy,
  same as an enemy sword left in you: shuffle only, R / E wrenches it out); a roll's i-frames let it fly past.
  hammer — blunt damage x1.7 (THROWN_HAMMER_DMG) with wound force 2.2 (bludgeon's bruise / crushed skull) +
  knockDown(dir, { hammer: true }); a sword guard is smashed (guardBroken + 12). Never gibs.
  Misses land as usual (walls / ground). Enemy-vs-enemy (war) uses the existing body-hit code (skewer / launch).
- After the throw they're empty-handed through the follow-through, then draw a sword (`_drawSidearm`, a plain
  createSword). `ai.fetch`: once it has landed they walk back for it (`_fetchTick`) unless a foe is within 3.2 m of
  them or 4 m of the weapon (then they fight with the sword and look again in 1.5–3 s), give up past 30 m; pickup =
  attack kind 'pickup' (hammer.js PICKUP pose on one knee, grab at PICKUP_GRAB) -> the sidearm is dropped from the scene
  and they hold the spear / hammer again (pulled out of anyone it's in). A spear lodged in the player is lost to them.
- Healing punishment: `mgr.isPunisher(e)` (once a frame): player kneeling (state 'bandage') -> the 2 nearest non-archer
  fighters within 14 m (hammers count 2.5 m nearer), lying down ('down') -> 1. Punishers (`ai.punish`) drop out of
  the reserve ring, sprint straight in (5.4 m/s, no flanking slot), don't stop to fetch, and the pair may swing
  together (canAttack: 0.25 s apart, ignoring each other's swing in progress). Everyone, against a kneeling / lying
  foe (`_foeLow`): hammers always SLAM (engage range -0.4 m to be right over him), swords always thrust, spears
  favour the flurry, and thrusts / pokes are aimed down (`_lowerThrust`); spear users at range throw (2.5/s chance);
  archers drop their cooldown for a quick shot. Fairness: nobody swings at the player in his first DOWN_GRACE 1 s
  on the ground.
- An enemy SLAM that lands on the player while kneeling (bandage) or lying (down) = `player.explode(dir, power, gibs)`
  (new): gibs.js on a host { root, position, bones.Abdomen, skinned (the player's skinned meshes) }, the held weapon
  (a clone) and any spear stuck in you fly as pieces, state 'dead' + 'death' (die()'s bookkeeping inline), ragdoll
  stopped, model hidden, `gibbed = true` ('gib' event: hitstop + shake). updateAttachments hides held weapons while
  gibbed; respawn() shows the model again. (Thrown hammers never gib anyone.)
- receiveAttack takes `force` (passed to body.wound) for the thrown hammer.
- sim: sim.spawn(1, { weapon: 'spear' | 'hammer', ahead: 9, ai: 'normal' }); sim.throwAt(e) (throws now, then fetches);
  sim.thrown(); sim.wound(zone) / sim.kneel() (start bandaging) ; sim.fight(); sim.explode().
- Not done / ideas: no shout / voice when they spot you kneeling (no such sound yet); the player can't pick up an
  enemy's thrown weapon; enemy-vs-enemy slams on kneeling foes don't gib (player only, as asked).

### Online PvP multiplayer + GitHub Pages (2026-12-18, user request)
- Hosted on GitHub Pages (static only), so there's no game server. `src/net.js`: PeerJS (WebRTC) rooms; the public
  PeerJS broker does signalling only. The host's peer id = prefix + a 5-letter room code; clients connect to the
  host, who relays (star topology). Invite link = `?room=CODE` (auto-joins). PeerJS's default STUN/TURN is used.
- `src/multiplayer.js`: each client owns its own fighter and sends a pose snapshot at 20 Hz (root, model, every bone
  quat + pos, each weapon's world transform, flags: dead / blocking + block time / i-frames / down, name, K/D).
  `RemotePlayer` = SkeletonUtils clone of a fresh player.glb + its own `PlayerBody` (capsules, wound decals), played
  back 110 ms behind with interpolation.
- Hits are attacker-authoritative: remote fighters are listed in `enemies.extraTargets`, so `enemies.segmentHit` /
  `applyHit` route every weapon (sword, spear, hammer, arrows, thrown spear/hammer) to `RemotePlayer.receiveHit`,
  which sends `hit` to the victim and shows the wound at once. The victim runs its own `receiveAttack` (damage,
  wound, stagger / hammer knockdown) and broadcasts `wound` so third players see it. Blocks: the attacker reads the
  victim's latest blocking flag (`tryBlock`, sends `blocked` → victim `remoteBlocked()` gets the riposte window);
  if the victim's own client says blocked it sends `blockedYou` → attacker recoils.
- No impaling / skewering of remote players (`!e.remote` in player.js + spear.js): no shared-state hostage locks.
- PvP is MUCH tougher (user): `PVP` in multiplayer.js — damage x0.22, bleed x0.3, regen x2.5 (Player
  `damageScale` / `bleedScale` / `regenScale`). A sword cut does ~3-5 blood, a hammer swing ~6-9.
- In a room: mode 'pvp' (no AI, no waves), respawn on a ring 7-13 m from the middle away from others. Kill credit =
  last player to hit you within 15 s. HUD tally = room code + everyone's K/D + kill feed.
- Online the Esc menu does NOT pause: your fighter stays in the world with no input (IDLE_INPUT in main.js).
- Remote arrows are shown (re-fired locally as `harmless`); the shooter's client decides hits.
- `vite.config.js` base './' and model URLs use `import.meta.env.BASE_URL` (works at /combat-game/).
  `.github/workflows/pages.yml` builds and deploys on every push to main.
- Not done / later: co-op vs AI online (the enemy sim is local-only), remote bow string pull, interpolated hit
  rewind (hits are judged against the ~110 ms-old pose you see).

### Hammer jump slam (2026-12-18, user request)
- Jump + LMB with the hammer = `hammerDive` (hammer.js DIVE): chambered overhead and held while falling (you're
  dragged down at ≥6 m/s), hits whoever the head passes through on the way down, then on landing `hammerImpact()`:
  within DIVE_RADIUS (2.3 m) of a point 1.1 m in front, anyone lying down / ragdolled / dead EXPLODES (Enemy.explode),
  anyone standing takes a blunt hit (power 0.55–1 by distance) and is launched off their feet. C rolls out of the tail.

### Online co-op + faction war, host-decided rules (2026-12-18, user request)
- The HOST runs the AI exactly as in single player; clients' EnemyManager is `puppet` (reset/waves spawn nothing).
  The host sends every enemy's pose at 12 Hz as one binary packet (`es`: all live ids, then posed records — settled
  corpses only every ~1 s; Int16 bone quats, positions for Root/Body/Hips only — no other bone translates) + thrown
  spears/hammers (`lw`). Clients show `EnemyPuppet`s (faction-coloured `_makeModel`, own PlayerBody for wounds).
  Player poses use the same binary record (62 bones).
- Client hits on a puppet → `ehit` to host → host re-finds the hit on the real Enemy capsules near the point and
  `applyHit`s it (attacker = that client's RemotePlayer); `ekill` credits the client. `eblock` gives the host enemy
  its riposte when the client saw the guard; `elaunch` / `egib` for hammer launches and the jump slam.
- Host enemies fight remote players via `extraFoes` + `remoteHostileTo` (co-op: always; war: opposite side) through
  the enemy-vs-enemy code path; RemotePlayer duck-types tryBlock / receiveHit / recoil / kickedDown / launch / attack
  (the remote's current swing is synced as `ma` so the AI can read and block it). `_checkWar` counts remote players.
- Every wound on a host enemy is broadcast (`ew`); positional sounds are forwarded in batches (`snd`, with per-sound
  "don't send back to" ids so no one hears their own twice); player move sounds as `pe`.
- Rules (host menu, sent in `meta` every 0.5 s): mode CO-OP / FACTION WAR / DUEL, enemy counts / army sizes,
  FRIENDLY FIRE (allies' blows pass through when off: `shielded` + `localAttack` in segmentHit), RESPAWNS (war
  defaults to off), PLAYER HITS toughness NORMAL / TOUGH (x0.45) / VERY TOUGH (x0.22) — applies to player-on-player
  hits only, enemies always hit for real. Hosting keeps your current game; clients' mode controls are locked;
  everyone picks their own side in a war (an online side change only re-places you).
- Limits: clients can't impale / skewer / nail AI (stabs just wound); host-side impaling shows via pose sync.

### Strong / weak AI per side + offline toughness (2026-12-18, user request between tasks)
- Esc menu: WEAK AI / STRONG AI per war side (red, blue) and for normal fights (`enemies.skill = { red, blue, fight }`,
  saved as `combat.skill.*`); takes effect at once on everyone of that side (`EnemyManager.setSkill`, `Enemy.setBrain`).
- User rule: NO stat differences — same weapons, damage, health, move/swing/roll speeds. Strong = decisions only
  (src/tactics.js): whole kit always (sword, spear, hammer, bow) and switches with range/situation; free kick (no damage,
  staggers / knocks off balance), jumps (the player's jump numbers) and the hammer jump slam; rolls in on archers;
  hit-and-run spacing; never trades into an incoming swing; vs another AI waits at the edge of its reach until it can't
  answer (capped ~1–2 s); perfect-ish reads (blocks, steps off a stab on release); rolls out from under arrows in flight;
  point-blank bow; kept-range archery with cover. Swaps / hops only out of reach (a swap is an opening).
- Fixed along the way: `_separate` also pushed fighters away from the OTHER side when either was an archer (stalled
  duels at 2.4 m). Now teammates only.
- Measured (accelerated sims, 3v3 war): weak v weak 4–4; strong v weak 10–1 (1 draw), usually 2–3 strong left.
  Strong v strong fights run long (often 150 s+).
- TOUGHNESS (Esc menu RULES row) now works offline in every mode (`combat.toughness`, default NORMAL = unchanged);
  online the host's rule now also scales AI hits on players (online default is still VERY TOUGH).

### The land beyond the walls (2026-12-18, user request: "the background looks like it cuts out")
- Was: a 9 m dirt bank behind the walls, the 130 m ground square ending, flat sky behind (looked like a bowl).
- Now (src/vista.js): the palace sits on a hilltop. `outerLand(x, z, WALL)` (added into `heightAt`, 0 inside the
  walls) = low rubble bank, the brow at ~46–60 m, a long slope down ~64 m to a valley (lakes at WATER -74 in its
  hollows), rolling hills from ~300 m, mountains from ~1 km (tallest north-west, toward the sun), a high rim to 3.4 km.
- `buildVista`: a polar-grid mesh out to 3.6 km. Its inner rings are snapped onto the courtyard terrain square's edge
  (65 m, 5 cm under it) so the two meet without a seam. No polygonOffset: at grazing angles it pushed the land behind the lake.
  Triangles must wind CCW seen from above (the first try drew nothing from above).
- Haze replaces three's fog (ShaderChunk fog_* patched at import of vista.js): height fog (HAZE density/base/falloff,
  thins with altitude so peaks stand out), coloured per view direction (warm toward SUN_DIR). The sky (`dressSky`)
  fades into the same `hazeColor` at the horizon and has drifting procedural clouds (uTime). scene.fog stays a FogExp2
  only so three turns fog on; its colour is unused.
- Far scenery = Quaternius models only: ~950 trees (Tree_1/2/3, DeadTree_2 from ruins.glb; `farTree*` protos) scattered
  by `forestAt`, plus two ruined watchtowers (`far_*` protos at K*2) on far hilltops. Far protos: no colliders, shadows or
  arrow hits, split into 16 angular x 2 distance sectors so out-of-view ones are culled. Still 60 fps (vsync cap).

### Faction war: launch screen, players on opposite sides, AI fights every player (2026-12-18, user request)
- Bug fixed: in a war the AI picks targets per group from `EnemyManager._hostileUnits(f)`, which only had the host's own
  player and the other side's AI; joined players (`extraFoes`, RemotePlayers) were only used by `_assignFoes` (normal
  fights). Now `_hostileUnits` includes every remote player on the other side, and side strength counts them (1.2 each).
  Tested host RED + joiner BLUE: all red AI went for the joiner, blue AI for the host.
- Menu (main.js `renderWar`, styles in index.html `.army`): picking FACTION WAR no longer starts a battle; it opens the
  setup: RED vs BLUE cards (soldier count, WEAK/STRONG AI, the players on that side by name, JOIN button), WATCH THE
  BATTLE (spectators listed), and LAUNCH FACTION WAR (host / alone: new battle with those settings, straight in).
  During a war it reads BATTLE IN PROGRESS / X WON, with live "n STANDING" per side; the button restarts.
- Online: the host's setup is published as `rules.lobby = 'war'` (DEFAULT_RULES.lobby), so joiners see the setup and
  pick their side before the launch (their side is sent in snapshots `sd` during the lobby too); the host's AI skill is
  sent in meta (`skill`) for display. Clients can't change armies or launch. The menu refreshes every 0.5 s while open.
- A side change mid-war (alone or online) just moves you (fresh) to your side's end; it no longer restarts the battle.

### Dead bodies / gibs fade away (2026-12-18, user request)
- Nothing from a death piles up any more. Every gib piece (body parts, meat/bone chunks, flung weapon copies, a spear
  that was through you) lies there, then sinks into the ground and is removed: body parts after ~10 s (±10%), small
  chunks after ~7 s, sinking over 2.5 s; body parts also fade out. Part geometry + per-part gib materials are
  disposed; shared meat/bone/weapon materials are not. Shared by enemy and player explosions (`src/gibs.js`
  `_expire` / `_remove`; the MAX_CHUNKS cap stays as a backstop).
- Your own dead body (when you don't respawn: faction war spectating, online with respawns off) lies 10 s, then sinks
  0.7 m and fades out over 3.5 s and is hidden (`Player.updateCorpse` in `src/player.js`, timeline `CorpseFade` /
  `BodyFade` in `src/gibs.js`; the ragdoll's particles are lowered). main.js calls it while you spectate. Fading uses
  cloned materials, restored when it's gone; respawn resets everything. Normal respawn (4 s) is unchanged.
- Other players online: their client sinks their body (it comes through the snapshots); `fadeDeadBody` in
  `RemotePlayer.update` (`src/multiplayer.js`) fades it on the same clock and hides it, whole again when they're back.
- Enemy corpses unchanged (MAX_CORPSES fade); blood on the ground unchanged.

### Dropped enemy weapons sink away (2026-12-18, user request)
- A dead enemy's weapon no longer lies about for good. What falls from their hand (sword / bow / spear / hammer) lies
  9 s (`LITTER_WAIT`, counted from when it lands), then sinks 0.3 m into the ground while fading out over 2.5 s and is
  removed; a sword left stuck in a wall fades in place. Thrown spears / hammers whose thrower is dead: 9 s after the
  death (loose on the ground, in a wall / tree), the same; one lodged in a corpse goes as that corpse fades; one with
  bodies nailed up on it stays until they've faded; one in a living fighter stays. Flown out over the walls with the
  thrower dead: sinks at once. The MAX_THROWN overflow (oldest loose one) also sinks after 9 s instead of lying forever.
- Code: `src/enemy.js` — `Enemy._deadUpdate` / `_discardDrop` (also takes the hidden back-slung weapon out of the scene),
  `EnemyManager._ownerlessThrown` / `_sinkThrown` (from `updateThrown`), `discardWeapon` / `_updateLitter` /
  `_litterStart` / `_litterEnd`, helper `weaponOwn`. Only each copy's own materials (cloned GLB materials, stained steel,
  bow string line + its geometry) are disposed; mesh geometry is shared with the loaded GLBs and never disposed.
- A gibbed enemy's weapon goes through gibs.js expiry (it now passes `own: weaponOwn(w)` so it fades and is freed).
- The player's own lost weapons (gold glow, F to pick up) never go through any of this.

### Audio dropping out in big fights (2026-12-18, user report: "audio randomly clips out")
- Cause: every placed sound (audio.at) builds its own graph with an HRTF panner; a 15 v 15 war asked for ~54 a second
  (enemy footsteps 21/s, blood spurts 9/s...) = ~49 HRTF panners + ~330 sources a second -> audio thread overload.
- Fix (audio.js `admit`, voice budget): TIER per sound kind (0 detail: steps/drips/swaps/rolls, 1 body: spurts, swings,
  pain, 2 blows landing). Per tier: REACH 20/45/80 m, PER_SEC 6/7/14 of one kind, skipped once BUSY 14/24/40 placed
  sounds are playing (a blow within 8 m always plays). HRTF only within 10 m, equal-power beyond. Same battle after:
  ~18 panners + ~115 sources a second. The context also resumes itself if the browser suspends it (setListener).

### Toughness split: players vs AI, and per player online (2026-12-18, user request)
- User: wants to play with someone less experienced: players tough, enemies fragile, and individual players set apart.
- TOUGHNESS (multiplayer.js) now FRAGILE 1.6 / NORMAL 1 / TOUGH 0.45 / VERY TOUGH 0.22 (x damage taken);
  `toughBleed(name)`: FRAGILE 1.35, NORMAL 1, tougher 0.3 (PVP_BLEED).
- Menu block TOUGHNESS: PLAYERS (alone: yours, saved combat.toughness; online: rules.toughness for everyone, clears
  overrides), ENEMIES / AI (alone: combat.aiToughness; online: rules.aiToughness), and online the host gets a row per
  person (rules.tough[peerId] overrides; picking the same as PLAYERS removes it). Clients see their own value in a note.
- AI toughness: `EnemyManager.toughScale` (set by mp.applyToughness every frame) scales trauma / bleed / arterial in
  Enemy.receiveHit; blows that are lethal anyway (skull etc.) stay lethal. Only matters where the AI lives (alone / host).
- This is a stat setting the user asked for explicitly; WEAK / STRONG AI still never changes stats (decisions only).

### Task 5 log — getting stabbed, escapes, dual-wield, pickup (2026-12-19)
- **Run through:** the enemy holding a stab in you lowers the blade with you as you sink to your knees (kneel pose on 'skewered' when not pinned). Then it kicks you off (blade stays in) or rips it out; either way you go down with `stay`, so you're on the ground.
- **On the ground:** SPACE gets up as before. **C rolls away** (after 0.45 s): `escapeDir` tries 24 directions, avoiding walls, the map edge and foes, leaning toward your stick input. The roll starts partway through the clip (you're already low) with longer i-frames, and you come up *running* (`escapeRun` 0.8 s at sprint speed). With a blade still in you, you can run weak (3.0 / 4.3 m/s instead of 1.6), no weapon, and pull it out once clear. Costs 4 blood with a blade in you.
- **Enemies on your sword fight back:** if you hold them 1.0–1.8 s (and they're not too weak, down or pinned) they act. **Rip** (40%): grab the blade with the left hand and slide themselves off it; you stagger back holding your sword. **Kick, keep it** (32%): boot you down, your sword stays in them (pluck it later, or they pull it and keep it). **Kick, it comes out** (28%): boot you down, your sword comes with you.
- **Sword pickup:** with your sword away (stuck in someone, lost or taken), F (or LMB) near a fallen enemy's **sword** (not a spear, hammer or bow) takes it. Your old one stays where it was: left in the living body it was in (they can pull it out and keep it), or it sinks away.
- **Enemy second swords:** a sword pulled out of themselves (yours or anyone's) is kept as a second sword. A swordless non-strong AI goes to pick up a loose sword (one lying on the ground, a dead man's, or yours if it was knocked out of your hands). If they take yours, the hint reads "THEY HAVE YOUR SWORD — TAKE ONE FROM THE FALLEN", and you get it back from their body once they're dead. The strong AI doesn't scavenge (decisions-only rule: it doesn't go shopping mid-fight).
- **Two swords:** a mirrored guard (both blades up and splayed, `dual.js`). The second blade has its own hit window (`_attackHits` runs the blade check twice). Dual blocks, a passive parry chance (0.3), a wider block arc, and much higher block/react odds (1-(1-x)^2). Same damage per blade, no stat boosts. Attacks: double cuts, a **double thrust** (`dualStabCharged`), and a **scissor finisher** (`dualScissor`, belly height) when you're weak.
- **Cut in half:** the double thrust skewers you. While held, there's a chance (0.45, more the lower your blood) it **tears both ways** (`_startTear`, ~0.34 s heave). The scissor finisher hitting the waist (or an arm at the waist) when blood ≤ 45 does the same. `Gibs.halve` splits the frozen body at the belly: the top half drops and rolls onto its back, the legs stand ~0.6 s then topple, and both cut ends pump blood in beats for ~3.5 s and then ooze, with guts, a spine nub, mist and a pool. Dead player (`player.halve`).
- **Sim helpers:** `sim.runThrough(e, 'kick'|'tear'|null)`, `sim.impale(e, force, wait)` (force 'rip'|'kickKeep'|'kickOut'), `sim.dual(e)`, `sim.halve()`, `sim.floor()`.
- **Tested in the browser (sim):** kneel and lowered blade; rip/kick → down; C roll away (5.5 → 12.7 m from the enemy, comes up at about 5.7 m/s); all three off-the-blade choices; pickup from a corpse with the old sword left in a live enemy; that enemy pulling it out → dual-wield; an enemy pulling *your* sword out of itself → you lose it → you get it back off its body; a swordless enemy scavenging a corpse's sword and stealing yours off the ground; dual guard pose; a dual fight (double cuts and double thrust seen); tear → halved; scissor finisher → halved 4 times out of 4; enemy halved for a look. No console errors. `npm run build` passes.
- **Not done / ideas:** enemies can't be halved by the player (no player dual-wield); the dual-stab tear only applies to the player; the halves don't collide with walls (they only fall a short way, so it's fine in practice).

### Task 7 log — air attacks + jumping (2026-12-19)
- **Air attacks** (LMB while airborne, player only; not the bow). After one, `airCD` = `AIR_COOLDOWN` 1.0 s, which only
  counts down once you're back on the ground, so you can't chain them in one jump.
  - **Sword:** `AIR_CUT` (moves.js), a leaping overhead cut: up behind the head, then hard down onto the head (power 1.15,
    small lunge). It reuses `startMelee` with `{air: true}` (no stab-hold in the air).
  - **Hammer:** the old jump slam (`startHammerDive`), now on the shared cooldown.
  - **Spear:** `SPEAR_DIVE` (spear.js), a plunging dive. Overhand grip, both hands on the shaft (left above right),
    held high while you rise, then driven down (falls at 7.5 m/s or more, carrying you forward). It hits anyone on the
    way down (1.0) and anyone lying under you on landing (1.3). The point goes into the ground (`spearGround` event:
    thud, shake, hitstop) and is wrenched out. C rolls out of it after 70%.
- **Jump pose** (`applyJumpPose`): there's no jump clip, so the legs are IK'd over the clips with `legIK`. On the way
  up they tuck (the lead knee forward, the other trailing; the lead swaps every jump). On the way down they reach for
  the ground (by vy). `jumpW` fades in and out, so it blends with walk/run. Landing: a short dip (`LAND_DIP` 0.3 s,
  scaled by fall speed) with the feet kept on their clip spots and a little torso bend.
- **Rig quirk worth knowing:** FootL/FootR are children of Root, not of the shins, so moving a shin leaves the foot
  behind. `legIK` (ik.js) carries the foot along. The idle clips don't key the feet, so the player and enemies now
  restore the foot bones before the mixer and save them after (`feetSaved`). Kneeling (player + enemy) uses `legIK`.
- Enemies get no air attacks (they don't jump). The strong-AI rule is unaffected.
- Controls table updated (sword: leaping overhead; spear: plunging dive). multiplayer.js sends `spearDive` as a poke;
  tactics.js counts it as an attack.
- **Dev knob:** `game.timeScale` (main.js) scales dt for slow motion while looking at poses (1 = normal).
- **Tested (sim, fight mode):** the jump tuck and reach, the landing dip, and the feet back at rest on idle. The air cut
  hits a head from above (1.5 and 1.9 m). The spear dive hits a standing enemy on the way down and a lying one on
  landing. The cooldown blocks a second air attack (cd 0.98) and lets one through after 1 s. The hammer slam still
  works. Kneeling still looks right.

### Task 9 log — animation bug fixes (2026-12-19)
- **Bow arm spinning.** Several causes, all fixed:
  - `twoBoneIK`'s partial-weight roll lerped through zero, and had a sign bug on the mirrored arm. It now carries the
    animated hinge with the swing, rolls by a signed angle about the bone, and keeps that angle continuous per bone
    (`userData.ikRoll`) unless it winds past 1.25π.
  - The draw poles ran nearly along the arm; they're now built from aim × up.
  - `drawEase` snapped at the end of the follow-through. It now holds its last value while fading.
  - The fade-out aimed at a point that could swing behind the body. It's now kept relative to the body (`aimLocal`).
  - The bow hand's grip was slerped by aimW. It's now gripped fully, and `settleBow` rate-limits the bow's
    root-relative turn.
  - New `limitTurn` (ik.js) caps each arm bone's root-relative turn per frame while the bow is out.
  - Measured: every arm bone and the bow stay under ~0.37 rad a frame standing, aiming up, and moving in all four
    directions.
- **Morphed hand.** The left wrist was twisting up to π on the pommel (forehand slash), which collapses the skinned hand
  into a blob. New `spreadTwist` (ik.js), run on both arms at the end of `updateAttachments`, moves wrist twist into a
  forearm roll and keeps the hand's world orientation. Max wrist twist is now ~1.55 and the hands read normally.
- **Pluck, hand not on the hilt.** The pull used to start straight away from up to RETRIEVE_RANGE (1.6 m), so the hand
  was up to 1.8 m from the hilt. Now `pullOut` has a **reach phase**: you step in (`followGrip`) until the arm can close
  on the hilt (`gripGap` < 1 cm). For a low hilt you also wait to be on a knee; the phase gives up after 0.75 s
  (1.4 s low). A low hilt (someone on the ground, hilt < 0.75 m; re-decided each frame, because a living enemy gets up
  when grabbed) kneels you down beside them and bends you over (lean 1.15). Kneeling to pluck no longer lays your
  weapon down (`layWeaponDown` skipped in pullOut). The body you're pulling from doesn't push you away (colliders now
  carry `owner`; `Player` skips the `lodged.enemy`'s). Measured: standing, the hand is within 1 cm of the hilt at the
  rip; on a corpse, the hand is within ~10 cm of the hilt for the whole pull (it was 1.6 m).
- **Enemy's sword spinning in you.** The blade in you sits on your Abdomen bone. Ragdoll Abdomen/Torso/Neck are a slerp
  of two body frames' rotation-since-the-fall. If you fall from the hunched kneel on a blade, those two turns can end up
  nearly 180° apart, and three.js's short-path slerp snapped across, flipping the belly (and the blade) 2–3 rad in one
  frame. ragdoll.js now keeps each frame's quaternion sign continuous (`rqPrev`) and blends with `slerpKeep` (no
  short-path flip). The same code drives enemy ragdolls. Measured over 6 run-throughs (with and without the kick): the
  blade in you never turns more than 0.5 rad in a frame.
  The enemy's own (hidden) placeholder sword still flips when its pose fades, but it's invisible at that moment.
- `npm run build` passes, no console errors.

### Strong AI = a genius: combos, sword steal, head shots; varied wave spawns (2026-12-19, user request)
- User rule unchanged: no stat changes (damage, health, speeds, swing/swap/draw times). Only choices and timing.
- **Combos** (tactics.js, under thinkStrong). A combo is a named list of steps. Each step waits for its moment and gives up if it never comes.
  - Steps: `equip`, `roll` (back/in/side), `hop`, `range`, `strike` (slash idx / stab / kick / poke / triple / hswing / slam), `throw`, `shoot`, `jumpSlam`, `bait`, `wait`.
  - There are about 30 combos, for example: storm (roll back, arrow at the head, spear thrown, hammer jump), boot-thrust, cut-cut-thrust, flurry (only when your block is on cooldown), twin-fangs / twin-skewer (dual), riposte (bait a swing, perfect block, thrust), read-the-roll, javelin-charge, guard-smasher, leaping-maul, hurl-and-skewer, double-javelin, arrow-maul, double-tap, hop-shot, and finishers (fin-sky / fin-maul / fin-thrust / fin-javelin / fin-arrow).
- **Judgement:** `pickCombo` scores each combo by:
  - range;
  - kit;
  - what's in hand (swapping inside your reach is heavily penalised unless the combo starts with a roll back);
  - your state;
  - your habits (`watch()`: aggression, guard, roller, archer, per foe on `foe._read`, shared by every strong AI);
  - what has already worked on you (`learn`, per combo);
  - recency (never the same combo twice running).
  - Scores are squared, so the good choices win much more often.
  - A combo is dropped when it stops making sense (foe changed, foe went down mid-combo and the step isn't a finisher).
- **Rules inside combos:**
  - Strikes never start into your incoming swing or while you roll (they wait for the recovery).
  - Cuts wait out a raised guard; thrusts, kicks and mauls go through it.
  - Strikes don't swing from too close.
  - Finishers on someone lying down stand past the head along the body (`lyingLine`), so the overhead / jump slam lands on the trunk.
  - `canAttack` no longer makes a strong AI wait on its own previous blow (`foe.lastAttackedBy`); the one-swing-at-a-time rule still holds between fighters.
- **Deflection:** a strong AI with a sword blocks 98% of read cuts (was 80%) and 95% of read pokes. The timing was already perfect-block, which opens the riposte. A riposte is a thrust 70% of the time.
- **Your sword:** a strong AI held on your blade boots you off after 0.3–0.55 s and always keeps the sword in itself (`kickKeep`). It pulls it out almost at once and keeps it as `sword2` whatever it holds (`canTakeSword`). Then it switches to its sword and fights dual (twin combos, sword weight x2.5).
- **Bow:** a strong AI aims at the head (Head bone) when you're steady (under 1.6 m/s, aiming, blocking or down) or within 9 m; otherwise at the chest. Spread is much tighter (dist·0.003 + 0.06·settle). It draws the next arrow 0.25–0.5 s after a shot. Draw time is unchanged.
- **Roles:** reserves waiting in the ring don't combo. War-party archers only play ranged combos (`RANGED_STEPS`).
- **Spawns** (later waves): each squad picks a style. 30% edge (as before), 25% mid (13–19 m), 25% near (8–12 m), 20% centre of the yard. Spots stay clear of colliders and other fighters, and at least 7.5 m from you (`_spawnSpot`). They fade in.
- **Dev:** `e.tac.log` lists each combo and how it ended. `e.tac.combo` is the one running.
- **Tested (browser sim):**
  - strong 1v1 strong vs weak: won in 20 s;
  - strong vs weak 3v3: 3 left;
  - hop-shot / double-tap at 14 m: 3 of 5 arrows hit, 2 of them to the head, against a target moving side to side;
  - leaping maul knocks you down, fin-sky explodes you in 2–3 s;
  - impale a hammer-holding strong AI: it kicks you off, keeps and pulls your sword, goes dual and double-thrusts you;
  - 3 strong AIs over 45 s: 18 different combos, no console errors;
  - spawn spread checked over 10 waves.
  - `npm run build` passes.

### Graphics bugs: ragdolls flying / floating, parts dropping out, bent-over bodies; sim tools for graphics testing (2026-12-19, user request)
- **Sim (dev only, src/sim.js):** `sim.watch()` is a per-frame glitch monitor over every fighter (you, enemies, players online). It flags:
  NaN bones; stretched bones (feet measured from the knee, since this rig hangs them off the Root); hidden or see-through parts on
  the living (not while fading in); dead bodies floating (> 0.25 m) or sunk; the drawn hips off the ragdoll; ragdoll
  particles faster than 12 m/s (30 m/s just after a launch); pelvis too high; a sleeping ragdoll in the air; living fighters
  bent more than 28° while idle or moving. `sim.report()` / `sim.glitches` hold the results, with each body's state flags.
  Also: `sim.stress(s)` (deaths by every means, watched), `sim.war(r, b, skill)` (a war, you watching; `sim.start()` brings you back),
  `sim.stage()` (one of each state in a line), `sim.look(e)`, `sim.slow(k)`, `sim.clean()`. main.js exposes `game.startWar` / `game.startFight`.
- **Flying ragdolls (ragdoll.js):** in Verlet every position correction becomes velocity.
  - The pull toward the death clip (lerping p only) turned the gap into speed, and the body shot off when the pull ended.
    The drive now blends velocity toward the clip's own motion (`tv`) and closes the gap without adding speed.
  - Constraints fighting on a hard landing pumped bodies up to 30–90 m/s. Now no particle leaves the solve faster than
    it went in (+0.4 m/s slack), and speed is capped at 24 m/s.
  - Measured before → after: a 6 m/s launch travelled 37 m → 1.5 m; a plain corpse peaked at 26 m/s after landing →
    about 6 m/s, from limbs settling.
- **Ragdoll started metres off:** `start()` updated the model's matrices but not the root's, so a body killed or knocked down on the frame its root moved
  began where it had stood. In sim spawns that was 1.8–3.6 m; then it was yanked across. It now updates from the root.
- **Launches:** `_launchRag` no longer pulls toward the Death clip, which ate the launch (they flopped on the spot).
- **Bent over after getting up:** bones the clips don't key (Abdomen, Hips, Neck, shoulders) kept what the ragdoll wrote into them.
  You stood up with about 10° of the lying pose left in the spine, and it was never cleared.
  `Ragdoll.preMixer()` (player + enemy, before the mixer) puts every bone back to rest while the ragdoll has the body, and once more after it lets go.
  Checked: 3 knock-downs and get-ups leave no bone more than 3° off the fresh idle.
- **Feet off the legs:** in a blend between a clip that keys the feet (runs) and one that doesn't (idles), the foot drifted up to 15 cm off
  the end of the shin. `seatFeet` (ik.js) puts each foot on its shin end after the mixer (player + enemy, not while ragdolled).
  feetSaved is now also saved while ragdolled, so getting up ends on the clip's feet.
- **Parts dropping out while fading:** corpses, the player's / online players' dead bodies, new waves fading in, gib parts and sinking weapons
  were made `transparent`. A body's meshes (torso, shoulders, neck, head) were then sorted against each other in an order
  that flipped from frame to frame, so whole parts vanished and came back at different moments.
  They now fade dithered (`alphaHash`, gibs.js `fadeCopy` / `setFading`). Enemy corpse fades also keep the blood/wound shader tweaks, which clone() dropped.
- **Online:** only Root/Body/Hips positions were sent, so a ragdolled body on someone else's screen had its feet back where they had stood
  (legs stretched) and its shoulders off the chest. Now Root, Body, Hips, both shoulders and both feet are sent (`POSED_NAMES`).
  The pose format changed: host and joiners need the same build (push so Pages matches).
- Tested (browser sim):
  - `sim.stress(40)` before: 400 fly, 1000 mesh≠rag, 190 float, 240 sunk, 110 high frames.
  - After, three runs: one clean; one with 3 brief transients; one with a single body high in the air for ~5 s (recorded before
    the monitor kept state flags, not reproduced since).
  - A 6 v 6 war watched for 40 s: nothing flagged.
  - Player run/strafe/stop blends: foot gap 0.000.
  - `npm run build` passes, no console errors.
