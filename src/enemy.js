// Enemies: a passive (non-attacking) guarded swordsman with an anatomical damage model, localized wounds,
// arrows that stay embedded, bleeding, hit reactions, weakening, death and respawn.
//
// Damage model (no health bars): every enemy tracks
//   blood   - litres of circulating blood (5.0 healthy, death below 2.5)
//   trauma  - accumulated injury, 0..100 (death at 100); grows from hits and from hypovolemic shock
//   wounds  - each with its own bleed rate (L/s), clotting slowly; arterial wounds spurt with the heartbeat
// Pressure falls as blood is lost, so bleeding slows down: bleed-outs take a while.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { rotateBoneWorld, twoBoneIK, armLength, curlFingers, worldPos, gripHandle, fistCenter, LEG_HINGE, legIK, seatFeet } from './ik.js';
import { HealFx } from './bandage.js';
import { createSword, createBow, createArrowMesh, setSwordGlint, SOCKETS, createSpear, createHammer, SPEAR_TIP, HAMMER_HEAD } from './weapons.js';
import { POKE, TRIPLE, THROW as SPEAR_THROW, THROW_RELEASE as SPEAR_THROW_RELEASE, LooseSpear } from './spear.js';
import { SWING, SLAM, SLAM_HIT, HAMMER_CHAMBER, HURL, HURL_RELEASE, PICKUP, PICKUP_GRAB, LooseHammer, DIVE, DIVE_HOLD } from './hammer.js';
import { STRONG_SKILL, newTactics, thinkStrong, afterAttack, strongDefenseCD, kickTarget, dodgeArrows } from './tactics.js';
import { Gore, snapshotSkinned, raySnapshot, projectDecal, stainWeaponsAt, forgetStainable } from './gore.js';
import { BodyStains } from './stains.js';
import { Gibs, fadeCopy, setFading } from './gibs.js';
import { Ragdoll } from './ragdoll.js';
import { makeVoice } from './audio.js';
import { GUARD, SLASHES, STAB, STAB_CHAMBER, BLOCK, samplePose, keysFrom, clonePose } from './moves.js';
import { DUAL_GUARD, mirrorPose, dualSlash, dualBlock, dualStabCharged, dualScissor } from './dual.js';

const MODEL_URL = import.meta.env.BASE_URL + 'models/player.glb';
const TARGET_HEIGHT = 1.78;
const SPAWN = new THREE.Vector3(0, 0, -9);
const RESPAWN_DELAY = 8;
const MAX_CORPSES = 10;
const PALLOR_TIME = 7;             // seconds for a corpse to go grey
const PALLOR_SKIN = 0.6;           // how far toward grey: skin
const PALLOR_CLOTH = 0.15;         //                      clothes, leather, hair
const LIMB_ZONES = new Set(['upperarm', 'forearm', 'hand', 'thigh', 'shin', 'foot', 'shoulder', 'pelvis']); // bones a hammer snaps
const REOPEN_DIST = 0.09;          // a hit this close to an old wound tears it open...
const REOPEN_TRAUMA = 1.7;         // ...for this much more damage
const REOPEN_BLEED = 1.8;          // ...and bleeding
const FADE_TIME = 2.5;
// A weapon a dead fighter left lying about (dropped, stuck in a wall, thrown, blown off with the body) stays a while
// so the death reads, then sinks into the ground fading as it goes (fades in place off a wall) and is gone.
const LITTER_WAIT = 9;             // seconds it lies there first
const SWORD_LIE = 25;              // ...a sword lies longer (anyone can pick it up: you, someone without one, someone after a second)
const SCAVENGE_R = { none: 14, second: 7 }; // how far they'll go for a sword lying about (none in hand / a second one)
const LITTER_SINK = 2.5;           // seconds to sink / fade away
const LITTER_DEPTH = 0.3;          // how far it sinks
// What a weapon copy has to itself (safe to dispose): its cloned GLB materials, its blood-stained steel (makeStainable
// gives every copy its own), the bow string's line. Mesh geometry is shared with the loaded model: never listed.
function weaponOwn(obj) {
  const own = new Set([...(obj.userData.allMats ?? []), ...(obj.userData.steelMats ?? [])]), mats = new Set(), geos = [];
  obj.traverse((c) => {
    if (!c.material) return;
    if (c.isLine && c.geometry) geos.push(c.geometry);
    for (const m of Array.isArray(c.material) ? c.material : [c.material]) if (own.has(m) || m.userData?.stain || c.isLine) mats.add(m);
  });
  return { geos, mats: [...mats] };
}
// Seeing to the wounded: a healthy teammate kneels by a hurt one and binds them up (bleeding stops, they get some
// strength back and take hits better after); alone they can only patch themselves up badly. Both are easy prey.
const TEND_TIME = 4.5;             // a teammate binding you up
const SELF_CARE_TIME = 4;          // patching yourself
const CARE_ABORT = 3.2;            // anyone hostile this close: up and fight
const CARE_START = 7;              // ...and nobody starts while a hostile is nearer than this
// Plucking out what's stuck in someone (the player's sword left in them, a spear): the one it's in, if the hilt is
// within reach of a hand (swords only), else a teammate. Timeline as fractions of the move: reach, grip + strain, rip.
const PLUCK_SELF_TIME = 1.5, PLUCK_HELP_TIME = 1.75;
const PLUCK_REACH = 0.3, PLUCK_GRIP = 0.5, PLUCK_RIP = 0.7;
const PLUCK_WAIT = [0.7, 2.0];    // how long it's in them before they go for it themselves (x (1 + weakness))
const PLUCK_HELP_R = 12;          // a teammate this near comes over to pull a spear (or an unreachable sword) out
const PLUCK_ABORT = 2.6;          // anyone hostile this close to the helper: leave it and fight
const PLUCK_CARRY = { hand: [0.32, 0.92, 0.12], blade: [0.5, -0.55, 0.65], twist: 0.25, lean: 0.2, off: 9 }; // own weapon held low and out to the side
const KNEEL_DROP = 0.42;
export const MAX_PARTY = 20;
export const PARTY_SIZES = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20];
// war parties (4+): a few fight at once, the rest wait their turn in a loose ring, split into squads that come at you
// from different sides; front-liners rotate out after a while and fall back to catch their breath
const RESERVE_R = 6.2;             // how far out the waiting ring stands
const RESERVE_PRESS = 2.9;         // a waiting fighter you walk up to fights you
const ROTATE_TIME = [12, 20];       // seconds at the front before someone fresh takes over
const SQUAD_SPREAD = 1.95;         // radians between squads round the player
const SPAWN_R = 30;                // waves arrive from this far out
const SPAWN_NEAR_MIN = 7.5;         // a squad turning up close in fades in at least this far from you
// how later waves turn up: out at the walls (and walk in), partway in, a short way off, or in the middle of the yard
const SPAWN_STYLES = [['edge', 0.3], ['mid', 0.25], ['near', 0.25], ['centre', 0.2]];
function pickStyle() {
  let r = Math.random();
  for (const [kind, p] of SPAWN_STYLES) { if ((r -= p) <= 0) return kind === 'edge' ? 'edge' : { kind }; }
  return 'edge';
}
const SPAWN_IN = 1.4;              // seconds fading in

// Combat AI
const ENGAGE_RANGE = 1.7;          // centre-to-centre distance they strike from (sword; spears reach further)
const MELEE_REACH = { sword: 0, spear: 0.85, hammer: -0.2 };
// who carries what into a fight (besides the bow)
export const MELEE_MIX = [['sword', 0.55], ['spear', 0.27], ['hammer', 0.18]];
const SLASH_SLOW = 1.4;            // enemy swings are slower than the player's: readable windups
const STAB_WIND = 0.5;             // seconds chambering before a thrust (the tell)
const STAB_THRUST = 0.66;
const SKEWER_HOLD = 1.7;           // seconds they hold a run-through player on the blade before ripping it out
// Same tools as the player: boot you off the blade, nail you to a wall behind you, get a thrust stuck in a wall.
const KICK_CHANCE = 0.4;           // instead of ripping the blade out
const PIN_CHANCE = 0.6;            // with a wall behind you
const KICK_TIME = 0.72, KICK_CONTACT = 0.38;
// Held on the player's blade while he just stands there: they do something about it (_offBladeTick).
const OFF_BLADE_WAIT = [1.0, 1.8];   // seconds he can dawdle (x (1 + 0.8 weakness)) before they act
const OFF_BLADE_RIP = { grab: 0.32, strain: 0.62, off: 1.08, end: 1.35 }; // hands on the steel, strain, push off it
const OFF_BLADE_LEN = 0.62;          // how far they slide back along it to come off the point
// Two swords (one pulled out of themselves / a teammate, or picked up): a crossed guard, double cuts, a double thrust.
const DUAL_IDLE = { keys: [{ t: 0, ...DUAL_GUARD }, { t: 1, ...DUAL_GUARD }], u: 0 }; // both blades up, always
const DUAL_PARRY = 0.3;              // a cut that wasn't read still meets one of the two blades this often
const DUAL_TEAR = 0.45;              // through you on both points: chance they tear them apart (x more when you're weak)
const TEAR_TIME = 0.42;              // the tear: both blades wrenched out sideways
const HALVE_BELOW = 45;              // the scissor finisher cuts you in half at or under this much blood
const HALVE_PARTS = new Set(['torso', 'abdomen']); // (or anything at the waist: an arm in the way doesn't stop it)
const JUMP_SPEED = 4.9, JUMP_GRAVITY = 15;  // the player's own jump
const PIN_RANGE = 1.5;             // wall this far behind your chest (along the blade)
const PIN_DRIVE = 0.34;
const WALL_TUGS = 1;               // one long, straining wrench (not three tugs)
const WALL_PEN = { wood: 0.2, stone: 0.13 };
const _wallRay = new THREE.Raycaster();
// First solid obstacle (tree, rock, ruin) on a -> b.
function wallRay(a, b, world) {
  const dir = b.clone().sub(a);
  const far = dir.length();
  if (far < 1e-4 || !world?.arrowTargets) return null;
  dir.divideScalar(far);
  _wallRay.set(a, dir);
  _wallRay.near = 0; _wallRay.far = far;
  for (const h of _wallRay.intersectObjects(world.arrowTargets, false)) {
    const surface = h.object.userData.surface ?? 'stone';
    if (surface === 'straw') continue;
    return { point: h.point.clone(), dist: h.distance, dir, surface };
  }
  return null;
}
const BODY_MIN = 0.72;             // how close bodies may get (enemy-enemy, enemy-player)
const ROLL_DURATION = 0.9;
const ROLL_SPEED = 6.8;
const SWAP_TIME = 0.55;
const PERFECT_BLOCK_T = 0.16;      // the cut lands this early in their guard = perfect block (same ~120ms as the player)
const BLOCK_AIM_T = 0.1;           // a skilled enemy times its guard so the blade lands this far in
const RIPOSTE_WINDOW = 0.7;        // after a perfect block: seconds to start a faster cut
const RIPOSTE_SPEED = 1.3;            // sword <-> bow
const ENEMY_ARROW_SPEED = 58;

export const BLOOD_MAX = 5.0;      // litres
export const BLOOD_DEATH = 2.5;    // ~50% loss: irreversible shock
const HYPO_START = 3.7;            // below this, blood loss itself causes trauma (shock)
const HYPO_RATE = 2.0;             // trauma per second per litre below HYPO_START
const PLUG_FACTOR = 0.45;          // an embedded arrow plugs its wound channel

const rand = (a, b) => a + Math.random() * (b - a);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const angleDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const UP = new THREE.Vector3(0, 1, 0);
const _sfxPos = new THREE.Vector3();

// Body capsules: [part, zone, boneA, boneB, radius]. One per major bone segment.
export const CAPSULES = [
  ['head', 'skull', 'Head', 'Head_end', 0.125, 0.4, 0.55],
  ['neck', 'neck', 'Neck', 'Head', 0.068],
  ['torso', 'chest', 'Chest', 'Neck', 0.15, 0, 0.15],
  ['torso', 'ribs', 'Torso', 'Chest', 0.16],
  ['abdomen', 'belly', 'Abdomen', 'Torso', 0.155],
  ['abdomen', 'pelvis', 'Hips', 'Abdomen', 0.16],
  ['torso', 'shoulder', 'ShoulderL', 'UpperArmL', 0.075],
  ['torso', 'shoulder', 'ShoulderR', 'UpperArmR', 0.075],
  ['arm', 'upperarm', 'UpperArmL', 'LowerArmL', 0.062],
  ['arm', 'upperarm', 'UpperArmR', 'LowerArmR', 0.062],
  ['arm', 'forearm', 'LowerArmL', 'WristL', 0.052],
  ['arm', 'forearm', 'LowerArmR', 'WristR', 0.052],
  ['hand', 'hand', 'WristL', 'Middle2L', 0.045],
  ['hand', 'hand', 'WristR', 'Middle2R', 0.045],
  ['leg', 'thigh', 'UpperLegL', 'LowerLegL', 0.095],
  ['leg', 'thigh', 'UpperLegR', 'LowerLegR', 0.095],
  ['leg', 'shin', 'LowerLegL', 'FootL', 0.068],
  ['leg', 'shin', 'LowerLegR', 'FootR', 0.068],
  ['foot', 'foot', 'FootL', 'FootL_end', 0.055],
  ['foot', 'foot', 'FootR', 'FootR_end', 0.055],
];

// Base [trauma (of 100), bleed (L/s at full pressure)] at power 1, by hit type and zone.
// Slashes are surface cuts; stabs and arrows penetrate (organ hits are added on top in assess()).
const DAMAGE = {
  slash: {
    skull: [18, 0.005], neck: [34, 0.02], chest: [11.5, 0.0045], ribs: [11.5, 0.0045], shoulder: [10, 0.004],
    belly: [12.5, 0.005], pelvis: [10, 0.004], upperarm: [8, 0.0035], forearm: [7, 0.003], hand: [5, 0.002],
    thigh: [9, 0.004], shin: [7, 0.003], foot: [5, 0.0015],
  },
  stab: {
    skull: [60, 0.012], neck: [48, 0.035], chest: [22, 0.02], ribs: [20, 0.019], shoulder: [12, 0.009],
    belly: [19, 0.018], pelvis: [16, 0.014], upperarm: [9, 0.008], forearm: [7, 0.006], hand: [5, 0.003],
    thigh: [11, 0.011], shin: [7, 0.006], foot: [5, 0.003],
  },
  // a hammer: crushing, not cutting; little bleeding, a lot of trauma (broken bone, burst organs)
  blunt: {
    skull: [55, 0.006], neck: [40, 0.006], chest: [26, 0.004], ribs: [28, 0.004], shoulder: [20, 0.003],
    belly: [24, 0.004], pelvis: [22, 0.003], upperarm: [14, 0.002], forearm: [12, 0.002], hand: [8, 0.001],
    thigh: [16, 0.003], shin: [14, 0.002], foot: [8, 0.001],
  },
  arrow: {
    skull: [60, 0.01], neck: [40, 0.03], chest: [20, 0.016], ribs: [19, 0.015], shoulder: [8, 0.005],
    belly: [17, 0.015], pelvis: [13, 0.011], upperarm: [6, 0.004], forearm: [5, 0.0035], hand: [4, 0.002],
    thigh: [7, 0.006], shin: [5, 0.004], foot: [4, 0.002],
  },
};

// Worn bandit / foot-soldier look: dirty linen gambeson, dark leathers, tarnished buckles.
const PALETTE = {
  Black: [0x17130f, 0.9, 0], Grey: [0x2d2924, 0.85, 0], Brown2: [0x2e251c, 0.92, 0], Brown: [0x4a3624, 0.78, 0],
  Green: [0x7b6f57, 0.95, 0], LightGreen: [0x4a4236, 0.9, 0], Skin: [0xa27859, 0.6, 0],
  Eyebrows: [0x1d140d, 0.9, 0], Hair: [0x1a120c, 0.8, 0], Gold: [0x5f564b, 0.45, 0.55],
};

// Faction colours: the same clothes as ever, just the jacket ('Green') and vest front ('LightGreen') dyed a muted
// red or blue instead of the drab green-brown. Only in a faction war: normal play keeps the original green.
// The killing blow: blood bursts out of the wound in every direction, hard along the blow; a few thick streams
// (big enough to read from across the field) and a fine mist that disperses in well under a second.
export function bloodBurst(gore, p, dir, power = 1) {
  const d = dir.clone().setY(Math.max(0.15, dir.y)).normalize();
  gore.spray(p, d, { count: Math.round(140 * power), speed: 4.5 + 2.5 * power, spread: 0.45, size: 0.012 });
  for (let i = 0; i < 7; i++) {
    const r = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 + 0.1, Math.random() - 0.5).normalize();
    gore.spray(p, r, { count: Math.round(45 * power), speed: 2.2 + Math.random() * 2.5 * power, spread: 0.35, size: 0.011, upBias: 0.3 });
  }
  gore.spray(p, new THREE.Vector3(0, 1, 0), { count: Math.round(60 * power), speed: 3.2, spread: 0.6, size: 0.009, upBias: 0.6 });
  bloodStreams(gore, p, d, 5, power);
  // fine mist thrown out fast (not a slow hanging disc: the user saw that as a floating circle)
  gore.puff(p, d, { count: 8, size: 0.13, speed: 3.2, alpha: 0.5, life: 0.6 });
  gore.puff(p, UP, { count: 5, size: 0.1, speed: 2.4, alpha: 0.4, life: 0.55 });
}

// Thick spurts: a few tight jets of big drops (they stretch with speed into visible streaks), round dir.
export function bloodStreams(gore, p, dir, n = 4, power = 1, spreadOut = 0.55) {
  const s = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    s.set(dir.x + rand(-1, 1) * spreadOut, dir.y + rand(-0.2, 0.9) * spreadOut, dir.z + rand(-1, 1) * spreadOut).normalize();
    gore.spray(p, s, { count: Math.round(7 + 6 * power), speed: rand(3, 5.5) * (0.6 + 0.4 * power), spread: 0.07, size: 0.026, upBias: 0.15 });
  }
}

// A bludgeon: no line of a cut to throw blood along. The skin bursts under the hammer's face and blood spatters out
// in a ring all round the impact (and back off the face), with a fine mist; a skull throws more and heavier.
// n: surface normal; dir: the blow; amt: ~0.3..1.5 for a normal hit, more for a thrown hammer.
export function bluntBurst(gore, p, n, dir, amt, power = 1, skull = false) {
  amt = Math.min(amt * (skull ? 1.35 : 1), 3.5);
  const t1 = new THREE.Vector3().crossVectors(n, Math.abs(n.y) < 0.9 ? UP : new THREE.Vector3(1, 0, 0)).normalize();
  const t2 = new THREE.Vector3().crossVectors(n, t1);
  const rays = 7 + Math.round(3 * Math.min(amt, 2));
  const d = new THREE.Vector3();
  for (let i = 0; i < rays; i++) {
    const a = (i / rays + Math.random() * 0.1) * Math.PI * 2, lift = rand(0.45, 0.9);
    d.copy(t1).multiplyScalar(Math.cos(a)).addScaledVector(t2, Math.sin(a)).addScaledVector(n, lift).normalize();
    gore.spray(p, d, { count: Math.round(5 + 9 * amt), speed: rand(1.4, 2.6) + 1.6 * power, spread: 0.22, size: 0.009, upBias: 0.2 });
  }
  // back off the hammer's face, and a few heavy gobbets
  gore.spray(p, d.copy(n).addScaledVector(dir, -0.3).normalize(), { count: Math.round(12 + 26 * amt), speed: 1.6 + 2 * power, spread: 0.6, size: 0.011, upBias: 0.35 });
  gore.spray(p, d.copy(n).addScaledVector(UP, 0.3).normalize(), { count: Math.round(4 + 6 * amt), speed: 1.2 + power, spread: 0.5, size: 0.017, upBias: 0.4 });
  gore.puff(p, n, { count: Math.round(3 + 4 * amt), size: 0.18, speed: 1.1, alpha: 0.42, life: 1.1 });
  if (amt > 1.6) { gore.puff(p, UP, { count: 6, size: 0.12, speed: 2, alpha: 0.4, life: 0.6 }); bloodStreams(gore, p, n, 3, 1); } // a burst of mist + thick spurts
}

export const FACTIONS = {
  red: { name: 'RED', css: '#b0574c', jacket: 0x7a3f36, vest: 0x4a2a25 },
  blue: { name: 'BLUE', css: '#5a7cae', jacket: 0x3f5573, vest: 0x2a3446 },
};

const SWORD_SOCKET = { pos: new THREE.Vector3(0, 0.09, 0.02), rot: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2)) };

// ---------------------------------------------------------------------------------------------
const SQUAD_OFFSETS = [0, SQUAD_SPREAD, -SQUAD_SPREAD];

// Faction war armies. Each side gets a style when the battle starts: how it splits into groups (shares of bows,
// a held-back reserve, a party sent round the side), how fast its lines advance (m per half second), and whether
// its lines hold their ground until the odds are good (holdUntil = strength ratio).
const ARMY_STYLES = {
  skirmish: { label: 'SKIRMISHERS', archers: 0, reserve: 0, flank: 0, advance: 1.3 },
  warband: { label: 'WARBAND', archers: 0.25, reserve: 0.2, flank: 0.15, advance: 1.3 },
  archers: { label: 'ARCHER HOST', archers: 0.5, reserve: 0.1, flank: 0, advance: 1.0, holdUntil: 1.8 },
  shock: { label: 'SHOCK TROOPS', archers: 0.1, reserve: 0, flank: 0.3, advance: 1.9 },
  wall: { label: 'SHIELD WALL', archers: 0.3, reserve: 0.25, flank: 0, advance: 1.0, holdUntil: 1.5 },
};
const pick = (list) => list[(Math.random() * list.length) | 0];
const flatDist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function centroid(list) {
  const c = new THREE.Vector3();
  for (const e of list) c.add(e.position);
  return c.divideScalar(Math.max(1, list.length));
}
// k-th place in a block formed up round `anchor` facing `dir`: ranks of up to five, 1.6 m between ranks.
function formationSlot(anchor, dir, k, m, gap = 1.7, out = new THREE.Vector3()) {
  const per = Math.min(5, m), row = Math.floor(k / per), col = k % per, inRow = Math.min(per, m - row * per);
  return out.set(anchor.x + dir.z * (col - (inRow - 1) / 2) * gap - dir.x * row * 1.6, 0,
    anchor.z - dir.x * (col - (inRow - 1) / 2) * gap - dir.z * row * 1.6);
}
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _s1 = new THREE.Vector3(), _m1 = new THREE.Matrix4();
const _poseL = { hand: [0, 0, 0], blade: [0, 0, 1], twist: 0, lean: 0, off: 0 };
const _ab = new THREE.Vector3(), _pq = new THREE.Vector3(), _r = new THREE.Vector3();

// Closest points between segments p1+s*d1 and p2+t*d2 (s,t in [0,1]). Writes {s,t}, returns squared distance.
const _st = { s: 0, t: 0 };
function closestSegSeg(p1, d1, p2, d2) {
  _r.subVectors(p1, p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(_r);
  let s, t;
  if (a <= 1e-9 && e <= 1e-9) { s = 0; t = 0; }
  else if (a <= 1e-9) { s = 0; t = clamp01(f / e); }
  else {
    const c = d1.dot(_r);
    if (e <= 1e-9) { t = 0; s = clamp01(-c / a); }
    else {
      const b = d1.dot(d2), den = a * e - b * b;
      s = den > 1e-12 ? clamp01((b * f - c * e) / den) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp01(-c / a); } else if (t > 1) { t = 1; s = clamp01((b - c) / a); }
    }
  }
  _st.s = s; _st.t = t;
  const dx = _r.x + d1.x * s - d2.x * t, dy = _r.y + d1.y * s - d2.y * t, dz = _r.z + d1.z * s - d2.z * t;
  return dx * dx + dy * dy + dz * dz;
}
function closestOnSegment(p, a, b, out) {
  _v4.subVectors(b, a);
  const l2 = _v4.lengthSq();
  const t = l2 > 1e-12 ? clamp01(_v4.dot(_v1.subVectors(p, a)) / l2) : 0;
  return out.copy(a).addScaledVector(_v4, t);
}
function pointSegDist(p, a, b) { return closestOnSegment(p, a, b, new THREE.Vector3()).distanceTo(p); }

// Builds live capsules for a rigged body: [{part, zone, r, boneA, boneB, pa, pb}].
export function buildCapsules(bones) {
  return CAPSULES.map(([part, zone, a, b, r, ta = 0, tb = 1]) => ({
    part, zone, r, ta, tb, boneA: bones[a], boneB: bones[b] ?? null,
    pa: new THREE.Vector3(), pb: new THREE.Vector3(),
  })).filter((c) => c.boneA && c.boneB);
}
export function updateCapsules(caps, bounds) {
  let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (const c of caps) {
    c.pa.setFromMatrixPosition(c.boneA.matrixWorld);
    c.pb.setFromMatrixPosition(c.boneB.matrixWorld);
    if (c.ta !== 0 || c.tb !== 1) {
      _v1.copy(c.pa);
      c.pa.lerpVectors(_v1, c.pb, c.ta);
      c.pb.lerpVectors(_v1, c.pb, c.tb);
    }
    for (const p of [c.pa, c.pb]) {
      if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x;
      if (p.y < miny) miny = p.y; if (p.y > maxy) maxy = p.y;
      if (p.z < minz) minz = p.z; if (p.z > maxz) maxz = p.z;
    }
  }
  if (!bounds) return;
  bounds.center.set((minx + maxx) / 2, (miny + maxy) / 2, (minz + maxz) / 2);
  bounds.radius = Math.hypot(maxx - minx, maxy - miny, maxz - minz) / 2 + 0.2;
}

// First hit of segment a->b against a set of capsules (padded). Returns { c, t, score } or null.
export function capsulesSegmentHit(a, b, caps, pad = 0, bounds = null) {
  const ab = new THREE.Vector3().subVectors(b, a), pq = new THREE.Vector3();
  const abLen = ab.length();
  if (bounds) {
    const br = bounds.radius + pad;
    if (closestOnSegment(bounds.center, a, b, _v3).distanceToSquared(bounds.center) > br * br) return null;
  }
  let best = null;
  for (const c of caps) {
    pq.subVectors(c.pb, c.pa);
    const R = c.r + pad;
    const d2 = closestSegSeg(a, ab, c.pa, pq);
    if (d2 > R * R) continue;
    const pen = Math.sqrt(Math.max(0, R * R - d2));
    const pqLen = pq.length();
    let sin = 1;
    if (abLen > 1e-6 && pqLen > 1e-6) {
      const cos = ab.dot(pq) / (abLen * pqLen);
      sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    }
    const tEntry = abLen > 1e-6 ? clamp01(_st.s - pen / (abLen * Math.max(sin, 0.25))) : 0;
    // the neck is thin and recessed between jaw and chest: if the blade reaches it, it counts
    const score = tEntry * abLen - (c.zone === 'neck' ? 0.08 : 0);
    if (!best || score < best.score) best = { c, t: tEntry, score };
  }
  return best;
}

// Turns a capsule hit into a surface point + normal on the capsule.
export function capsuleHitInfo(a, b, best) {
  const { c } = best;
  const ab = new THREE.Vector3().subVectors(b, a);
  const entry = new THREE.Vector3().copy(a).addScaledVector(ab, best.t);
  const axisP = closestOnSegment(entry, c.pa, c.pb, new THREE.Vector3());
  const normal = entry.clone().sub(axisP);
  if (normal.lengthSq() < 1e-8) {
    normal.copy(ab).negate();
    const ax = _v2.subVectors(c.pb, c.pa).normalize();
    normal.addScaledVector(ax, -normal.dot(ax));
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0);
  }
  normal.normalize();
  const point = axisP.clone().addScaledVector(normal, c.r);
  return { point, normal, part: c.part, zone: c.zone, bone: c.boneA, t: best.t, capsule: c };
}

// ---------------------------------------------------------------------------------------------
// Throwing the spear / hammer (enemies; see Enemy._thinkThrows) and going for someone on their knees.
const THROW_MIN = 5, THROW_MAX = 16;               // metres to the target
const THROW_RATE = { spear: 0.14, hammer: 0.09, low: 2.5 }; // chance per second once ready (low: the target's kneeling / down)
const THROW_SLOW = { spear: 1.55, hammer: 1.45 };  // x the player's throw: ~0.7 s from the wind-up to the release (roll it)
const THROW_SPEED = { spear: 27, hammer: 18 };     // m/s (the player's: 44 / 21)
const THROW_CD = [9, 15];                          // seconds before the same fighter throws again
const THROW_GAP = 3.5, THROW_GAP_LOW = 1.2;        // seconds between throws at any one target (whoever throws)
const FETCH_REACH = 1.0;                           // close enough to bend down and pick a thrown weapon up
const FETCH_GIVEUP = 30;                           // further than this: leave it, fight with the sword
const FETCH_SAFE_ME = 3.2, FETCH_SAFE_IT = 4;      // a foe this close to them / to the weapon: fight first
const MAX_THROWN = 24;                             // thrown weapons kept live (the rest just lie where they are)
const PUNISH_RANGE = 14;                           // the nearest within this go for someone kneeling / lying down
const DOWN_GRACE = 1.0;                            // nobody swings at the player in his first second on the ground
const THROWN_SOUNDS = new Set(['spearWall', 'spearGround', 'hammerWall', 'hammerGround']);

export class Enemy {
  constructor(mgr, model, position, facing) {
    this.mgr = mgr;
    this.gore = mgr.gore;
    this.voice = makeVoice();   // each fighter sounds like himself
    this.stepDist = 0;
    this.root = new THREE.Group();
    this.root.name = 'enemy';
    this.root.position.copy(position);
    this.position = this.root.position;
    this.facing = facing;
    this.root.rotation.y = facing;
    this.model = model;
    this.root.add(model);
    mgr.scene.add(this.root);

    this.alive = true;
    this.blood = BLOOD_MAX;
    this.trauma = 0;
    this.shock = 0;         // short-term daze from rapid hits (decays)
    this.weakness = 0;      // 0 healthy .. 1 about to die (drives posture/speed)
    this.wounds = [];
    this.hits = 0;
    this.time = 0;
    this.deathT = 0;
    this.fading = false;
    this.disposed = false;
    this.vel = new THREE.Vector3();
    this.flinch = new THREE.Vector3();   // world-space lean (radians, horizontal direction)
    this.flinchV = new THREE.Vector3();
    this.headKick = new THREE.Vector3();
    this.headKickV = new THREE.Vector3();
    this.reactT = 0;
    this.lastPainT = -10;
    this.stumbleT = rand(3, 6);
    this.groanT = rand(4, 8);
    this.stumbleOffset = 0;
    this.pools = [];
    this.pool = null;
    this.ownedMaterials = [];
    this.decalGeos = [];
    this._snap = null; this._snapFrame = -1;

    // skinned meshes for surface raycasts / decals
    this.skinned = [];
    model.traverse((o) => { if (o.isMesh) this.skinned.push(o); });

    // bones + capsules
    this.bones = {};
    model.traverse((o) => { if ((o.isBone || o.name.endsWith('_end')) && !this.bones[o.name]) this.bones[o.name] = o; });
    this.caps = buildCapsules(this.bones);
    this.bounds = { center: new THREE.Vector3(), radius: 1.2 };
    this.ready = this.caps.length > 0;
    // other people's blood lands on them too (fewer stains kept than on the player: there are a lot of them)
    this.stains = new BodyStains(this.gore, null, this, { maxSplats: 30, maxRuns: 6, perFlush: 6 });
    this.procSaved = ['Abdomen', 'Torso', 'Chest', 'Head'].filter((n) => this.bones[n]).map((n) => [this.bones[n], this.bones[n].quaternion.clone()]);
    // the feet hang off the Root on this rig and the leg IK moves them; idle clips don't key them, so put them back
    this.feetSaved = ['FootL', 'FootR'].map((n) => model.getObjectByName(n)).filter(Boolean).map((b) => [b, b.position.clone(), b.quaternion.clone()]);
    this.feetSeat = ['L', 'R'].map((s) => [model.getObjectByName('Foot' + s), model.getObjectByName(`LowerLeg${s}_end`)]).filter(([f, e]) => f && e);
    // arms (and fingers) are posed procedurally while attacking
    for (const n of ['UpperArmL', 'UpperArmR']) {
      this.bones[n]?.traverse((o) => { if (!this.procSaved.some(([b]) => b === o)) this.procSaved.push([o, o.quaternion.clone()]); });
    }

    // falls: a ragdoll takes over from the clips (ragdoll.js)
    this.rag = new Ragdoll(model, {
      root: this.root, groundAt: (x, z) => mgr.world.heightAt(x, z), colliders: () => mgr.world.colliders ?? [],
      turn: (d) => { this.facing += d; this.root.rotation.y = this.facing; }, onLand: (s) => this._ragLand(s),
    });

    // combat AI
    this.ai = {
      role: 'melee', engaged: false, cornered: false, slotAngle: null, cooldown: rand(1.2, 2.4),
      squad: 0, archerPref: false, engagedT: 0, rotateAt: rand(...ROTATE_TIME), fallbackT: 0, reserveR: RESERVE_R, pressed: false,
      strafeDir: Math.random() < 0.5 ? 1 : -1, strafeT: rand(2, 4), ring: rand(3.0, 4.3), pending: null, seenMove: null, riposte: false, riposteT: 0,
      care: null, careCD: rand(2, 5), careCount: 0, group: null, holdPos: null, pointBlank: false,
      pluck: null, pluckAt: 0, pluckCD: 0,
    };
    this.kneelW = 0;
    this.hardy = 1;                 // < 1 after a teammate has bound them up: hits hurt less
    this.cheerT = 0; this.cheerCD = rand(0.5, 3);
    this.recoilBlockT = -1;         // >= 0: knocked wide by a perfect block, seconds since (can still raise a guard)
    this.skill = rand(0.62, 0.92);  // how often they read and answer your attacks
    this.lead = rand(0.65, 1.0);    // how well they lead a moving target with the bow
    this.defenseCD = rand(0.5, 1.5);
    this.roll = null;
    this.block = null;
    this.swap = null;
    this.weapon = 'sword';
    this.archer = { phase: 'idle', draw: 0, holdT: 0, holdWant: 0.4, cooldown: rand(0.5, 1.5), releaseT: 0, spot: null, spotT: 0, shots: 0, err: new THREE.Vector3(), atPeek: false };
    this.aimW = 0;
    this.aimFrame = null;
    this.aimPoint = new THREE.Vector3();
    this.foe = null;               // who they're fighting: the player, or someone from the other side (manager picks)
    this.faction = 'red';
    this.attack = null;            // current swing / thrust
    this.moveVel = new THREE.Vector3();
    this.procW = 0;
    this.procPose = clonePose(GUARD);
    this.procPoseL = mirrorPose(DUAL_GUARD);
    this.sword2 = null;               // a second sword in the left hand
    this.sword2Edge = new THREE.Vector3(1, 0, 0);
    this.meleeFrame = null;
    this.edgeDir = new THREE.Vector3(1, 0, 0);
    this.prevTip = null;
    this.prevHitTip = null;

    // animation
    this.mixer = new THREE.AnimationMixer(model);
    this.actions = {};
    for (const [name, clip] of Object.entries(mgr.clips)) this.actions[name] = this.mixer.clipAction(clip);
    this.current = null;
    this.idleName = 'Idle_Sword';
    this.play('Idle_Sword', { fade: 0 });
    this.actions.Idle_Sword.time = Math.random() * this.actions.Idle_Sword.getClip().duration;
    this.mixer.update(0);

    // full kit: a sword and a bow (whichever isn't in hand is slung on the back)
    this.sword = createSword();
    this.bow = createBow();
    this.nocked = createArrowMesh();
    this.nocked.visible = false;
    mgr.scene.add(this.sword, this.bow.group, this.nocked);
    this.meleeKind = 'sword';
    this.swordDrop = null;

    this.root.updateMatrixWorld(true);
    this._placeWeapons(0);
    this._updateCapsules();
  }

  // --- animation -----------------------------------------------------------------------------
  play(name, { fade = 0.25, once = false, timeScale = 1, restart = false } = {}) {
    const next = this.actions[name];
    if (!next) return null;
    if (this.current === next && !restart) { next.timeScale = timeScale; return next; }
    const prev = this.current;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.timeScale = timeScale;
    next.setEffectiveWeight(1).play();
    if (prev && prev !== next && fade > 0) next.crossFadeFrom(prev, fade, false);
    else if (prev && prev !== next) prev.stop();
    this.current = next;
    this.currentName = name;
    return next;
  }

  // Sounds this fighter makes, placed at his chest in the world.
  get sfx() {
    const au = this.mgr.audio;
    if (!au?.at) return au;
    _sfxPos.copy(this.position); _sfxPos.y += 1.35;
    return au.at(_sfxPos, { voice: this.voice });
  }

  // --- per-frame -----------------------------------------------------------------------------
  update(dt, playerPos) {
    this.time += dt;
    if (this.fading) { this._updateFade(dt); return; }
    this._physiology(dt);
    if (this.alive) this._behaviour(dt, this.foe?.position ?? null);
    else { if (this.glintT) { this.glintT = 0; setSwordGlint(this.sword, 0); } this._deadUpdate(dt); }

    const settled = !this.alive && this.deathT > 4;
    const rag = this.rag.active;
    const frozen = settled && rag && this.rag.asleep && this.rag.written; // a corpse at rest: the bones stay as they are
    if (!frozen) {
      if (!settled) this.rag.preMixer(); // (settled: the mixer no longer runs, the ragdoll writes the bones it has)
      // undo last frame's procedural offsets (some clips don't key these bones, so they would accumulate)
      for (const [bone, q] of this.procSaved) bone.quaternion.copy(q);
      if (!rag) for (const [bone, p, q] of this.feetSaved) { bone.position.copy(p); bone.quaternion.copy(q); }
      if (!settled) this.mixer.update(dt);
      for (const [bone, q] of this.procSaved) q.copy(bone.quaternion);
      // (saved while the ragdoll has the body too: the clip's feet, so getting up ends on the clip's standing feet and
      // not on wherever they were when the fall began — a foot left up inside the shin)
      for (const [bone, p, q] of this.feetSaved) { p.copy(bone.position); q.copy(bone.quaternion); }
    }
    this._moveRoot(dt);
    this.root.updateMatrixWorld(true);
    if (!settled && !rag) seatFeet(this.feetSeat);
    if (!settled && !rag) this._procedural(dt);
    if (!settled) this._attackPose(dt);
    if (!settled && this.offBlade?.kind === 'rip') this._offBladePose();
    if (!settled) this._aimPose(dt);
    if (rag) this.rag.update(dt, frozen);
    this._placeWeapons(dt);
    if (this.strayIn) { // a sword left in them (someone else's): it goes where they go
      const SI = this.strayIn;
      if (!SI.socket.parent) this.strayIn = null;
      else { SI.socket.updateWorldMatrix(true, false); SI.socket.matrixWorld.decompose(SI.mesh.position, SI.mesh.quaternion, _s1); SI.mesh.updateMatrixWorld(true); }
    }
    if (this.spawnIn) this._updateSpawnIn(dt);
    this._updateCapsules();
    if (this.alive) this._attackHits();
    this._woundFx(dt);
    this.stains.update(dt);
    if (this.impaled) this._impaledFx(dt);
    if (this.nailed) this._nailedFx(dt);
  }

  _physiology(dt) {
    const pressure = Math.pow(clamp01(this.blood / BLOOD_MAX), 1.5);
    // after death the heart stops: bleeding becomes a slow gravity ooze
    const post = this.alive ? 1 : 0.35 * Math.exp(-this.deathT / 14);
    let total = 0;
    for (const w of this.wounds) {
      w.age += dt;
      const clot = w.floor + (1 - w.floor) * Math.exp(-w.age / w.tau);
      w.rate = w.bleed0 * clot * (w.plugged ? PLUG_FACTOR : 1) * (w.bandF ?? 1) * pressure * post;
      total += w.rate;
    }
    this.bleedRate = total;
    // bleeding alone never kills: it bottoms out just above the point of no return (weak, slow, one hit from death)
    const lost = Math.max(0, Math.min(this.blood - (this.alive ? BLOOD_DEATH + 0.1 : 0), total * dt));
    this.blood -= lost;
    if (lost > 0) {
      const p = this._poolHere();
      p.add(lost * (this.alive ? 0.45 : 0.8));
    }
    if (!this.alive) return;
    this.shock = Math.max(0, this.shock - dt * 0.3);
    const vit = 1 - this.trauma / 100;
    const bl = 0.6 * (1 - smooth(BLOOD_DEATH, 4.6, this.blood)); // bled white: slower, sloppier, but still fighting
    const targetWeak = clamp01(Math.max(Math.pow(clamp01(1 - vit), 1.4), bl) + this.shock * 0.1);
    this.weakness += (targetWeak - this.weakness) * Math.min(1, dt * 1.5);
    if (this.trauma >= 100) this.die('trauma');
  }

  _poolHere() {
    const hips = this.bones.Hips;
    const p = hips ? _v3.setFromMatrixPosition(hips.matrixWorld) : _v3.copy(this.position);
    if (this.alive) p.lerp(this.position, 0.6);
    if (!this.pool || Math.hypot(this.pool.center.x - p.x, this.pool.center.z - p.z) > 0.6) {
      this.pool = this.gore.createPool(p.x, p.z);
      this.pools.push(this.pool);
    }
    return this.pool;
  }

  _behaviour(dt, playerPos) {
    if (this.offBlade) { // getting themselves off the player's blade (or the kick's follow-through)
      this.root.rotation.y = this.facing;
      this.attack = null; this.roll = null; this.block = null; this.swap = null;
      this._stopAim();
      this.moveVel.set(0, 0, 0);
      this._updateOffBlade(dt);
      return;
    }
    if (this.impaled?.held || this.impaled?.pinned || this.lifted) { // pinned on the player's blade (or nailed to a wall by it, or held up on two)
      this.root.rotation.y = this.facing;
      this.attack = null; this.roll = null; this.block = null; this.swap = null;
      this._stopAim();
      this.moveVel.set(0, 0, 0);
      this._offBladeTick(dt);
      return;
    }
    if (this.down) { this.jump = null; this._updateDown(dt); return; }
    if (this.jump) this._updateJump(dt);
    if (this.tac) dodgeArrows(this); // strong: out from under an arrow that's about to hit
    const w = this.weakness, mgr = this.mgr, player = this.foe, ai = this.ai; // 'player' = whoever they're fighting (you, or the other side)
    const toP = new THREE.Vector3();
    if (playerPos) toP.set(playerPos.x - this.position.x, 0, playerPos.z - this.position.z);
    const dist = Math.max(1e-4, toP.length());
    const dirP = toP.clone().multiplyScalar(1 / dist);
    const targetYaw = Math.atan2(toP.x, toP.z);
    const playerAlive = this._foeAlive() && !!playerPos;
    const desired = new THREE.Vector3();
    let accel = 6, faceYaw = targetYaw, faceRate = 4 * (1 - 0.6 * w);

    this.defenseCD -= dt;
    this._throwUpkeep(dt);
    if (ai.riposte && (ai.riposteT -= dt) <= 0) ai.riposte = false;
    this.glintT = (ai.riposte || this.attack?.riposte) ? (this.glintT ?? 0) + dt : 0;
    setSwordGlint(this.sword, this.glintT <= 0 ? 0 : 1.4 * Math.exp(-this.glintT * 9) + 0.18 + 0.1 * Math.sin(this.glintT * 28));
    if (this.recoilBlockT >= 0) { this.recoilBlockT += dt; if (this.reactT <= 0) this.recoilBlockT = -1; }
    ai.strafeT -= dt;
    if (ai.strafeT <= 0) { ai.strafeT = rand(1.6, 4); ai.strafeDir *= -1; }
    if (this.swap) this._updateSwap(dt);
    if (this.block) { this.block.t += dt; if (this.block.t >= this.block.dur) this.block = null; }
    // cornered: an archer the player has walked up to draws steel and fights
    const cornerAt = ai.pointBlank ? 2.0 : 4.3; // some keep the bow up even at arm's length
    if (dist < cornerAt) ai.cornered = true; else if (dist > cornerAt + 3.2) ai.cornered = false;
    const kneel = ai.care?.kneel || this.attack?.kind === 'pickup' || this.attack?.kneel || (ai.pluck?.kind === 'help' && ai.pluck.kneel) ? 1 : 0; // (down on one knee to pick a thrown weapon up / pull a spear out of someone lying down)
    this.kneelW += (kneel - this.kneelW) * (1 - Math.exp(-dt * (kneel ? 5 : 6)));

    if (this.roll) {
      faceYaw = Math.atan2(this.roll.dir.x, this.roll.dir.z);
      accel = 30; faceRate = 14;
      this._updateRoll(dt, desired); // may end the roll
    } else if (this.attack) {
      this._updateAttack(dt, dist, targetYaw, desired);
      accel = 14; faceRate = 0;
    } else if (this.reactT > 0) {
      faceRate = 1.2 * (1 - 0.6 * w);
      // knocked wide by a perfect block: they can still get a guard up against the riposte
      if (this.recoilBlockT > 0.15 && playerAlive && this.canBlockWith) {
        this._defendAny(dt, player, dist, dirP);
        if (this.block) { this.reactT = 0; this.recoilBlockT = -1; }
      }
    } else if (ai.pluck) {
      // pulling a blade out of themselves / a teammate, or holding still while a teammate does it
      this._stopAim();
      const y = this._thinkPluck(dt, desired);
      if (y == null) faceRate = 0; else faceYaw = y;
      accel = 8;
      if (ai.pluck?.kind === 'help') { this._separate(desired); this._avoidObstacles(desired); }
    } else if (ai.care) {
      this._stopAim();
      faceYaw = this._thinkCare(dt, desired);
      accel = 8;
      this._separate(desired);
      this._avoidObstacles(desired);
    } else if (playerAlive) {
      this._defendAny(dt, player, dist, dirP);
      if (!this.roll && !this.block) {
        if (ai.role === 'reserve') {
          // walked up to: fight back if there's room in the fight, otherwise give ground
          if (dist < RESERVE_PRESS && !ai.pressed) {
            if (mgr.engagedCount(this.foe) < 4) ai.pressed = true;
            else if (ai.fallbackT <= 0) ai.fallbackT = rand(0.8, 1.3);
          } else if (dist > RESERVE_PRESS + 2.2) ai.pressed = false;
        }
        if (this.tac) { // the strong brain: the whole kit, its own choices (tactics.js)
          faceYaw = thinkStrong(this, dt, dist, dirP, targetYaw, desired);
          this._separate(desired);
          this._avoidObstacles(desired);
        } else {
        // throwing the spear / hammer, going to get it back, closing on someone down on their knees (ai.punish)
        const tw = this._thinkThrows(dt, dist, dirP, desired);
        const waiting = ai.role === 'reserve' && !ai.pressed && !ai.punish;
        const close = (ai.role === 'melee' || ai.role === 'reserve' || ai.cornered || ai.punish) && !this.swordless; // lost their sword (left it in you): bow only
        if (!tw) this._wantWeapon(close ? 'sword' : 'bow');
        if (tw) { if (tw.faceYaw != null) faceYaw = tw.faceYaw; }
        else if (close && this.weapon === 'sword' && !this.swap && waiting) this._thinkReserve(dt, dist, dirP, desired);
        else if (close && this.weapon === 'sword' && !this.swap) this._thinkMelee(dt, dist, dirP, desired);
        else if (!close && this.weapon === 'bow' && !this.swap) faceYaw = this._thinkArcher(dt, dist, dirP, targetYaw, desired);
        else if (dist < 2.5) desired.copy(dirP).multiplyScalar(-1.6); // mid-swap: give ground
        this._separate(desired);
        this._avoidObstacles(desired);
        }
      } else if (this.block) faceRate = 8;
    } else {
      this._stopAim();
      if (mgr.result?.winner === this.faction && (this.cheerCD -= dt) <= 0) { this.cheerCD = rand(4, 10); this.cheerT = rand(1.4, 2.4); }
      const fetch = this._fetchTick(dt, 99, desired) ?? this._scavengeTick(dt, 99, desired); // nobody to fight: a good time to pick up what they threw (or a sword)
      if (fetch) faceYaw = fetch.faceYaw ?? faceYaw;
      else if (!this.foe) this._noFoe(dt, desired);
      else if (playerPos && dist < 4) desired.copy(dirP).multiplyScalar(-1.1); // player down: back off
      this._separate(desired);
      this._avoidObstacles(desired);
    }
    if (this.block) desired.multiplyScalar(0.25);
    if (this.attack?.hold || this.attack?.stuck) desired.set(0, 0, 0);
    if (this.jump) { desired.copy(this.jump.h); accel = 30; } // in the air: carried on by the take-off

    if (faceRate > 0) {
      const d = angleDelta(this.facing, faceYaw), max = (this.roll ? 14 : 5) * dt;
      this.facing += THREE.MathUtils.clamp(d * Math.min(1, dt * faceRate), -max, max);
    }
    this.root.rotation.y = this.facing;
    this.moveVel.lerp(desired, 1 - Math.exp(-accel * dt));
    // footsteps: one per stride, louder when running
    const spd = Math.hypot(this.moveVel.x, this.moveVel.z);
    this.stepDist += spd * dt;
    const stride = 0.55 + 0.12 * spd;
    if (spd > 0.5 && this.stepDist > stride && !this.roll) {
      this.stepDist = 0;
      const au = this.mgr.audio, L = this.mgr.listener;
      if (au?.at && (!L || L.distanceToSquared(this.position) < 900)) au.at(this.position).enemyStep(Math.min(1, spd / 5));
    }
    this._updateArchery(dt);

    // animation
    if (this.roll || this.attack?.kick || this.attack?.kind === 'kick') { /* the roll / kick clip plays out */ }
    else if (this.cheerT > 0 && !this.attack) { this.cheerT -= dt; this.play('Wave', { fade: 0.3 }); if (this.cheerT <= 0) this._locomotionAnim(0.4); }
    else if (this.reactT > 0) {
      this.reactT -= dt;
      if (this.reactT <= 0) this._locomotionAnim(0.35);
    } else this._locomotionAnim(0.3);

    // weakened: stumbles and groans
    if (w > 0.4 && !this.attack && !this.roll) {
      this.stumbleT -= dt;
      if (this.stumbleT <= 0) {
        this.stumbleT = rand(2.5, 6) * (1.4 - w);
        const side = new THREE.Vector3(Math.cos(this.facing), 0, -Math.sin(this.facing)).multiplyScalar(Math.random() < 0.5 ? -1 : 1);
        const back = new THREE.Vector3(-Math.sin(this.facing), 0, -Math.cos(this.facing));
        const dir = side.multiplyScalar(0.7).addScaledVector(back, rand(0, 0.6)).normalize();
        this.flinchV.addScaledVector(dir, 1.2 + 1.6 * w);
        this.vel.addScaledVector(dir, 0.35 + 0.5 * w);
        this.stumbleOffset = 0.05 + 0.05 * w;
      }
    }
    if (w > 0.3) {
      this.groanT -= dt;
      if (this.groanT <= 0) {
        this.groanT = rand(4, 9) * (1.3 - w * 0.6);
        this.sfx?.enemyPain?.(0.12 + 0.2 * w);
      }
    }
  }

  // Sword work: take the assigned angle around the player (so a pair flanks instead of queueing), close in, strike,
  // and jump on any opening the player gives (whiffed swing, stagger, drawing a bow, pulling a sword out).
  _thinkMelee(dt, dist, dirP, desired) {
    const ai = this.ai, w = this.weakness, mgr = this.mgr, P = this.foe.position;
    const slow = 1 - 0.55 * w;
    const ENGAGE = this.engageRange;
    const radial = THREE.MathUtils.clamp((dist - ENGAGE) * 1.7, -1.5, (dist > 3.5 ? (ai.punish ? 5.4 : 4.4) : 2.3) * slow); // a bit faster than your jog, slower than your sprint
    desired.copy(dirP).multiplyScalar(radial);
    const curA = Math.atan2(this.position.x - P.x, this.position.z - P.z);
    const tangent = new THREE.Vector3(Math.cos(curA), 0, -Math.sin(curA)); // +angle direction around the player
    if (ai.slotAngle != null && dist < 7 && !ai.punish) { // (going for someone on his knees: straight in)
      const da = angleDelta(curA, ai.slotAngle);
      desired.addScaledVector(tangent, THREE.MathUtils.clamp(da * dist * 1.5, -2.3, 2.3) * slow);
    } else if (dist < ENGAGE + 0.3) desired.addScaledVector(tangent, ai.strafeDir * 0.45 * slow);

    ai.cooldown -= dt;
    const punish = this._foeVulnerable();
    if (punish && dist < ENGAGE + 0.5) ai.cooldown = Math.min(ai.cooldown, rand(0, 0.12));
    const facingOk = Math.abs(angleDelta(this.facing, Math.atan2(dirP.x, dirP.z))) < 0.5;
    if (dist < ENGAGE + 0.4 && ai.cooldown <= 0 && facingOk && w < 0.8 && mgr.canAttack(this, punish)) this._startAttack(dist);
  }

  // ---- throwing the spear / hammer, getting it back, and going for someone on their knees ----
  // Whoever they're fighting is on their knees (seeing to wounds) or lying on the ground.
  // The one they're fighting is nearly done (low on blood / badly hurt): time for the finisher.
  _foeWeak() {
    const f = this.foe;
    if (!f) return false;
    return f === this.mgr.player ? f.blood <= HALVE_BELOW + 10 : (f.weakness ?? 0) > 0.5;
  }
  _foeLow() {
    const f = this.foe;
    if (!f) return false;
    if (f === this.mgr.player) return f.state === 'bandage' || f.state === 'down';
    return !!f.down || f.kneelW > 0.3;
  }

  _throwUpkeep(dt) {
    const ai = this.ai;
    if (ai.drawT > 0 && (ai.drawT -= dt) <= 0) this._drawSidearm();
  }

  // In the fighting branch, before the role's own thinking. Returns { faceYaw } when it has the movement this frame
  // (walking over to pick up what they threw); starts a throw when the moment's right (the attack runs it after).
  _thinkThrows(dt, dist, dirP, desired) {
    const ai = this.ai, mgr = this.mgr, f = this.foe;
    ai.punish = mgr.isPunisher(this);
    const low = this._foeLow();
    // archers: someone kneeling out in the open is a free shot
    if (this.weapon === 'bow') {
      if (low && !ai.lowShot) { ai.lowShot = true; this.archer.cooldown = Math.min(this.archer.cooldown, rand(0.05, 0.4)); }
      if (!low) ai.lowShot = false;
    }
    if (!ai.punish) { const got = this._fetchTick(dt, dist, desired) ?? this._scavengeTick(dt, dist, desired); if (got) return got; }
    ai.throwCD = (ai.throwCD ?? rand(3, 6)) - dt;
    const kind = this.meleeKind;
    if ((kind !== 'spear' && kind !== 'hammer') || this.weapon !== 'sword' || this.swap || this.attack || this.swordless || ai.fetch) return null;
    if (ai.throwCD > 0 || dist < THROW_MIN || dist > THROW_MAX || this.weakness > 0.75 || !f) return null;
    if (kind === 'hammer' && ai.punish && low) return null; // they'd rather run in and bring it down on him
    let rate = THROW_RATE[kind];
    if (low) rate = kind === 'spear' ? THROW_RATE.low : rate * 2;
    if (ai.role === 'reserve' && !ai.pressed) rate *= 1.3; // waiting their turn out at range: the time to throw
    if (Math.random() > rate * dt) return null;
    ai.throwCD = rand(0.5, 1); // not now: look again in a moment
    if (Math.abs(angleDelta(this.facing, Math.atan2(dirP.x, dirP.z))) > 0.8) return null;
    if (!mgr.lineClear(this.position, f.position) || mgr.friendlyInLine(this) || !mgr.canThrow(this)) return null;
    this._startThrow();
    return null;
  }

  // Wound back over the shoulder (the player's own throw poses, slower: a clear tell), then let fly (_releaseThrow).
  _startThrow() {
    const kind = this.meleeKind, w = this.weakness;
    const M = kind === 'spear' ? SPEAR_THROW : HURL;
    const rel = kind === 'spear' ? SPEAR_THROW_RELEASE : HURL_RELEASE;
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    this.attack = {
      kind: 'throw', weapon: kind, keys: keysFrom(start, M), duration: M.duration * THROW_SLOW[kind], active: [rel, rel],
      lunge: [rel - 0.12, rel + 0.06, 1.4], trackUntil: rel - 0.03, power: 1, release: rel, released: false,
      t: 0, u: 0, done: true, swung: false, hold: false, holdT: 0, speed: 1 - 0.25 * w, riposte: false,
    };
    this.prevHitTip = null;
    if (this.foe) this.foe.lastThrownAtT = this.mgr.time;
    this.play(w > 0.6 ? 'Idle' : 'Idle_Sword', { fade: 0.2 });
    this.sfx?.stabCharge?.(); // the tell
  }

  // From _updateAttack: the moment of release / the moment the hand closes on it.
  _throwTick(a) {
    if (a.kind === 'throw' && !a.released && a.u >= a.release) { a.released = true; this._releaseThrow(a); }
    else if (a.kind === 'pickup' && !a.grabbed && a.u >= PICKUP_GRAB) { a.grabbed = true; if (a.fetch?.scav) this._grabLoose(a.fetch.scav); else this._grabThrown(a.fetch); }
  }

  _releaseThrow(a) {
    const mgr = this.mgr, f = this.foe, kind = a.weapon, mesh = this.sword;
    if (!f || this.swordless || this.meleeKind !== kind) return;
    mesh.updateMatrixWorld(true);
    const grip = mesh.position.clone();
    const speed = THROW_SPEED[kind], grav = kind === 'spear' ? 7 : 9.81;
    const isP = f === mgr.player;
    const lying = isP ? f.state === 'down' : !!f.down;
    const kneeling = isP ? f.state === 'bandage' : f.kneelW > 0.3;
    // at the chest (lower if they're down), leading them, allowing for the drop; less steady when hurt
    const target = f.position.clone();
    target.y += lying ? 0.3 : kneeling ? 0.75 : 1.15;
    const pv = isP ? f.vel : f.moveVel;
    let t = target.distanceTo(grip) / speed;
    if (pv) { target.x += pv.x * t * this.lead; target.z += pv.z * t * this.lead; }
    const d = target.distanceTo(grip);
    t = d / speed;
    target.y += 0.5 * grav * t * t;
    const err = d * (0.01 + 0.03 * this.weakness) * (1.6 - this.skill);
    target.add(new THREE.Vector3(rand(-1, 1), rand(-0.6, 0.6), rand(-1, 1)).multiplyScalar(err));
    const vel = target.sub(grip).normalize().multiplyScalar(speed);
    const sys = mgr.thrownSys(this);
    let obj;
    if (kind === 'spear') { obj = new LooseSpear(sys, mesh); obj.throw(grip, vel); }
    else {
      obj = new LooseHammer(sys, mesh);
      obj.throw(grip, vel, new THREE.Vector3(-Math.cos(this.facing), 0, Math.sin(this.facing)), 13);
    }
    mgr.addThrown(obj, this, kind);
    if (this.kit) this.kit[kind] = false; // out of the kit until they pick it back up
    this.ai.fetch = { obj, kind };
    this.ai.fetchCD = rand(0.8, 1.6);
    this.ai.throwCD = rand(...THROW_CD);
    // empty-handed through the follow-through, then a sword comes out (_drawSidearm)
    const empty = new THREE.Group();
    empty.userData.tipLocal = new THREE.Vector3(0, 1.04, 0);
    empty.userData.emptyHand = true;
    mgr.scene.add(empty);
    this.sword = empty;
    this.meleeKind = 'sword';
    this.ai.drawT = (1 - a.release) * a.duration / (a.speed || 1) + 0.15;
  }

  _drawSidearm() {
    if (!this.alive || !this.sword?.userData.emptyHand) return;
    if (this.tac) { // the strong: back to the sword if they still have it, else what's left
      const k = this.kit;
      this._equipMelee(k.sword ? 'sword' : k.spear ? 'spear' : k.hammer ? 'hammer' : 'sword');
      this.sfx?.weaponSwap?.('sword');
      return;
    }
    const old = this.sword;
    const s = createSword();
    this.mgr.scene.add(s);
    this.sword = s;
    this.meleeKind = 'sword';
    old.removeFromParent();
    this.sfx?.weaponSwap?.('sword');
  }

  _thrownGrip(F) {
    return F.kind === 'spear' ? F.obj.pose().grip : F.obj.grip(new THREE.Vector3());
  }

  // Something of theirs lying out there: walk over and pick it up when nobody's on them (else fight with the sword).
  _fetchTick(dt, dist, desired) {
    const ai = this.ai, F = ai.fetch;
    if (!F) return null;
    const o = F.obj;
    if (o.gone || o.taken || !this.alive) { ai.fetch = null; return null; }
    if (o.mode === 'flight' || this.attack || this.roll || this.swap || ai.care || this.down) return null;
    ai.fetchCD = (ai.fetchCD ?? 0) - dt;
    const g = this._thrownGrip(F);
    const dx = g.x - this.position.x, dz = g.z - this.position.z, d = Math.hypot(dx, dz);
    if (d > FETCH_GIVEUP) { ai.fetch = null; return null; }
    const f = this._foeAlive() ? this.foe : null;
    if (f && (dist < FETCH_SAFE_ME || Math.hypot(f.position.x - g.x, f.position.z - g.z) < FETCH_SAFE_IT)) {
      ai.fetchCD = Math.max(ai.fetchCD, rand(1.5, 3));
      return null;
    }
    if (ai.fetchCD > 0) return null;
    const yaw = Math.atan2(dx, dz);
    if (d < FETCH_REACH) { this._startPickup(F, yaw, d); return { faceYaw: yaw }; }
    const sp = Math.min(4.2, d * 2) * (1 - 0.5 * this.weakness);
    desired.set((dx / d) * sp, 0, (dz / d) * sp);
    return { faceYaw: yaw };
  }

  // Down on one knee, hand to the ground (hammer.js PICKUP pose), the hand closes on it at PICKUP_GRAB.
  _startPickup(F, yaw, d) {
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    this.facing = yaw;
    this.attack = {
      kind: 'pickup', fetch: F, keys: [{ t: 0, ...clonePose(start) }, ...PICKUP.keys.slice(1)], duration: PICKUP.duration * 1.4,
      active: [0, 0], lunge: [0, 0.4, Math.max(0, d - 0.55) / 0.23], trackUntil: 0, power: 0, grabbed: false,
      t: 0, u: 0, done: true, swung: true, hold: false, holdT: 0, speed: 1, riposte: false,
    };
  }

  _grabThrown(F) {
    const o = F?.obj;
    if (!o || o.gone || o.taken || !this.alive) return;
    if (F.kind === 'spear') {
      if (o.victims?.length || o.socket) o.releaseAll(o.pose().dir.clone().negate()); // out of whoever it's in
    }
    o.taken = true; o.gone = true;
    this.mgr.removeThrown(o);
    const old = this.sword;
    if (old && old !== o.mesh) {
      if (this.tac && !old.userData.emptyHand && !this.swordless) { old.removeFromParent(); this.kitMeshes[this.meleeKind] = old; } // put away, kept
      else { old.removeFromParent(); forgetStainable(old); }
    }
    if (this.swordless && this.kit) { this.swordless = false; this.kit.sword = false; }
    if (this.kit) this.kit[F.kind] = true;
    this.sword = o.mesh;
    this.sword.visible = true;
    this.meleeKind = F.kind;
    if (F.kind === 'hammer') this.sword.userData.tipLocal = new THREE.Vector3(0, HAMMER_HEAD, 0);
    this.ai.fetch = null;
    this.ai.drawT = 0;
    this.sfx?.weaponSwap?.('sword');
  }

  // A thrust / poke at someone kneeling or lying: aimed down at them instead of chest-high.
  _lowerThrust(a) {
    const f = this.foe, lying = f === this.mgr.player ? f.state === 'down' : !!f?.down;
    const drop = lying ? 0.6 : 0.35, tilt = lying ? 0.9 : 0.3;
    a.keys = a.keys.map((k, i) => (i === 0 ? k : { ...k, hand: [k.hand[0], k.hand[1] - drop, k.hand[2]], blade: [k.blade[0], k.blade[1] - tilt, k.blade[2]] }));
  }

  // Waiting their turn: hold a spot on the ring round the player (in their squad's sector), weapon up, shuffling,
  // and give ground for a moment when told to fall back.
  _thinkReserve(dt, dist, dirP, desired) {
    const ai = this.ai, P = this.foe.position, slow = 1 - 0.5 * this.weakness;
    if (ai.fallbackT > 0) {
      ai.fallbackT -= dt;
      desired.copy(dirP).multiplyScalar(-2.6 * slow);
      desired.addScaledVector(_v2.set(dirP.z, 0, -dirP.x), ai.strafeDir * 0.6);
      return;
    }
    const a = ai.slotAngle ?? Math.atan2(this.position.x - P.x, this.position.z - P.z);
    // a place in their group's formation (faction war), or a spot on the waiting ring round the one they're fighting
    const gx = ai.holdPos ? ai.holdPos.x : P.x + Math.sin(a) * ai.reserveR, gz = ai.holdPos ? ai.holdPos.z : P.z + Math.cos(a) * ai.reserveR;
    const d = _v2.set(gx - this.position.x, 0, gz - this.position.z), len = d.length();
    if (len > 0.5) desired.copy(d).multiplyScalar(Math.min(len * 1.3, len > 6 ? 4.2 : 2.4) * slow / len);
    else {
      // there: weight shifting, a step this way and that, never quite still
      desired.set(dirP.z, 0, -dirP.x).multiplyScalar(ai.strafeDir * 0.35 * slow);
    }
    // too close in (the player came toward them but not close enough to fight): ease back out
    if (!ai.holdPos && dist < ai.reserveR - 1.2) desired.addScaledVector(dirP, -1.2 * slow);
  }

  // ---- plucking out what's stuck in a body (the player's sword left in them, a spear) ----
  // self: grab the hilt and rip it out. help: go to the shaft's free end and pull it out of the teammate (kneeling if
  // they're lying down). patient: hold still for it. Returns the way to face (null: don't turn).
  _thinkPluck(dt, desired) {
    const J = this.ai.pluck, mgr = this.mgr;
    J.t += dt;
    if (J.kind === 'patient') {
      const H = J.partner;
      if (!H?.alive || H.gone || H.ai.pluck?.partner !== this) { mgr.endPluck(this, true); return this.facing; }
      desired.set(0, 0, 0);
      return null;
    }
    const item = J.item, P = J.kind === 'help' ? J.partner : this;
    if (J.started || !item.valid() || J.t > 14 || (J.kind === 'help' && (!P?.alive || P.gone || P.ai.pluck?.partner !== this))) {
      mgr.endPluck(this, true); // cut short (a hit, a block, it came out some other way)
      return this.facing;
    }
    if (J.kind === 'self') {
      if (this.reactT <= 0 && !this.down && !this.roll) this._startPluck(J);
      return this.facing;
    }
    // stand at the free end of it, the shaft by your pulling hand, facing along it
    const { grip, dir } = item.pose();
    const G = grip.addScaledVector(dir, item.grabAlong());
    // facing along the shaft; one standing up out of someone on their back: facing it from wherever they came
    const d = _v1.set(dir.x, 0, dir.z);
    J.steep = d.length() < 0.55;
    if (J.steep) {
      J.face ??= new THREE.Vector3(G.x - this.position.x, 0, G.z - this.position.z);
      d.copy(J.face);
      if (d.lengthSq() < 1e-4) d.set(Math.sin(this.facing), 0, Math.cos(this.facing));
    }
    d.normalize();
    const side = this.weapon === 'bow' ? -1 : 1; // (a bow in the left hand: pull with the right)
    const spot = _v3.copy(G).addScaledVector(d, J.steep ? -0.3 : -0.24).addScaledVector(_v2.set(-d.z, 0, d.x), (J.steep ? 0.16 : 0.2) * side); // (short arms: right up to it)
    const to = spot.sub(this.position).setY(0), len = to.length();
    const yaw = Math.atan2(d.x, d.z);
    J.nearT = len < 1.0 ? (J.nearT ?? 0) + dt : 0; // can't get any closer (a wall, the edge, a body in the way): from here, then
    if (len > 0.14 && J.nearT < 2) {
      const sp = Math.max(0.35, Math.min(len * 1.8, len > 4 ? 3.8 : 1.8)) * (1 - 0.5 * this.weakness);
      desired.copy(to).multiplyScalar(sp / len);
      return len > 1.2 ? Math.atan2(to.x, to.z) : yaw;
    }
    desired.set(0, 0, 0);
    J.kneel = G.y - this.position.y < 0.75; // lying on the ground: down on one knee to it
    if (Math.abs(angleDelta(this.facing, yaw)) < 0.35 && (!J.kneel || this.kneelW > 0.6)) this._startPluck(J);
    return yaw;
  }

  _startPluck(J) {
    const item = J.item, { grip } = item.pose();
    J.started = true;
    const self = J.kind === 'self', bow = this.weapon === 'bow';
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    const carry = { ...PLUCK_CARRY, twist: bow ? -0.25 : 0.25, lean: J.kneel ? 0.45 : PLUCK_CARRY.lean };
    if (J.kneel) carry.hand = [0.4, 0.58, 0.1]; // (on one knee: down by the knee)
    const rip = { ...carry, lean: carry.lean - 0.3 }; // thrown back into the pull
    const key = (t, p) => ({ t, ...clonePose(p) });
    this.attack = {
      kind: 'pluck', job: J, item, kneel: !!J.kneel, hand: bow ? 'R' : 'L',
      keys: [key(0, start), key(PLUCK_REACH * 0.8, carry), key(PLUCK_GRIP, carry), key(PLUCK_RIP, rip), key(0.86, carry), key(1, GUARD)],
      duration: (self ? PLUCK_SELF_TIME : PLUCK_HELP_TIME) * (1 + 0.4 * this.weakness),
      active: [9, 9], lunge: [0, 0, 0], trackUntil: 0, power: 0, t: 0, u: 0, done: true, swung: true, hold: false, holdT: 0, speed: 1, riposte: false,
      grabAlong: (self ? this.mgr._selfGrab(this, item) : null) ?? item.grabAlong(), slideMax: Math.max(0.15, item.len - grip.distanceTo(item.entry()) + 0.06), out: false,
    };
    this.block = null; this.swap = null;
    this.moveVel.multiplyScalar(0.3);
  }

  // From _updateAttack: reach, close the hand and strain at it (the hilt trembles), then rip it out along itself.
  _pluckTick(dt, a, desired) {
    const J = a.job, item = a.item, patient = J.kind === 'help' ? J.partner : this;
    if (a.out) {
      if (a.clatterT !== undefined && (a.clatterT -= dt) <= 0) { a.clatterT = undefined; this.sfx?.swordHit?.('stone', item.kind === 'spear' ? 0.45 : 0.35); }
      return;
    }
    if (!item.valid() || !patient.alive) { this.attack = null; this.mgr.endPluck(this, true); return; }
    desired.set(0, 0, 0);
    if (a.u < PLUCK_GRIP) {
      if (a.u > PLUCK_REACH) {
        if (!a.gripped) { a.gripped = true; patient.sfx?.enemyPain?.(0.8); }
        item.setSlide(0.007 * (1 + Math.sin(this.time * 47)) * smooth(PLUCK_REACH, PLUCK_GRIP, a.u));
        patient.flinchV.x += (Math.random() - 0.5) * dt * 10; patient.flinchV.z += (Math.random() - 0.5) * dt * 10;
      }
      return;
    }
    const { dir } = item.pose();
    if (!a.ripping) {
      a.ripping = true;
      this.sfx?.fleshStab?.(0.55);
      patient.sfx?.enemyPain?.(1);
      patient.headKickV?.addScaledVector(_v1.copy(dir).negate().setY(0), 2.5);
    }
    const k = smooth(PLUCK_GRIP, PLUCK_RIP, a.u);
    item.setSlide(k * a.slideMax);
    // a helper walks back with it as it comes
    if (J.kind === 'help' && !J.steep) desired.set(-dir.x, 0, -dir.z).normalize().multiplyScalar(1.5 * Math.sin(Math.PI * k));
    if (a.u < PLUCK_RIP) return;
    // out
    a.out = true;
    a.clatterT = item.kind === 'spear' ? 0.5 : 0.3;
    item.finish(dir.clone().negate(), this);
    if (patient.alive) {
      patient.trauma += J.kind === 'self' ? 7 : 4;
      if (patient.trauma >= 100) patient.die('trauma', dir.clone().negate());
    }
    this.mgr.endPluck(this, false);
  }

  // The pulling hand on the hilt / shaft (the other keeps their own weapon low, out of the way).
  _pluckPose(a, w) {
    const b = this.bones, L = a.hand === 'L';
    const up = L ? b.UpperArmL : b.UpperArmR, lo = L ? b.LowerArmL : b.LowerArmR, wr = L ? b.WristL : b.WristR;
    if (!up || !lo || !wr) return;
    if (!a.out) {
      const p = a.item.pose();
      a.lastHand = p.grip.addScaledVector(p.dir, a.grabAlong);
      a.lastDir = p.dir;
    }
    const k = w * smooth(0, PLUCK_REACH, a.u) * (1 - smooth(PLUCK_RIP + 0.04, 0.95, a.u));
    if (k < 0.001 || !a.lastHand) return;
    const right = _v1.set(-Math.cos(this.facing), 0, Math.sin(this.facing)), fwd = _v2.set(Math.sin(this.facing), 0, Math.cos(this.facing));
    const pole = right.clone().multiplyScalar(L ? -0.7 : 0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    gripHandle(wr, a.lastDir, k);
    const off = fistCenter(wr).sub(worldPos(wr));
    twoBoneIK(up, lo, wr, a.lastHand.clone().sub(off), pole, k);
    gripHandle(wr, a.lastDir, k);
    curlFingers(wr, 1.3 * k);
  }

  // Seeing to wounds. patient: get back a few steps and kneel; medic: go to them, kneel alongside and bind them up;
  // self: kneel where they are and patch themselves up (badly). Returns the way to face.
  _thinkCare(dt, desired) {
    const c = this.ai.care, mgr = this.mgr, slow = 1 - 0.5 * this.weakness;
    c.t += dt;
    const goTo = (p, stop) => {
      const d = _v2.set(p.x - this.position.x, 0, p.z - this.position.z), len = d.length();
      if (len <= stop) return true;
      desired.copy(d).multiplyScalar(Math.min(len * 1.5, len > 4 ? 3.8 : 1.9) * slow / len);
      return false;
    };
    const chestOf = (e) => worldPos(e.bones.Chest ?? e.bones.Torso ?? e.root);
    if (c.kind === 'self') {
      c.kneel = true;
      if (this.kneelW > 0.6) {
        c.work += dt;
        if ((c.fxT = (c.fxT ?? 0) - dt) <= 0) { c.fxT = 0.16; mgr.healFx.swirl(chestOf(this), UP, 0.2, 1); }
        if (c.work >= SELF_CARE_TIME) { this.receiveCare(false); mgr.endCare(this, false); }
      }
      return this.facing;
    }
    const P = c.partner;
    if (c.kind === 'patient') {
      if (!c.kneel && goTo(c.spot, 0.6)) c.kneel = true;
      if (c.kneel) desired.set(0, 0, 0);
      const d = P ? _v2.set(P.position.x - this.position.x, 0, P.position.z - this.position.z) : null;
      return d && d.lengthSq() > 0.01 && d.lengthSq() < 9 ? Math.atan2(d.x, d.z) : this.facing;
    }
    // medic: kneel at their side, facing them
    const away = _v1.set(this.position.x - P.position.x, 0, this.position.z - P.position.z);
    if (away.lengthSq() < 1e-4) away.set(1, 0, 0);
    away.normalize();
    const spot = _v3.copy(P.position).addScaledVector(away, 0.85);
    const there = goTo(spot, 0.3);
    if (there && P.ai.care?.kneel && P.kneelW > 0.5) {
      c.kneel = true;
      desired.set(0, 0, 0);
      if (this.kneelW > 0.6) {
        c.work += dt;
        if ((c.fxT = (c.fxT ?? 0) - dt) <= 0) { c.fxT = 0.12; mgr.healFx.swirl(chestOf(P), UP, 0.2, 1); }
        if (c.work >= TEND_TIME) {
          P.receiveCare(true);
          mgr.healFx.burst(chestOf(P), 8, 0.5);
          mgr.endCare(this, false);
        }
      }
    }
    return Math.atan2(P.position.x - this.position.x, P.position.z - this.position.z);
  }

  // Bound up: by a teammate, bleeding stops and they get back some strength (and take hits better for it); on their
  // own only some of it gets done, and badly.
  receiveCare(buddy) {
    for (const w of this.wounds) {
      if (w.bleed0 < 0.002 && w.rate < 0.001) continue;
      if (buddy || Math.random() < 0.45) w.bandF = Math.min(w.bandF ?? 1, buddy ? 0 : 0.45);
    }
    this.trauma *= buddy ? 0.6 : 0.9;
    this.shock *= 0.5;
    if (buddy) { this.hardy = Math.max(0.7, this.hardy * 0.85); this.blood = Math.min(BLOOD_MAX, this.blood + 0.25); }
    this.ai.careCount++;
  }

  // Fading in as they arrive with a new wave.
  beginSpawnIn() {
    this.spawnIn = { t: 0 };
    for (const m of this.materialsToDispose ?? []) { setFading(m, true); m.opacity = 0; } // (dithered: see gibs.js fadeCopy)
  }
  _updateSpawnIn(dt) {
    const S = this.spawnIn;
    S.t += dt;
    const k = Math.min(1, S.t / SPAWN_IN);
    for (const m of this.materialsToDispose ?? []) m.opacity = k * k;
    if (k < 0.75) { this.sword.visible = false; this.bow.group.visible = false; }
    if (k >= 1) {
      for (const m of this.materialsToDispose ?? []) { setFading(m, false); m.opacity = 1; }
      this.spawnIn = null;
    }
  }

  // Bow work: find a firing position (cover if there is any, spread out from the others, well back from the fight),
  // step out to shoot, duck back in while reloading or when the player aims at them, and back off if approached.
  _thinkArcher(dt, dist, dirP, targetYaw, desired) {
    const A = this.archer, mgr = this.mgr, w = this.weakness, slow = 1 - 0.5 * w, P = this.foe.position;
    const threatened = mgr.playerAimingAt(this);
    let faceYaw = targetYaw;
    A.spotT -= dt;
    if (A.spot && (A.spot.peek.distanceTo(_v1.set(P.x, A.spot.peek.y, P.z)) < 7.5 || (A.phase === 'idle' && A.atPeek && !mgr.lineClear(A.spot.peek, P)))) A.spotT = Math.min(A.spotT, 0.2);
    if (!A.spot || A.spotT <= 0) { A.spot = mgr.pickArcherSpot(this); A.spotT = rand(6, 10); }

    if (this.ai.pointBlank && dist < 7.5 && dist > 2.3) {
      // a point-blank shooter: stands and looses at whoever's coming, stepping back and to the side between shots
      desired.copy(dirP).multiplyScalar((dist < 4 ? -1.6 : -0.6) * slow);
      if (!this.aiming) desired.addScaledVector(_v2.set(dirP.z, 0, -dirP.x), this.ai.strafeDir * 1.1);
      A.atPeek = false;
    } else if (dist < 7.5) {
      // too close for the bow: back away from them (and away from the cover they're pressing)
      desired.copy(dirP).multiplyScalar(-2.7 * slow);
      desired.addScaledVector(_v2.set(dirP.z, 0, -dirP.x), this.ai.strafeDir * 0.8);
      if (dist < 6) this._stopAim();
      A.atPeek = false;
    } else if (A.spot) {
      const hide = !!A.spot.hide && (threatened || (A.phase === 'idle' && A.cooldown > 0.5));
      const goal = hide ? A.spot.hide : A.spot.peek;
      const d = _v2.set(goal.x - this.position.x, 0, goal.z - this.position.z);
      const len = d.length();
      A.atPeek = !hide && len < 1.0;
      if (len > 0.3) {
        const sp = (len > 5 ? 3.9 : len > 1.2 ? 2.2 : 1.1) * slow * (this.aiming ? 0.35 : 1);
        desired.copy(d).multiplyScalar(sp / len);
        if (len > 5 && !this.aiming) faceYaw = Math.atan2(d.x, d.z);
      }
      // no cover and a bow on them: don't stand still
      if (threatened && !A.spot.hide) desired.addScaledVector(_v3.set(dirP.z, 0, -dirP.x), this.ai.strafeDir * 2.3 * slow);
    }
    if (threatened && !A.spot?.hide && this.defenseCD <= 0 && Math.random() < dt * 0.8 * this.skill) this._startRoll('side', dirP);

    // ready to shoot but no clear line (a teammate or a tree in the way): find a better angle instead of waiting
    const minD = this.ai.pointBlank ? 2.3 : 7;
    const ready = A.phase === 'idle' && A.cooldown <= 0 && dist >= minD && dist < 34 && !(threatened && A.spot?.hide);
    const clear = ready && this._shotClear(dist);
    A.blockedT = ready && !clear && (A.atPeek || !A.spot?.hide) ? (A.blockedT ?? 0) + dt : 0;
    if (A.blockedT > 1.1) { A.blockedT = 0; A.spotT = 0; this.ai.strafeDir *= -1; }
    if (ready && !clear && A.atPeek) desired.addScaledVector(_v3.set(dirP.z, 0, -dirP.x), this.ai.strafeDir * 1.2 * slow);
    if (ready && clear && mgr.canShoot(this)) {
      A.phase = 'draw'; A.draw = 0; A.holdT = 0;
      A.err = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
    }
    return faceYaw;
  }

  // Watch the player and get out of the way of what's coming: block or roll a slash, sidestep a charged stab,
  // juke when the player draws a bow on them.
  _defend(dt, p, dist, dirP) {
    const ai = this.ai, w = this.weakness;
    if (this.attack || this.swap) { ai.pending = null; return; }
    const toMe = _v1.copy(dirP).negate();
    const facingMe = p.forwardVec().dot(toMe) > 0.45;
    const skill = this.skill * (1 - 0.7 * w);
    if (p.melee && ai.seenMove !== p.melee && facingMe) {
      if (p.state === 'slash' && dist < 3.0) {
        ai.seenMove = p.melee;
        const u = p.stateTime / p.melee.duration;
        const two = this.dualReady; // two blades to put in the way: they block far more
        if (this.defenseCD <= 0 && u < p.melee.active[0] && Math.random() < (this.tac ? 0.97 : two ? 1 - (1 - skill * 0.85) ** 2 : skill * 0.85)) {
          const canBlock = this.canBlockWith;
          const kind = canBlock && Math.random() < (this.tac ? 0.98 : two ? 0.95 : 0.7) ? 'block' : this.tac ? 'side' : 'back'; // (strong: a sword in hand meets every cut)
          let t = rand(0.03, 0.13);
          if (kind === 'block') {
            // time the guard so the cut lands early in it (a perfect block); less skill = sloppier timing
            const m = p.melee, impact = (m.active[0] + 0.3 * (m.active[1] - m.active[0]) - u) * m.duration;
            t = Math.max(0.02, impact - BLOCK_AIM_T + rand(-1, 0.5) * (0.05 + 0.2 * (1 - skill))); // misses err early (plain block)
          }
          ai.pending = { t, kind, melee: p.melee };
        }
      } else if (p.state === 'stabCharge' && dist < 3.8 && p.stabCharge > 0.12) {
        ai.seenMove = p.melee; // stabs can't be blocked: get off the line
        if (this.tac) ai.pending = { t: 3, kind: 'side', melee: p.melee, onRelease: true }; // strong: wait for the thrust itself, then step off it
        else if (this.defenseCD <= 0 && Math.random() < skill * 0.8) ai.pending = { t: rand(0.05, 0.3), kind: 'side', melee: p.melee };
      } else if (p.state === 'spearPoke' && dist < 3.6) {
        // a quick jab from out of sword reach: knock it aside, or give ground
        ai.seenMove = p.melee;
        const u = p.stateTime / p.melee.duration;
        if (this.defenseCD <= 0 && u < p.melee.active[0] && Math.random() < (this.tac ? 0.95 : skill * 0.55)) {
          const canBlock = this.canBlockWith;
          const kind = canBlock && Math.random() < (this.tac ? 0.95 : 0.6) ? 'block' : 'back';
          const impact = (p.melee.active[0] + 0.25 * (p.melee.active[1] - p.melee.active[0]) - u) * p.melee.duration;
          ai.pending = { t: kind === 'block' ? Math.max(0.02, impact - BLOCK_AIM_T + rand(-1, 0.5) * (0.05 + 0.2 * (1 - skill))) : rand(0.02, 0.1), kind, melee: p.melee };
        }
      } else if (p.state === 'hammerSwing' && dist < 4) {
        // a maul coming round on a long, slow wind-up: most see it coming and get clear
        ai.seenMove = p.melee;
        const u = p.stateTime / p.melee.duration;
        if (this.defenseCD <= 0 && u < p.melee.active[0] - 0.08 && Math.random() < (this.tac ? 0.98 : Math.min(0.9, 0.35 + skill * 0.8))) {
          const lead = (p.melee.active[0] - u) * p.melee.duration;
          ai.pending = { t: Math.max(0.02, lead - rand(0.25, 0.5)), kind: Math.random() < 0.6 ? 'back' : 'side', melee: p.melee };
        }
      }
    }
    // a spear wound back to throw, aimed at me: dive out of the way (sometimes)
    if ((p.state === 'spearThrow' || p.state === 'hammerThrow') && p.melee && ai.seenMove !== p.melee && !this.attack && dist < 30 && this.mgr.playerAimingAt(this, true)) {
      ai.seenMove = p.melee;
      if (this.defenseCD <= 0 && Math.random() < (this.tac ? 0.95 : skill * 0.5)) { this.defenseCD = this.tac ? strongDefenseCD() : rand(1, 1.8); this._startRoll('side', dirP); }
    }
    if (ai.pending?.onRelease) {
      // a charged stab held at them: off the line the moment it's let go (a cancelled one: forget it)
      const k = ai.pending;
      if ((k.t -= dt) <= 0 || (p.state !== 'stabCharge' && p.state !== 'stab')) ai.pending = null;
      else if (p.state === 'stab' && dist < 4.2) { ai.pending = null; this.defenseCD = strongDefenseCD(); this._startRoll('side', dirP); this.ai.cooldown = 0; }
    } else if (ai.pending) {
      ai.pending.t -= dt;
      if (ai.pending.t <= 0) {
        const k = ai.pending;
        ai.pending = null;
        if (p.melee === k.melee && (p.state === 'slash' || p.state === 'stabCharge' || p.state === 'stab' || p.state === 'spearPoke'
          || p.state === 'hammerSwing')) {
          this.defenseCD = this.tac ? strongDefenseCD() : rand(0.6, 1.2);
          if (k.kind === 'block') this._startBlock();
          else { this._startRoll(k.kind, dirP); if (this.tac) this.ai.cooldown = 0; } // strong: out of the way and straight back in
        }
      }
    }
    // a bow drawn on a swordsman: roll out of the line now and then (strong: often, or a hop off the line)
    // (strong: no guessing — they roll out from under the arrow itself once it's loosed, tactics.dodgeArrows; meanwhile a
    // hop now and then spoils the aim)
    if (this.weapon === 'sword' && this.defenseCD <= 0 && this.mgr.playerAimingAt(this) && Math.random() < dt * (this.tac ? 0.6 : 1.1 * skill)) {
      this.defenseCD = this.tac ? strongDefenseCD() : rand(1.2, 2.2);
      if (this.tac) this.hop(_v2.set(dirP.z, 0, -dirP.x).multiplyScalar(Math.random() < 0.5 ? 3.2 : -3.2));
      else this._startRoll('side', dirP);
    }
  }

  // kind: 'side' (perpendicular to the player), 'back' (away and to the side), 'in' (toward them)
  _startRoll(kind, dirP) {
    if (this.jump) return;
    const side = new THREE.Vector3(dirP.z, 0, -dirP.x).multiplyScalar(Math.random() < 0.5 ? 1 : -1);
    // prefer the side with more room (away from obstacles and teammates)
    const probe = (v) => {
      const x = this.position.x + v.x * 2.5, z = this.position.z + v.z * 2.5;
      let pen = 0;
      for (const c of this.mgr.world.colliders ?? []) { const d = Math.hypot(c.x - x, c.z - z) - c.r; if (d < 1) pen += 1 - d; }
      for (const o of this.mgr._enemies) if (o !== this && o.alive) { const d = Math.hypot(o.position.x - x, o.position.z - z); if (d < 1.5) pen += 1.5 - d; }
      return pen;
    };
    if (probe(side) > probe(side.clone().negate())) side.negate();
    // 'in': rolling at them (closing the gap), a little off the line
    const dir = side.multiplyScalar(kind === 'back' ? 0.75 : kind === 'in' ? 0.45 : 1).addScaledVector(dirP, kind === 'back' ? -0.7 : kind === 'in' ? 0.9 : -0.25).normalize();
    this._cancelAttack();
    this._stopAim();
    this.block = null;
    this.roll = { t: 0, dir, dur: ROLL_DURATION };
    const clip = this.actions.Roll?.getClip();
    this.play('Roll', { fade: 0.1, once: true, timeScale: clip ? clip.duration / ROLL_DURATION : 1, restart: true });
    this.sfx?.roll?.();
  }
  _updateRoll(dt, desired) {
    const r = this.roll;
    r.t += dt;
    const u = r.t / r.dur;
    const ramp = THREE.MathUtils.lerp(0, ROLL_SPEED, THREE.MathUtils.smoothstep(u, 0, 0.14));
    const speed = THREE.MathUtils.lerp(ramp, 0.5, THREE.MathUtils.smoothstep(u, 0.38, 1));
    desired.copy(r.dir).multiplyScalar(speed * (1 - 0.35 * this.weakness));
    this.moveVel.copy(desired);
    if (u >= 1) { this.roll = null; this._locomotionAnim(0.25); }
  }
  get invulnerable() {
    if (!this.roll) return false;
    const u = this.roll.t / this.roll.dur;
    return u >= 0.06 && u <= 0.55;
  }

  // Sword block: a high guard held for a short window.
  // Their melee weapon: 'sword' | 'spear' | 'hammer' (this.sword is whatever they fight with up close).
  setMelee(kind) {
    if (kind === this.meleeKind) return;
    const mesh = kind === 'spear' ? createSpear() : kind === 'hammer' ? createHammer() : createSword();
    if (kind === 'hammer') mesh.userData.tipLocal = new THREE.Vector3(0, HAMMER_HEAD, 0);
    this.sword.removeFromParent();
    forgetStainable(this.sword);
    this.mgr.scene.add(mesh);
    this.sword = mesh;
    this.meleeKind = kind;
  }
  get engageRange() { return ENGAGE_RANGE + MELEE_REACH[this.meleeKind ?? 'sword'] - (this.meleeKind === 'hammer' && this._foeLow() ? 0.4 : 0); } // right over someone on the ground for the slam
  get canBlockWith() { return this.weapon === 'sword' && this.meleeKind === 'sword' && !this.swordless && !this.aiming; }
  // two swords out and ready
  get dualReady() { return !!this.sword2 && this.alive && this.weapon === 'sword' && this.meleeKind === 'sword' && !this.swordless && !this.sword.userData.emptyHand; }

  _startBlock() {
    if (this.meleeKind !== 'sword') return;
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    if (this.dualReady) { // both blades crossed in front of the face
      const m = dualBlock(start, mirrorPose(this.procPoseL), 0.47);
      this.block = { t: 0, dur: m.duration, keys: m.keys, keysL: m.keysL, dual: true };
      return;
    }
    this.block = {
      t: 0, dur: 0.72,
      keys: [{ t: 0, ...clonePose(start) }, { t: 0.15, ...clonePose(BLOCK) }, { t: 0.68, ...clonePose(BLOCK) }, { t: 1, ...clonePose(GUARD) }],
    };
  }
  // The player's cut met this enemy's guard?
  tryBlock(attackerPos) {
    const b = this.block;
    const to = _v1.set(attackerPos.x - this.position.x, 0, attackerPos.z - this.position.z).normalize();
    // two blades: one of them is nearly always somewhere in the way of a cut, even one they didn't read
    if (!b && this.dualReady && !this.attack && !this.roll && !this.down && !this.impaled && this.reactT <= 0
      && to.dot(_v2.set(Math.sin(this.facing), 0, Math.cos(this.facing))) > 0.3 && Math.random() < DUAL_PARRY) {
      this.ai.cooldown = Math.max(this.ai.cooldown, rand(0.3, 0.6));
      this.flinchV.addScaledVector(to, -1.2);
      return 'normal';
    }
    if (!b || !this.alive || this.swordless || b.t < 0.04 || b.t > (b.dual ? 0.62 : 0.55)) return false;
    if (to.dot(_v2.set(Math.sin(this.facing), 0, Math.cos(this.facing))) < (b.dual ? 0 : 0.2)) return false;
    const perfect = b.t <= PERFECT_BLOCK_T;
    if (perfect) {
      b.t = Math.max(b.t, 0.5); // the guard drops into a riposte
      this.ai.cooldown = 0;
      this.ai.riposte = true;
      this.ai.riposteT = RIPOSTE_WINDOW;
      this.flinchV.addScaledVector(to, -0.8);
    } else {
      this.ai.cooldown = Math.max(this.ai.cooldown, rand(0.5, 0.9)); // both blades bounce: no opening
      this.flinchV.addScaledVector(to, -1.5);
    }
    return perfect ? 'perfect' : 'normal';
  }

  _wantWeapon(w) {
    if (this.weapon === w || this.swap || this.attack || this.roll || this.block) return;
    this._stopAim();
    this.swap = { t: 0, to: w, done: false };
    this.sfx?.weaponSwap?.(w);
  }
  _updateSwap(dt) {
    const s = this.swap;
    s.t += dt;
    if (!s.done && s.t >= SWAP_TIME * 0.5) { s.done = true; this.weapon = s.to; if (s.kind) this._equipMelee(s.kind); }
    if (s.t >= SWAP_TIME) this.swap = null;
  }

  // Keep a little space from teammates (nobody clumps).
  _separate(desired) {
    if (this.ai.care?.kneel) return; // on their knees: they stay put
    for (const o of this.mgr._enemies) {
      if (o === this || !o.alive || o.fading || o === this.ai.care?.partner || o === this.ai.pluck?.partner || o.faction !== this.faction) continue; // (the other side: that's the fight)
      const dx = this.position.x - o.position.x, dz = this.position.z - o.position.z, d = Math.hypot(dx, dz);
      const want = this.ai.role === 'archer' || o.ai.role === 'archer' ? 3.0 : 1.5;
      if (d < want && d > 1e-4) { const k = (want - d) * 1.8 / d; desired.x += dx * k; desired.z += dz * k; }
    }
  }
  // Steer around trees and stones instead of grinding into them.
  _avoidObstacles(desired) {
    const sp = Math.hypot(desired.x, desired.z);
    if (sp < 0.2) return;
    const dx = desired.x / sp, dz = desired.z / sp;
    for (const c of this.mgr.world.colliders ?? []) {
      const tx = c.x - this.position.x, tz = c.z - this.position.z;
      const along = tx * dx + tz * dz;
      if (along <= 0 || along > 2.6) continue;
      const lx = tx - dx * along, lz = tz - dz * along, lat = Math.hypot(lx, lz), clear = c.r + 0.55;
      if (lat >= clear) continue;
      const k = ((clear - lat) / clear) * sp * 1.3;
      if (lat > 1e-3) { desired.x -= (lx / lat) * k; desired.z -= (lz / lat) * k; }
      else { desired.x += -dz * k; desired.z += dx * k; }
    }
  }

  _locomotionAnim(fade) {
    const w = this.weakness;
    const idle = w > 0.6 || this.weapon === 'bow' ? 'Idle' : 'Idle_Sword';
    const v = this.moveVel, speed = Math.hypot(v.x, v.z);
    if (this.attack || speed < 0.28) { this.play(idle, { fade, timeScale: 1 - 0.45 * w }); return; }
    const fwd = v.x * Math.sin(this.facing) + v.z * Math.cos(this.facing);
    const side = v.x * -Math.cos(this.facing) + v.z * Math.sin(this.facing); // + = their right
    if (fwd > Math.abs(side) * 0.8) {
      if (speed > 2.6) this.play('Run', { fade, timeScale: THREE.MathUtils.clamp(speed / 4.6, 0.6, 1.4) });
      else this.play('Walk', { fade, timeScale: speed / 1.35 });
    } else if (fwd < -Math.abs(side)) {
      if (speed > 2.4 && this.actions.Run_Back) this.play('Run_Back', { fade, timeScale: THREE.MathUtils.clamp(speed / 3.6, 0.5, 1.3) });
      else this.play('Walk', { fade, timeScale: -speed / 1.35 });
    } else {
      this.play(side > 0 ? 'Run_Right' : 'Run_Left', { fade, timeScale: THREE.MathUtils.clamp(Math.abs(side) / 3.2, 0.45, 1.2) });
    }
  }

  // --- archery -------------------------------------------------------------------------------
  get aiming() { return this.archer.phase === 'draw' || this.archer.phase === 'hold'; }
  _stopAim() {
    const A = this.archer;
    if (A.phase === 'draw' || A.phase === 'hold') { A.phase = 'idle'; A.cooldown = Math.max(A.cooldown, 0.35); }
    A.draw = 0;
  }
  // Clear shot: line of sight past the cover, no teammate in the way, player not in a fresh-respawn grace.
  _shotClear(dist) {
    const mgr = this.mgr, P = this.foe?.position;
    if (!this._foeAlive() || (this.foeIsPlayer && mgr.graceT > 0)) return false;
    if (dist != null && (dist < (this.ai.pointBlank ? 2.2 : 5) || dist > 36)) return false;
    return mgr.lineClear(this.position, P) && !mgr.friendlyInLine(this);
  }
  _updateArchery(dt) {
    const A = this.archer, w = this.weakness;
    A.cooldown -= dt;
    A.releaseT = Math.max(0, A.releaseT - dt);
    if (this.weapon !== 'bow' || this.swap || this.roll || this.reactT > 0 || this.attack || !this.alive) { this._stopAim(); return; }
    if (A.phase === 'draw') {
      const snap = this.ai.pointBlank && this.foe && Math.hypot(this.foe.position.x - this.position.x, this.foe.position.z - this.position.z) < 8;
      A.draw = Math.min(1, A.draw + dt / ((snap ? 0.5 : 0.85) * (1 + 0.5 * w)));
      if (A.draw >= 1) { A.phase = 'hold'; A.holdT = 0; A.holdWant = (snap ? rand(0.05, 0.2) : rand(0.2, 0.6)) * (1 + w); }
    } else if (A.phase === 'hold') {
      A.holdT += dt;
      const clear = this._shotClear();
      if (clear && A.holdT >= A.holdWant) this._fire();
      else if (A.holdT > 2.4) this._stopAim();
    }
    if (this.aiming) this._updateAimPoint(dt);
  }
  // Leads a moving target and allows for drop; the aim wanders at first and settles while held.
  _updateAimPoint(dt) {
    const A = this.archer, p = this.foe, w = this.weakness;
    if (!p) return;
    const chest = worldPos(this.bones.Chest ?? this.bones.Torso);
    const target = _v1.copy(p.position);
    target.y += p.airborne ? 1.0 : p.down ? 0.4 : 1.2;
    // the strong: at the head when it can be hit (they're steady, or it's close), else centre of the body
    const headBone = this.tac?.aimHead ? (p === this.mgr.player ? p.ik?.head : p.bones?.Head) : null;
    if (headBone) target.copy(worldPos(headBone)).y += 0.05;
    const dist = chest.distanceTo(target);
    const t = dist / ENEMY_ARROW_SPEED;
    const pv = p === this.mgr.player ? p.vel : p.moveVel;
    target.x += pv.x * t * this.lead; target.z += pv.z * t * this.lead;
    target.y += 0.5 * 9.81 * t * t * 1.08;
    const settle = A.phase === 'hold' ? Math.exp(-A.holdT * 3) : 1;
    const spread = this.tac ? dist * (0.003 + 0.012 * w) + 0.06 * settle : dist * (0.011 + 0.02 * w) + 0.35 * settle;
    target.addScaledVector(A.err, spread);
    this.aimPoint.lerp(target, 1 - Math.exp(-dt * 14));
  }
  _fire() {
    const A = this.archer, mgr = this.mgr, w = this.weakness;
    const origin = this.nocked.visible ? this.nocked.position.clone() : worldPos(this.bones.Chest).addScaledVector(_v2.set(Math.sin(this.facing), 0, Math.cos(this.facing)), 0.6);
    const dir = this.aimPoint.clone().sub(origin).normalize();
    mgr.arrows?.fire(origin, dir.multiplyScalar(ENEMY_ARROW_SPEED), { power: 0.85, owner: this });
    const d = mgr.listener.distanceTo(this.position);
    this.sfx?.bowRelease?.(THREE.MathUtils.clamp(1.1 - d / 30, 0.25, 0.9));
    A.phase = 'idle'; A.draw = 0; A.releaseT = 0.3;
    A.cooldown = (this.tac ? rand(0.25, 0.5) : rand(1.6, 2.8)) * (1 + w); // (the strong: the next arrow as soon as it's on the string)
    A.shots++;
    mgr.lastShot[this.faction] = mgr.time;
    if (A.shots % 2 === 0 && Math.random() < 0.6) A.spotT = Math.min(A.spotT, rand(0.5, 1.5)); // don't stay predictable
  }

  // Procedural archery stance (same as the player's): torso side-on, bow arm out, draw hand to the anchor.
  _aimPose(dt) {
    const A = this.archer;
    const want = this.alive && this.weapon === 'bow' && (this.aiming || A.releaseT > 0) ? 1 : 0;
    this.aimW += (want - this.aimW) * (1 - Math.exp(-dt * (want ? 12 : 8)));
    if (this.aimW < 0.001 || !this.bones.UpperArmL) { this.aimFrame = null; return; }
    const w = this.aimW, b = this.bones;
    const right = _v3.set(-Math.cos(this.facing), 0, Math.sin(this.facing)).clone();
    const chest = worldPos(b.Chest);
    const aimDir = this.aimPoint.clone().sub(chest).normalize();
    const pitch = Math.asin(THREE.MathUtils.clamp(aimDir.y, -1, 1));
    const twist = -1.05;
    const twistQ = new THREE.Quaternion().setFromAxisAngle(UP, twist * w);
    const pitchQ = new THREE.Quaternion().setFromAxisAngle(right, pitch * 0.85 * w);
    rotateBoneWorld(b.Torso, pitchQ.multiply(twistQ));
    if (b.Head) rotateBoneWorld(b.Head, new THREE.Quaternion().setFromAxisAngle(UP, -twist * 0.85 * w));
    const head = worldPos(b.Head ?? b.Chest);
    const anchor = head.clone().addScaledVector(UP, 0.02).addScaledVector(aimDir, 0.07).addScaledVector(right, 0.02);
    const drawEase = A.releaseT > 0 ? 1.08 : 1 - Math.pow(1 - A.draw, 2);
    const shoulderL = worldPos(b.UpperArmL);
    const armLen = armLength(b.UpperArmL, b.LowerArmL, b.WristL);
    const rel = anchor.clone().sub(shoulderL);
    const bb = aimDir.dot(rel), cc = rel.lengthSq() - (armLen * 0.97) ** 2;
    const drawLen = Math.max(0.25, -bb + Math.sqrt(Math.max(0, bb * bb - cc)));
    const bowHand = anchor.clone().addScaledVector(aimDir, drawLen);
    const drawHand = bowHand.clone().addScaledVector(aimDir, -(0.1 + (drawLen - 0.1) * drawEase)).addScaledVector(right, 0.03 * drawEase);
    const poleL = right.clone().negate().addScaledVector(UP, -0.6);
    const poleR = aimDir.clone().negate().addScaledVector(right, 0.4).addScaledVector(UP, 0.15);
    twoBoneIK(b.UpperArmL, b.LowerArmL, b.WristL, bowHand, poleL, w);
    twoBoneIK(b.UpperArmR, b.LowerArmR, b.WristR, drawHand, poleR, w);
    curlFingers(b.WristL, 1.3 * w);
    curlFingers(b.WristR, 0.9 * w);
    this.aimFrame = { aimDir, w };
  }

  // --- attacks -------------------------------------------------------------------------------
  _startAttack(dist, comboIdx = null) {
    const w = this.weakness;
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    let a;
    const kind = this.meleeKind ?? 'sword';
    const low = this._foeLow(); // on their knees / on the ground: thrust, slam, flurry
    const want = this.nextMove; // the strong brain's pick (tactics.js); null: the usual roll of the dice
    this.nextMove = null;
    const stab = kind === 'sword' && comboIdx === null && (want ? want === 'stab' : (low || (dist > 1.5 ? Math.random() < 0.4 : Math.random() < 0.15)));
    if (want === 'kick') {
      // a boot in the middle: no blade, it shoves them off balance (tactics.js / _kickHit)
      a = {
        kind: 'kick', keys: [{ t: 0, ...clonePose(start) }, { t: 0.25, ...clonePose(GUARD) }, { t: 1, ...clonePose(GUARD) }],
        duration: KICK_TIME, active: [KICK_CONTACT - 0.06, KICK_CONTACT + 0.12], lunge: [0.08, KICK_CONTACT, 1.5], trackUntil: KICK_CONTACT - 0.1, power: 0,
      };
    } else if (want === 'dive' && kind === 'hammer') {
      // the jump slam (the player's own): up overhead in the air, held there on the way down (_updateAttack)
      a = { kind: 'slam', dive: true, keys: keysFrom(start, DIVE), duration: DIVE.duration, active: DIVE.active, lunge: [0, 0, 0], trackUntil: DIVE_HOLD, power: DIVE.power };
    } else if (this.dualReady && kind === 'sword') {
      // two swords: a double thrust (both points in), the finisher (a scissor cut across the middle, on someone weak),
      // or one of the double cuts
      const sL = this.procW > 0.5 ? mirrorPose(this.procPoseL) : clonePose(DUAL_GUARD);
      const fin = !stab && this._foeWeak() && Math.random() < 0.75;
      const idx = comboIdx ?? ((Math.random() * SLASHES.length) | 0);
      const m = stab ? dualStabCharged(start, sL) : fin ? dualScissor(start, sL) : dualSlash(idx, start, sL);
      a = {
        kind: stab ? 'stab' : 'slash', dual: true, idx, keys: m.keys, keysL: m.keysL, duration: m.duration * (stab ? 1 : SLASH_SLOW),
        active: m.active, activeL: m.activeL, lunge: [m.lunge[0], m.lunge[1], m.lunge[2] * 0.7], trackUntil: m.active[0] - 0.08,
        power: m.power ?? 0.85, combo: comboIdx !== null, finisher: !!m.finisher, holdU: m.holdU,
      };
    } else if (kind === 'spear') {
      // a jab from out past sword reach, or the three-poke flurry
      const m = (want ? want === 'triple' : Math.random() < (low ? 0.6 : 0.3)) ? TRIPLE : POKE;
      const slow = m === POKE ? 1.25 : 1.15;
      a = {
        kind: 'poke', keys: keysFrom(start, m), duration: m.duration * slow, active: m.windows ? [m.windows[0][0], m.windows[2][1]] : m.active,
        windows: m.windows ?? null, lunge: m.lunges ? [m.lunges[0][0], m.lunges[2][1], 1.6] : [m.lunge[0], m.lunge[1], m.lunge[2] * 0.9],
        trackUntil: m.windows ? 0.6 : m.active[0] - 0.04, power: m === POKE ? 0.6 : 0.7,
      };
    } else if (kind === 'hammer') {
      // the wide swing, or up overhead and brought straight down on you
      if (want ? want === 'slam' : (low || Math.random() < 0.4)) {
        const f = 0.38; // time spent getting it up over the head
        const keys = [
          { t: 0, ...clonePose(start) },
          { t: f * 0.8, ...clonePose(HAMMER_CHAMBER) },
          { t: f, ...clonePose(HAMMER_CHAMBER) },
          ...SLAM.keys.slice(1).map((k) => ({ ...k, t: f + k.t * (1 - f) })),
        ];
        a = {
          kind: 'slam', keys, duration: 0.55 / f * 1.05, active: [f + 0.1 * (1 - f), f + (SLAM_HIT + 0.02) * (1 - f)],
          lunge: [f, f + 0.3 * (1 - f), 1.6], trackUntil: f * 0.95, power: 1,
        };
      } else {
        a = {
          kind: 'hswing', keys: keysFrom(start, SWING), duration: SWING.duration * 1.1, active: SWING.active,
          lunge: [SWING.lunge[0], SWING.lunge[1], SWING.lunge[2]], trackUntil: SWING.active[0] - 0.1, power: 1,
        };
      }
    } else if (stab) {
      const total = STAB_WIND + STAB_THRUST, f = STAB_WIND / total;
      const keys = [
        { t: 0, ...clonePose(start) },
        { t: f * 0.55, ...clonePose(STAB_CHAMBER) },
        { t: f, ...clonePose(STAB_CHAMBER) },
        ...STAB.keys.slice(1).map((k) => ({ ...k, t: f + k.t * (1 - f) })),
      ];
      a = {
        kind: 'stab', keys, duration: total, active: STAB.active.map((x) => f + x * (1 - f)),
        lunge: [f + 0.02 * (1 - f), f + 0.3 * (1 - f), 3.6], trackUntil: f * 0.9,
        holdU: f + 0.32 * (1 - f), power: 0.85,
      };
    } else {
      const idx = comboIdx ?? ((Math.random() * SLASHES.length) | 0);
      const m = SLASHES[idx];
      a = {
        kind: 'slash', idx, keys: keysFrom(start, m), duration: m.duration * SLASH_SLOW, active: m.active,
        lunge: [m.lunge[0], m.lunge[1], m.lunge[2] * 0.7], trackUntil: m.active[0] - 0.08,
        power: m.name === 'overhead' ? 1 : 0.8, combo: comboIdx !== null,
      };
    }
    if (low && (a.kind === 'stab' || a.kind === 'poke')) this._lowerThrust(a);
    a.t = 0; a.u = 0; a.done = false; a.swung = false; a.hold = false; a.holdT = 0;
    a.speed = (1 - 0.3 * w) * (this.ai.riposte ? RIPOSTE_SPEED : 1);
    a.riposte = this.ai.riposte;
    this.ai.riposte = false;
    this.attack = a;
    this.prevHitTip = null;
    this.mgr.lastAttackT = this.mgr.time;
    if (this.foe) { this.foe.lastAttackedT = this.mgr.time; this.foe.lastAttackedBy = this; }
    if (a.kind === 'kick') {
      const k = this.actions.Kick_Right;
      this.play('Kick_Right', { fade: 0.1, once: true, timeScale: k ? k.getClip().duration / KICK_TIME : 1, restart: true });
    } else this.play(w > 0.6 ? 'Idle' : 'Idle_Sword', { fade: 0.2 });
    if (stab || a.kind === 'slam') this.sfx?.stabCharge?.();
  }

  _updateAttack(dt, dist, targetYaw, desired) {
    const a = this.attack, w = this.weakness;
    if (a.stuck) { this._updateStuck(dt, a); return; }
    if (a.hold) {
      // the blade is through the player: drive it home, then hold it there
      if (a.u < a.holdU) a.t = Math.min(a.holdU * a.duration, a.t + dt * a.speed);
      a.holdT += dt;
      const p = this.mgr.player;
      if (a.kick) this._updateKick(dt, a, p);
      else if (!p || p.skewer?.enemy !== this) a.hold = false;
      else if (a.pin) this._updatePin(dt, a, p);
      else if (a.tear) this._updateTear(dt, a, p);
      else if (a.force === 'kick' && a.holdT > 0.6) { a.force = null; this._startKick(a); } // (sim.runThrough)
      else if (a.force === 'tear' && a.holdT > 0.6) { a.force = null; this._startTear(a); }
      else if (!a.decided && a.holdT > (a.decideT ??= rand(0.45, 0.9))) {
        // what to do with you: (two blades in you) tear them apart, nail you to the wall behind you, boot you off,
        // or (later) rip it out
        a.decided = true;
        const wall = this._wallBehindPlayer(p);
        if (a.dual && this.sword2 && Math.random() < DUAL_TEAR + 0.4 * (1 - p.blood / 100)) this._startTear(a);
        else if (wall && Math.random() < PIN_CHANCE) this._startPin(a, p, wall);
        else if (Math.random() < KICK_CHANCE) this._startKick(a);
      } else if (a.holdT > SKEWER_HOLD) { p.ripFree?.(this); a.hold = false; }
      if (!a.pin) { this.flinchV.x += (Math.random() - 0.5) * dt * 3; this.flinchV.z += (Math.random() - 0.5) * dt * 3; }
    } else a.t += dt * a.speed;
    if (a.dive && this.jump) a.t = Math.min(a.t, DIVE_HOLD * a.duration); // overhead until the feet touch down
    a.u = Math.min(1, a.t / a.duration);
    // track the player through the windup, commit once the blade is moving
    if (a.u < a.trackUntil) {
      const d = angleDelta(this.facing, targetYaw);
      this.facing += THREE.MathUtils.clamp(d, -4.5 * (1 - 0.5 * w) * dt, 4.5 * (1 - 0.5 * w) * dt);
    }
    const [l0, l1, lv] = a.lunge;
    if (!a.hold && a.u > l0 && a.u < l1) {
      // don't lunge right into the player
      const k = THREE.MathUtils.clamp((dist - 1.0) / 0.6, 0, 1);
      desired.set(Math.sin(this.facing), 0, Math.cos(this.facing)).multiplyScalar(lv * k * Math.sin(((a.u - l0) / (l1 - l0)) * Math.PI));
    }
    if (a.kind === 'throw' || a.kind === 'pickup') this._throwTick(a);
    if (a.kind === 'pluck') { this._pluckTick(dt, a, desired); if (!this.attack) return; }
    if (!a.swung && a.u >= a.active[0]) {
      a.swung = true;
      if (a.kind === 'stab' || a.kind === 'poke') this.sfx?.stabThrust?.(a.power);
      else if (a.kind === 'hswing' || a.kind === 'slam') { this.sfx?.swordSwing?.(1); this.sfx?.roll?.(); }
      else if (a.kind === 'kick') this.sfx?.roll?.();
      else this.sfx?.swordSwing?.(a.power * 0.85);
    }
    if (a.hold) return;
    if (a.u >= 1) {
      this.attack = null;
      if (a.kind === 'kick') this._locomotionAnim(0.2);
      if (this.tac) { afterAttack(this, a, dist); return; } // the strong brain decides what comes next
      this.ai.cooldown = rand(0.7, 1.8) * (1 + w);
      // sometimes chain a second cut
      if (a.kind === 'slash' && !a.combo && Math.random() < 0.35 && dist < ENGAGE_RANGE + 0.5 && w < 0.5 && this._foeAlive()) {
        this._startAttack(dist, (a.idx + 1) % SLASHES.length);
      }
    }
  }

  // ---- the strong brain's extra moves: a free kick, jumps, the whole kit (see tactics.js) ----
  // The boot lands if they're right in front: no damage, it knocks them off balance (out of a guard, a draw, a swing).
  _kickHit(a, foe, vsEnemy) {
    if (a.done || !foe) return;
    const t = kickTarget(this, foe);
    if (!t) return;
    a.done = true;
    const dir = _v1.set(foe.position.x - this.position.x, 0, foe.position.z - this.position.z);
    if (dir.lengthSq() < 1e-6) dir.set(Math.sin(this.facing), 0, Math.cos(this.facing));
    dir.normalize();
    this.sfx?.kickImpact?.(1);
    if (!vsEnemy) foe.stagger(dir.clone().negate(), 2.6, 0.75);
    else if (foe.kicked) foe.kicked(dir.clone());
    this.vel.addScaledVector(dir, -0.6); // recoil off the shove
  }
  // Booted by someone: knocked back a step, off balance for a moment (whatever they were doing is lost).
  kicked(dir) {
    if (!this.alive || this.down || this.impaled || this.invulnerable) return;
    this._cancelAttack(); this._stopAim();
    this.block = null; this.swap = null; this.jump = null;
    this.moveVel.set(0, 0, 0);
    this.vel.addScaledVector(_v1.set(dir.x, 0, dir.z).normalize(), 2.6);
    this.flinchV.addScaledVector(_v1, 5);
    const a = this.play(Math.random() < 0.5 ? 'HitRecieve' : 'HitRecieve_2', { fade: 0.06, once: true, restart: true });
    this.reactT = a ? Math.min(0.75, a.getClip().duration * 0.8) : 0.7;
    this.ai.cooldown = Math.max(this.ai.cooldown, 0.6);
    this.sfx?.enemyPain?.(0.4);
  }
  // Off the ground: the player's own jump (same speed, same gravity). h: horizontal velocity carried through the air.
  hop(h) {
    if (this.jump || this.down || this.roll || !this.alive) return false;
    this.jump = { y: 0, vy: JUMP_SPEED, h: new THREE.Vector3(h.x, 0, h.z) };
    this.block = null;
    this.sfx?.enemyStep?.(0.8);
    return true;
  }
  _updateJump(dt) {
    const j = this.jump;
    j.vy -= JUMP_GRAVITY * dt;
    j.y += j.vy * dt;
    if (j.y <= 0 && j.vy < 0) {
      this.jump = null;
      const au = this.mgr.audio;
      if (au?.at) au.at(this.position).enemyStep?.(1);
    }
  }
  // Brain: 'weak' (as everyone always fought) or 'strong' (tactics.js). Same body, kit, damage and speeds either way.
  setBrain(level) {
    const strong = level === 'strong';
    this.brain = strong ? 'strong' : 'weak';
    if (strong === !!this.tac) return;
    if (strong) {
      this.weakTraits = { skill: this.skill, lead: this.lead, pointBlank: this.ai.pointBlank };
      this.skill = STRONG_SKILL; this.lead = 1; this.ai.pointBlank = true;
      this.kit ??= { sword: !this.swordless, spear: true, hammer: true }; // everything on them: sword, spear, hammer (and the bow)
      this.kitMeshes ??= {};
      this.tac = newTactics();
    } else {
      const t = this.weakTraits;
      if (t) { this.skill = t.skill; this.lead = t.lead; this.ai.pointBlank = t.pointBlank; }
      this.tac = null;
      this.nextMove = null;
    }
  }
  // Strong fighters: switch to the spear / hammer / sword at once (the swap time is in _wantMelee). What's put away is
  // kept, never rebuilt; a sword left in someone is gone from the kit.
  _equipMelee(kind) {
    const cur = this.sword, K = this.kitMeshes ?? (this.kitMeshes = {});
    if (cur && kind === this.meleeKind && !cur.userData.emptyHand && !this.swordless) return;
    if (this.swordless) { this.swordless = false; if (this.kit) this.kit.sword = false; } // (that one's in someone)
    else if (cur && !cur.userData.emptyHand) { setSwordGlint(cur, 0); cur.removeFromParent(); K[this.meleeKind] = cur; }
    else cur?.removeFromParent();
    let mesh = K[kind];
    K[kind] = null;
    if (!mesh) {
      mesh = kind === 'spear' ? createSpear() : kind === 'hammer' ? createHammer() : createSword();
      if (kind === 'hammer') mesh.userData.tipLocal = new THREE.Vector3(0, HAMMER_HEAD, 0);
    }
    mesh.visible = true;
    this.mgr.scene.add(mesh);
    this.sword = mesh;
    this.meleeKind = kind;
    this.glintT = 0;
  }
  // Swap to a melee weapon (from the bow, or another melee weapon): the same swap as sword <-> bow.
  _wantMelee(kind) {
    if (this.swap || this.attack || this.roll || this.block || this.jump) return;
    if (this.weapon === 'sword' && this.meleeKind === kind && !this.sword.userData.emptyHand && !this.swordless) return;
    this._stopAim();
    this.swap = { t: 0, to: 'sword', kind, done: false };
    this.sfx?.weaponSwap?.('sword');
  }

  // ---- two blades through you, wrenched apart: it cuts you in half ----
  _startTear(a) {
    a.tear = { t: 0, done: false };
    this.sfx?.enemyPain?.(0.9); // the heave
    this.sfx?.stabThrust?.(1);
  }
  _updateTear(dt, a, p) {
    const T = a.tear;
    T.t += dt;
    this.flinchV.addScaledVector(_v1.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)), dt * 4); // leaning back into it
    if (T.done || T.t < TEAR_TIME * 0.8) return;
    T.done = true;
    const across = _v1.set(-Math.cos(this.facing), 0, Math.sin(this.facing)).clone();
    p.halve?.(across, this.mgr.gibs, { from: this.position.clone(), attacker: this });
    this.sfx?.fleshSlash?.(1);
    a.hold = false; // (a.tear stays: the arms stay flung wide through the follow-through)
    a.t = Math.max(a.t, a.active[1] * a.duration); // the follow-through: both blades out wide
  }

  // ---- the player's own tools, used on the player ----
  _wallBehindPlayer(p) {
    const blade = _v1.set(0, 1, 0).applyQuaternion(this.sword.quaternion).setY(0);
    if (blade.lengthSq() < 1e-4) return null;
    blade.normalize();
    const chest = p.position.clone().add(_v2.set(0, 1.2, 0)).addScaledVector(blade, -0.05);
    const wall = wallRay(chest, chest.clone().addScaledVector(blade, PIN_RANGE), this.mgr.world);
    if (wall) wall.h = blade.clone();
    return wall;
  }

  // Boot planted in your gut: you're shoved off the blade (it comes out) and go down.
  _startKick(a) {
    a.kick = { t: 0, hit: false };
    this.play('Kick_Right', { fade: 0.1, once: true, timeScale: this.actions.Kick_Right ? this.actions.Kick_Right.getClip().duration / KICK_TIME : 1, restart: true });
    this.sfx?.enemyPain?.(0.3);
  }
  _updateKick(dt, a, p) {
    const k = a.kick;
    k.t += dt;
    if (!k.hit && k.t >= KICK_TIME * KICK_CONTACT) {
      k.hit = true;
      if (p && p.skewer?.enemy === this) {
        const dir = _v1.set(p.position.x - this.position.x, 0, p.position.z - this.position.z);
        if (dir.lengthSq() < 1e-6) dir.set(Math.sin(this.facing), 0, Math.cos(this.facing));
        dir.normalize();
        p.kickedOff?.(this, dir.clone());
      }
      this.vel.addScaledVector(_v1.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)), 0.8); // recoil off the shove
    }
    if (k.t >= KICK_TIME) { a.kick = null; a.hold = false; this._locomotionAnim(0.25); }
  }

  // A wall behind you: they step in and drive you back onto it, then nail you there.
  _startPin(a, p, wall) {
    const back = Math.max(0, wall.dist - 0.2);
    const off = wall.h.clone().multiplyScalar(back);
    a.pin = { t: 0, phase: 'drive', wall, pFrom: p.position.clone(), eFrom: this.position.clone(), off, tugs: 0, tugT: 0, tugK: 0 };
    p.skewer.drive = true;
    this.sfx?.stabThrust?.(1);
    this.sfx?.enemyPain?.(0.6); // effort
  }
  _updatePin(dt, a, p) {
    const pin = a.pin;
    pin.t += dt;
    pin.tugK = Math.max(0, pin.tugK - dt * 5);
    if (pin.phase === 'drive') {
      const k = THREE.MathUtils.smoothstep(pin.t / PIN_DRIVE, 0, 1);
      p.position.x = pin.pFrom.x + pin.off.x * k; p.position.z = pin.pFrom.z + pin.off.z * k;
      this.position.x = pin.eFrom.x + pin.off.x * k; this.position.z = pin.eFrom.z + pin.off.z * k;
      if (pin.t < PIN_DRIVE) return;
      pin.phase = 'pinned';
      pin.tugT = rand(1.7, 2.3); // brace, strain... then one wrench
      this.sfx?.swordHit?.(pin.wall.surface, 1);
      this.gore.soak(pin.wall.point, _v1.copy(pin.wall.dir).negate().setY(0).normalize(), 1);
      p.pinnedToWall?.(pin.wall.point.clone(), pin.wall.surface);
      return;
    }
    // nailed: three hard wrenches and it's out (and so are you)
    pin.tugT -= dt;
    if (pin.tugT > 0) return;
    pin.tugs++;
    pin.tugK = 1;
    this.sfx?.enemyPain?.(0.35);
    if (pin.tugs >= WALL_TUGS) {
      a.pin = null; a.hold = false;
      p.ripFree?.(this);
      return;
    }
    pin.tugT = rand(0.7, 1.0);
    p.wrenched?.(pin.wall.point.clone(), pin.wall.surface);
  }

  // Their own thrust buried in a tree or rock: planted there, wrenching at it three times to get it out.
  _stickInWall(a, wall, grip, tip) {
    const blade = tip.clone().sub(grip).normalize();
    const len = tip.distanceTo(grip);
    const pen = WALL_PEN[wall.surface] ?? 0.13;
    a.stuck = { grip: wall.point.clone().addScaledVector(blade, pen - len), blade, quat: this.sword.quaternion.clone(), tugs: 0, tugT: rand(1.5, 2.0), tugK: 0, surface: wall.surface };
    a.done = true;
    this.sfx?.swordHit?.(wall.surface, 1);
    this.flinchV.addScaledVector(_v1.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)), 2); // jarred by the stop
  }
  _updateStuck(dt, a) {
    const st = a.stuck;
    st.tugK = Math.max(0, st.tugK - dt * 5);
    st.tugT -= dt;
    if (st.tugT > 0) return;
    st.tugs++;
    st.tugK = 1;
    this.sfx?.swordHit?.(st.surface, 0.3 + 0.1 * st.tugs);
    this.sfx?.enemyPain?.(0.25);
    this.flinchV.addScaledVector(_v1.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)), 1.5);
    if (st.tugs >= WALL_TUGS) { a.stuck = null; a.hold = false; a.t = Math.max(a.t, a.active[1] * a.duration); return; } // free: recover from the thrust
    st.tugT = rand(0.6, 0.9);
  }
  // Grip / blade while the sword is stuck in a wall (with the tugs working it looser).
  _stuckGrip() {
    const st = this.attack?.stuck;
    if (!st) return null;
    // straining at it before the wrench: the hilt trembles and creeps a little
    const strain = st.tugs ? 0 : clamp01(1 - st.tugT / 0.9);
    const slide = 0.012 * st.tugs + 0.035 * st.tugK + strain * (0.015 + 0.006 * Math.sin(this.time * 55));
    return { grip: st.grip.clone().addScaledVector(st.blade, -slide), blade: st.blade, quat: st.quat };
  }

  // Cancels the attack (hit reaction, block, death).
  _cancelAttack() {
    if (!this.attack) return;
    if (this.attack.hold) this.mgr.player?.releaseSkewer?.(this);
    this.attack = null;
    this.ai.cooldown = Math.max(this.ai.cooldown, rand(0.8, 1.6));
  }

  // Their swing was blocked: the blade rebounds and they are thrown off balance.
  recoil(fromDir) {
    if (this.tac) this.tac.blocked++;
    this._cancelAttack();
    const a = this.play('HitRecieve', { fade: 0.08, once: true, timeScale: 1.1, restart: true });
    if (a) this.reactT = (a.getClip().duration / 1.1) * 0.75;
    this.ai.cooldown = rand(1.1, 1.8);
    if (fromDir) this.vel.addScaledVector(_v1.set(fromDir.x, 0, fromDir.z).normalize(), 1.4);
    this.flinchV.addScaledVector(_v1.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)), 3);
    this.recoilBlockT = 0;
  }

  // Their swing met a plain (not perfect) block: both blades bounce and they're straight back to neutral.
  bounce(fromDir) {
    if (this.tac) this.tac.blocked++;
    this._cancelAttack();
    this.reactT = 0.2;
    this.ai.cooldown = rand(0.6, 1.0);
    if (fromDir) this.vel.addScaledVector(_v1.set(fromDir.x, 0, fromDir.z).normalize(), 0.6);
    this.flinchV.addScaledVector(_v1.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)), 1.5);
  }

  // Procedural sword arms (same pose language as the player's moves), blended over the clip.
  _attackPose(dt) {
    const dual = this.dualReady && !this.swap && !this.down && !this.offBlade && !this.impaled?.held && !this.rag.active;
    const a = this.alive ? (this.attack ?? (this.block ? { keys: this.block.keys, keysL: this.block.keysL, u: this.block.t / this.block.dur } : null) ?? (dual ? DUAL_IDLE : null)) : null;
    this.procW += ((a ? 1 : 0) - this.procW) * (1 - Math.exp(-dt * (a ? (this.block ? 24 : 16) : 7)));
    const pL = dual ? this.procPoseL : null;
    if (pL) { // the left hand's own track (authored as a right hand: mirrored across), or the guard
      samplePose(a.keysL ?? DUAL_IDLE.keys, a.keysL ? a.u : 0, _poseL);
      if (a.tear) { const k = smooth(0, TEAR_TIME, a.tear.t); _poseL.hand[0] += 0.4 * k; _poseL.blade[0] += 1.1 * k; }
      mirrorPose(_poseL, pL);
    }
    if (a) {
      samplePose(a.keys, a.u, this.procPose);
      if (a.tear) { const k = smooth(0, TEAR_TIME, a.tear.t); this.procPose.hand[0] += 0.4 * k; this.procPose.blade[0] += 1.1 * k; this.procPose.lean -= 0.25 * k; }
      if (a.hold) { this.procPose.hand[0] += (Math.random() - 0.5) * 0.006; this.procPose.hand[1] += (Math.random() - 0.5) * 0.006; }
      const pl = this.mgr.player;
      if (a.hold && !a.pin && pl?.skewer?.enemy === this && pl.kneelW > 0.001) { // he's gone down on his knees on it: the blade goes down with him
        const k = smooth(0, 1, pl.kneelW);
        this.procPose.hand[1] -= 0.34 * k; this.procPose.hand[2] -= 0.04 * k;
        this.procPose.blade[1] -= 0.42 * k;
        this.procPose.lean += 0.18 * k;
        if (pL) { pL.hand[1] -= 0.34 * k; pL.hand[2] -= 0.04 * k; pL.blade[1] -= 0.42 * k; }
      }
      if (a.pin) this.procPose.hand[2] += 0.08 * (a.pin.phase === 'drive' ? Math.min(1, a.pin.t / PIN_DRIVE) : 1) - 0.06 * a.pin.tugK - (a.pin.phase === 'pinned' && !a.pin.tugs ? 0.05 * clamp01(1 - a.pin.tugT / 0.9) : 0); // rammed home, strain, then wrenched
    }
    const w = this.procW;
    this.handGrip = null;
    if (w < 0.001 || !this.bones.UpperArmR) { this.meleeFrame = null; this.meleeFrameL = null; return; }
    const stuck = this.alive ? this._stuckGrip() : null;
    if (stuck) { this._stuckPose(stuck, w); return; }
    const p = this.procPose, b = this.bones;
    const right = new THREE.Vector3(-Math.cos(this.facing), 0, Math.sin(this.facing));
    const fwd = new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing));
    const twist = (p.twist + (pL?.twist ?? 0)) * w; // two blades: each cut turns the chest its own way
    const leanQ = new THREE.Quaternion().setFromAxisAngle(right, -(p.lean + (pL?.lean ?? 0)) * 0.6 * w);
    rotateBoneWorld(b.Torso, leanQ.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, twist)));
    if (b.Head) rotateBoneWorld(b.Head, new THREE.Quaternion().setFromAxisAngle(UP, -twist * 0.6));
    const toWorld = (v, isDir) => {
      const o = new THREE.Vector3(-v[0], v[1], v[2]).applyAxisAngle(UP, this.facing + twist);
      return isDir ? o : o.add(this.position);
    };
    const pivot = this.position.clone().addScaledVector(UP, 1.0);
    const hand = toWorld(p.hand, false).sub(pivot).applyQuaternion(leanQ).add(pivot);
    const blade = toWorld(p.blade, true).applyQuaternion(leanQ).normalize();
    const poleR = right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.UpperArmR, b.LowerArmR, b.WristR, hand, poleR, w);
    if (pL) {
      // the left arm holds its own sword (see _placeSword2)
      const handL = toWorld(pL.hand, false).sub(pivot).applyQuaternion(leanQ).add(pivot);
      const bladeL = toWorld(pL.blade, true).applyQuaternion(leanQ).normalize();
      twoBoneIK(b.UpperArmL, b.LowerArmL, b.WristL, handL, right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2), w);
      curlFingers(b.WristR, 1.3 * w);
      curlFingers(b.WristL, 1.3 * w);
      this.meleeFrame = { blade, w };
      this.meleeFrameL = { blade: bladeL, w };
      this.handGrip = { left: p.off, leftW: 0 };
      if (this.attack?.kind === 'pluck') this._pluckPose(this.attack, w);
      return;
    }
    this.meleeFrameL = null;
    const leftTarget = hand.clone().addScaledVector(blade, p.off);
    const reachL = armLength(b.UpperArmL, b.LowerArmL, b.WristL);
    const distL = worldPos(b.UpperArmL).distanceTo(leftTarget);
    const wl = w * (1 - THREE.MathUtils.smoothstep(distL, reachL * 0.98, reachL * 1.25));
    const poleL = right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.UpperArmL, b.LowerArmL, b.WristL, leftTarget, poleL, wl);
    curlFingers(b.WristR, 1.3 * w);
    curlFingers(b.WristL, 1.2 * wl);
    this.meleeFrame = { blade, w };
    this.handGrip = { left: p.off, leftW: wl };
    if (this.attack?.kind === 'pluck') this._pluckPose(this.attack, w);
  }

  // Both hands on the hilt of a sword stuck in a wall.
  _stuckPose(st, w) {
    const b = this.bones;
    const right = new THREE.Vector3(-Math.cos(this.facing), 0, Math.sin(this.facing));
    const fwd = new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing));
    rotateBoneWorld(b.Torso, new THREE.Quaternion().setFromAxisAngle(right, -0.12 * w - 0.1 * w * (this.attack.stuck.tugK ?? 0)));
    const poleR = right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    const poleL = right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.UpperArmR, b.LowerArmR, b.WristR, st.grip, poleR, w);
    twoBoneIK(b.UpperArmL, b.LowerArmL, b.WristL, st.grip.clone().addScaledVector(st.blade, -0.13), poleL, w);
    curlFingers(b.WristR, 1.3 * w);
    curlFingers(b.WristL, 1.2 * w);
    this.meleeFrame = { blade: st.blade, w, exact: st };
    this.handGrip = { left: -0.13, leftW: w, exact: true };
  }

  // Both blades of a two-sword move: the left one runs through the same check with its own window and state.
  _attackHits() {
    this._bladeHits();
    const a = this.attack;
    if (!a?.dual || !a.activeL || !this.sword2) return;
    const save = { sword: this.sword, active: a.active, done: a.done, prev: this.prevHitTip, edge: this.edgeDir };
    this.sword = this.sword2; a.active = a.activeL; a.done = !!a.doneL; this.prevHitTip = this.prevHitTipL ?? null; this.edgeDir = this.sword2Edge;
    a.leftBlade = true;
    try { this._bladeHits(); } finally {
      a.leftBlade = false;
      a.doneL = a.done; this.prevHitTipL = this.prevHitTip;
      this.sword = save.sword; a.active = save.active; a.done = save.done; this.prevHitTip = save.prev; this.edgeDir = save.edge;
    }
  }

  // Blade vs the player's body during the active part of the swing.
  _bladeHits() {
    const a = this.attack, player = this.foe;
    const vsEnemy = !!player && player !== this.mgr.player;
    if (!a || !player || (vsEnemy ? !player.alive || player.fading : !player.body?.ready || player.ghost) || a.u < a.active[0] || a.u > a.active[1]) { this.prevHitTip = null; return; }
    if (a.windows) { // the flurry: each poke can land
      const wi = a.windows.findIndex(([x, y]) => a.u >= x && a.u <= y);
      if (wi < 0) { this.prevHitTip = null; return; }
      if (a.win !== wi) { a.win = wi; a.done = false; this.prevHitTip = null; }
    }
    if (a.done) return;
    if (a.kind === 'kick') { this._kickHit(a, player, vsEnemy); return; }
    let grip = this.sword.position.clone();
    const tip = this.sword.localToWorld(this.sword.userData.tipLocal.clone());
    // only the business end hurts: the spear's head, the hammer's head
    if (a.kind === 'poke') grip = tip.clone().lerp(grip, 0.5 / SPEAR_TIP);
    else if (a.kind === 'hswing' || a.kind === 'slam') grip = tip.clone().lerp(grip, 0.35 / HAMMER_HEAD);
    const segs = [[grip, tip]];
    if (this.prevHitTip) segs.push([this.prevHitTip, tip]);
    const bladeDir = tip.clone().sub(grip).normalize();
    const motion = this.prevHitTip ? tip.clone().sub(this.prevHitTip) : bladeDir.clone();
    this.prevHitTip = tip;
    const blunt = a.kind === 'hswing' || a.kind === 'slam';
    if (vsEnemy) { this._hitEnemyFoe(a, player, segs, grip, tip, bladeDir, motion, blunt); return; }
    if (player.invulnerable) a.dodged = true; // (rolled under it: the strong remember)
    for (const [p, q] of segs) {
      const hit = player.body.segmentHit(p, q, blunt ? 0.12 : 0.03);
      if (!hit) continue;
      a.done = true;
      const dir = a.kind === 'stab' || a.kind === 'poke' ? bladeDir : (motion.lengthSq() > 1e-8 ? motion.normalize() : bladeDir);
      // the overhead smash on someone kneeling (seeing to their wounds) or lying on the ground: blown apart
      if (a.kind === 'slam' && !player.invulnerable && (player.state === 'bandage' || player.state === 'down') && player.explode) {
        const d = _v1.set(dir.x, 0, dir.z);
        if (d.lengthSq() < 1e-6) d.set(Math.sin(this.facing), 0, Math.cos(this.facing));
        player.explode(d.normalize().setY(-0.6).clone(), 1, this.mgr.gibs);
        this.sfx?.boneHit?.(1);
        return;
      }
      if (a.leftBlade && a.hold) { // the second point going in alongside the first
        player.receiveAttack({ type: 'stab', power: a.power * 0.6, from: this.position.clone(), hit, dir, attacker: this, skewer: false, blockable: false });
        return;
      }
      const res = player.receiveAttack({
        type: blunt ? 'blunt' : a.kind === 'poke' ? 'stab' : a.kind, power: a.power, from: this.position.clone(), hit, dir, edge: this.edgeDir.clone(), attacker: this,
        skewer: a.kind === 'stab', blockable: a.kind !== 'stab', knockDown: a.kind === 'slam' || (a.kind === 'hswing' && Math.random() < 0.6),
      });
      a.res = res;
      // the scissor cut across someone already weak (or that killed them): cut clean in half
      const waist = hit.point.y - player.position.y;
      if (a.finisher && res === 'hit' && (HALVE_PARTS.has(hit.part) || (waist > 0.8 && waist < 1.45 && (hit.part === 'arm' || hit.part === 'hand')))
        && (player.state === 'dead' || player.blood <= HALVE_BELOW) && player.halve) {
        player.halve(_v1.set(-Math.cos(this.facing), 0, Math.sin(this.facing)).clone(), this.mgr.gibs, { from: this.position.clone(), attacker: this, y: hit.point.y });
        a.done = true; a.doneL = true;
        return;
      }
      const back = _v2.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)).clone();
      if (res === 'perfect') this.recoil(back);
      else if (res === 'blocked') this.bounce(back);
      else if (res === 'skewered') { a.hold = true; a.holdT = 0; }
      return;
    }
    // missed you and drove into a tree or rock: stuck
    if (a.kind === 'stab') {
      for (const [p, q] of segs) {
        const wall = wallRay(p, q, this.mgr.world);
        if (wall) { this._stickInWall(a, wall, grip, tip); return; }
      }
    }
  }

  // The same blade work against someone from the other side: their guard, their wounds, their fall.
  _hitEnemyFoe(a, foe, segs, grip, tip, bladeDir, motion, blunt) {
    for (const [p, q] of segs) {
      const h = capsulesSegmentHit(p, q, foe.caps, blunt ? 0.12 : 0.03, foe.bounds);
      if (!h) continue;
      a.done = true;
      const hit = { enemy: foe, ...capsuleHitInfo(p, q, h) };
      const dir = a.kind === 'stab' || a.kind === 'poke' ? bladeDir.clone() : (motion.lengthSq() > 1e-8 ? motion.clone().normalize() : bladeDir.clone());
      const back = _v2.set(-Math.sin(this.facing), 0, -Math.cos(this.facing)).clone();
      if (a.kind === 'slash' || a.kind === 'hswing') {
        const br = foe.tryBlock(this.position);
        if (br) {
          this.mgr.onClash?.(hit.point, br === 'perfect' && a.kind === 'slash');
          if (a.kind === 'hswing') { foe.block = null; foe.recoil(back.clone().negate()); } // a maul smashes the guard aside
          else if (br === 'perfect') this.recoil(back);
          else this.bounce(back);
          return;
        }
      }
      const type = blunt ? 'blunt' : a.kind === 'poke' ? 'stab' : a.kind;
      this.mgr.applyHit(hit, { type, dir, power: a.power, edge: this.edgeDir.clone(), attacker: this });
      if (foe.alive && (a.kind === 'slam' || (a.kind === 'hswing' && Math.random() < 0.6))) foe.kickedDown(_v1.set(dir.x, 0, dir.z).lengthSq() > 1e-6 ? _v1.clone() : back.clone().negate());
      return;
    }
    if (a.kind === 'stab') {
      for (const [p, q] of segs) {
        const wall = wallRay(p, q, this.mgr.world);
        if (wall) { this._stickInWall(a, wall, grip, tip); return; }
      }
    }
  }

  // ---- who they're fighting ----
  get foeIsPlayer() { return !!this.foe && this.foe === this.mgr.player; }
  _foeAlive() {
    const f = this.foe;
    if (!f) return false;
    return f === this.mgr.player ? f.state !== 'dead' && !f.ghost && this.mgr.playerHostileTo(this) : f.alive && !f.fading && !f.disposed;
  }
  // An opening: mid-recovery, staggered, on the ground, drawing a bow, swapping weapons.
  _foeVulnerable() {
    const f = this.foe;
    if (!f) return false;
    if (f === this.mgr.player) return this.mgr.playerVulnerable();
    if (f.down || f.reactT > 0.1 || f.swap || f.aiming || f.kneelW > 0.3) return true;
    const a = f.attack;
    if (a && !a.hold && a.u > a.active[1] + 0.05) return true;
    return !!f.roll && f.roll.t > f.roll.dur * 0.7;
  }
  _defendAny(dt, f, dist, dirP) {
    if (this.jump) return; // nothing to be done in the air
    if (f === this.mgr.player) this._defend(dt, f, dist, dirP);
    else this._defendVsEnemy(dt, f, dist, dirP);
  }
  // Reading another fighter: block a cut, step off a thrust, get clear of a maul.
  _defendVsEnemy(dt, f, dist, dirP) {
    const ai = this.ai, w = this.weakness;
    if (this.attack || this.swap) { ai.pending = null; return; }
    const a = f.attack;
    if (a && ai.seenMove !== a && dist < 3.8 && !a.hold && a.u < a.active[0]) {
      const fFwd = _v1.set(Math.sin(f.facing), 0, Math.cos(f.facing));
      if (fFwd.dot(_v2.copy(dirP).negate()) > 0.45) {
        ai.seenMove = a;
        const skill = this.skill * (1 - 0.7 * w);
        if (this.defenseCD <= 0 && a.kind !== 'kick' && Math.random() < (this.tac ? 0.95 : this.dualReady ? 1 - (1 - skill * 0.6) ** 2 : skill * 0.6)) {
          const impact = ((a.active[0] + 0.3 * (a.active[1] - a.active[0])) - a.u) * a.duration / (a.speed || 1);
          const kind = a.kind === 'slash' && this.canBlockWith && Math.random() < (this.tac ? 0.8 : this.dualReady ? 0.92 : 0.65) ? 'block' : a.kind === 'slam' || a.kind === 'hswing' ? 'back' : 'side';
          const t = kind === 'block' ? Math.max(0.02, impact - BLOCK_AIM_T + rand(-1, 0.5) * (0.05 + 0.2 * (1 - skill))) : Math.max(0.02, impact - rand(0.25, 0.45));
          ai.pending = { t, kind, melee: a, foe: f };
        }
      }
    }
    if (ai.pending?.foe) {
      ai.pending.t -= dt;
      if (ai.pending.t <= 0) {
        const k = ai.pending;
        ai.pending = null;
        if (f.attack === k.melee) {
          this.defenseCD = this.tac ? strongDefenseCD() : rand(0.6, 1.2);
          if (k.kind === 'block') this._startBlock();
          else { this._startRoll(k.kind, dirP); if (this.tac) this.ai.cooldown = 0; }
        }
      }
    }
  }
  // No one to fight: drift back toward their side's ground.
  _noFoe(dt, desired) {
    const r = this.mgr.rallyPoint(this);
    const d = _v2.set(r.x - this.position.x, 0, r.z - this.position.z), len = d.length();
    if (len > 3) desired.copy(d).multiplyScalar(Math.min(2.2, len) / len);
  }

  _deadUpdate(dt) {
    this._updatePallor(dt);
    const sd = this.swordDrop; // what fell from their hand: lies there LITTER_WAIT, then the manager sinks it away
    if (sd?.landed && !sd.discarded && (sd.restT = (sd.restT ?? 0) + dt) > (sd.kind === 'sword' && !sd.wall ? SWORD_LIE : LITTER_WAIT)) this._discardDrop();
    if (this.deathHeld) return; // slumped on the blade until it is pulled out
    if (this.topple) this._updateTopple(dt);
    this.deathT += dt;
    if (!this.fellSound) {
      const hips = this.bones.Hips;
      const hy = hips ? _v1.setFromMatrixPosition(hips.matrixWorld).y - this.mgr.world.heightAt(_v1.x, _v1.z) : 0;
      if ((this.deathT > 0.4 && hy < 0.3) || this.deathT > 1.8) {
        this.fellSound = true;
        this.sfx?.bodyFall?.();
        const hp = _v1.setFromMatrixPosition(this.bones.Hips.matrixWorld);
        this.gore.puff(hp.setY(this.mgr.world.heightAt(hp.x, hp.z) + 0.1), UP, { count: 3, size: 0.25, speed: 0.6, alpha: 0.18, life: 1.2 });
      }
    }
  }

  _moveRoot(dt) {
    if (this.lifted) { this.vel.set(0, 0, 0); this.moveVel.set(0, 0, 0); return; } // the player is holding them up: it places them
    if (this.air) { this._updateAir(dt); return; }
    if (this.rag.active && !this.rag.recover) this.vel.set(0, 0, 0); // the ragdoll carries the body (the position follows it)
    if (this.vel.lengthSq() > 1e-6) {
      this.position.addScaledVector(this.vel, dt);
      this.vel.multiplyScalar(Math.exp(-dt * 5));
    }
    if (this.alive && !this.impaled?.held && !this.impaled?.pinned && !this.down) {
      if (this.moveVel.lengthSq() > 1e-6) this.position.addScaledVector(this.moveVel, dt);
      // solid bodies: other fighters, the player, trees and rocks
      const push = (x, z, min) => {
        const dx = this.position.x - x, dz = this.position.z - z, d2 = dx * dx + dz * dz;
        if (d2 < min * min && d2 > 1e-8) { const d = Math.sqrt(d2), k = (min - d) / d; this.position.x += dx * k; this.position.z += dz * k; }
      };
      for (const o of this.mgr._enemies) if (o !== this && o.alive && !o.fading) push(o.position.x, o.position.z, BODY_MIN);
      const pl = this.mgr.player;
      if (pl && pl.state !== 'dead' && !pl.ghost && !this.attack?.hold) push(pl.position.x, pl.position.z, BODY_MIN);
      for (const c of this.mgr.world.colliders ?? []) push(c.x, c.z, c.r + 0.32);
    }
    this.mgr.world.confine?.(this.position);
    this.position.y = this.mgr.world.heightAt(this.position.x, this.position.z) + (this.jump && this.alive ? this.jump.y : 0);
    this.stumbleOffset *= Math.exp(-dt * 4);
    this.model.position.y = this.mgr.modelY - this.stumbleOffset - (this.alive ? this.weakness * 0.03 + KNEEL_DROP * smooth(0, 1, this.kneelW) : 0);
  }

  // Procedural layer on top of the clips: flinch away from hits, head snap, weakened hunch/sway.
  _procedural(dt) {
    const k = 70, c = 11;
    this.flinchV.addScaledVector(this.flinch, -k * dt).multiplyScalar(Math.max(0, 1 - c * dt));
    this.flinch.addScaledVector(this.flinchV, dt);
    this.headKickV.addScaledVector(this.headKick, -110 * dt).multiplyScalar(Math.max(0, 1 - 13 * dt));
    this.headKick.addScaledVector(this.headKickV, dt);

    this.downW = (this.downW ?? 0) + ((this.down ? 1 : 0) - (this.downW ?? 0)) * Math.min(1, dt * (this.down ? 8 : 3));
    const aliveW = (this.alive ? 1 : Math.max(0, 1 - this.deathT / 0.4)) * (1 - this.downW);
    if (aliveW <= 0) return;
    const b = this.bones;
    const fwd = _v2.set(Math.sin(this.facing), 0, Math.cos(this.facing));
    const lean = _v3.copy(this.flinch);
    // weakened: hunch forward, slow sway
    const w = this.alive ? this.weakness : 0;
    lean.addScaledVector(fwd, w * 0.32);
    const sway = w * 0.06 * Math.sin(this.time * 1.3);
    lean.x += Math.cos(this.facing) * sway; lean.z += -Math.sin(this.facing) * sway;
    lean.multiplyScalar(aliveW);
    const ang = Math.min(lean.length(), 0.9);
    if (ang > 1e-4) {
      const axis = _v1.crossVectors(UP, lean).normalize();
      for (const [name, f] of [['Abdomen', 0.3], ['Torso', 0.35], ['Chest', 0.35]]) {
        if (b[name]) rotateBoneWorld(b[name], _q1.setFromAxisAngle(axis, ang * f));
      }
    }
    const head = this.headKick.clone().addScaledVector(fwd, w * 0.25).multiplyScalar(aliveW);
    const ha = Math.min(head.length(), 0.8);
    if (ha > 1e-4 && b.Head) {
      rotateBoneWorld(b.Head, _q1.setFromAxisAngle(_v1.crossVectors(UP, head).normalize(), ha));
    }
    if (this.kneelW > 0.002) this._kneelPose();
  }

  // Down on the right knee, left foot planted (seeing to someone's wounds, or their own); leaning in over the work.
  _kneelPose() {
    const k = this.kneelW * (this.alive ? 1 : 0), b = this.bones;
    if (k <= 0 || !b.UpperLegR || !b.UpperLegL) return;
    this.model.updateMatrixWorld(true);
    const fwd = new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing));
    const right = new THREE.Vector3(-Math.cos(this.facing), 0, Math.sin(this.facing));
    const g = this.position.y;
    const hipR = worldPos(b.UpperLegR), hipL = worldPos(b.UpperLegL);
    legIK(b.UpperLegR, b.LowerLegR, b.FootR, hipR.addScaledVector(fwd, -0.5).addScaledVector(right, 0.04).setY(g + 0.1), fwd.clone().addScaledVector(UP, -0.4), k, LEG_HINGE.R);
    legIK(b.UpperLegL, b.LowerLegL, b.FootL, hipL.addScaledVector(fwd, 0.38).addScaledVector(right, -0.06).setY(g + 0.09), fwd.clone().addScaledVector(UP, 0.6), k, LEG_HINGE.L);
    if (b.Torso) rotateBoneWorld(b.Torso, _q1.setFromAxisAngle(right, (this.ai.care?.kind === 'medic' ? -0.38 : -0.18) * k));
  }

  _placeAt(obj, socket) {
    const bone = this.bones[socket.bone];
    if (!bone) return;
    bone.matrixWorld.decompose(_v1, _q1, _s1);
    obj.position.copy(_v1).add(_v2.copy(socket.pos).applyQuaternion(_q1));
    obj.quaternion.copy(_q1).multiply(_q2.setFromEuler(socket.rot));
    obj.updateMatrixWorld(true);
  }

  _placeWeapons(dt = 0) {
    if (this.swordDrop) this._updateSwordDrop(dt);
    const dropped = this.swordDrop?.obj;
    // only the weapon in hand is shown (nothing slung on the back: clearer silhouettes)
    if (dropped !== this.sword) {
      if (this.weapon === 'sword') { this._placeSword(); this._seatHands(); this.sword.visible = !this.swordless; }
      else { this._placeAt(this.sword, SOCKETS.swordBack); this.prevTip = null; this.sword.visible = false; }
    }
    if (dropped !== this.bow.group) {
      if (this.weapon === 'bow') { this._placeBow(); this.bow.group.visible = true; }
      else { this._placeAt(this.bow.group, SOCKETS.bowBack); this.bow.group.visible = false; }
    }
    if (this.weapon !== 'bow' || !this.aiming || !this.alive || dropped) { this.bow.setNock(null); this.nocked.visible = false; }
    this._placeSword2();
  }

  // The second sword, in the left fist: along the left pose's blade when there is one, else wherever the hand points.
  _placeSword2() {
    const m = this.sword2, wr = this.bones.WristL;
    if (!m || !wr) return;
    const show = this.weapon === 'sword' && this.meleeKind === 'sword' && !this.swordless && (this.alive || this.deathHeld);
    m.visible = show;
    if (!show) return;
    const F = this.meleeFrameL, w = F?.w ?? 0;
    wr.updateWorldMatrix(true, false);
    const fallback = _v1.set(1, 0, 0).applyQuaternion(wr.getWorldQuaternion(_q2)).clone();
    const dir = w > 0.001 ? F.blade.clone().lerp(fallback, 1 - w).normalize() : fallback;
    const fc = w > 0.001 ? gripHandle(wr, dir) : fistCenter(wr);
    if (w > 0.001) curlFingers(wr, 1.3 * w);
    // the edge: leading the cut when it's cutting, flat and level otherwise (as the right one)
    const tip = fc.clone().addScaledVector(dir, 1.04);
    const a = this.attack;
    const side = _v3.set(Math.cos(this.facing), 0, -Math.sin(this.facing)); // (their left)
    if (!a || !a.keysL || a.kind === 'stab' || a.hold) this.sword2Edge.lerp(side.dot(this.sword2Edge) < 0 ? side.negate() : side, 0.35).normalize();
    else if (this.prevTipL) {
      const v = tip.clone().sub(this.prevTipL);
      v.addScaledVector(dir, -v.dot(dir));
      if (v.lengthSq() > 2.5e-4) { v.normalize(); if (v.dot(this.sword2Edge) < 0) v.negate(); this.sword2Edge.lerp(v, 0.22).normalize(); }
    }
    this.prevTipL = tip;
    const x = this.sword2Edge.clone().addScaledVector(dir, -this.sword2Edge.dot(dir));
    if (x.lengthSq() < 1e-6) x.set(1, 0, 0).addScaledVector(dir, -dir.x);
    x.normalize();
    m.position.copy(fc);
    m.quaternion.setFromRotationMatrix(_m1.makeBasis(x, dir, new THREE.Vector3().crossVectors(x, dir)));
    m.updateMatrixWorld(true);
  }

  _placeBow() {
    this._placeAt(this.bow.group, SOCKETS.bowHand);
    if (!this.aimFrame || this.aimW < 0.001) return;
    const { aimDir, w } = this.aimFrame;
    const z = aimDir.clone().negate();
    const y = UP.clone().addScaledVector(z, -UP.dot(z)).normalize().applyAxisAngle(z, -0.12);
    const x = new THREE.Vector3().crossVectors(y, z);
    const q = new THREE.Quaternion().setFromRotationMatrix(_m1.makeBasis(x, y, z));
    const grip = gripHandle(this.bones.WristL, y, w) ?? fistCenter(this.bones.WristL);
    const pos = grip.sub(this.bow.gripLocal.clone().applyQuaternion(q));
    this.bow.group.position.lerp(pos, w);
    this.bow.group.quaternion.slerp(q, w);
    this.bow.group.updateMatrixWorld(true);
    if (!this.aiming) return;
    // string pulled back to the draw hand, arrow on the string
    const hand = worldPos(this.bones.WristR);
    const local = this.bow.group.worldToLocal(hand);
    const rest = this.bow.restNock;
    const pulled = new THREE.Vector3(0, THREE.MathUtils.clamp(local.y, -0.04, 0.04), THREE.MathUtils.clamp(local.z, rest.z, rest.z + 0.72));
    this.bow.setNock(pulled);
    const nockWorld = this.bow.group.localToWorld(pulled.clone());
    const dir = this.aimPoint.clone().sub(nockWorld).normalize();
    this.nocked.visible = true;
    this.nocked.position.copy(nockWorld).addScaledVector(dir, 0.78);
    this.nocked.lookAt(this.nocked.position.clone().add(dir));
    this.nocked.updateMatrixWorld(true);
  }

  _placeSword() {
    const bone = this.bones.WristR;
    if (!bone) return;
    bone.matrixWorld.decompose(_v1, _q1, _s1);
    this.sword.position.copy(_v1).add(_v2.copy(SWORD_SOCKET.pos).applyQuaternion(_q1));
    this.sword.quaternion.copy(_q1).multiply(SWORD_SOCKET.rot);
    if (this.meleeKind !== 'sword' && (!this.meleeFrame || this.procW < 0.5)) {
      // carried: a spear upright like a staff, a hammer hanging head-down at the side (the fist closes on it after)
      const fwd = _v2.set(Math.sin(this.facing), 0, Math.cos(this.facing)), side = _v3.set(-Math.cos(this.facing), 0, Math.sin(this.facing));
      const y = this.meleeKind === 'spear' ? fwd.clone().multiplyScalar(0.22).addScaledVector(UP, 0.96) : fwd.clone().multiplyScalar(0.55).addScaledVector(UP, -0.78);
      y.addScaledVector(side, 0.08).normalize();
      const x = side.clone().addScaledVector(y, -side.dot(y)).normalize();
      const q = new THREE.Quaternion().setFromRotationMatrix(_m1.makeBasis(x, y, new THREE.Vector3().crossVectors(x, y)));
      this.sword.quaternion.slerp(q, this.meleeFrame ? 1 - this.procW * 2 : 1);
    }
    this.sword.updateMatrixWorld(true);
    if (!this.meleeFrame) { this.prevTip = null; return; }
    if (this.meleeFrame.exact) { // stuck fast in a wall
      this.sword.position.copy(this.meleeFrame.exact.grip);
      this.sword.quaternion.copy(this.meleeFrame.exact.quat);
      this.sword.updateMatrixWorld(true);
      this.prevTip = null;
      return;
    }
    // procedural swing: grip in the right hand, blade along the pose's blade direction, edge leading the cut
    const { blade, w } = this.meleeFrame;
    const wrist = worldPos(this.bones.WristR);
    const forearm = wrist.clone().sub(worldPos(this.bones.LowerArmR)).normalize();
    const grip = wrist.addScaledVector(forearm, 0.05);
    const tip = grip.clone().addScaledVector(blade, 1.04);
    // the edge leads the cut; in a thrust (or held in a body) there's no cut to lead, so the flat stays level
    // (reading it off the tip's tiny sideways jitter is what spun the blade round)
    const a = this.attack;
    const side = _v3.set(-Math.cos(this.facing), 0, Math.sin(this.facing));
    if (a && (a.kind === 'stab' || a.hold || a.pin)) this.edgeDir.lerp(side.dot(this.edgeDir) < 0 ? side.negate() : side, 0.35).normalize();
    else if (this.prevTip) {
      const v = tip.clone().sub(this.prevTip);
      v.addScaledVector(blade, -v.dot(blade));
      if (v.lengthSq() > 2.5e-4) { v.normalize(); if (v.dot(this.edgeDir) < 0) v.negate(); this.edgeDir.lerp(v, 0.22).normalize(); } // two edges: lead with the nearer one
    }
    this.prevTip = tip;
    const x = this.edgeDir.clone().addScaledVector(blade, -this.edgeDir.dot(blade));
    if (x.lengthSq() < 1e-6) x.set(-Math.cos(this.facing), 0, Math.sin(this.facing)).addScaledVector(blade, -_v3.set(-Math.cos(this.facing), 0, Math.sin(this.facing)).dot(blade));
    x.normalize();
    const z = new THREE.Vector3().crossVectors(x, blade);
    const q = new THREE.Quaternion().setFromRotationMatrix(_m1.makeBasis(x, blade, z));
    this.sword.position.lerp(grip, w);
    this.sword.quaternion.slerp(q, w);
    this.sword.updateMatrixWorld(true);
  }

  // Fists closed round the hilt: the sword sits in the right fist; the left goes onto the pommel / blade where the
  // pose puts it.
  _seatHands() {
    const b = this.bones, hg = this.handGrip;
    if (!b.WristR || this.weapon !== 'sword' || this.swordless || this.swordDrop || !this.alive && !this.deathHeld) return;
    const sw = this.sword, dir = new THREE.Vector3(0, 1, 0).applyQuaternion(sw.quaternion);
    const right = _v3.set(-Math.cos(this.facing), 0, Math.sin(this.facing)).clone();
    const fwd = new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing));
    const seat = (u, l, wr, point, pole, w) => {
      gripHandle(wr, dir);
      const off = fistCenter(wr).sub(worldPos(wr));
      twoBoneIK(u, l, wr, point.clone().sub(off), pole, w);
      gripHandle(wr, dir);
    };
    if (hg?.exact) seat(b.UpperArmR, b.LowerArmR, b.WristR, sw.position, right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2), hg.leftW);
    else {
      const fc = gripHandle(b.WristR, dir);
      sw.position.copy(fc);
      sw.updateMatrixWorld(true);
      curlFingers(b.WristR, 1.3 * (1 - this.procW));
    }
    if (hg && hg.leftW > 0.01 && Math.abs(hg.left) < 2) {
      const pt = sw.position.clone().addScaledVector(dir, hg.left);
      seat(b.UpperArmL, b.LowerArmL, b.WristL, pt, right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2), hg.leftW);
    }
  }
  _updateSwordDrop(dt) {
    const d = this.swordDrop, obj = d.obj;
    if (d.discarded) return; // the manager's now (sinking away)
    if (d.landed) {
      obj.quaternion.slerp(d.restQ, Math.min(1, dt * 12));
      obj.updateMatrixWorld(true);
      return;
    }
    d.vel.y -= 9.81 * dt;
    obj.position.addScaledVector(d.vel, dt);
    obj.quaternion.premultiply(_q1.setFromAxisAngle(d.axis, d.spin * dt));
    obj.updateMatrixWorld(true);
    const g = this.mgr.world.heightAt(obj.position.x, obj.position.z);
    if (obj.position.y < g + 0.03) {
      obj.position.y = g + 0.03;
      d.landed = true;
      d.restQ = new THREE.Quaternion().setFromAxisAngle(UP, Math.random() * Math.PI * 2).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      this.sfx?.swordHit?.('stone', 0.25);
    }
  }
  // The dropped weapon has lain there long enough: hand it to the manager to sink away (dispose leaves it be), and
  // take the hidden one slung on the back out of the scene too.
  _discardDrop() {
    const d = this.swordDrop, obj = d.obj;
    d.discarded = true;
    this.keepWeapon = obj;
    for (const w of [this.sword, this.bow.group]) if (w !== obj && !w.visible) { w.removeFromParent(); forgetStainable(w); }
    this.mgr.discardWeapon(obj, { wall: !!d.wall, wait: 0 });
  }

  _updateCapsules() { updateCapsules(this.caps, this.bounds); }
  segmentHit(a, b, pad = 0) {
    const best = capsulesSegmentHit(a, b, this.caps, pad, this.bounds);
    return best ? capsuleHitInfo(a, b, best) : null;
  }

  // --- wounds: drips, streaks, arterial spurts -----------------------------------------------
  _woundFx(dt) {
    const pressure = clamp01(this.blood / BLOOD_MAX);
    const hr = this.alive ? 75 + 70 * clamp01((BLOOD_MAX - this.blood) / 2) + 25 * this.shock : 0;
    for (const w of this.wounds) {
      // streaks run while the wound bleeds
      for (const s of w.streaks) {
        if (s.p < 1 && w.rate > 0.0008) {
          s.p = Math.min(1, s.p + dt * s.speed * (0.4 + Math.min(1.5, w.rate * 120)));
          Gore.setStreakProgress(s.mat, s.p);
        }
      }
      if (!w.anchor.parent) continue;
      // drips
      w.dripT -= dt;
      if (w.dripT <= 0 && w.rate > 0.0004) {
        w.dripT = THREE.MathUtils.clamp(0.006 / w.rate, 0.08, 4) * rand(0.6, 1.4);
        const s = w.streaks[0];
        const local = s ? _v2.copy(s.tip).multiplyScalar(Math.min(1, s.p)) : _v2.set(0, 0, 0.004);
        this.gore.drip(w.anchor.localToWorld(_v1.copy(local)), 0.004 + Math.min(0.004, w.rate * 0.2));
      }
      // the killing wound pumping out its last few beats (set by _killSpray), weaker each time
      if (w.spurt) {
        const sp = w.spurt;
        sp.t -= dt;
        if (sp.t <= 0) {
          const o = w.anchor.localToWorld(_v1.set(0, 0, 0.01));
          const nn = _v2.set(0, 0, 1).transformDirection(w.anchor.matrixWorld);
          this.gore.spray(o, nn, { count: Math.round(10 + 22 * sp.str), speed: 1.2 + 2.8 * sp.str, spread: 0.14, size: 0.012, upBias: 0.3 });
          bloodStreams(this.gore, o, nn, 1, sp.str, 0.15);
          this.sfx?.bloodSpurt?.(0.2 + 0.5 * sp.str);
          sp.str *= 0.78;
          sp.t = rand(0.34, 0.46) / Math.max(0.45, sp.str); // the beats slow as it dies
          if (--sp.left <= 0) w.spurt = null;
        }
      }
      // arterial: rhythmic spurts with the heartbeat (a few weakening beats after death)
      if (w.arterial) {
        const beating = this.alive || this.deathT < 3.5;
        if (!beating) continue;
        const rate = this.alive ? hr : 60 * (1 - this.deathT / 3.5);
        w.phase += dt * rate / 60;
        if (w.phase >= 1) {
          w.phase -= Math.floor(w.phase);
          const strength = clamp01(w.rate / 0.06) * pressure * (this.alive ? 1 : 1 - this.deathT / 3.5);
          if (strength > 0.04) {
            const o = w.anchor.localToWorld(_v1.set(0, 0, 0.01));
            const n = _v2.set(0, 0, 1).transformDirection(w.anchor.matrixWorld);
            this.gore.spray(o, n, { count: Math.round(8 + 30 * strength), speed: 0.8 + 2.4 * strength, spread: 0.16, size: 0.006, upBias: 0.25 });
            if (strength > 0.25) this.gore.puff(o, n, { count: 1, size: 0.08, speed: 0.8, alpha: 0.2, life: 0.6 });
            this.sfx?.bloodSpurt?.(0.15 + 0.5 * strength);
          }
        }
      }
    }
  }

  // --- hits ----------------------------------------------------------------------------------
  _snapshot() {
    if (this._snapFrame !== this.mgr.frame || !this._snap) {
      this.root.updateMatrixWorld(true);
      this._snap = snapshotSkinned(this.skinned);
      this._snapFrame = this.mgr.frame;
    }
    return this._snap;
  }

  // Torso frame from the skeleton (works standing or lying dead).
  _torsoFrame() {
    const b = this.bones;
    const chest = new THREE.Vector3().setFromMatrixPosition(b.Chest.matrixWorld);
    const neck = new THREE.Vector3().setFromMatrixPosition(b.Neck.matrixWorld);
    const up = neck.clone().sub(chest).normalize();
    const left = new THREE.Vector3().setFromMatrixPosition(b.ShoulderL.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(b.ShoulderR.matrixWorld));
    left.addScaledVector(up, -left.dot(up)).normalize();
    const fwd = new THREE.Vector3().crossVectors(left, up);
    if (this.alive && fwd.dot(_v1.set(Math.sin(this.facing), 0, Math.cos(this.facing))) < 0) { fwd.negate(); left.negate(); }
    return { chest, neck, up, left, fwd };
  }

  // Works out what the hit damaged. Returns trauma/bleed/arterial/organ.
  // force: how much harder than a normal blow (a thrown hammer is ~2.2: skulls cave, ribs fold, bones snap).
  _assess(hit, type, dir, power, surf, force = 1) {
    const zone = hit.zone;
    const base = DAMAGE[type]?.[zone] ?? [6, 0.004];
    let trauma = base[0], bleed = base[1], arterial = 0, organ = null, lethal = false;
    const pen = type === 'stab' || type === 'arrow';
    const depth = type === 'stab' ? 0.1 + 0.22 * power : type === 'arrow' ? 0.06 + 0.17 * power : 0.02 + 0.03 * power;
    const inner = surf.point.clone().addScaledVector(dir, depth);
    const tf = this._torsoFrame();
    const b = this.bones;
    const wp = (n) => new THREE.Vector3().setFromMatrixPosition(b[n].matrixWorld);

    if (zone === 'chest' || zone === 'ribs') {
      // heart: just left of the sternum, ~1/3 down from the neck to the chest bone, a little forward
      const heart = tf.chest.clone().lerp(tf.neck, 0.2).addScaledVector(tf.left, 0.035).addScaledVector(tf.fwd, 0.035);
      if (pen && pointSegDist(heart, surf.point, inner) < 0.06) {
        organ = 'heart'; trauma += 40; arterial = type === 'stab' ? 0.14 : 0.1;
      } else if (pen) organ = 'lung';
      else if (type === 'blunt' && power > 0.6) { // stove in; a heavy enough blow folds the whole chest wall
        organ = 'ribs'; trauma += 8;
        if (force > 1.5 && Math.random() < 0.55) { organ = 'chest'; trauma += 25; }
      }
    } else if (zone === 'belly' && type === 'blunt') { // burst spleen / gut: bleeds inside, not out
      if (power > 0.7 && Math.random() < 0.3 * force) { organ = 'spleen'; trauma += 10; }
    } else if (zone === 'neck' && type === 'blunt') { // crushed windpipe or a broken neck, never a cut artery
      if (power > 0.6 && Math.random() < 0.35 * force) { organ = 'spine'; trauma += 35; }
      else { organ = 'windpipe'; trauma += 12; }
    } else if (type === 'blunt' && LIMB_ZONES.has(zone)) { // snapped bone
      if (power > 0.6 && Math.random() < 0.35 * force) { organ = 'bone'; trauma += 6; }
    } else if (zone === 'belly') {
      const liver = wp('Abdomen').lerp(wp('Torso'), 0.7).addScaledVector(tf.left, -0.07).addScaledVector(tf.fwd, 0.03);
      if (pen && pointSegDist(liver, surf.point, inner) < 0.08) { organ = 'liver'; trauma += 6; bleed += 0.012; }
      else if (pen) organ = 'gut';
    } else if (zone === 'neck') {
      const front = surf.normal.dot(tf.fwd) > -0.35;
      if (type === 'slash') {
        if (front && power > 0.35) { organ = 'carotid'; arterial = 0.13 * (0.5 + 0.5 * power); }
        else if (!front && power > 0.7) { organ = 'spine'; trauma += 30; }
      } else if (front || Math.random() < 0.5) { organ = 'carotid'; arterial = type === 'stab' ? 0.12 : 0.085; }
      else { organ = 'spine'; trauma += 35; }
    } else if (zone === 'skull') {
      if (type === 'arrow' && power >= 0.45) { organ = 'brain'; lethal = true; }
      else if (type === 'stab' && power >= 0.5) { organ = 'brain'; lethal = true; }
      else if (pen) { organ = 'skull'; trauma += 15; }
      else if (type === 'blunt' && power > 0.7) { organ = 'skull'; trauma += 20; if (Math.random() < (force > 1.5 ? 0.9 : 0.6)) lethal = true; } // caved in
      else if (power > 0.8 && Math.random() < 0.3) { organ = 'skull'; trauma += 12; }
    } else if (zone === 'thigh' || zone === 'upperarm') {
      // inner side of the limb carries the big artery (femoral / brachial)
      const axisP = closestOnSegment(surf.point, hit.capsule.pa, hit.capsule.pb, new THREE.Vector3());
      const mid = (zone === 'thigh' ? wp('Hips') : tf.chest).sub(axisP);
      const ax = _v2.subVectors(hit.capsule.pb, hit.capsule.pa).normalize();
      mid.addScaledVector(ax, -mid.dot(ax)).normalize();
      const innerSide = surf.normal.dot(mid) > 0.25;
      const chance = type === 'stab' ? (zone === 'thigh' ? 0.55 : 0.35) : type === 'arrow' ? (zone === 'thigh' ? 0.3 : 0.2)
        : power > 0.6 ? (zone === 'thigh' ? 0.3 : 0.15) : 0;
      if (innerSide && Math.random() < chance) {
        organ = zone === 'thigh' ? 'femoral' : 'brachial';
        arterial = zone === 'thigh' ? (type === 'arrow' ? 0.025 : 0.07) : (type === 'arrow' ? 0.015 : 0.035);
      }
    }

    const ps = 0.55 + 0.45 * power;
    trauma *= ps * rand(0.88, 1.12) * force;
    bleed *= ps * (1 + 0.4 * (force - 1));
    if (lethal) trauma = 120;
    // a fresh hit into an existing wound tears it open: much worse, and it bursts
    let reopened = false;
    for (const w of this.wounds) {
      if (w.bone === hit.bone && w.anchor.parent && w.anchor.getWorldPosition(_v1).distanceTo(surf.point) < REOPEN_DIST) {
        trauma *= REOPEN_TRAUMA; bleed *= REOPEN_BLEED; reopened = true; break;
      }
    }
    return { trauma, bleed, arterial, organ, lethal, reopened };
  }

  // force (blunt): how much heavier than a normal blow — a thrown hammer passes ~2.2 (see _assess).
  receiveHit(hit, { type = 'slash', dir, power = 0.7, edge, arrowMesh, force = 1 } = {}) {
    power = clamp01(power);
    dir = (dir ? dir.clone() : new THREE.Vector3().subVectors(hit.capsule.pa, hit.point)).normalize();
    if (edge) edge = edge.clone().normalize();
    // a body on the ground is knocked about by the blow
    if (this.rag.active && !this.rag.recover) this.rag.impulse(hit.point, new THREE.Vector3().copy(dir).multiplyScalar((type === 'blunt' ? 4.5 : type === 'arrow' ? 1.2 : 1.8) * (0.5 + power)), 0.5);
    const audio = this.sfx;
    this.hits++;

    // find the real skin surface (the capsules are an approximation)
    const snap = this._snapshot();
    let surf = null;
    if (type !== 'slash') surf = raySnapshot(snap, _v1.copy(hit.point).addScaledVector(dir, -0.3), dir, 0.6);
    if (!surf) surf = raySnapshot(snap, _v1.copy(hit.point).addScaledVector(hit.normal, 0.25), _v2.copy(hit.normal).negate(), 0.45);
    if (!surf) surf = { point: hit.point.clone(), normal: hit.normal.clone() };
    if (surf.normal.dot(hit.normal) < -0.2) surf.normal.copy(hit.normal); // inside a fold: trust the capsule

    const wasAlive = this.alive;
    let dmg = { trauma: 0, bleed: 0, arterial: 0, organ: null };
    if (this.alive) {
      dmg = this._assess(hit, type, dir, power, surf, force);
      const ts = this.mgr.toughScale; // the AI's toughness (menu): lethal blows stay lethal
      if (ts && !dmg.lethal) { dmg.trauma *= ts.dmg; dmg.bleed *= ts.bleed; dmg.arterial *= ts.bleed; }
    } else {
      const base = DAMAGE[type]?.[hit.zone] ?? [6, 0.004];
      dmg.bleed = base[1] * 0.5;
    }

    // record the wound
    const wound = {
      type, part: hit.part, zone: hit.zone, organ: dmg.organ, bone: hit.bone,
      bleed0: dmg.bleed + dmg.arterial, arterial: dmg.arterial > 0, plugged: type === 'arrow',
      // clotting: shallow cuts seal off; deep channels keep oozing; arteries barely clot (an arrow shaft helps)
      tau: dmg.arterial > 0 ? (type === 'arrow' ? 120 : 240) : 60,
      floor: dmg.arterial > 0 ? (type === 'arrow' ? 0.3 : 0.6) : 0.45 * smooth(0.005, 0.016, dmg.bleed),
      age: 0, rate: 0, dripT: rand(0.2, 1), phase: Math.random(), streaks: [], trauma: dmg.trauma, anchor: null,
      force,
    };
    this._woundVisual(wound, surf, type, dir, edge, power, hit, snap);
    if (arrowMesh) this._embedArrow(arrowMesh, surf, dir, power, hit.bone);
    this.wounds.push(wound);

    const severity = this.alive
      ? clamp01(dmg.trauma / 40 + dmg.bleed * 10 + dmg.arterial * 4)
      : 0.12;
    this.trauma += dmg.trauma * this.hardy;
    this.shock += severity * 0.8;
    if (this.ai.care) this.mgr.endCare(this, true); // hit while seeing to wounds: up and fight
    if (this.ai.pluck && this.ai.pluck.kind !== 'self') this.mgr.endPluck(this, true);

    // blood
    this._impactBlood(surf, type, dir, edge, power, severity, hit, force);
    if (dmg.reopened) { // torn open again: a burst out of the old wound
      bloodBurst(this.gore, surf.point, _v3.copy(dir).negate().addScaledVector(surf.normal, 1.2).normalize(), 0.45 + 0.25 * power);
      audio?.bloodSpurt?.(0.9);
    }
    stainWeaponsAt(surf.point, dir, type, power);

    // sounds
    const dist = this.mgr.listener.distanceTo(surf.point);
    if (type === 'slash') audio?.fleshSlash?.(power);
    else if (type === 'stab') audio?.fleshStab?.(power);
    else if (type === 'blunt') {
      audio?.kickImpact?.(power); audio?.boneHit?.(power);
      if (force > 1.5 || dmg.organ === 'skull' || dmg.organ === 'chest' || dmg.organ === 'bone' || dmg.organ === 'spine') audio?.boneHit?.(1); // the crack of it going
      if (force > 1.5) audio?.fleshStab?.(0.8); // wet crunch under the thud
    }
    else audio?.arrowFlesh?.(power, dist);
    const bony = hit.zone === 'skull' || hit.zone === 'hand' || hit.zone === 'foot' || hit.zone === 'shin' || dmg.organ === 'spine';
    if (bony || (hit.part === 'torso' && type !== 'slash' && Math.random() < 0.35) || (power > 0.85 && Math.random() < 0.3)) {
      audio?.boneHit?.(power * (bony ? 0.9 : 0.6));
    }
    if (severity > 0.25 || dmg.arterial > 0) audio?.bloodSpurt?.(clamp01(0.3 + severity * 0.7));

    let killed = false;
    if (wasAlive) {
      if (this.trauma >= this._lethal() || (this.blood <= BLOOD_DEATH + 0.15 && dmg.trauma > 0)) { // low on blood: a lighter hit finishes them
        this.die('trauma', dir, surf.point, 0.8 + 0.4 * power);
        this._killSpray(wound, hit, surf, type, dir, power);
        killed = true;
        audio?.fleshSlash?.(1);
      } else {
        if (this.time - this.lastPainT > 0.3 || severity > 0.5) {
          this.lastPainT = this.time;
          audio?.enemyPain?.(clamp01(0.25 + severity * 0.8));
        }
        this._react(severity, dir, hit, type);
      }
    }
    return { killed, severity: killed ? 1 : severity };
  }

  // Trauma that kills: 100 when healthy, down to 35 as blood runs low.
  _lethal() { return 100 - 65 * clamp01((HYPO_START - this.blood) / (HYPO_START - BLOOD_DEATH)); }

  _react(sev, dir, hit, type) {
    const dH = _v1.set(dir.x, 0, dir.z);
    if (dH.lengthSq() < 1e-6) dH.set(-Math.sin(this.facing), 0, -Math.cos(this.facing));
    dH.normalize();
    this.flinchV.addScaledVector(dH, 1.5 + 4.5 * sev);
    if (hit.part === 'head' || hit.part === 'neck') this.headKickV.addScaledVector(dH, 3 + 6 * sev);
    if (this.down || this.lifted || this.air || this.nailed) return; // on the ground / up on the blades / in the air: it just jolts the body
    // a hit knocks them out of a roll / guard / draw
    if (sev > 0.1) { this.roll = null; this.block = null; this._stopAim(); }
    // a solid hit interrupts a windup; a heavy one interrupts anything
    if (this.attack && !this.attack.hold && !this.attack.stuck && ((sev > 0.1 && this.attack.u < this.attack.active[0]) || sev > 0.35)) this._cancelAttack();
    if (sev > 0.1 && !this.attack) {
      const heavy = sev > 0.4 || this.shock > 1.2;
      const name = heavy ? 'HitRecieve_2' : 'HitRecieve';
      const ts = heavy ? 1.15 - 0.3 * sev : 1.35;
      const a = this.play(name, { fade: 0.08, once: true, timeScale: ts, restart: true });
      if (a) this.reactT = (a.getClip().duration / ts) * 0.8;
    }
    if (sev > 0.4) this.vel.addScaledVector(dH, 0.5 + 1.5 * sev);
  }

  // at / burst: where the blood explodes out (default: the chest) and how hard.
  die(cause, dir, at = null, burst = 1) {
    if (!this.alive) return;
    this.alive = false;
    this.cause = cause;
    this.offBlade = null;
    this._deathBurst(at, dir, burst);
    this._startPallor();
    this.deathT = 0;
    this.reactT = 0;
    const stuck = this._stuckGrip();
    this._cancelAttack();
    this._stopAim();
    this.roll = null; this.block = null; this.swap = null;
    this.moveVel.set(0, 0, 0);
    this.sfx?.enemyDeath?.();
    this.swordInWall = stuck; // the sword stays in the wall when they drop
    this.mgr._onDeath(this);
    if (this.nailed) { this.fellSound = true; this._fall(cause, null, false); return; } // nailed to the ground: already lying there
    if (this.impaled?.held || this.impaled?.pinned || this.lifted) { this.deathHeld = { dir: dir ? dir.clone() : null }; return; } // dies on the blade, falls when it's pulled out
    if (this.air) { this.deathHeld = null; this.down = null; this._fall(cause, dir, !this.air.deathClip); return; } // dies in the air: lands dead
    const dn = this.down;
    this.down = null;
    if (dn && dn.phase === 'fall') { // dies where they lie
      this.fellSound = dn.landed;
      this._fall(cause, dir, false);
      return;
    }
    this._fall(cause, dir);
  }

  // Death: blood explodes out of them, from the killing wound (or the chest).
  _deathBurst(at, dir, power) {
    if (!at && this.bones.Chest) at = _v1.setFromMatrixPosition(this.bones.Chest.matrixWorld);
    if (!at) return;
    const d = dir ? _v2.copy(dir) : _v2.set(rand(-1, 1), 0.4, rand(-1, 1));
    if (d.lengthSq() < 1e-6) d.set(0, 1, 0);
    bloodBurst(this.gore, at.clone(), d.normalize(), power);
    this.sfx?.bloodSpurt?.(1);
  }
  // The colour drains out of them over a few seconds: skin goes grey, everything else dulls a little.
  _startPallor() {
    const mats = this.materialsToDispose ?? [];
    this.pallor = { t: 0, mats: mats.map((m) => [m, m.color.clone(), m.name === 'Skin' ? PALLOR_SKIN : PALLOR_CLOTH]) };
  }
  _updatePallor(dt) {
    const pl = this.pallor;
    if (!pl || pl.t >= PALLOR_TIME) return;
    pl.t = Math.min(PALLOR_TIME, pl.t + dt);
    const k = THREE.MathUtils.smoothstep(pl.t / PALLOR_TIME, 0, 1);
    for (const [m, c0, amt] of pl.mats) {
      const g = (c0.r * 0.3 + c0.g * 0.59 + c0.b * 0.11);
      m.color.setRGB(g * 0.92, g * 0.95, g * 1.02).lerp(c0, 1 - amt * k); // grey with a faint cold cast
      if (amt === PALLOR_SKIN) m.color.multiplyScalar(1 - 0.12 * k);
    }
  }

  _fall(cause, dir, replay = true) {
    const nf = this.nextFall; this.nextFall = null;
    if (replay && !this.topple && !nf) this.play('Death', { fade: 0.2, once: true, timeScale: cause === 'blood' ? 0.7 : 0.95, restart: true });
    // the body goes limp: a ragdoll from here (following the death clip for a moment if the fall has just begun)
    this._startRag(dir, nf ?? (replay ? { drive: 13, hold: 0.12, fade: 0.4, push: 1.1 } : { drive: 0, push: 0.6 }));
    if (this.swordInWall && this.weapon === 'sword') {
      const st = this.swordInWall;
      this.sword.position.copy(st.grip); this.sword.quaternion.copy(st.quat); this.sword.updateMatrixWorld(true);
      this.swordDrop = { obj: this.sword, landed: true, restQ: st.quat.clone(), wall: true, kind: this.meleeKind };
      if (this.sword2) { const m = this.sword2; this.sword2 = null; this.mgr.dropSword(m, { vel: new THREE.Vector3(rand(-0.6, 0.6), 1.1, rand(-0.6, 0.6)) }); }
      if (dir) this.vel.addScaledVector(_v1.set(dir.x, 0, dir.z).normalize(), 0.8);
      return;
    }
    if (dir) this.vel.addScaledVector(_v1.set(dir.x, 0, dir.z).normalize(), 0.8);
    // drop the sword
    const d = dir ? _v1.set(dir.x, 0, dir.z).normalize() : _v1.set(0, 0, 0);
    if (this.sword2) { // the second one falls too (lying there for anyone to take)
      const m = this.sword2;
      this.sword2 = null;
      this.mgr.dropSword(m, { vel: new THREE.Vector3(d.x * 0.6 + rand(-0.8, 0.8), 1.1, d.z * 0.6 + rand(-0.8, 0.8)) });
    }
    this.swordDrop = {
      kind: this.weapon === 'bow' ? 'bow' : this.sword.userData.emptyHand ? 'none' : this.meleeKind,
      obj: this.weapon === 'bow' ? this.bow.group : this.sword, // whatever was in hand
      vel: new THREE.Vector3(d.x * 0.8 + rand(-0.6, 0.6), 1.0, d.z * 0.8 + rand(-0.6, 0.6)),
      axis: new THREE.Vector3(rand(-1, 1), rand(-0.3, 0.3), rand(-1, 1)).normalize(), spin: rand(4, 8), landed: false,
    };
  }

  // Hand the body to the ragdoll. o: { drive, hold, fade (how it follows the clip at first), push (m/s along dir,
  // mostly the upper body), alive }. Returns false if something else is holding the body.
  _startRag(dir, o = {}) {
    if (this.nailed || this.lifted || this.deathHeld || this.air || this.gibbed || this.disposed) return false;
    if (this.impaled?.held || this.impaled?.pinned) return false;
    let push = null;
    if (dir) {
      push = new THREE.Vector3(dir.x, 0, dir.z);
      if (push.lengthSq() < 1e-8) push = null; else push.normalize().multiplyScalar(o.push ?? 1);
    }
    const R = this.rag;
    if (R.active && !R.recover) { // already down: just a shove
      R.alive = !!o.alive;
      if (push) R.addVelocity(push, 0.6);
      return true;
    }
    const v = new THREE.Vector3().copy(this.vel).add(this.moveVel).setY(0);
    this.vel.set(0, 0, 0);
    this.topple = null;
    return R.start({ vel: v, push, drive: o.drive ?? 0, driveHold: o.hold ?? 0, driveFade: o.fade ?? 0.35, alive: !!o.alive });
  }
  // The ragdoll hit the ground after time in the air.
  _ragLand(speed) {
    if (this.ragLaunched !== undefined && this.time - this.ragLaunched < 4) { this.ragLaunched = undefined; this._landHard(speed); return; }
    if (speed > 2.2 && !this.fellSound) { this.fellSound = true; this.sfx?.bodyFall?.(); }
  }

  // Torn off the wall: the body goes over forward, stiff then loose, and bounces once where it lands.
  _updateTopple(dt) {
    const tp = this.topple;
    if (tp.done) return;
    tp.w += 11 * Math.sin(Math.max(tp.a, 0.06)) * dt;
    tp.a += tp.w * dt;
    if (tp.a >= 1.42) {
      tp.a = 1.42;
      if (tp.w > 1.2) tp.w *= -0.3; else { tp.w = 0; tp.done = true; }
    }
    this.model.quaternion.copy(tp.base).premultiply(_q1.setFromAxisAngle(tp.axis, tp.a));
  }

  // ---- nailed to a wall: driven back onto it along the player's blade ----
  pinDriveStart() {
    if (this.alive) this.sfx?.enemyPain?.(1);
    this.flinchV.add(_v1.copy(this.impaled?.dir ?? UP).setY(0).multiplyScalar(4));
  }

  pin(wallPoint) {
    const im = this.impaled;
    if (!im) return;
    im.pinned = true;
    const ex = _v1.setFromMatrixPosition(im.exitA.matrixWorld);
    // blood bursts out of the back against the wall
    this.gore.spray(ex, _v2.copy(im.dir).negate().addScaledVector(UP, 0.2).normalize(), { count: 50, speed: 2.6, spread: 0.6, size: 0.011 });
    this.gore.spray(ex, _v2.set(0, -1, 0).addScaledVector(im.dir, -0.3).normalize(), { count: 30, speed: 1.4, spread: 0.4, size: 0.01 });
    this.gore.puff(wallPoint ?? ex, _v2.copy(im.dir).negate(), { count: 4, size: 0.15, speed: 1.4, alpha: 0.35 });
    // the wall behind them is soaked, and keeps soaking while they hang there
    this.gore.spray(ex, im.dir, { count: 40, speed: 2.2, spread: 0.5, size: 0.011 });
    if (wallPoint) {
      im.soak = { point: wallPoint.clone(), normal: _v2.copy(im.dir).negate().setY(0).normalize().clone(), t: rand(1.5, 2.5), n: 0 };
      this.gore.soak(im.soak.point, im.soak.normal, 1);
    }
    this.sfx?.boneHit?.(0.8);
    this.sfx?.fleshStab?.(0.9);
    this.sfx?.bloodSpurt?.(1);
    if (this.alive) {
      this.trauma += 14;
      this.shock += 1;
      this.sfx?.enemyPain?.(1);
    }
  }

  // The player wrenches at the sword stuck through them into the wall.
  tugged() {
    const im = this.impaled;
    if (!im) return;
    const en = _v1.setFromMatrixPosition(im.entryA.matrixWorld);
    this.gore.spray(en, _v2.copy(im.dir).negate().addScaledVector(UP, 0.2).normalize(), { count: 14, speed: 1.8, spread: 0.3, size: 0.009 });
    this.flinchV.x += (Math.random() - 0.5) * 5; this.flinchV.z += (Math.random() - 0.5) * 5;
    this.headKickV.addScaledVector(_v2.copy(im.dir).negate().setY(0), 3);
    if (this.alive) {
      this.trauma += 5;
      this.sfx?.enemyPain?.(0.9);
      if (this.trauma >= 100) this.die('trauma', im.dir);
    }
  }

  // ---- knocked down: booted off the player's blade ----
  kickedDown(dir) {
    const im = this.impaled;
    if (im) im.held = false;
    const d = _v1.set(dir.x, 0, dir.z).normalize().clone();
    this.sfx?.kickImpact?.(1);
    this.flinchV.addScaledVector(d, 6);
    if (this.deathHeld) { // a corpse on the blade: it just topples away
      this.deathHeld = null;
      this.nextFall = { drive: 0, push: 3.2 };
      this._fall(this.cause, d);
      return;
    }
    if (!this.alive) { if (!this._startRag(d, { push: 2 })) this.vel.addScaledVector(d, 1.5); return; }
    this._cancelAttack(); this._stopAim();
    this.roll = null; this.block = null; this.swap = null;
    this.moveVel.set(0, 0, 0);
    this.reactT = 0;
    this.shock += 0.8;
    this.down = { phase: 'fall', t: 0, lie: rand(2.2, 3.8) * (1 + this.weakness), landed: false, riseDur: 1 };
    this.play('Death', { fade: 0.1, once: true, timeScale: 1.3, restart: true });
    this.vel.addScaledVector(d, 1.6); // driven back off the steel
    if (!this._startRag(d, { alive: true, drive: 11, hold: 0.2, fade: 0.4, push: 2.2 })) this.vel.addScaledVector(d, 1.8);
    this.sfx?.enemyPain?.(0.85);
  }

  // Flat on their back; up again after a while, unless they're too far gone (then they lie there bleeding).
  _updateDown(dt) {
    const dn = this.down;
    dn.t += dt;
    this.root.rotation.y = this.facing;
    this.moveVel.set(0, 0, 0);
    this.attack = null; this.roll = null; this.block = null; this.swap = null;
    if (dn.phase === 'fall') {
      if (!dn.landed && dn.t > 0.55) {
        dn.landed = true;
        this.sfx?.bodyFall?.();
        const hp = _v1.setFromMatrixPosition(this.bones.Hips.matrixWorld);
        this.gore.puff(hp.setY(this.mgr.world.heightAt(hp.x, hp.z) + 0.1), UP, { count: 3, size: 0.25, speed: 0.6, alpha: 0.18, life: 1.2 });
      }
      this.groanT = (this.groanT ?? 0) - dt;
      if (this.groanT <= 0) { this.groanT = rand(1.6, 3.2); this.sfx?.enemyPain?.(0.3 + 0.3 * this.weakness); }
      const PJ = this.ai.pluck; // a teammate pulling a spear out of them: they lie still for it
      if (PJ?.kind === 'patient' && PJ.partner?.alive && PJ.partner.ai.pluck?.partner === this) dn.lie = Math.max(dn.lie, dn.t + 0.3);
      if (dn.t < dn.lie) return;
      if (this.weakness > 0.75) { dn.lie = dn.t + rand(1.5, 3); return; } // can't rise (yet)
      // get up: the fall played back
      const speed = 1.05 * (1 - 0.4 * this.weakness);
      const a = this.play('Death', { fade: 0.15, once: true, timeScale: -speed, restart: true });
      const start = a ? a.getClip().duration * 0.92 : 1;
      if (a) a.time = start;
      dn.phase = 'rise'; dn.t = 0; dn.riseDur = start / speed;
      if (this.rag.active) this.rag.beginRecover(Math.min(0.55, dn.riseDur * 0.4)); // from how they lie into the clip
      this.sfx?.enemyPain?.(0.4);
      return;
    }
    if (dn.t >= dn.riseDur) {
      this.down = null;
      this.ai.cooldown = Math.max(this.ai.cooldown, rand(0.4, 0.9));
      this._locomotionAnim(0.3);
    }
  }

  // ---- swords picked up: pulled out of themselves / a teammate and kept, or taken off the ground ----
  // A hand for it: the one they lost (left in someone), or a second blade for the left hand (sword fighters only).
  canTakeSword() {
    if (!this.alive || this.remote) return false;
    if (this.swordless) return true;
    if (this.tac && this.kit && !this.kit.sword && this.meleeKind !== 'sword') return true; // (back into the kit)
    if (this.tac && this.kit?.sword && !this.sword2) return true; // the strong: whatever's in hand, a second blade to fight with two
    return this.meleeKind === 'sword' && !this.sword2 && !this.sword?.userData.emptyHand;
  }
  takeSword(mesh) {
    if (!mesh) return;
    if (!mesh.parent) this.mgr.scene.add(mesh);
    mesh.visible = true;
    setSwordGlint(mesh, 0);
    if (this.swordless) {
      const old = this.sword;
      if (old && old !== mesh) { old.removeFromParent(); forgetStainable(old); }
      this.sword = mesh; this.meleeKind = 'sword'; this.swordless = false;
      if (this.kit) this.kit.sword = true;
    } else if (this.tac && this.kit && !this.kit.sword && this.meleeKind !== 'sword') {
      mesh.removeFromParent();
      (this.kitMeshes ??= {}).sword = mesh; this.kit.sword = true;
    } else {
      this.sword2 = mesh; // two blades (hidden till the sword's in hand: the strong go straight to it)
      this.sword2Edge = new THREE.Vector3(-Math.cos(this.facing), 0, Math.sin(this.facing));
      if (this.tac) { this.tac.combo = null; this.tac.comboCD = 0; this.tac.planT = 0; this.tac.kind = 'sword'; }
    }
    this.sfx?.weaponSwap?.('sword');
  }
  // A sword lying about: someone without one goes and gets it (well out of the way of the fight); a sword fighter may
  // fetch a second. Returns { faceYaw } while busy with it, like _fetchTick.
  _scavengeTick(dt, dist, desired) {
    const ai = this.ai, mgr = this.mgr;
    const second = !this.swordless && this.meleeKind === 'sword' && !this.sword2 && !this.sword?.userData.emptyHand;
    if ((!this.swordless && !second) || this.attack || this.roll || this.swap || ai.care || ai.pluck || this.down || ai.fetch || this.impaled || ai.punish || this.tac) { ai.scav = null; return null; }
    ai.scavCD = (ai.scavCD ?? rand(0.5, 2)) - dt;
    let S = ai.scav;
    if (S && !mgr.looseValid(S.item)) S = ai.scav = null;
    if (!S) {
      if (ai.scavCD > 0) return null;
      ai.scavCD = rand(1, 2);
      const R = this.swordless ? SCAVENGE_R.none : SCAVENGE_R.second;
      let best = null, bd = R;
      for (const it of mgr.looseSwords(true)) {
        if (mgr._enemies.some((o) => o !== this && o.ai.scav?.item.obj === it.obj)) continue; // someone's already going for it
        const d = Math.hypot(it.pos.x - this.position.x, it.pos.z - this.position.z);
        if (d < bd) { bd = d; best = it; }
      }
      if (!best) return null;
      if (second && Math.random() < 0.4) { ai.scavCD = rand(4, 8); return null; } // not everyone bothers with a second
      S = ai.scav = { item: best };
    }
    const g = S.item.pos;
    const dx = g.x - this.position.x, dz = g.z - this.position.z, d = Math.max(1e-4, Math.hypot(dx, dz));
    const f = this._foeAlive() ? this.foe : null;
    if (f && (dist < 2.6 || Math.hypot(f.position.x - g.x, f.position.z - g.z) < 2.2)) { // too hot: later
      if (!this.swordless) { ai.scav = null; ai.scavCD = rand(2, 4); }
      return null;
    }
    const yaw = Math.atan2(dx, dz);
    if (d < FETCH_REACH) { this._startPickup({ scav: S }, yaw, d); return { faceYaw: yaw }; }
    const sp = Math.min(4.2, d * 2) * (1 - 0.5 * this.weakness);
    desired.set((dx / d) * sp, 0, (dz / d) * sp);
    return { faceYaw: yaw };
  }
  _grabLoose(S) {
    const mgr = this.mgr;
    this.ai.scav = null;
    if (!S || !mgr.looseValid(S.item) || !this.canTakeSword()) return;
    const m = mgr.takeLooseSword(S.item);
    if (m) this.takeSword(m);
  }

  // ---- left their sword in the player: from here on it's the bow ----
  loseSword() {
    if (this.swordless) return;
    if (this.sword2) { // the other one comes across to the right hand
      const old = this.sword;
      old.removeFromParent(); forgetStainable(old);
      this.sword = this.sword2; this.sword2 = null;
      this.block = null;
      return;
    }
    this.swordless = true;
    this.sword.visible = false;
    setSwordGlint(this.sword, 0);
    this.block = null;
  }

  // ---- run through on two blades and hoisted off the ground (the player places the body each frame) ----
  liftOnBlades(info) {
    this.rag.stop();
    this.down = null; this.air = null;
    this.impale(info); // the exit wound, the blood off the points, the shudder
    this.lifted = { t: 0 };
    this.vel.set(0, 0, 0); this.moveVel.set(0, 0, 0);
    if (this.alive) {
      const a = this.play('HitRecieve_2', { fade: 0.1, once: true, timeScale: 0.32, restart: true });
      if (a) a.clampWhenFinished = true;
      this.reactT = 999;
      this.sfx?.enemyPain?.(1);
    }
  }

  // Slung off the points: the blades slide out and the body flies, lands hard and lies there (gets up if it can).
  thrownOff(vel, pullDir) {
    this.lifted = null;
    this.release(pullDir);
    this.reactT = 0;
    this.air = { vel: vel.clone(), t: 0, deathClip: true };
    if (this.alive) {
      this._cancelAttack(); this._stopAim();
      this.roll = null; this.block = null; this.swap = null;
      this.down = { phase: 'fall', t: 0, lie: rand(2.6, 4.2) * (1 + this.weakness), landed: true, riseDur: 1 };
      this.play('Death', { fade: 0.1, once: true, timeScale: 1.15, restart: true });
      this.sfx?.enemyPain?.(1);
    }
  }

  // Heaved up off the points to be slammed down: the player carries the arc (lifted.carry), the body goes over onto its back.
  tossedUp(pullDir, flight = 0.6) {
    this.rag.stop();
    this.lifted = { carry: true };
    this.release(pullDir);
    if (this.alive) {
      this.reactT = 999;
      const a = this.play('Death', { fade: 0.08, once: true, restart: true });
      if (a) a.timeScale = (a.getClip().duration * 0.95) / flight;
      this.sfx?.enemyPain?.(1);
    }
  }

  // Slammed onto their back and nailed to the earth through the chest with two swords. Nobody gets up from that.
  nailToGround(points) {
    this.rag.stop();
    this.lifted = null; this.air = null; this.down = null;
    this.nailed = { points: points.map((p) => p.clone()), t: 0, dripT: 0, beatT: 0.2 };
    this.vel.set(0, 0, 0); this.moveVel.set(0, 0, 0);
    const g = this.gore;
    for (const p of points) {
      g.spray(p, UP, { count: 70, speed: 4.8, spread: 0.32, size: 0.013 });
      g.spray(p, _v1.set(rand(-1, 1), 0.25, rand(-1, 1)).normalize(), { count: 40, speed: 3, spread: 0.6, size: 0.012, upBias: 0.05 });
      g.puff(p, UP, { count: 6, size: 0.22, speed: 2.4, alpha: 0.5 });
    }
    const c = points[0].clone().lerp(points[points.length - 1], 0.5);
    g.puff(_v1.set(c.x, this.mgr.world.heightAt(c.x, c.z) + 0.05, c.z), UP, { count: 6, size: 0.4, speed: 1.2, alpha: 0.22, life: 1.4 }); // dust
    this.nailed.pool = g.createPool(c.x, c.z);
    this.nailed.pool.add(0.35);
    this.nailed.center = c;
    this.sfx?.boneHit?.(1); this.sfx?.fleshStab?.(1); this.sfx?.bloodSpurt?.(1); this.sfx?.bodyFall?.();
    this.fellSound = true;
    if (this.alive) { this.trauma = 100; this.die('trauma', UP); }
    else if (this.deathHeld) { this.deathHeld = null; this._fall(this.cause, null, false); }
    // flat on their back, whatever the body was doing a moment ago
    if (this.currentName !== 'Death' || (this.current && this.current.time < this.current.getClip().duration * 0.85)) {
      const a = this.play('Death', { fade: 0.06, once: true, restart: true });
      if (a) { a.timeScale = 1; a.time = a.getClip().duration * 0.97; }
    }
    this.deathT = Math.max(this.deathT, 0);
  }

  // The player wrenches at the swords nailing them down.
  groundTugged(n) {
    const N = this.nailed;
    if (!N) return;
    for (const p of N.points) this.gore.spray(p, _v1.set(rand(-0.4, 0.4), 1, rand(-0.4, 0.4)).normalize(), { count: 18 + 8 * n, speed: 2 + 0.6 * n, spread: 0.35, size: 0.011 });
    N.pool?.add(0.08);
    this.sfx?.fleshStab?.(0.4 + 0.15 * n);
  }

  unnailed() {
    const N = this.nailed;
    if (!N) return;
    this.nailed = null;
    for (const p of N.points) {
      this.gore.spray(p, UP, { count: 55, speed: 3.6, spread: 0.3, size: 0.012 });
      this.gore.puff(p, UP, { count: 4, size: 0.18, speed: 1.8, alpha: 0.4 });
    }
    N.pool?.add(0.25);
    this.sfx?.fleshSlash?.(0.7); this.sfx?.bloodSpurt?.(1);
  }

  _nailedFx(dt) {
    const N = this.nailed;
    N.t += dt;
    N.dripT -= dt;
    if (N.dripT <= 0 && N.t < 20) {
      N.dripT = 0.08 + N.t * 0.02;
      for (const p of N.points) this.gore.drip(_v1.copy(p).add(_v2.set(rand(-0.03, 0.03), 0.02, rand(-0.03, 0.03))), 0.01);
      N.pool?.add(0.004 * Math.exp(-N.t / 8));
    }
    // the last few heartbeats pump it up round the steel
    N.beatT -= dt;
    if (N.beatT <= 0 && N.t < 4) {
      N.beatT = rand(0.6, 0.9) + N.t * 0.15;
      for (const p of N.points) this.gore.spray(p, UP, { count: Math.round(14 * Math.exp(-N.t / 2)), speed: 1.6, spread: 0.3, size: 0.009 });
    }
  }

  // Flying (thrown off the points): ballistic until the ground stops them.
  _updateAir(dt) {
    const A = this.air;
    A.t += dt;
    A.vel.y -= 13 * dt;
    this.position.addScaledVector(A.vel, dt);
    for (const c of this.mgr.world.colliders ?? []) {
      const dx = this.position.x - c.x, dz = this.position.z - c.z, min = c.r + 0.32, d2 = dx * dx + dz * dz;
      if (d2 < min * min && d2 > 1e-8) {
        const d = Math.sqrt(d2), k = (min - d) / d;
        this.position.x += dx * k; this.position.z += dz * k;
        A.vel.x *= -0.25; A.vel.z *= -0.25; // slammed into a tree / rock
        if (!A.bonked) { A.bonked = true; this.sfx?.bodyFall?.(); }
      }
    }
    this.mgr.world.confine?.(this.position);
    const g = this.mgr.world.heightAt(this.position.x, this.position.z);
    if (this.position.y <= g && A.vel.y < 0) {
      this.position.y = g;
      this.air = null;
      if (A.gib) { this.explode(_v1.set(A.vel.x, -Math.abs(A.vel.y), A.vel.z), clamp01(0.6 + -A.vel.y * 0.05)); return; }
      this.vel.set(A.vel.x, 0, A.vel.z).multiplyScalar(0.4); // skids
      this._landHard(-A.vel.y);
      this._startRag(null, { alive: this.alive, drive: this.alive ? 6 : 0, fade: 0.3 });
    }
    this.model.position.y = this.mgr.modelY;
  }

  // Knocked off their feet and through the air by a hammer. gib: they burst apart where they come down.
  launch(vel, { gib = false } = {}) {
    if (this.gibbed || this.lifted || this.nailed || this.impaled?.held || this.impaled?.pinned) return false;
    const wasDown = !!this.down;
    this.reactT = 0;
    this.vel.set(0, 0, 0);
    if (!gib) return this._launchRag(vel, wasDown);
    this.air = { vel: vel.clone(), t: 0, deathClip: true, gib };
    if (this.alive) {
      this._cancelAttack(); this._stopAim();
      this.roll = null; this.block = null; this.swap = null;
      this.moveVel.set(0, 0, 0);
      this.down = { phase: 'fall', t: 0, lie: rand(2.4, 3.8) * (1 + this.weakness), landed: true, riseDur: 1 };
      if (!wasDown) this.play('Death', { fade: 0.08, once: true, timeScale: 1.25, restart: true });
      this.sfx?.enemyPain?.(1);
    } else this.deathHeld = null;
    return true;
  }

  // Knocked flying as a ragdoll: it comes down wherever it comes down.
  _launchRag(vel, wasDown) {
    if (this.alive) {
      this._cancelAttack(); this._stopAim();
      this.roll = null; this.block = null; this.swap = null;
      this.moveVel.set(0, 0, 0);
      this.down = { phase: 'fall', t: 0, lie: rand(2.4, 3.8) * (1 + this.weakness), landed: true, riseDur: 1 };
      if (!wasDown) this.play('Death', { fade: 0.08, once: true, timeScale: 1.25, restart: true });
      this.sfx?.enemyPain?.(1);
    } else this.deathHeld = null;
    const R = this.rag;
    // (no pull toward the death clip: it stands where they stood and ate the launch — they flopped down on the spot)
    if (!R.active || R.recover) this._startRag(null, { alive: this.alive, drive: 0 });
    if (!R.active) { this.air = { vel: vel.clone(), t: 0, deathClip: true }; return true; }
    R.alive = this.alive; R.drive = 0;
    R.addVelocity(vel, 0.25);
    this.ragLaunched = this.time;
    return true;
  }

  // Blown apart: the body is cut up into pieces that fly; this enemy is gone (the pieces and the blood stay).
  explode(dir, power = 1) {
    if (this.gibbed || this.disposed || !this.mgr.gibs) return;
    this.gibbed = true;
    if (this.alive) { this.trauma = 999; this.alive = false; this.cause = 'trauma'; this.deathT = 0; this._cancelAttack(); this._stopAim(); this.mgr._onDeath(this); }
    this.air = null; this.down = null; this.topple = null; this.deathHeld = null;
    this.impaled = null; this.lifted = null; this.nailed = null;
    this.root.updateMatrixWorld(true);
    const at = this.mgr.gibs.explode(this, dir, power);
    this.mgr.player?.onEvent?.('gib', { point: at });
    // whatever was in their hands goes flying too
    const w = this.weapon === 'bow' ? this.bow.group : this.sword;
    if (w.parent && w.visible !== false && !this.swordInWall && !this.swordDrop?.discarded) {
      this.keepWeapon = w;
      // (gibs.js lets it lie, then sinks it away; it fades and frees what's this copy's own)
      this.mgr.gibs.add(w, new THREE.Vector3(rand(-3, 3), rand(3, 6), rand(-3, 3)), { radius: 0.05, spin: rand(8, 16), contact: 0.03, flat: true, own: weaponOwn(w) });
    }
    for (const m of [this.sword2, this.strayIn?.mesh]) {
      if (!m?.parent) continue;
      m.visible = true;
      this.mgr.gibs.add(m, new THREE.Vector3(rand(-3, 3), rand(3, 6), rand(-3, 3)), { radius: 0.05, spin: rand(8, 16), contact: 0.03, flat: true, own: weaponOwn(m) });
    }
    if (this.strayIn) this.strayIn.socket.removeFromParent();
    this.sword2 = null; this.strayIn = null;
    this.swordDrop = null;
    this.dispose();
  }

  _landHard(impact) {
    this.fellSound = true;
    this.sfx?.bodyFall?.(); this.sfx?.boneHit?.(0.35);
    const hp = _v1.setFromMatrixPosition(this.bones.Hips.matrixWorld);
    hp.y = this.mgr.world.heightAt(hp.x, hp.z) + 0.1;
    this.gore.puff(hp, UP, { count: 5, size: 0.35, speed: 1, alpha: 0.22, life: 1.3 });
    const ch = this.bones.Chest ? _v2.setFromMatrixPosition(this.bones.Chest.matrixWorld) : hp;
    this.gore.spray(ch, UP, { count: 30, speed: 2.6, spread: 0.5, size: 0.011 });
    if (this.down) this.down.t = 0; // they lie there from the moment they land
    this.mgr.player?.onEvent?.('bodyLand', { point: hp.clone(), impact });
    if (this.alive) {
      this.trauma += 6 + impact * 1.2;
      this.shock += 1;
      this.sfx?.enemyPain?.(0.8);
      if (this.trauma >= 100) this.die('trauma');
    }
  }

  // ---- held on the player's blade and he just stands there: they get themselves off it ----
  // rip: both hands on the steel, they push themselves back off the point (it stays in his hands)
  // kickKeep: a boot in his gut sends him down, and the sword stays in them (pulled out later: maybe to keep)
  // kickOut: a boot sends him down and the sword comes out with him
  _offBladeTick(dt) {
    const im = this.impaled, pl = this.mgr.player, L = pl?.lodged;
    if (!this.alive || !im?.held || im.pinned || this.down || this.deathHeld || this.lifted || !L || L.enemy !== this || L.wall
      || pl.state !== 'impaled' || pl.drive || this.weakness > 0.85) { if (im) im.dawdle = 0; return; }
    im.dawdle = (im.dawdle ?? 0) + dt;
    im.dawdleMax ??= (this.tac ? rand(0.3, 0.55) : rand(...OFF_BLADE_WAIT)) * (1 + 0.8 * this.weakness);
    if (im.dawdle < im.dawdleMax) return;
    const r = Math.random();
    // the strong: a boot sends him down and his sword stays in them, to be pulled out and kept (two blades)
    this._startOffBlade(im.force ?? (this.tac ? 'kickKeep' : r < 0.4 ? 'rip' : r < 0.72 ? 'kickKeep' : 'kickOut'));
  }
  _startOffBlade(kind) {
    this.offBlade = { kind, t: 0, hit: false, slid: 0, done: false };
    if (kind === 'rip') {
      this.sfx?.enemyPain?.(0.75);
    } else {
      this.play('Kick_Right', { fade: 0.1, once: true, timeScale: this.actions.Kick_Right ? this.actions.Kick_Right.getClip().duration / KICK_TIME : 1, restart: true });
      this.sfx?.enemyPain?.(0.5);
    }
  }
  _updateOffBlade(dt) {
    const ob = this.offBlade, pl = this.mgr.player, L = pl?.lodged, im = this.impaled;
    ob.t += dt;
    const mine = !!L && L.enemy === this && !L.wall && im;
    const away = _v1.set(this.position.x - (pl?.position.x ?? 0), 0, this.position.z - (pl?.position.z ?? 0));
    if (away.lengthSq() < 1e-6) away.set(Math.sin(this.facing), 0, Math.cos(this.facing)).negate();
    away.normalize();
    if (!ob.done) {
      // too late (dead, nailed up), or he got there first (pulling it out, booting them off, letting go)
      if (!this.alive || !mine || !im.held || im.pinned || pl.state !== 'impaled' || pl.drive) { this._endOffBlade(); return; }
      if (ob.kind === 'rip') {
        const R = OFF_BLADE_RIP;
        this.flinchV.x += (Math.random() - 0.5) * dt * 6; this.flinchV.z += (Math.random() - 0.5) * dt * 6;
        if (ob.t < R.strain) { if (ob.t > R.grab && !ob.gripped) { ob.gripped = true; this.sfx?.enemyPain?.(0.9); } return; }
        // pushing themselves back off it: the sword stays where his hands hold it, they slide back along it
        const k = smooth(R.strain, R.off, ob.t), s = k * OFF_BLADE_LEN, d = s - ob.slid;
        if (d > 0) {
          const { pos, quat } = pl.socketWorldPose();
          const dir = _v2.set(0, 1, 0).applyQuaternion(quat);
          const sock = L.socket;
          sock.position.copy(sock.parent.worldToLocal(pos.addScaledVector(dir, -d)));
          sock.updateMatrixWorld(true);
          const h = _v3.copy(dir).setY(0);
          if (h.lengthSq() > 1e-6) { h.normalize(); this.position.addScaledVector(h, d); }
          ob.slid = s;
          if (!ob.tore) { ob.tore = true; this.sfx?.fleshStab?.(0.6); }
        }
        if (ob.t < R.off) return;
        ob.done = true;
        const pullDir = _v2.set(0, 1, 0).applyQuaternion(pl.socketWorldPose().quat).clone();
        pl.offYourBlade?.(this, 'rip', away.clone());
        this.release(pullDir); // both holes gush; they stagger back off the point
        this.trauma += 6;
        if (this.trauma >= 100) this.die('trauma', pullDir);
        return;
      }
      // the boot
      if (ob.t < KICK_TIME * KICK_CONTACT) return;
      ob.done = true;
      this.sfx?.kickImpact?.(1);
      const toP = away.clone().negate();
      if (ob.kind === 'kickKeep') {
        pl.offYourBlade?.(this, 'kickKeep', toP);
        im.held = false;
        this.sfx?.enemyPain?.(0.9);
      } else {
        pl.offYourBlade?.(this, 'kickOut', toP);
        this.release(away.clone());
      }
      this.vel.addScaledVector(away, 1.2); // off the shove
      return;
    }
    if (ob.t >= (ob.kind === 'rip' ? OFF_BLADE_RIP.end : KICK_TIME)) this._endOffBlade();
  }
  _endOffBlade() {
    const ob = this.offBlade;
    this.offBlade = null;
    if (this.impaled) { this.impaled.dawdle = 0; this.impaled.dawdleMax = null; }
    if (!this.alive) return;
    if (this.impaled?.held) { // stopped before it came to anything: back to hanging on it
      const a = this.play('HitRecieve_2', { fade: 0.15, once: true, timeScale: 0.4, restart: true });
      this.reactT = 999;
      if (a) a.clampWhenFinished = true;
      return;
    }
    if (ob?.kind !== 'rip') this._locomotionAnim(0.25);
    this.reactT = Math.min(this.reactT, 0.3);
    this.ai.cooldown = Math.max(this.ai.cooldown, rand(0.3, 0.7));
  }
  // Both fists round the blade in front of their belly, pushing it away from them.
  _offBladePose() {
    const ob = this.offBlade, pl = this.mgr.player, im = this.impaled, b = this.bones;
    if (!im || !pl?.lodged || pl.lodged.enemy !== this || !b.UpperArmL) return;
    const k = smooth(0, OFF_BLADE_RIP.grab, ob.t) * (1 - smooth(OFF_BLADE_RIP.off, OFF_BLADE_RIP.end, ob.t));
    if (k < 0.001) return;
    const { quat } = pl.socketWorldPose();
    const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    const entry = worldPos(im.entryA);
    const right = new THREE.Vector3(-Math.cos(this.facing), 0, Math.sin(this.facing)), fwd = new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing));
    rotateBoneWorld(b.Torso, _q1.setFromAxisAngle(right, 0.22 * k)); // bent over it
    const seat = (u, l, wr, at, side) => {
      gripHandle(wr, dir, k);
      const off = fistCenter(wr).sub(worldPos(wr));
      twoBoneIK(u, l, wr, at.sub(off), right.clone().multiplyScalar(0.8 * side).addScaledVector(UP, -0.6).addScaledVector(fwd, -0.1), k);
      gripHandle(wr, dir, k);
      curlFingers(wr, 1.3 * k);
    };
    const strain = ob.t > OFF_BLADE_RIP.grab && ob.t < OFF_BLADE_RIP.strain ? 0.006 * Math.sin(this.time * 50) : 0;
    seat(b.UpperArmL, b.LowerArmL, b.WristL, entry.clone().addScaledVector(dir, -0.14 + strain), -1);
    // their own weapon held low and out of the way in the other hand
    if (this.weapon !== 'sword' || this.swordless) return;
    const sh = worldPos(b.UpperArmR);
    const hand = sh.addScaledVector(right, 0.12).addScaledVector(UP, -0.42).addScaledVector(fwd, 0.12);
    twoBoneIK(b.UpperArmR, b.LowerArmR, b.WristR, hand, right.clone().multiplyScalar(0.8).addScaledVector(UP, -0.5).addScaledVector(fwd, -0.3), k);
    this.meleeFrame = { blade: fwd.clone().multiplyScalar(0.55).addScaledVector(right, 0.35).addScaledVector(UP, -0.75).normalize(), w: k };
  }

  // ---- impalement: the player's blade is run through this body ----
  impale({ bone, entry, dir }) {
    if (this.alive) this.rag.stop(); // (a corpse run through stays a ragdoll: the spear carries it)
    dir = dir.clone().normalize();
    this.vel.set(0, 0, 0);
    this._cancelAttack();
    const snap = this._snapshot();
    // find where the blade comes out the far side
    const surf = raySnapshot(snap, _v1.copy(entry).addScaledVector(dir, 0.9), _v2.copy(dir).negate(), 0.9);
    const exitPoint = surf ? surf.point.clone() : entry.clone().addScaledVector(dir, 0.28);
    const exitNormal = surf ? surf.normal.clone() : dir.clone();
    const anchor = (p) => { const o = new THREE.Object3D(); o.position.copy(p); o.updateMatrixWorld(true); bone.attach(o); return o; };
    this.impaled = { bone, dir, entryA: anchor(entry), exitA: anchor(exitPoint), t: 0, dripT: 0, beatT: 0.35, held: true };
    // exit wound
    const wound = {
      type: 'stab', part: 'torso', zone: 'exit', organ: null, bone, bleed0: 0.008, arterial: false, plugged: true,
      tau: 90, floor: 0.4, age: 0, rate: 0, dripT: 0.3, phase: Math.random(), streaks: [], trauma: 0, anchor: null,
    };
    this._woundVisual(wound, { point: exitPoint, normal: exitNormal }, 'stab', dir, null, 1, { part: 'torso', zone: 'exit', bone }, snap);
    this.wounds.push(wound);
    this.impaled.exitWound = wound;
    // the point bursts out of the back
    this.gore.spray(exitPoint, dir, { count: 45, speed: 3.4, spread: 0.28, size: 0.011 });
    this.gore.spray(exitPoint, _v1.copy(dir).add(UP).normalize(), { count: 20, speed: 2.4, spread: 0.45, size: 0.009 });
    this.gore.puff(exitPoint, dir, { count: 4, size: 0.16, speed: 2, alpha: 0.42 });
    this.sfx?.boneHit?.(0.55);
    this.sfx?.bloodSpurt?.(0.9);
    if (this.down?.phase === 'rise') this.down = null; // run through as they get up
    if (this.alive && !this.down) {
      const a = this.play('HitRecieve_2', { fade: 0.08, once: true, timeScale: 0.4, restart: true });
      this.reactT = 999;
      if (a) a.clampWhenFinished = true;
    }
  }

  _impaledFx(dt) {
    const im = this.impaled;
    im.t += dt;
    const ex = _v1.setFromMatrixPosition(im.exitA.matrixWorld), en = _v2.setFromMatrixPosition(im.entryA.matrixWorld);
    // blood pours off the protruding point and out round the blade
    im.dripT -= dt;
    if (im.dripT <= 0) {
      im.dripT = 0.045;
      this.gore.drip(_v3.copy(ex).addScaledVector(im.dir, rand(0.02, 0.2)), 0.011);
      this.gore.drip(en, 0.008);
    }
    // pinned: the stain on the wall behind spreads and runs while they bleed onto it
    if (im.pinned && im.soak && im.soak.n < 6 && (im.soak.t -= dt) <= 0) {
      im.soak.t = rand(2, 3.5); im.soak.n++;
      this.gore.soak(im.soak.point, im.soak.normal, this.alive ? 0.5 : 0.3);
    }
    // the heart keeps pumping it out in pulses
    im.beatT -= dt;
    if (im.beatT <= 0 && this.alive) {
      im.beatT = rand(0.6, 0.85);
      this.gore.spray(en, _v3.copy(im.dir).negate().addScaledVector(UP, 0.35).normalize(), { count: 12, speed: 1.5, spread: 0.25, size: 0.008 });
      this.gore.spray(ex, im.dir, { count: 10, speed: 1.3, spread: 0.3, size: 0.008 });
      this.sfx?.bloodSpurt?.(0.35);
    }
    if (this.alive) {
      // shudders on the blade; the steel keeps doing damage inside (worse while it's being held and worked)
      const k = im.pinned ? 1.6 : im.held ? 1 : 0.4;
      this.flinchV.x += (Math.random() - 0.5) * dt * 8 * k;
      this.flinchV.z += (Math.random() - 0.5) * dt * 8 * k;
      this.trauma += (im.pinned ? 2.2 : im.held ? 1.4 : 0.45) * dt; // ~a minute on the blade before it alone kills (much less nailed to a wall)
      this.groanT = (this.groanT ?? 0) - dt;
      if (this.groanT <= 0) { this.groanT = rand(1.4, 2.6); this.sfx?.enemyPain?.(0.5); }
      if (this.trauma >= 100) this.die('trauma', im.dir);
    }
  }

  // The player let go: the sword stays lodged in the body, which is free to move (and fall) with it.
  letGo() {
    const im = this.impaled;
    if (!im || !im.held) return;
    im.held = false;
    if (im.pinned) return; // stays nailed to the wall, sword and all
    if (this.deathHeld) { const d = this.deathHeld.dir; this.deathHeld = null; this._fall(this.cause, d); }
    else if (this.alive && !this.down) { this.reactT = 0.4; this.sfx?.enemyPain?.(0.7); }
  }

  // The player takes hold of the lodged sword again (to pull it out).
  regrab() {
    const im = this.impaled;
    if (!im) return;
    im.held = true;
    this.vel.set(0, 0, 0);
    if (this.down?.phase === 'rise') this.down = null;
    if (this.alive && !this.down && !im.pinned) {
      const a = this.play('HitRecieve_2', { fade: 0.12, once: true, timeScale: 0.5, restart: true });
      this.reactT = 999;
      if (a) a.clampWhenFinished = true;
    }
  }

  get gone() { return !!(this.fading || this.disposed); }

  // pullDir: direction the blade is withdrawn (toward the player)
  release(pullDir) {
    const im = this.impaled;
    if (!im) return;
    this.impaled = null;
    const en = new THREE.Vector3().setFromMatrixPosition(im.entryA.matrixWorld);
    const ex = new THREE.Vector3().setFromMatrixPosition(im.exitA.matrixWorld);
    im.entryA.removeFromParent(); im.exitA.removeFromParent();
    // the plug is gone: both holes gush
    const back = im.dir.clone().negate();
    this.gore.spray(en, back.clone().addScaledVector(UP, 0.3).normalize(), { count: 70, speed: 3.8, spread: 0.28, size: 0.012 });
    this.gore.spray(en, back.clone().addScaledVector(UP, -0.4).normalize(), { count: 30, speed: 1.6, spread: 0.4, size: 0.011 });
    this.gore.spray(ex, im.dir, { count: 35, speed: 2.2, spread: 0.35, size: 0.011 });
    this.gore.puff(en, back, { count: 5, size: 0.18, speed: 2.2, alpha: 0.45 });
    this.sfx?.fleshSlash?.(0.6);
    this.sfx?.bloodSpurt?.(1);
    if (im.exitWound) im.exitWound.plugged = false;
    const stab = [...this.wounds].reverse().find((w) => w.type === 'stab' && w.zone !== 'exit');
    if (stab) stab.bleed0 *= 1.4;
    const fwd = pullDir ? pullDir.clone().setY(0).normalize() : back.setY(0).normalize();
    if (im.pinned) {
      // torn off the wall: nobody survives that. The body pitches forward off it.
      // no clip: it pitches forward off the wall, limp
      this.nextFall = { drive: 0, push: 2.4 };
      this.vel.addScaledVector(fwd, 0.4);
      if (this.alive) this.die('trauma', fwd);
      else if (this.deathHeld) { this.deathHeld = null; this._fall(this.cause, fwd); }
      this.nextFall = null;
      return;
    }
    if (this.deathHeld) {
      this.deathHeld = null;
      this._fall(this.cause, fwd); // slides off the blade toward the player
    } else if (this.alive && !this.down) {
      this.reactT = 0.25;
      this.vel.addScaledVector(fwd, 0.7); // staggers forward off the steel
      this.play('HitRecieve', { fade: 0.1, once: true, timeScale: 1.1, restart: true });
      this.sfx?.enemyPain?.(0.9);
    }
  }

  // The killing wound keeps going: a penetrating kill blows out the far side (a headshot sprays out the back of
  // the skull), blood kicks back out of the entry toward whoever did it, and the wound pumps a few dying spurts
  // (w.spurt, in _woundFx). Before this an arrow headshot showed little more than the death burst's mist.
  _killSpray(wound, hit, surf, type, dir, power) {
    const g = this.gore, p = surf.point, n = surf.normal;
    const head = hit.zone === 'skull' || hit.part === 'head';
    if (type === 'arrow' || type === 'stab') {
      const exit = p.clone().addScaledVector(dir, (hit.capsule?.r ?? 0.1) * 2 + 0.02);
      const out = dir.clone().setY(dir.y + 0.12).normalize();
      g.spray(exit, out, { count: head ? 110 : 70, speed: 5 + 2 * power, spread: 0.2, size: 0.013 });
      bloodStreams(g, exit, out, head ? 5 : 3, power, 0.3);
      g.puff(exit, out, { count: head ? 7 : 4, size: 0.12, speed: 3.5, alpha: 0.5, life: 0.5 });
    }
    const back = n.clone().addScaledVector(dir, -0.6).normalize();
    g.spray(p, back, { count: head ? 60 : 35, speed: 2.6 + 1.5 * power, spread: 0.3, size: 0.012, upBias: 0.25 });
    bloodStreams(g, p, back, head ? 3 : 2, power, 0.35);
    if (wound) wound.spurt = { left: head ? (rand(6, 9.99) | 0) : (rand(4, 6.99) | 0), t: rand(0.12, 0.25), str: 1 };
  }

  _impactBlood(surf, type, dir, edge, power, sev, hit, force = 1) {
    const g = this.gore;
    const p = surf.point, n = surf.normal;
    const pres = this.alive ? 0.5 + 0.5 * clamp01(this.blood / BLOOD_MAX) : 0.25;
    const amt = (0.35 + 0.65 * power) * pres * (0.6 + sev);
    if (type === 'blunt') { bluntBurst(g, p, n, dir, amt * force, power, hit.zone === 'skull'); return; }
    if (type === 'slash') {
      const e = edge ?? dir;
      // cast-off along the sweep + spatter out of the cut
      g.spray(p, _v2.copy(e).multiplyScalar(0.8).addScaledVector(n, 0.6).normalize(), { count: Math.round(15 + 45 * amt), speed: 1.3 + 2 * power, spread: 0.3, size: 0.008 });
      g.spray(p, n, { count: Math.round(8 + 20 * amt), speed: 0.8 + 1 * power, spread: 0.45, size: 0.006 });
      g.puff(p, _v2.copy(e).add(n).normalize(), { count: Math.round(2 + 4 * amt), size: 0.14, speed: 1.4, alpha: 0.35 });
    } else if (type === 'stab') {
      g.spray(p, _v2.copy(dir).negate().addScaledVector(n, 0.8).normalize(), { count: Math.round(12 + 35 * amt), speed: 1 + 1.6 * power, spread: 0.35, size: 0.008 });
      g.puff(p, n, { count: Math.round(2 + 3 * amt), size: 0.12, speed: 1, alpha: 0.35 });
      if (power > 0.55 && (hit.part === 'torso' || hit.part === 'abdomen' || hit.part === 'neck' || hit.zone === 'thigh')) {
        // blade punches out the far side: exit spray along the thrust
        const exit = _v3.copy(p).addScaledVector(dir, hit.capsule.r * 1.9);
        g.spray(exit, dir, { count: Math.round(15 + 30 * amt), speed: 1.6 + 2 * power, spread: 0.25, size: 0.009 });
        g.puff(exit, dir, { count: 3, size: 0.16, speed: 1.6, alpha: 0.35 });
      }
    } else {
      g.spray(p, _v2.copy(dir).negate().addScaledVector(n, 1).normalize(), { count: Math.round(8 + 20 * amt), speed: 0.8 + 1.3 * power, spread: 0.35, size: 0.006 });
      g.puff(p, n, { count: 2, size: 0.1, speed: 0.9, alpha: 0.3 });
    }
    // solid hits throw a high, wide burst out of the wound on top of the directional spray
    if (sev > 0.25 && type !== 'arrow') {
      g.spray(p, _v2.copy(n).addScaledVector(dir, -0.3).normalize(), { count: Math.round(10 + 30 * amt), speed: 2.2 + 2.2 * power, spread: 0.55, size: 0.011, upBias: 0.55 });
    }
  }

  _woundVisual(wound, surf, type, dir, edge, power, hit, snap) {
    const W = 1.3; // wound size exaggeration
    const g = this.gore;
    const n = surf.normal.clone();
    const p = surf.point.clone();
    const small = hit.part === 'hand' || hit.part === 'foot' || hit.part === 'neck' ? 0.7 : hit.part === 'head' ? 0.8 : 1;
    // decal axes
    let yAxis;
    if (type === 'slash') yAxis = (edge ?? dir).clone();
    else if (edge) yAxis = edge.clone();
    else yAxis = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1));
    yAxis.addScaledVector(n, -yAxis.dot(n));
    if (yAxis.lengthSq() < 1e-6) yAxis.set(0, 1, 0).addScaledVector(n, -n.y);
    yAxis.normalize();
    const xAxis = new THREE.Vector3().crossVectors(yAxis, n);

    const anchor = new THREE.Object3D();
    anchor.name = 'wound';
    anchor.position.copy(p);
    anchor.quaternion.setFromRotationMatrix(_m1.makeBasis(xAxis, yAxis, n));
    anchor.updateMatrixWorld(true);
    const inv = anchor.matrixWorld.clone().invert();
    const addDecal = (geo, mat, order) => {
      if (!geo) return null;
      geo.applyMatrix4(inv);
      geo.computeBoundingSphere();
      const m = new THREE.Mesh(geo, mat);
      m.renderOrder = order;
      m.receiveShadow = true;
      m.userData.decal = true;
      anchor.add(m);
      this.decalGeos.push(geo);
      return m;
    };

    // body spatter around the wound, thrown along the blood's travel
    const sprayDir = (type === 'slash' ? (edge ?? dir) : dir.clone().negate()).clone();
    const ss = (type === 'arrow' ? 0.13 : 0.2 + 0.12 * power) * small * 1.65;
    if (type === 'blunt') addDecal(projectDecal(snap, p, n, yAxis, ss * 1.6, ss * 1.6, 0.14, 0.002), g.materials.spatterBurst, 3); // a ring, not a line
    else addDecal(projectDecal(snap, p, n, sprayDir, ss, ss, 0.12, 0.002), g.materials.splatter, 3);

    // the wound itself
    let geo;
    if (type === 'slash') {
      const len = (0.1 + 0.16 * power) * small * W, wid = (0.035 + 0.025 * power) * small * W * 1.08;
      geo = projectDecal(snap, p, n, yAxis, wid, len, 0.1, 0.0035);
      addDecal(geo, g.materials.slash[(Math.random() * 2) | 0], 5);
    } else if (type === 'stab') {
      const s = (0.045 + 0.02 * power) * small * W;
      geo = projectDecal(snap, p, n, yAxis, s, s, 0.08, 0.0035);
      addDecal(geo, g.materials.stab, 5);
    } else if (type === 'blunt') {
      // bludgeoned, not cut: a big swollen purple-red bruise, the skin over it burst in a ragged star round a pulped
      // centre; a skull caved in by a heavy blow is a dented crater with bone showing. Thrown hammers (force) go bigger.
      const pick = (a) => a[(Math.random() * a.length) | 0];
      const heavy = 0.8 + 0.25 * Math.min(wound.force ?? 1, 2.5);
      const crushed = hit.zone === 'skull' && (wound.organ === 'skull' || (wound.organ === undefined && power > 0.7) || (wound.force ?? 1) > 1.5);
      const bs = (0.17 + 0.1 * power) * small * W * heavy * (wound.organ === 'chest' ? 1.3 : 1);
      addDecal(projectDecal(snap, p, n, yAxis, bs, bs * rand(0.85, 1.1), 0.16, 0.0025), pick(g.materials.bruise), 2);
      if (crushed) {
        const s = (0.1 + 0.05 * power) * W * heavy;
        geo = projectDecal(snap, p, n, yAxis, s, s, 0.14, 0.0035);
        addDecal(geo, pick(g.materials.crush), 5);
      } else {
        const s = (0.07 + 0.045 * power) * small * W * heavy * (wound.organ === 'chest' ? 1.2 : 1);
        geo = projectDecal(snap, p, n, yAxis, s * rand(0.85, 1.15), s, 0.1, 0.0035);
        addDecal(geo, pick(g.materials.burst), 5);
      }
    } else {
      const s = 0.038 * small * 1.2;
      geo = projectDecal(snap, p, n, yAxis, s, s, 0.06, 0.0035);
      addDecal(geo, g.materials.arrow, 5);
    }

    // blood running down from the wound (grows over time while it bleeds)
    const down = new THREE.Vector3(0, -1, 0).addScaledVector(n, n.y);
    // (a bludgeon wound seeps: thin, slow runs out of the split rather than a gush)
    const nStreaks = this.wounds.length > 40 ? 0 : type === 'slash' ? (power > 0.5 ? 3 : 2) : type === 'stab' ? 3 : type === 'blunt' ? ((wound.force ?? 1) > 1.5 ? 3 : 2) : 2;
    if (down.length() > 0.35) {
      down.normalize();
      const side = new THREE.Vector3().crossVectors(down, n);
      for (let i = 0; i < nStreaks; i++) {
        const len = rand(0.18, 0.42) * (type === 'arrow' ? 0.8 : 1) * (hit.part === 'head' ? 0.7 : 1);
        const blunt = type === 'blunt';
        const wid = blunt ? rand(0.018, 0.03) : rand(0.026, 0.042);
        const start = p.clone().addScaledVector(side, (type === 'slash' ? rand(-0.4, 0.4) * 0.12 : blunt ? rand(-0.05, 0.05) : rand(-0.01, 0.01)) * small);
        const c = start.clone().addScaledVector(down, len / 2 - 0.006);
        const mat = g.makeStreakMaterial();
        Gore.setStreakProgress(mat, 0.02);
        const sg = projectDecal(snap, c, n, down.clone().negate(), wid, len, 0.12, 0.003);
        if (!sg) { mat.map.dispose(); mat.dispose(); continue; }
        addDecal(sg, mat, 4);
        this.ownedMaterials.push(mat);
        const tip = start.clone().addScaledVector(down, len * 0.92).applyMatrix4(inv);
        wound.streaks.push({ mat, p: 0.02, speed: blunt ? rand(0.04, 0.08) : rand(0.08, 0.16), tip });
      }
    }

    hit.bone.attach(anchor);
    wound.anchor = anchor;
  }

  _embedArrow(arrow, surf, dir, power, bone) {
    // arrow origin is the arrowhead base, tip 0.06 ahead along +Z
    const depth = 0.12 + 0.08 * power;
    const d = dir.clone();
    d.x += rand(-0.03, 0.03); d.y += rand(-0.03, 0.03); d.z += rand(-0.03, 0.03);
    d.normalize();
    arrow.removeFromParent();
    arrow.position.copy(surf.point).addScaledVector(d, depth - 0.06);
    arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
    arrow.scale.set(1, 1, 1);
    arrow.updateMatrixWorld(true);
    bone.attach(arrow);
    arrow.userData.embeddedIn = this;
  }

  // --- debug / colliders -----------------------------------------------------------------------
  debugState() {
    return {
      alive: this.alive,
      cause: this.cause ?? null,
      blood: +this.blood.toFixed(3),
      trauma: +this.trauma.toFixed(1),
      shock: +this.shock.toFixed(2),
      weakness: +this.weakness.toFixed(2),
      bleedRate: +(this.bleedRate ?? 0).toFixed(4),
      hits: this.hits,
      wounds: this.wounds.map((w) => ({
        type: w.type, part: w.part, zone: w.zone, organ: w.organ, arterial: w.arterial, plugged: w.plugged,
        trauma: +w.trauma.toFixed(1), bleed0: +w.bleed0.toFixed(4), rate: +w.rate.toFixed(4), age: +w.age.toFixed(1),
      })),
    };
  }

  colliders(out) {
    if (this.lifted || this.air) return;
    if (this.alive) { out.push({ x: this.position.x, z: this.position.z, r: 0.32, owner: this }); return; }
    for (const [n, r] of [['Hips', 0.26], ['Chest', 0.24], ['Head', 0.18]]) {
      const b = this.bones[n];
      if (!b) continue;
      _v1.setFromMatrixPosition(b.matrixWorld);
      out.push({ x: _v1.x, z: _v1.z, r, owner: this });
    }
  }

  // --- corpse removal ------------------------------------------------------------------------
  startFade() {
    if (this.fading) return;
    this.fading = true;
    this.fadeT = 0;
    this.fadeMats = [];
    const swap = (o) => {
      if (!o.isMesh && !o.isPoints) return;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      const clones = mats.map((m) => { const c = fadeCopy(m); this.fadeMats.push([c, m.opacity ?? 1]); return c; });
      o.material = Array.isArray(o.material) ? clones : clones[0];
      o.castShadow = false;
    };
    this.root.traverse(swap);
    if (this.keepWeapon !== this.sword) this.sword.traverse(swap); // (keepWeapon: already sinking away on its own)
    if (this.keepWeapon !== this.bow.group) this.bow.group.traverse(swap);
    this.nocked.visible = false;
  }
  _updateFade(dt) {
    this.fadeT += dt;
    const k = clamp01(1 - this.fadeT / FADE_TIME);
    for (const [m, o] of this.fadeMats) m.opacity = o * k;
    if (k <= 0) this.dispose();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stains.dispose();
    if (this.keepWeapon !== this.sword) forgetStainable(this.sword);
    this.root.removeFromParent();
    if (this.keepWeapon !== this.sword) this.sword.removeFromParent();
    if (this.keepWeapon !== this.bow.group) this.bow.group.removeFromParent();
    for (const m of [this.strayIn?.mesh, this.sword2]) if (m && m !== this.keepWeapon) { m.removeFromParent(); forgetStainable(m); }
    this.strayIn = null; this.sword2 = null;
    this.nocked.removeFromParent();
    for (const [m] of this.fadeMats ?? []) m.dispose();
    for (const m of this.ownedMaterials) { m.map?.dispose(); m.dispose(); }
    for (const g of this.decalGeos) g.dispose();
    this.pools = []; // the blood stays on the ground (the gore system owns it until the field is reset)
    for (const m of this.materialsToDispose ?? []) m.dispose();
  }
}

// ---------------------------------------------------------------------------------------------
export class EnemyManager {
  constructor(scene, world, audio) {
    this.scene = scene;
    this.world = world;
    this.audio = audio ?? null;
    this.gore = new Gore(scene, world, this.audio);
    this.gibs = new Gibs(scene, world, this.gore, this.audio);
    this._enemies = [];
    this._colliders = [];
    this.frame = 0;
    this.listener = new THREE.Vector3();
    this.respawnT = -1;
    this.spawnPoint = SPAWN.clone();
    this.partySize = 1;
    this.player = null;        // set by main: enemies attack it
    this.time = 0;
    this.lastAttackT = -10;
    this.lastShotT = -10;
    this.arrows = null;        // set by main: enemy archers shoot through it
    this.graceT = 0;           // no attacks for a moment after the player respawns
    this.engageT = 0;
    this.wave = 0;
    this.kills = 0;
    this.wavesOff = false;     // the dev sim turns waves off
    this.waveQueue = [];       // { t, pos, squad, archer } still to arrive
    this.nextWaveT = -1;
    this.waveAngle = 0;        // direction (from the player) the current wave came from
    // modes: 'fight' (everyone against you) or 'war' (red against blue; you join a side or watch)
    this.mode = 'fight';
    this.playerSide = 'spectate';            // war only: 'red' | 'blue' | 'spectate'
    this.factionSize = { red: 6, blue: 6 };
    this.skill = { red: 'weak', blue: 'weak', fight: 'weak' }; // brains: each side in a war, and whoever you fight normally
    this.lost = { red: 0, blue: 0 };
    this.factionT = { red: -1, blue: -1 };
    this.lastShot = {};
    this.arena = new THREE.Vector3(0, 0, -6);  // where the two sides meet
    this.warAngle = Math.PI / 2;               // red comes from this side of the arena, blue from the opposite
    this.onClash = null;                       // set by main: sparks for blade-on-blade between enemies
    this.healFx = new HealFx(scene);           // green motes over anyone being seen to
    this.groups = [];                          // faction war: each side fights in groups (see _commandWar)
    this.armies = {};                          // faction war: each side's style of fighting
    this.result = null;                        // faction war: { winner: 'red' | 'blue' | null, t } once one side is gone
    this.battleT = 0;
  }

  // Is the player someone this enemy should fight?
  playerHostileTo(e) {
    const p = this.player;
    if (!p || p.ghost) return false;
    return this.mode !== 'war' || (this.playerSide !== 'spectate' && this.playerSide !== e.faction);
  }
  // Someone else's fighter online (multiplayer.js RemotePlayer): fair game for this enemy?
  remoteHostileTo(e, r) {
    if (this.mode === 'pvp') return false;
    return this.mode !== 'war' || (!!r.side && r.side !== 'spectate' && r.side !== e.faction);
  }
  rallyPoint(e) {
    if (this.mode !== 'war') return this.spawnPoint;
    const a = this.warAngle + (e.faction === 'red' ? 0 : Math.PI);
    return _v4.set(this.arena.x + Math.sin(a) * 9, 0, this.arena.z + Math.cos(a) * 9);
  }

  // Wipe the field and start over in the current mode (menu changes).
  reset() {
    for (const e of [...this._enemies]) { e.alive = false; e.dispose(); }
    this._enemies.length = 0;
    for (const f of this.floorSwords ?? []) { f.obj.removeFromParent(); forgetStainable(f.obj); }
    this.floorSwords = [];
    this.waveQueue.length = 0;
    this.nextWaveT = -1; this.factionT = { red: -1, blue: -1 };
    this.wave = 0; this.kills = 0; this.lost = { red: 0, blue: 0 };
    this.lastShot = {};
    this.groups = []; this.armies = {}; this.result = null; this.battleT = 0;
    // the blood stays (only a page reload clears the field)
    if (this.mode === 'pvp' || this.puppet) return; // online duel: just the players; off the host: its enemies are copies
    if (this.mode === 'war') { this.spawnFactionWave('red', true); this.spawnFactionWave('blue', true); }
    else this.spawnWave();
    this._spawnQueued(0);
  }
  // Which brain a fighter of this side gets: per side in a faction war, one setting for normal fights.
  skillFor(faction) { return this.mode === 'war' ? this.skill[faction] ?? 'weak' : this.skill.fight; }
  // key: 'red' | 'blue' | 'fight'. Takes effect at once (everyone on that side still standing changes how they think).
  setSkill(key, level) {
    this.skill[key] = level === 'strong' ? 'strong' : 'weak';
    const war = this.mode === 'war';
    if (war ? key === 'fight' : key !== 'fight') return;
    for (const e of this._enemies) if (e.alive && (!war || e.faction === key)) e.setBrain(this.skill[key]);
  }
  setFactionSize(f, n) {
    this.factionSize[f] = THREE.MathUtils.clamp(Math.round(n), 0, MAX_PARTY);
    if (this.mode !== 'war' || this.result) return;
    const alive = this._enemies.filter((e) => e.alive && e.faction === f).length + this.waveQueue.filter((q) => q.faction === f).length;
    if (alive < this.factionSize[f]) this.spawnFactionWave(f, false, this.factionSize[f] - alive);
  }

  // A side's army in a faction war, from its end of the arena: groups with jobs (see ARMY_STYLES). Later additions
  // (the menu count raised mid-battle) march in from further back as a reserve.
  spawnFactionWave(f, first = false, n = this.factionSize[f]) {
    if (!n) return;
    this.wave++;
    if (first || !this.armies[f]) {
      const style = n <= 3 ? 'skirmish' : pick(['warband', 'archers', 'shock', 'wall']);
      this.armies[f] = { style, label: ARMY_STYLES[style].label };
    }
    const base = this.warAngle + (f === 'red' ? 0 : Math.PI), A = this.arena;
    const out = new THREE.Vector3(Math.sin(base), 0, Math.cos(base)), perp = new THREE.Vector3(out.z, 0, -out.x);
    const plan = first ? this._planArmy(this.armies[f].style, n) : [{ doctrine: 'reserve', n }];
    const lines = plan.filter((g) => g.doctrine === 'line').length;
    let li = 0, flankSide = Math.random() < 0.5 ? 1 : -1, t = 0;
    for (const p of plan) {
      // where the group forms up: lines abreast in front, bows behind them, the reserve at the back, a flanking
      // party off to one side
      let r = 12, side = 0;
      if (p.doctrine === 'line') { side = (li++ - (lines - 1) / 2) * 7.5; }
      else if (p.doctrine === 'archers') r = 17.5;
      else if (p.doctrine === 'reserve') r = first ? 21 : 27;
      else if (p.doctrine === 'flank') { r = 13; side = flankSide * 11; }
      const home = new THREE.Vector3(A.x, 0, A.z).addScaledVector(out, r).addScaledVector(perp, side);
      const g = { faction: f, doctrine: p.doctrine, members: [], home, anchor: null, engaged: false, side: flankSide, initial: p.n, archers: p.doctrine === 'archers' };
      this.groups.push(g);
      const toward = out.clone().negate();
      for (let k = 0; k < p.n; k++) {
        const pos = formationSlot(home, toward, k, p.n, p.doctrine === 'archers' ? 2.4 : 1.7);
        const archer = p.doctrine === 'archers' || (p.archerPrefs ?? 0) > k;
        this.waveQueue.push({ t: first ? t * 0.04 : t * 0.3, pos, group: g, archer, fade: true, faction: f, squad: k % 3 });
        t++;
      }
    }
    this.waveQueue.sort((x, y) => x.t - y.t);
  }

  // How a side of n splits into groups for its style. Lines are at most 6 strong (two or three lines abreast in a
  // big army); every army of 4+ has some bows.
  _planArmy(style, n) {
    if (n <= 3) return [{ doctrine: 'line', n, archerPrefs: n === 3 ? 1 : 0 }];
    const S = ARMY_STYLES[style];
    let a = Math.max(1, Math.round(n * S.archers));
    let r = n >= 7 ? Math.round(n * S.reserve) : 0;
    let fl = n >= 6 ? Math.round(n * S.flank) : 0;
    if (fl === 1) fl = 0;
    let line = n - a - r - fl;
    while (line < 2) { if (r) r--; else if (fl) fl = 0; else a--; line = n - a - r - fl; }
    const out = [];
    const split = (doctrine, count, max) => {
      const k = Math.ceil(count / max);
      for (let i = 0; i < k; i++) { const m = Math.round(count * (i + 1) / k) - Math.round(count * i / k); if (m) out.push({ doctrine, n: m }); }
    };
    split('line', line, 6);
    if (a) split('archers', a, 6);
    if (fl) out.push({ doctrine: 'flank', n: fl });
    if (r) out.push({ doctrine: 'reserve', n: r });
    return out;
  }

  // Faction war is fought to the end: no one comes back. Once a side has nobody left standing (counting you, if you
  // joined it), the other side has won.
  _checkWar() {
    if (this.result || this.waveQueue.length) return;
    const pl = this.player;
    const standing = (f) => this._enemies.filter((e) => e.alive && e.faction === f).length
      + (pl && !pl.ghost && pl.state !== 'dead' && this.playerSide === f ? 1 : 0)
      + (this.extraFoes ?? []).filter((r) => r.alive && r.side === f).length;
    const r = standing('red'), b = standing('blue');
    if (r && b) return;
    if (!this._enemies.length && !(pl && !pl.ghost)) return; // nothing spawned yet
    this.result = { winner: r ? 'red' : b ? 'blue' : null, t: this.time, left: r || b };
    for (const e of this._enemies) if (e.alive) { e.foe = null; e.ai.care && this.endCare(e, false); e.cheerCD = rand(0.3, 1.5); }
  }

  async init() {
    const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
    this.template = gltf.scene;
    this.template.getObjectByName('Backpack')?.removeFromParent();
    this.clips = {};
    for (const clip of gltf.animations) this.clips[clip.name.split('|').pop()] = clip;

    // Normalise height (measured in the guard pose, like the player).
    const probe = SkeletonUtils.clone(this.template);
    const mixer = new THREE.AnimationMixer(probe);
    mixer.clipAction(this.clips.Idle_Sword).play();
    mixer.update(0);
    probe.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(probe, true);
    this.modelScale = TARGET_HEIGHT / (box.max.y - box.min.y);
    probe.scale.multiplyScalar(this.modelScale);
    probe.updateMatrixWorld(true);
    box.setFromObject(probe, true);
    this.modelY = -box.min.y;

    this.reset();
  }

  // A fresh party. The first walks in from the spawn point; later ones arrive out of the distance from a new direction,
  // a few at a time, split into squads (1 for small parties, up to 3) that come in from slightly different angles.
  spawnWave(n = this.partySize) {
    this.wave++;
    const P = this.listener;
    const first = this.wave === 1;
    let base;
    if (first) base = Math.atan2(this.spawnPoint.x - P.x, this.spawnPoint.z - P.z);
    else {
      // somewhere they didn't just come from, ideally not straight in front of you
      base = this.waveAngle + rand(1.4, Math.PI * 2 - 1.4);
    }
    this.waveAngle = base;
    const squads = n <= 3 ? 1 : n <= 7 ? 2 : 3;
    const archers = n >= 4 ? Math.max(1, Math.round(n * 0.22)) : 0;
    const order = [...Array(n).keys()].sort(() => Math.random() - 0.5);
    const archerSet = new Set(order.slice(0, archers));
    const perSquad = Array(squads).fill(0);
    // where each squad turns up (later waves): not always out at the walls — sometimes in the middle of the yard, a
    // short way off, or partway in, so there's no long walk to find them
    const style = Array.from({ length: squads }, () => pickStyle());
    for (let i = 0; i < n; i++) {
      const squad = i % squads, k = perSquad[squad]++;
      let pos;
      if (first && n <= 3) {
        const off = (i - (n - 1) / 2) * 2.2;
        pos = new THREE.Vector3(this.spawnPoint.x + off, 0, this.spawnPoint.z - (i % 2) * 1.6 - Math.abs(off) * 0.25);
      } else if (!first && style[squad] !== 'edge') {
        const a = base + SQUAD_OFFSETS[squad] * 0.45;
        const c = (style[squad].c ??= this._spawnSpot(P, style[squad], a));
        const ka = k * 2.39996 + squad, kr = k ? 1.6 + 0.5 * Math.sqrt(k) : 0; // (a loose knot round the spot)
        pos = new THREE.Vector3(c.x + Math.sin(ka) * kr, 0, c.z + Math.cos(ka) * kr);
      } else {
        const a = base + SQUAD_OFFSETS[squad] * 0.45 + (k - 1.5) * 0.09;
        const r = (first ? Math.max(12, Math.hypot(this.spawnPoint.x - P.x, this.spawnPoint.z - P.z)) : SPAWN_R) + (k % 3) * 1.8;
        pos = new THREE.Vector3(P.x + Math.sin(a) * r, 0, P.z + Math.cos(a) * r);
      }
      this.waveQueue.push({ t: first ? i * 0.05 : i * 0.32, pos, squad, archer: archerSet.has(i), fade: !first || n > 3 });
    }
  }

  // A clear spot for a squad to fade in at: 'near' (a short way off you, in the open), 'mid' (partway out), 'centre'
  // (the middle of the yard). Never right on top of you, never in a tree or a wall.
  _spawnSpot(P, style, a) {
    const H = (this.world.bounds?.half ?? 27) - 2, cols = this.world.colliders ?? [];
    const ok = (x, z) => Math.max(Math.abs(x), Math.abs(z)) < H && Math.hypot(x - P.x, z - P.z) > SPAWN_NEAR_MIN
      && cols.every((c) => Math.hypot(c.x - x, c.z - z) > c.r + 1.6)
      && this._enemies.every((e) => !e.alive || Math.hypot(e.position.x - x, e.position.z - z) > 3);
    for (let i = 0; i < 40; i++) {
      let x, z;
      const b = a + rand(-0.9, 0.9) * (1 + i / 20);
      if (style.kind === 'centre') { const r = rand(0, 7 + i * 0.2), t = rand(0, Math.PI * 2); x = Math.sin(t) * r; z = Math.cos(t) * r; }
      else { const r = style.kind === 'near' ? rand(8, 12) : rand(13, 19); x = P.x + Math.sin(b) * r; z = P.z + Math.cos(b) * r; }
      if (ok(x, z)) return { x, z };
    }
    return { x: P.x + Math.sin(a) * 14, z: P.z + Math.cos(a) * 14 }; // (spawn() confines it to the yard)
  }

  _spawnQueued(dt) {
    for (const q of this.waveQueue) q.t -= dt;
    while (this.waveQueue.length && this.waveQueue[0].t <= 0) {
      const q = this.waveQueue.shift();
      const e = this.spawn(q.pos, q.faction ?? 'red');
      e.ai.squad = q.squad;
      e.ai.archerPref = q.archer;
      e.ai.pointBlank = Math.random() < (q.archer ? 0.4 : 0.12); // some shoot close up instead of drawing a sword
      e.setBrain(this.skillFor(e.faction));
      if (q.group) { e.ai.group = q.group; q.group.members.push(e); }
      if (q.fade) e.beginSpawnIn();
    }
  }

  // Next wave: once only a couple are left standing (none, for a party of 1-2), the next starts arriving.
  _updateWaves(dt) {
    if (this.wavesOff || !this.template || this.mode === 'pvp' || this.puppet) return;
    this._spawnQueued(dt);
    if (this.mode === 'war') { this._checkWar(); return; } // fought to the end: no more waves
    if (this.waveQueue.length) return;
    const alive = this.aliveCount;
    const n = this.partySize;
    const threshold = n <= 2 ? 0 : Math.min(3, Math.max(1, Math.round(n * 0.2)));
    if (this.nextWaveT < 0 && alive <= threshold) this.nextWaveT = alive === 0 ? 4 : 1.2;
    if (this.nextWaveT >= 0) {
      this.nextWaveT -= dt;
      if (this.nextWaveT < 0) this.spawnWave();
    }
  }

  engagedCount(foe = this.player) {
    let n = 0;
    for (const e of this._enemies) if (e.alive && e.foe === foe && (e.ai.role === 'melee' || (e.ai.role === 'reserve' && e.ai.pressed))) n++;
    return n;
  }
  get aliveCount() { return this._enemies.filter((e) => e.alive).length; }

  // Changing the party mid-fight adds fighters straight away; a smaller party takes effect next wave.
  setPartySize(n) {
    this.partySize = THREE.MathUtils.clamp(Math.round(n), 1, MAX_PARTY);
    const alive = this.aliveCount;
    if (alive > 0 && alive < this.partySize) {
      const extra = this.partySize - alive;
      for (let i = 0; i < extra; i++) {
        const a = Math.atan2(this.spawnPoint.x - this.listener.x, this.spawnPoint.z - this.listener.z) + (i - (extra - 1) / 2) * 0.5;
        const r = Math.max(9, Math.hypot(this.spawnPoint.x - this.listener.x, this.spawnPoint.z - this.listener.z));
        this.spawn(new THREE.Vector3(this.listener.x + Math.sin(a) * r, 0, this.listener.z + Math.cos(a) * r));
      }
    }
  }

  // Only one swing starts at a time, with a beat between them, so a group fight stays readable.
  // punish: the player has left an opening; the beat is shorter.
  // (per target: one swing at any one fighter at a time, with a beat between)
  canAttack(e, punish = false) {
    const f = e.foe;
    if (!f || !e._foeAlive()) return false;
    if (f === this.player && this.graceT > 0) return false;
    if (f === this.player && f.state === 'down' && f.stateTime < DOWN_GRACE) return false; // a moment to start getting up
    if (e.ai.riposte) return true;
    const pair = punish && f === this.player && this.isPunisher(e); // someone on his knees: the nearest two may both go in
    const own = !!e.tac && f.lastAttackedBy === e; // (the strong's own next blow in a combo: no waiting on itself)
    if (this.time - (f.lastAttackedT ?? -10) < (own ? 0.05 : pair ? 0.25 : punish ? 0.35 : 0.85)) return false;
    for (const o of this._enemies) {
      if (o !== e && o.alive && o.foe === f && o.attack && (o.attack.u < o.attack.active[1] || o.attack.hold) && !(pair && this.isPunisher(o))) return false;
    }
    return true;
  }
  // ---- thrown spears / hammers (Enemy._startThrow): flown and hit-tested by spear.js / hammer.js ----
  thrownSys(e) {
    this._thrownEmit ??= (n, d) => { if (THROWN_SOUNDS.has(n)) this.player?.onEvent?.(n, d); }; // just the sounds
    return { scene: this.scene, world: this.world, enemies: this, owner: e, player: this.player, emit: this._thrownEmit };
  }
  addThrown(obj, owner, kind) {
    const T = (this.thrown ??= []);
    T.push({ obj, owner, kind });
    if (T.length > MAX_THROWN) { // the oldest one lying loose: nobody fetches it any more, it sinks away in a while
      const i = T.findIndex((t) => !t.sinking && (t.obj.mode === 'ground' || (t.obj.mode === 'wall' && !t.obj.victims?.length)));
      if (i >= 0) { const t = T.splice(i, 1)[0]; t.obj.gone = true; this.discardWeapon(t.obj.mesh, { wall: t.obj.mode === 'wall' }); }
    }
  }
  removeThrown(obj) { if (this.thrown) this.thrown = this.thrown.filter((t) => t.obj !== obj); }
  updateThrown(dt) {
    const T = this.thrown;
    if (!T?.length) return;
    for (const t of T) {
      if (t.obj.gone || t.sinking) continue;
      if ((!t.owner?.alive || t.owner.gone) && this._ownerlessThrown(t, dt)) continue;
      t.obj.update(dt);
      // flown out over the walls: back in the thrower's hand once their hands are free (gone for good if they're dead)
      const o = t.obj, g = t.kind === 'spear' ? o.pose().grip : o.grip(_v4);
      if (!this.world.outside?.(g)) continue;
      if (!t.owner?.alive || t.owner.gone) { o.gone = true; this.discardWeapon(o.mesh, { wait: 0 }); }
      else if (!t.owner.attack && !t.owner.roll && !t.owner.down) t.owner._grabThrown({ obj: o, kind: t.kind });
    }
    if (T.some((t) => t.obj.gone)) this.thrown = T.filter((t) => !t.obj.gone);
  }
  // A thrown weapon whose thrower is dead: nobody comes for it. In someone alive, or with bodies nailed up on it: it
  // stays. In a corpse: it goes as the corpse fades. Loose (ground, wall, tree): LITTER_WAIT seconds, then it sinks
  // away. True once it's been handed over (it's no longer updated; `gone` when it has sunk).
  _ownerlessThrown(t, dt) {
    const o = t.obj;
    if (o.mode === 'flight' || o.held) return false;
    if (o.mode === 'body') {
      const host = o.host?.enemy;
      if (!host || host.alive || !host.gone || host.gibbed) return false; // (no host / blown apart: it falls out onto the ground in update)
      o.socket?.removeFromParent(); o.socket = null; o.host = null; o.victims = [];
      this._sinkThrown(t, true);
      return true;
    }
    if (o.victims?.length) { t.nailed = o.victims.every((v) => !v.enemy.alive); return false; }
    if (this._enemies.some((e) => e.alive && e.ai.fetch?.obj === o)) return false;
    // (the bodies nailed up on it have faded: it goes with them)
    if (!t.nailed && (t.restT = (t.restT ?? 0) + dt) < LITTER_WAIT) return false;
    this._sinkThrown(t, o.mode === 'wall');
    return true;
  }
  _sinkThrown(t, wall) {
    t.sinking = true; // (still listed while it sinks, so a client sees it go; dropped from the list once it's gone)
    this.discardWeapon(t.obj.mesh, { wall, wait: 0, onDone: () => { t.obj.gone = true; } });
  }

  // ---- weapons the dead leave lying about (Enemy._discardDrop, _ownerlessThrown; a gibbed fighter's: gibs.js) ----
  // Each lies there `wait` seconds, then sinks into the ground fading as it goes (fades in place if it's stuck in a
  // wall) and is taken out of the scene. Enemies' weapons only: the player's lost ones never come through here.
  discardWeapon(obj, { wall = false, wait = LITTER_WAIT, onDone = null } = {}) {
    const L = (this.litter ??= []);
    if (!obj || L.some((l) => l.obj === obj)) return;
    L.push({ obj, wall, wait, onDone, t: 0, mats: null, done: false });
  }
  _updateLitter(dt) {
    const L = this.litter;
    if (!L?.length) return;
    for (const l of L) {
      const o = l.obj;
      if (l.wait > 0) { l.wait -= dt; continue; }
      if (!l.mats) this._litterStart(l);
      l.t += dt;
      const k = clamp01(l.t / LITTER_SINK);
      for (const [m, op] of l.mats) m.opacity = op * (1 - k);
      if (!l.wall) { o.position.y = l.y0 - LITTER_DEPTH * k; o.updateMatrixWorld(true); }
      if (k >= 1) this._litterEnd(l);
    }
    if (L.some((l) => l.done)) this.litter = L.filter((l) => !l.done);
  }
  _litterStart(l) {
    const o = l.obj, own = weaponOwn(o), mine = new Set(own.mats), seen = new Map();
    l.y0 = o.position.y;
    l.mats = [];
    l.geos = own.geos;
    // fade its own materials directly; anything shared (a fallback model's) is cloned for it (all freed at the end)
    const fade = (m) => {
      if (seen.has(m)) return seen.get(m);
      const f = mine.has(m) ? m : m.clone();
      if (!f.transparent) { f.alphaHash = true; f.needsUpdate = true; } // (dithered, like bodies: gibs.js fadeCopy)
      l.mats.push([f, f.opacity ?? 1]);
      seen.set(m, f);
      return f;
    };
    o.traverse((c) => {
      if (!c.material) return;
      c.castShadow = false;
      c.material = Array.isArray(c.material) ? c.material.map(fade) : fade(c.material);
    });
  }
  _litterEnd(l) {
    const o = l.obj;
    o.removeFromParent();
    forgetStainable(o);
    for (const [m] of l.mats) m.dispose();
    for (const g of l.geos) g.dispose(); // (the bow string's line; mesh geometry is shared with the loaded model: kept)
    l.done = true;
    l.onDone?.();
  }
  // One throw wound up at a target at a time, a few seconds apart (closer together at someone on his knees).
  canThrow(e) {
    const f = e.foe;
    if (!f || !e._foeAlive() || (f === this.player && this.graceT > 0)) return false;
    if (this.time - (f.lastThrownAtT ?? -10) < (e._foeLow() ? THROW_GAP_LOW : THROW_GAP)) return false;
    for (const o of this._enemies) if (o !== e && o.alive && o.foe === f && o.attack?.kind === 'throw' && !o.attack.released) return false;
    return true;
  }
  // The player on his knees (seeing to his wounds) or lying on the ground: the nearest one or two (hammers first)
  // drop everything and go for him (Enemy ai.punish). Recomputed once a frame.
  isPunisher(e) {
    if (this._punishFrame !== this.frame) { this._punishFrame = this.frame; this._pickPunishers(); }
    return !!this.punishers?.has(e);
  }
  _pickPunishers() {
    const set = (this.punishers ??= new Set());
    set.clear();
    const p = this.player;
    if (!p || p.state === 'dead' || p.ghost) return;
    const kneeling = p.state === 'bandage', lying = p.state === 'down';
    if (!kneeling && !lying) return;
    const c = [];
    for (const e of this._enemies) {
      if (!e.alive || e.fading || e.foe !== p || e.ai.care || e.down || e.swordless || e.ai.role === 'archer' || !this.playerHostileTo(e)) continue;
      const d = Math.hypot(e.position.x - p.position.x, e.position.z - p.position.z);
      if (d < PUNISH_RANGE) c.push([d - (e.meleeKind === 'hammer' ? 2.5 : 0), e]);
    }
    c.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < Math.min(kneeling ? 2 : 1, c.length); i++) set.add(c[i][1]);
  }

  canShoot(e) {
    if (!e?._foeAlive() || (e.foeIsPlayer && this.graceT > 0)) return false;
    return this.time - (this.lastShot[e.faction] ?? -10) > 0.45;
  }

  // The player has left an opening: mid-recovery of a whiffed swing, staggered, drawing a bow, pulling a blade out...
  playerVulnerable() {
    const p = this.player;
    if (!p || p.state === 'dead' || p.ghost) return false;
    if (p.state === 'stagger' || p.state === 'pullOut' || p.state === 'impaled' || p.state === 'kick' || p.state === 'down' || p.state === 'recover' || p.state === 'skewered'
      || p.state === 'spearStuck' || p.state === 'spearPull' || p.impaledBy) return true;
    if (p.aiming) return true;
    if (p.melee && (p.state === 'slash' || p.state === 'stab' || p.state === 'spearPoke' || p.state === 'spearDive')) return p.stateTime / p.melee.duration > p.melee.active[1] + 0.05;
    if (p.melee && p.state === 'spearThrow') return p.melee.thrown || !!p.melee.hold; // wound back, aiming
    if (p.melee && p.state === 'hammerSwing') return p.stateTime / p.melee.duration > p.melee.active[1];
    if (p.state === 'hammerPick' || p.state === 'bandage') return true; // busy on one knee: come and get him
    if (p.melee && p.state === 'hammerThrow') return p.melee.thrown || !!p.melee.hold;
    if (p.state === 'roll') return p.stateTime > 0.62;
    return false;
  }

  // Is the player's drawn bow pointed at this enemy?
  playerAimingAt(e, spear = false) {
    const p = this.player;
    if (!p || !p.aimPoint || p.ghost) return false;
    if (spear ? (p.state !== 'spearThrow' && p.state !== 'hammerThrow') : (p.weapon !== 'bow' || !p.aiming || p.draw < 0.3)) return false;
    const o = _v1.copy(p.position); o.y += 1.5;
    const d = _v2.copy(p.aimPoint).sub(o).normalize();
    const to = _v3.copy(e.bounds.center).sub(o);
    const along = to.dot(d);
    if (along < 0) return false;
    return to.addScaledVector(d, -along).length() < 1.4;
  }

  // Line of sight across the ground between two points (trees, stones and ruins block it).
  lineClear(a, b, ignore = null) {
    const ax = a.x, az = a.z, dx = b.x - ax, dz = b.z - az, l2 = dx * dx + dz * dz;
    if (l2 < 1e-6) return true;
    for (const c of this.world.colliders ?? []) {
      if (c === ignore || c.r < 0.3) continue;
      const t = clamp01(((c.x - ax) * dx + (c.z - az) * dz) / l2);
      if (t <= 0.02 || t >= 0.98) continue;
      const px = ax + dx * t - c.x, pz = az + dz * t - c.z;
      if (px * px + pz * pz < (c.r * 0.85) ** 2) return false;
    }
    return true;
  }

  // A teammate standing in this archer's line of fire?
  friendlyInLine(e) {
    const ax = e.position.x, az = e.position.z, P = e.foe?.position ?? this.listener;
    const dx = P.x - ax, dz = P.z - az, l2 = dx * dx + dz * dz;
    if (l2 < 1e-6) return false;
    for (const o of this._enemies) {
      if (o === e || !o.alive || o.fading || o.faction !== e.faction) continue;
      const t = ((o.position.x - ax) * dx + (o.position.z - az) * dz) / l2;
      if (t < 0.03 || t > 1.08) continue;
      const px = ax + dx * t - o.position.x, pz = az + dz * t - o.position.z;
      if (px * px + pz * pz < 0.8 * 0.8) return true;
    }
    return false;
  }

  // Picks where an archer should shoot from: behind cover if there's any in range (with a "peek" spot beside it
  // that has a clear shot, and a "hide" spot right behind it), well back from the melee, spread around the player
  // at a different angle from the other archers, and not across the player's path.
  pickArcherSpot(e) {
    const P = e.foe?.position ?? this.listener, me = e.position;
    const others = this._enemies.filter((o) => o !== e && o.alive && !o.fading && o.faction === e.faction);
    const angOf = (v) => Math.atan2(v.x - P.x, v.z - P.z);
    const cands = [];
    for (const c of this.world.colliders ?? []) {
      if (c.r < 0.45) continue;
      const dpc = Math.hypot(c.x - P.x, c.z - P.z);
      if (dpc < 9 || dpc > 22 || Math.hypot(c.x - me.x, c.z - me.z) > 26) continue;
      const ax = (c.x - P.x) / dpc, az = (c.z - P.z) / dpc; // away from the player
      const hide = new THREE.Vector3(c.x + ax * (c.r + 0.6), 0, c.z + az * (c.r + 0.6));
      for (const sd of [-1, 1]) {
        const peek = new THREE.Vector3(c.x + ax * (c.r * 0.4 + 0.25) + az * sd * (c.r + 0.65), 0, c.z + az * (c.r * 0.4 + 0.25) - ax * sd * (c.r + 0.65));
        cands.push({ peek, hide, cover: c });
      }
    }
    // with a group: their own ground (behind their line) is always a candidate
    const H = e.ai.holdPos;
    if (H) for (let k = 0; k < 7; k++) {
      const a = (k / 6) * Math.PI * 2, r = k ? 2.6 : 0;
      cands.push({ peek: new THREE.Vector3(H.x + Math.sin(a) * r, 0, H.z + Math.cos(a) * r), hide: null, cover: null });
    }
    // open ground on a ring, if there's no cover to be had
    const base = angOf(me);
    for (let k = 0; k < 10; k++) {
      const a = base + (k - 4.5) * 0.45, r = rand(11, 15);
      cands.push({ peek: new THREE.Vector3(P.x + Math.sin(a) * r, 0, P.z + Math.cos(a) * r), hide: null, cover: null });
    }
    let best = null, bestS = -Infinity;
    for (const k of cands) {
      const d = Math.hypot(k.peek.x - P.x, k.peek.z - P.z);
      let sc = (H ? -Math.max(0, 11 - d) * 0.6 - Math.max(0, d - 30) * 0.5 : -Math.abs(d - 13) * 0.45) - Math.hypot(k.peek.x - me.x, k.peek.z - me.z) * 0.18;
      if (k.hide) sc += 3.5;
      if (e.ai.holdPos) sc -= Math.hypot(k.peek.x - e.ai.holdPos.x, k.peek.z - e.ai.holdPos.z) * 0.3; // stay with their group
      // don't stand on top of the others, and don't share their angle of attack
      const a = angOf(k.peek);
      for (const o of others) {
        const op = o.ai.role === 'archer' && o.archer.spot ? o.archer.spot.peek : o.position;
        const dd = Math.hypot(k.peek.x - op.x, k.peek.z - op.z);
        if (dd < 4.5) sc -= (4.5 - dd) * 2;
        if (o.ai.role === 'archer') { const da = Math.abs(angleDelta(a, angOf(op))); if (da < 0.6) sc -= (0.6 - da) * 7; }
        else { const da = Math.abs(angleDelta(a, angOf(op))); if (da < 0.35) sc -= (0.35 - da) * 8; } // behind a teammate in melee = blocked shots
      }
      // the route shouldn't run past the player
      const tx = k.peek.x - me.x, tz = k.peek.z - me.z, l2 = tx * tx + tz * tz;
      if (l2 > 1e-4) {
        const t = clamp01(((P.x - me.x) * tx + (P.z - me.z) * tz) / l2);
        const pd = Math.hypot(me.x + tx * t - P.x, me.z + tz * t - P.z);
        if (pd < 5) sc -= (5 - pd) * 1.5;
      }
      if (sc <= bestS) continue;
      if (!this.lineClear(k.peek, P, null)) continue; // must actually have a shot from there
      best = k; bestS = sc;
    }
    if (best) { best.peek.y = this.world.heightAt(best.peek.x, best.peek.z); if (best.hide) best.hide.y = this.world.heightAt(best.hide.x, best.hide.z); }
    return best;
  }

  // Who does what: the nearest healthy fighters take sword slots around the player (flanking angles), the rest
  // hang back with bows. A lone enemy shoots from range and draws its sword when you close in.
  _assignRoles() {
    let everyone = this._enemies.filter((e) => e.alive && !e.fading);
    if (!everyone.length) return;
    this._assignCare(everyone);
    this._assignPluck(everyone);
    everyone = everyone.filter((e) => !e.ai.care && !(e.ai.pluck && e.ai.pluck.kind !== 'self'));
    if (this.mode === 'war') { if (!this.result) this._commandWar(everyone); return; }
    for (const e of everyone) e.ai.holdPos = null;
    this._assignFoes(everyone);
    const groups = new Map();
    for (const e of everyone) {
      if (!e.foe) { e.ai.engaged = false; continue; }
      if (!groups.has(e.foe)) groups.set(e.foe, []);
      groups.get(e.foe).push(e);
    }
    for (const [foe, group] of groups) this._rolesFor(group, foe);
  }

  // Who this side is fighting: everyone on the other side (faction war), you if you're against them, and anyone
  // online on the other side (multiplayer.js RemotePlayers in extraFoes, host only).
  _hostileUnits(f) {
    const out = this.mode === 'war' ? this._enemies.filter((o) => o.alive && !o.fading && !o.spawnIn && o.faction !== f) : [];
    const pl = this.player;
    if (pl && !pl.ghost && pl.state !== 'dead' && (this.mode !== 'war' || (this.playerSide !== 'spectate' && this.playerSide !== f))) out.push(pl);
    if (this.extraFoes) for (const r of this.extraFoes) if (r.alive && this.remoteHostileTo({ faction: f }, r)) out.push(r);
    return out;
  }

  // Seeing to the wounded (every half second). A hurt fighter with nobody hostile close by gets a healthy teammate
  // (not one in the thick of it) to come and bind them up; with no one free, a badly hurt one patches themselves up.
  // Only a quarter of a side at most is busy with it at once. Anyone hostile coming close, a hit, or a partner going
  // down ends it.
  _assignCare(everyone) {
    const H = {};
    const hostiles = (f) => (H[f] ??= this._hostileUnits(f));
    const threat = (e) => { let d = Infinity; for (const h of hostiles(e.faction)) d = Math.min(d, flatDist(h.position, e.position)); return d; };
    const busy = (e) => !!(e.down || e.impaled || e.lifted || e.air || e.nailed || e.spawnIn || e.attack || e.roll);
    for (const e of everyone) {
      e.ai.careCD -= 0.5;
      const c = e.ai.care;
      if (!c) continue;
      const P = c.partner;
      if (c.kind !== 'self' && (!P || !P.alive || P.gone || P.ai.care?.partner !== e)) { this.endCare(e, true); continue; }
      if (e.down || e.impaled || e.lifted || e.air || e.nailed || threat(e) < CARE_ABORT || c.t > 25) this.endCare(e, true);
    }
    if (this.result) return;
    const sides = {};
    for (const e of everyone) (sides[e.faction] ??= []).push(e);
    for (const [f, side] of Object.entries(sides)) {
      if (!hostiles(f).length) continue;
      let room = Math.max(1, Math.floor(side.length / 4)) - side.filter((e) => e.ai.care?.kind === 'medic').length;
      const need = (e) => Math.max(e.weakness, Math.min(1, e.bleedRate * 30));
      const patients = side.filter((e) => !e.ai.care && e.ai.careCD <= 0 && e.ai.careCount < 3 && !busy(e)
        && (e.weakness > 0.35 || e.bleedRate > 0.012) && threat(e) > CARE_START).sort((a, b) => need(b) - need(a));
      for (const p of patients) {
        let m = null, md = 20;
        if (room > 0) for (const o of side) {
          if (o === p || o.ai.care || o.weakness > 0.3 || busy(o)) continue;
          const d = flatDist(o.position, p.position), t = threat(o);
          if (d < md && t > 5 && (o.ai.role !== 'melee' || t > 9)) { md = d; m = o; }
        }
        if (m) {
          room--;
          // a couple of steps back, away from the nearest trouble
          let near = null, nd = Infinity;
          for (const h of hostiles(f)) { const d = flatDist(h.position, p.position); if (d < nd) { nd = d; near = h; } }
          const away = near ? new THREE.Vector3(p.position.x - near.position.x, 0, p.position.z - near.position.z).normalize() : new THREE.Vector3();
          p.ai.care = { kind: 'patient', partner: m, spot: p.position.clone().addScaledVector(away, nd < 25 ? 2.5 : 0), t: 0, work: 0, kneel: false };
          m.ai.care = { kind: 'medic', partner: p, t: 0, work: 0, kneel: false };
        } else if ((p.weakness > 0.45 || p.bleedRate > 0.02) && threat(p) > CARE_START + 2) {
          p.ai.care = { kind: 'self', partner: null, t: 0, work: 0, kneel: false };
        }
      }
    }
    for (const e of everyone) if (e.ai.care) { e.ai.role = 'care'; e.ai.engaged = false; e.ai.pending = null; e.block = null; }
  }
  // What's stuck in e that a hand could pull out: the player's sword left in them, or a spear (yours, or one thrown
  // in a war). null when there's nothing, or it's still held / nailed to a wall. The item: pose() (grip + direction
  // toward the point, as it is now), entry() (where it went in), len (grip -> point), grabAlong() (where along it a
  // hand takes hold), setSlide(s) (drawn back s metres since this item was made), finish(pullDir) (it's out).
  stuckIn(e) {
    const im = e.impaled;
    if (!im || im.held || im.pinned || e.lifted || e.nailed || e.gone || !e.alive || e.remote) return null;
    const entry = () => new THREE.Vector3().setFromMatrixPosition(im.entryA.matrixWorld);
    const pl = this.player, L = pl?.lodged;
    if (L && !L.wall && L.enemy === e && !L.held && L.socket.parent && pl.socketWorldPose) {
      let slid = 0;
      const pose = () => {
        L.socket.updateWorldMatrix(true, false);
        const { pos, quat } = pl.socketWorldPose();
        return { grip: pos, dir: new THREE.Vector3(0, 1, 0).applyQuaternion(quat) };
      };
      return {
        kind: 'sword', len: pl.sword?.userData.tipLocal?.y ?? 1.04, entry, pose,
        // by the hilt; or, out of the one it's in, the blade itself as near the hilt as their arm reaches
        grabAlong: (from = null, reach = 0) => {
          if (!from) return -0.04;
          const { grip, dir } = pose(), inside = grip.distanceTo(entry()) - 0.07, p = new THREE.Vector3();
          for (let t = -0.04; t < inside; t += 0.03) if (from.distanceTo(p.copy(grip).addScaledVector(dir, t)) <= reach) return t;
          return null;
        },
        valid: () => pl.lodged === L && !L.held && !L.wall && !!L.socket.parent && e.impaled === im && !im.held && !im.pinned && e.alive,
        setSlide(s) {
          const d = s - slid;
          if (Math.abs(d) < 1e-6) return;
          slid = s;
          const { grip, dir } = pose(), sock = L.socket;
          sock.position.copy(sock.parent.worldToLocal(grip.addScaledVector(dir, -d)));
          sock.updateMatrixWorld(true);
        },
        // whoever pulls it out keeps it if they've a hand for it (a second sword, or the one they lost): yours is theirs now
        finish(pullDir, by) {
          e.release(pullDir);
          if (by?.canTakeSword?.()) { const m = pl.swordTaken?.(); if (m) { by.takeSword(m); return; } }
          pl.swordPluckedOut?.();
        },
      };
    }
    const SI = e.strayIn;
    if (SI && SI.im === im && SI.socket.parent) {
      let slid = 0;
      const pose = () => {
        SI.socket.updateWorldMatrix(true, false);
        const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
        SI.socket.matrixWorld.decompose(pos, quat, _v5);
        return { grip: pos, dir: new THREE.Vector3(0, 1, 0).applyQuaternion(quat), quat };
      };
      return {
        kind: 'sword', len: 1.04, entry, pose,
        grabAlong: (from = null, reach = 0) => {
          if (!from) return -0.04;
          const { grip, dir } = pose(), inside = grip.distanceTo(entry()) - 0.07, p = new THREE.Vector3();
          for (let t = -0.04; t < inside; t += 0.03) if (from.distanceTo(p.copy(grip).addScaledVector(dir, t)) <= reach) return t;
          return null;
        },
        valid: () => e.strayIn === SI && !!SI.socket.parent && e.impaled === im && !im.held && !im.pinned && e.alive,
        setSlide(s) {
          const d = s - slid;
          if (Math.abs(d) < 1e-6) return;
          slid = s;
          const { grip, dir } = pose();
          SI.socket.position.copy(SI.socket.parent.worldToLocal(grip.addScaledVector(dir, -d)));
          SI.socket.updateMatrixWorld(true);
        },
        finish: (pullDir, by) => {
          const { grip, quat } = pose();
          e.release(pullDir);
          e.strayIn = null;
          SI.socket.removeFromParent();
          SI.mesh.position.copy(grip); SI.mesh.quaternion.copy(quat); SI.mesh.updateMatrixWorld(true);
          if (by?.canTakeSword?.()) by.takeSword(SI.mesh);
          else this.dropSword(SI.mesh, { vel: pullDir.clone().setY(0).normalize().multiplyScalar(0.8).addScaledVector(UP, 1.2) });
        },
      };
    }
    const spears = [];
    if (pl?.spearOut) spears.push(pl.spearOut);
    for (const t of this.thrown ?? []) if (t.kind === 'spear') spears.push(t.obj);
    for (const S of spears) {
      if (S.gone || S.mode !== 'body' || S.held || S.host?.enemy !== e || S.host.im !== im || !S.socket?.parent) continue;
      const s0 = S.slide;
      return {
        kind: 'spear', len: SPEAR_TIP, entry,
        pose: () => { const p = S.pose(); return { grip: p.grip, dir: p.dir }; },
        grabAlong: () => Math.max(0, S.pose().grip.distanceTo(entry()) - 0.38), // the shaft just outside the body
        valid: () => !S.gone && S.mode === 'body' && !S.held && S.host?.enemy === e && e.impaled === im && !im.held && !im.pinned && e.alive,
        setSlide(s) { S.slide = s0 + s; S.place(); },
        finish(pullDir) {
          // dropped: it falls aside and clatters down (whoever owns it can pick it up again)
          const p = S.pose();
          S.releaseAll(pullDir);
          S.slide = 0;
          S.harmless = true;
          const side = new THREE.Vector3().crossVectors(p.dir, UP).normalize().multiplyScalar(rand(-0.8, 0.8));
          S.throw(p.grip, pullDir.clone().setY(0).normalize().multiplyScalar(1.2).addScaledVector(UP, 1.1).add(side));
          S.dir.copy(p.dir);
          S.place();
        },
      };
    }
    return null;
  }

  // The hilt within reach of their free hand (the left; the right if there's a bow in the left), in front of them.
  _canReachStuck(e, item) {
    const b = e.bones, bow = e.weapon === 'bow';
    const up = bow ? b.UpperArmR : b.UpperArmL, lo = bow ? b.LowerArmR : b.LowerArmL, wr = bow ? b.WristR : b.WristL;
    if (!up || !lo || !wr) return false;
    const { grip, dir } = item.pose();
    const fwd = _v4.set(Math.sin(e.facing), 0, Math.cos(e.facing));
    if (fwd.dot(_v5.copy(grip).sub(e.position).setY(0)) < 0.05) return false; // the hilt's in their back: someone else has to
    return this._selfGrab(e, item) != null;
  }
  // Where along it their own free hand can take hold (null: nowhere).
  _selfGrab(e, item) {
    const b = e.bones, bow = e.weapon === 'bow';
    const up = bow ? b.UpperArmR : b.UpperArmL, lo = bow ? b.LowerArmR : b.LowerArmL, wr = bow ? b.WristR : b.WristL;
    if (!up || !lo || !wr) return null;
    return item.grabAlong(worldPos(up), armLength(up, lo, wr) + 0.1); // (+ the fist, and the lean into it)
  }

  // Every half second: anyone with a blade or spear left in them goes for it after a moment (a sword they can reach),
  // or the nearest free teammate comes and pulls it out (a spear, a sword in the back, someone lying down with it).
  _assignPluck(everyone) {
    const H = {};
    const threat = (e) => { let d = Infinity; for (const h of (H[e.faction] ??= this._hostileUnits(e.faction))) d = Math.min(d, flatDist(h.position, e.position)); return d; };
    for (const e of everyone) {
      const J = e.ai.pluck;
      if (!J || J.kind === 'self') continue;
      const P = J.partner;
      if (!P?.alive || P.gone || P.ai.pluck?.partner !== e) { this.endPluck(e, true); continue; }
      if (J.kind === 'help' && !J.started && (threat(e) < PLUCK_ABORT || e.down || e.impaled)) this.endPluck(e, true);
    }
    for (const e of everyone) {
      if (!e.impaled) { e.ai.pluckAt = 0; continue; }
      if (e.ai.pluck) continue;
      const item = this.stuckIn(e);
      if (!item) continue;
      if (!e.ai.pluckAt) { e.ai.pluckAt = this.time + (e.tac && item.kind === 'sword' ? rand(0.05, 0.25) : rand(...PLUCK_WAIT)) * (1 + e.weakness); continue; } // (the strong: your sword's theirs now)
      if (this.time < e.ai.pluckAt) continue;
      if (item.kind === 'sword' && !e.down && !e.attack && !e.roll && e.reactT <= 0 && this._canReachStuck(e, item)) {
        if (e.ai.care) this.endCare(e, true);
        e.ai.pluck = { kind: 'self', item, t: 0 };
        continue;
      }
      let m = null, md = PLUCK_HELP_R;
      for (const o of everyone) {
        if (o === e || o.faction !== e.faction || o.ai.pluck || o.ai.care || o.ai.punish || o.impaled || o.down || o.lifted || o.air || o.nailed
          || o.spawnIn || o.attack || o.roll || o.weakness > 0.6) continue;
        const d = flatDist(o.position, e.position);
        if (d < md && threat(o) > PLUCK_ABORT + 1.5) { md = d; m = o; }
      }
      if (!m) continue;
      if (e.ai.care) this.endCare(e, true);
      e.ai.pluck = { kind: 'patient', partner: m, t: 0 };
      m.ai.pluck = { kind: 'help', partner: e, item, t: 0 };
      m.ai.role = 'pluck'; m.ai.engaged = false; m.ai.pending = null; m.block = null;
    }
  }
  endPluck(e, interrupted = false) {
    const J = e.ai.pluck;
    if (!J) return;
    e.ai.pluck = null;
    if (interrupted && e.impaled) e.ai.pluckAt = this.time + rand(1.2, 2.5); // have another go in a moment
    if (J.partner?.ai.pluck?.partner === e) this.endPluck(J.partner, interrupted);
  }

  endCare(e, interrupted = false) {
    const c = e.ai.care;
    if (!c) return;
    e.ai.care = null;
    e.ai.careCD = interrupted ? 6 : c.kind === 'medic' ? 2 : 18;
    if (c.partner?.ai.care?.partner === e) this.endCare(c.partner, interrupted);
  }

  // Faction war, every half second: each group does its job. Lines form up and advance together (they don't run in
  // one by one), then charge as a body once they're close; some styles hold their ground and let the enemy come.
  // Bows stay behind their line and pick off whoever is nearest it (some shoot point-blank when caught). A reserve
  // waits behind the line and is thrown in when the line thins out, when the odds are good, or when it's attacked.
  // A flanking party swings round to hit the enemy from the side. A group badly outnumbered where it stands falls
  // back on its bows; the last man of a broken group joins the nearest one still standing. Engaged fighters share
  // out the enemies near their target (at most three on any one) and the usual one-on-one / war-party rules apply.
  _commandWar(everyone) {
    this.battleT += 0.5;
    const pl = this.player;
    const plSide = pl && !pl.ghost && pl.state !== 'dead' && this.playerSide !== 'spectate' ? this.playerSide : null;
    const str = (f) => this._enemies.reduce((s, e) => s + (e.alive && !e.fading && e.faction === f ? 1 - 0.6 * e.weakness : 0), 0) + (plSide === f ? 1.2 : 0)
      + (this.extraFoes ?? []).filter((r) => r.alive && r.side === f).length * 1.2; // people online fight for their side too
    const S = { red: str('red'), blue: str('blue') };
    const H = { red: this._hostileUnits('red'), blue: this._hostileUnits('blue') };
    const active = new Set(everyone);
    const aliveOf = (g) => g.members.filter((e) => e.alive);
    for (const g of this.groups) g.members = g.members.filter((e) => !e.disposed && !e.fading);
    // a lone survivor rallies to the nearest group still in the fight
    for (const g of this.groups) {
      const left = aliveOf(g);
      if (left.length !== 1 || g.initial < 3) continue;
      const e = left[0];
      let best = null, bd = Infinity;
      for (const o of this.groups) {
        if (o === g || o.faction !== g.faction || aliveOf(o).length < 2) continue;
        const d = flatDist(centroid(aliveOf(o)), e.position);
        if (d < bd) { bd = d; best = o; }
      }
      if (best) { g.members.splice(g.members.indexOf(e), 1); best.members.push(e); e.ai.group = best; }
    }
    const engagedBy = new Map(), load = new Map();
    const nearestOf = (foes, p) => { let b = null, bd = Infinity; for (const h of foes) { const d = flatDist(h.position, p); if (d < bd) { bd = d; b = h; } } return b; };
    const setFoe = (e, f) => { if (f !== e.foe) { e.ai.pending = null; e.ai.seenMove = null; e.archer.spotT = 0; } e.foe = f; };
    for (const g of this.groups) {
      const f = g.faction, other = f === 'red' ? 'blue' : 'red';
      const act = g.members.filter((e) => active.has(e));
      if (!act.length) continue;
      const foes = H[f];
      if (!foes.length) { for (const e of act) { e.foe = null; e.ai.holdPos = null; } continue; }
      const c = centroid(act);
      // the nearest trouble, and the knot of enemies round it
      const near = nearestOf(foes, c);
      const tc = new THREE.Vector3();
      let tn = 0;
      for (const h of foes) if (flatDist(h.position, near.position) < 8) { tc.add(h.position); tn++; }
      tc.divideScalar(tn);
      let threatD = Infinity;
      for (const e of act) for (const h of foes) threatD = Math.min(threatD, flatDist(h.position, e.position));
      const dir = new THREE.Vector3(tc.x - c.x, 0, tc.z - c.z);
      const dTo = dir.length();
      if (dTo > 1e-3) dir.divideScalar(dTo); else dir.set(0, 0, 1);
      const ratio = S[f] / Math.max(0.3, S[other]);
      const local = act.reduce((s, e) => s + 1 - 0.6 * e.weakness, 0) / Math.max(1, tn);
      const style = ARMY_STYLES[this.armies[f]?.style ?? 'warband'];
      const mine = this.groups.filter((o) => o.faction === f);
      const bows = mine.filter((o) => o.archers && aliveOf(o).length);
      const lines = mine.filter((o) => (o.doctrine === 'line' || o.doctrine === 'flank') && aliveOf(o).length);
      const lineC = lines.length ? centroid(lines.flatMap(aliveOf)) : null;
      let engage = false, anchor = null;
      switch (g.doctrine) {
        case 'line': {
          if (g.engaged || threatD < 7.5) { engage = true; break; }
          if (style.holdUntil && ratio < style.holdUntil && this.battleT < 60) { anchor = g.home; break; } // hold the ground
          if (local < 0.6 && bows.length) { anchor = centroid(aliveOf(bows[0])).addScaledVector(dir, 4); break; } // outnumbered: back to the bows
          g.anchor ??= c.clone();
          let lag = 0;
          act.forEach((e, k) => { lag += flatDist(e.position, formationSlot(g.anchor, dir, k, act.length)); });
          lag /= act.length;
          const dA = flatDist(g.anchor, tc);
          if (lag < 2.4 && dA > 9) g.anchor.addScaledVector(dir, Math.min(style.advance, dA - 9)); // advance at the pace of the slowest
          if (dA <= 9.5 && lag < 3.2) engage = true;
          anchor = g.anchor;
          break;
        }
        case 'flank': {
          if (g.engaged || threatD < 7) { engage = true; break; }
          const goal = tc.clone().addScaledVector(_v1.set(dir.z, 0, -dir.x), g.side * 11).addScaledVector(dir, -3);
          if (flatDist(c, goal) < 4) engage = true;
          anchor = goal;
          break;
        }
        case 'reserve': {
          const init = mine.reduce((n, o) => n + (o.doctrine === 'line' || o.doctrine === 'flank' ? o.initial : 0), 0);
          const left = lines.reduce((n, o) => n + aliveOf(o).length, 0);
          if (g.engaged || threatD < 9 || !lines.length || left < init * 0.55 || (ratio > 1.6 && this.battleT > 20) || this.battleT > 55) { engage = true; break; }
          anchor = (lineC ?? g.home).clone().addScaledVector(dir, -6);
          break;
        }
        case 'archers': {
          if (ratio > 2.2 && foes.length <= 2) { engage = true; break; } // mopping up
          anchor = lineC ? lineC.clone().addScaledVector(dir, -7) : g.home;
          break;
        }
      }
      if (engage && g.doctrine !== 'archers') g.engaged = true;
      if (g.doctrine === 'archers' && !engage) {
        // the bows pick off whoever is nearest their own line (or nearest themselves if anyone is on them)
        const focus = nearestOf(foes, lineC ?? c);
        for (const e of act) {
          const own = nearestOf(foes, e.position);
          setFoe(e, flatDist(own.position, e.position) < 6 || flatDist(focus.position, e.position) > 34 ? own : focus);
          e.ai.role = 'archer'; e.ai.engaged = false; e.ai.holdPos = (e.ai.holdPos ?? new THREE.Vector3()).copy(anchor);
        }
        continue;
      }
      if (engage) {
        for (const e of act) {
          e.ai.holdPos = null;
          let best = null, bs = Infinity;
          for (const h of foes) {
            const L = load.get(h) ?? 0;
            let sc = flatDist(h.position, e.position) + 0.5 * flatDist(h.position, tc) + 4 * L + (L >= 3 ? 30 : 0);
            if (h === e.foe) sc -= 3;
            if (h.kneelW > 0.3) sc -= 3;
            if (sc < bs) { bs = sc; best = h; }
          }
          setFoe(e, best);
          load.set(best, (load.get(best) ?? 0) + 1);
          if (!engagedBy.has(best)) engagedBy.set(best, []);
          engagedBy.get(best).push(e);
        }
        continue;
      }
      // holding formation: facing the trouble, and anyone who walks up gets a fight
      act.forEach((e, k) => {
        e.ai.holdPos = formationSlot(anchor, dir, k, act.length, 1.7, e.ai.holdPos ?? new THREE.Vector3());
        setFoe(e, nearestOf(foes, e.position));
        e.ai.role = e.ai.archerPref && !e.swordless ? 'archer' : 'reserve';
        if (e.swordless) e.ai.role = 'archer';
        e.ai.engaged = false;
        if (e.ai.role === 'reserve' && flatDist(e.foe.position, e.position) > RESERVE_PRESS + 2.2) e.ai.pressed = false;
      });
    }
    for (const [foe, list] of engagedBy) this._rolesFor(list, foe);
  }

  // Everyone picks someone to fight: the nearest on the other side, but spread out (no five-on-one while others
  // stand idle), and sticking with the one they're already fighting. Against you (normal play) that's just you.
  _assignFoes(alive) {
    const pl = this.player;
    const plOk = !!pl && pl.state !== 'dead' && !pl.ghost;
    const load = new Map();
    const order = [...alive].sort((a, b) => (b.foe && b._foeAlive() ? 1 : 0) - (a.foe && a._foeAlive() ? 1 : 0)); // the already-engaged choose first
    for (const e of order) {
      let best = null, bs = Infinity;
      const consider = (c) => {
        const d = Math.hypot(c.position.x - e.position.x, c.position.z - e.position.z);
        let sc = d + (e.ai.archerPref ? 0.6 : 4) * (load.get(c) ?? 0);
        if (c === e.foe) sc -= 3;
        if (c.kneelW > 0.3) sc -= 3; // someone on their knees binding wounds: easy pickings
        if (sc < bs) { bs = sc; best = c; }
      };
      if (this.mode === 'war') for (const o of alive) if (o.faction !== e.faction && !o.spawnIn) consider(o);
      if (plOk && this.playerHostileTo(e)) consider(pl);
      if (this.extraFoes) for (const r of this.extraFoes) if (r.alive && this.remoteHostileTo(e, r)) consider(r); // other people online
      if (best !== e.foe) { e.ai.pending = null; e.ai.seenMove = null; e.archer.spotT = 0; }
      e.foe = best;
      if (best && !e.ai.archerPref) load.set(best, (load.get(best) ?? 0) + 1);
    }
  }

  // Roles among everyone fighting one target (P = where the target stands).
  _rolesFor(alive, foe) {
    const n = alive.length;
    const P = foe.position, pl = foe === this.player ? this.player : null;
    const dist = (e) => Math.hypot(e.position.x - P.x, e.position.z - P.z);
    if (this.mode === 'war' && n < 4) { // a skirmish inside the battle: swords close in, the bows hang back
      for (const e of alive) e.ai.role = e.ai.archerPref || e.swordless || e.weakness > 0.65 ? 'archer' : 'melee';
      this._meleeSlots(alive.filter((e) => e.ai.role === 'melee'), P);
      for (const e of alive) e.ai.engaged = e.ai.role === 'melee';
      return;
    }
    if (n === 1) {
      const e = alive[0], d = dist(e);
      e.ai.role = e.ai.role === 'melee' ? (d > 14 ? 'archer' : 'melee') : (d < 7 ? 'melee' : 'archer');
      if (pl?.weapon === 'bow' && d < 16) e.ai.role = 'melee'; // rush an archer
      if (e.weakness > 0.6 && d > 5) e.ai.role = 'archer';
      e.ai.slotAngle = null;
      e.ai.engaged = e.ai.role === 'melee';
      return;
    }
    if (n >= 4) { this._assignWarParty(alive, dist, P, pl); return; }
    let slots = n === 2 ? 1 : 2;
    if (pl?.weapon === 'bow') slots = Math.min(n, slots + 1);
    const score = (e) => dist(e) + e.weakness * 8 - (e.ai.role === 'melee' ? 2 : 0);
    const sorted = [...alive].sort((a, b) => score(a) - score(b));
    sorted.forEach((e, i) => { e.ai.role = i < slots && e.weakness < 0.65 ? 'melee' : 'archer'; });
    this._meleeSlots(sorted.filter((e) => e.ai.role === 'melee'), P);
    for (const e of alive) e.ai.engaged = e.ai.role === 'melee';
  }

  // Front-liners at flanking angles round the player: the first where it stands, then to either side, then behind.
  _meleeSlots(melee, P) {
    const ang = (e) => Math.atan2(e.position.x - P.x, e.position.z - P.z);
    if (!melee.length) return;
    const base = ang(melee[0]);
    melee[0].ai.slotAngle = base;
    const free = [1.35, -1.35, Math.PI, 2.3, -2.3];
    for (const e of melee.slice(1)) {
      let bi = 0, bd = Infinity;
      free.forEach((off, i) => { const d = Math.abs(angleDelta(ang(e), base + off)); if (d < bd) { bd = d; bi = i; } });
      e.ai.slotAngle = base + free[bi];
      free.splice(bi, 1);
    }
  }

  // A war party (4+). Archers (a few, picked when the wave forms, plus anyone badly hurt) hang back with bows;
  // three at most fight you at once; everyone else waits on a ring in their squad's sector, so the party surrounds
  // you instead of clumping. Front-liners who've been at it a while (or are getting hurt) rotate out and fall back,
  // and the freshest nearby fighter steps in.
  _assignWarParty(alive, dist, P, pl) {
    const ang = (e) => Math.atan2(e.position.x - P.x, e.position.z - P.z);
    for (const e of alive) if (e.ai.role === 'melee') e.ai.engagedT += 0.5;
    const archers = [], fighters = [];
    for (const e of alive) {
      if (e.swordless || e.weakness > 0.65 || (e.ai.archerPref && e.weakness < 0.65)) archers.push(e);
      else fighters.push(e);
    }
    const slots = Math.min(fighters.length, pl?.weapon === 'bow' ? 4 : 3);
    const tired = (e) => e.ai.role === 'melee' && (e.ai.engagedT > e.ai.rotateAt || e.weakness > 0.4);
    const anyFresh = fighters.some((e) => e.ai.role !== 'melee' && e.weakness < 0.3 && dist(e) < 12);
    const score = (e) => dist(e) * 0.8 + e.weakness * 10 - (e.ai.role === 'melee' && !(tired(e) && anyFresh) ? 20 : 0) // front-liners keep their place until they're spent
      + (tired(e) && anyFresh ? 12 : 0) + (e.ai.fallbackT > 0 ? 25 : 0) + (e.spawnIn ? 30 : 0)
      - (e.ai.pressed ? 4 : 0) - (e.attack ? 50 : 0);
    const sorted = [...fighters].sort((a, b) => score(a) - score(b));
    sorted.forEach((e, i) => {
      const was = e.ai.role;
      e.ai.role = i < slots ? 'melee' : 'reserve';
      if (was === 'melee' && e.ai.role === 'reserve') { // rotated out: give ground, catch breath
        e.ai.fallbackT = rand(1.4, 2.4); e.ai.engagedT = 0; e.ai.rotateAt = rand(...ROTATE_TIME); e.ai.pressed = false;
      }
      if (e.ai.role === 'reserve') e.ai.engagedT = 0;
    });
    for (const e of archers) e.ai.role = 'archer';
    const melee = sorted.slice(0, slots);
    this._meleeSlots(melee, P);
    // the waiting ring: each squad holds its own sector (wave direction, then out to either side)
    const front = melee.length ? melee[0].ai.slotAngle : this.waveAngle;
    const bySquad = [[], [], []];
    for (const e of sorted.slice(slots)) bySquad[e.ai.squad % 3].push(e);
    bySquad.forEach((list, s) => {
      if (!list.length) return;
      const centre = front + SQUAD_OFFSETS[s]; // squad 0 waits behind the front line, the others out on the flanks
      list.sort((a, b) => angleDelta(centre, ang(a)) - angleDelta(centre, ang(b)));
      const m = list.length;
      list.forEach((e, k) => {
        e.ai.slotAngle = centre + (k - (m - 1) / 2) * 0.42;
        e.ai.reserveR = RESERVE_R + (k % 2) * 1.4;
      });
    });
    for (const e of alive) e.ai.engaged = e.ai.role === 'melee';
  }

  _makeModel(faction = null) {
    const model = SkeletonUtils.clone(this.template);
    const F = this.mode === 'war' ? FACTIONS[faction] : null;
    const outfit = F ? { Green: F.jacket, LightGreen: F.vest } : {};
    model.scale.multiplyScalar(this.modelScale);
    model.position.y = this.modelY;
    const mats = new Map();
    const tint = rand(0.85, 1.1);
    model.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
      const src = o.material;
      if (!mats.has(src)) {
        const m = src.clone();
        const p = PALETTE[src.name];
        if (p) {
          m.color.setHex(outfit[src.name] ?? p[0]);
          if (src.name !== 'Skin') m.color.multiplyScalar(tint);
          m.roughness = p[1]; m.metalness = p[2];
        } else { m.roughness = Math.max(m.roughness ?? 0.8, 0.6); m.metalness = 0; }
        mats.set(src, m);
      }
      o.material = mats.get(src);
    });
    model.userData.materials = [...mats.values()];
    return model;
  }

  spawn(at, faction = 'red') {
    const pos = (at ?? this.spawnPoint).clone();
    // don't spawn inside a corpse (or another fighter)
    search: for (const dz of [0, -1.8, 1.8, -3.6]) {
      for (const dx of [0, 1.8, -1.8, 3.6, -3.6]) {
        const x = pos.x + dx, z = pos.z + dz;
        const clear = this._enemies.every((e) => e.disposed || Math.hypot(e.position.x - x, e.position.z - z) > 1.4);
        if (clear) { pos.x = x; pos.z = z; break search; }
      }
    }
    this.world.confine?.(pos, 1.5); // waves arrive from far out: never outside the walls
    pos.y = this.world.heightAt(pos.x, pos.z);
    const look = this.mode === 'war' ? this.arena : this.listener;
    const facing = look.lengthSq() > 0 ? Math.atan2(look.x - pos.x, look.z - pos.z) : 0;
    const model = this._makeModel(faction);
    const e = new Enemy(this, model, pos, facing);
    e.faction = faction;
    e.materialsToDispose = model.userData.materials;
    let r = Math.random(), kind = 'sword';
    for (const [k, p] of MELEE_MIX) { if (r < p) { kind = k; break; } r -= p; }
    e.setMelee(kind);
    this._enemies.push(e);
    return e;
  }

  _onDeath(e) {
    if (e && !e.counted) { e.counted = true; this.kills++; if (e.faction in this.lost) this.lost[e.faction]++; }
    this.engageT = Math.min(this.engageT, 0.05); // whoever was fighting them finds someone else
    // the ones waiting nearby flinch back from it
    if (e) for (const o of this._enemies) {
      if (o === e || !o.alive || o.ai.role !== 'reserve') continue;
      if (Math.hypot(o.position.x - e.position.x, o.position.z - e.position.z) < 5) o.ai.fallbackT = Math.max(o.ai.fallbackT, rand(0.8, 1.6));
    }
  }

  update(dt, playerPosition) {
    this.frame++;
    this.time += dt;
    this.graceT = Math.max(0, this.graceT - dt);
    if (playerPosition) this.listener.copy(playerPosition);
    this.engageT -= dt;
    if (this.engageT <= 0) { this.engageT = 0.5; this._assignRoles(); }
    for (const e of this._enemies) e.update(dt);

    const corpses = this._enemies.filter((e) => !e.alive && !e.fading).sort((a, b) => b.deathT - a.deathT);
    while (corpses.length > MAX_CORPSES) corpses.shift().startFade();
    this._enemies = this._enemies.filter((e) => !e.disposed);

    this._updateWaves(dt);
    this.gore.update(dt, this.listener);
    this.gibs.update(dt);
    this.healFx.update(dt);
    this.updateThrown(dt);
    this._updateFloorSwords(dt);
    this._updateLitter(dt);
  }

  // ---- swords lying loose: dropped by the dead, pulled out of someone and let fall, yours left on the ground ----
  // looseSwords(steal): what's lying there to be picked up ({ obj, pos, ... } items for takeLooseSword); with steal,
  // the player's own sword lying on the ground too.
  dropSword(obj, { vel = null, lie = SWORD_LIE } = {}) {
    const F = (this.floorSwords ??= []);
    if (!obj.parent) this.scene.add(obj);
    obj.visible = true;
    F.push({ obj, vel: vel ? vel.clone() : null, landed: !vel, t: 0, lie,
      axis: new THREE.Vector3(rand(-1, 1), rand(-0.3, 0.3), rand(-1, 1)).normalize(), spin: rand(5, 9), restQ: null });
  }
  _updateFloorSwords(dt) {
    const F = this.floorSwords;
    if (!F?.length) return;
    for (const f of F) {
      const o = f.obj;
      if (f.landed) {
        if (f.restQ) { o.quaternion.slerp(f.restQ, Math.min(1, dt * 12)); o.updateMatrixWorld(true); }
        if ((f.t += dt) > f.lie) { f.done = true; this.discardWeapon(o, { wait: 0 }); }
        continue;
      }
      f.vel.y -= 9.81 * dt;
      o.position.addScaledVector(f.vel, dt);
      o.quaternion.premultiply(_q1.setFromAxisAngle(f.axis, f.spin * dt));
      const g = this.world.heightAt(o.position.x, o.position.z);
      if (o.position.y < g + 0.03) {
        o.position.y = g + 0.03;
        f.landed = true;
        f.restQ = new THREE.Quaternion().setFromAxisAngle(UP, Math.random() * Math.PI * 2).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
        this.audio?.at?.(o.position)?.swordHit?.('stone', 0.3);
      }
      o.updateMatrixWorld(true);
    }
    if (F.some((f) => f.done)) this.floorSwords = F.filter((f) => !f.done);
  }
  looseSwords(steal = false) {
    const out = [];
    for (const f of this.floorSwords ?? []) if (f.landed && !f.done) out.push({ obj: f.obj, pos: f.obj.position, floor: f });
    for (const e of this._enemies) {
      const d = e.swordDrop;
      if (!e.alive && !e.fading && d && d.kind === 'sword' && d.landed && !d.wall && !d.discarded) out.push({ obj: d.obj, pos: d.obj.position, enemy: e, drop: d });
    }
    const pl = this.player;
    if (steal && pl?.swordLoose && !pl.swordLoose.fall && !pl.swordGone && !pl.ghost) out.push({ obj: pl.sword, pos: pl.swordLoose.pos, player: true });
    return out;
  }
  looseValid(it) {
    if (it.floor) return !it.floor.done && (this.floorSwords ?? []).includes(it.floor);
    if (it.drop) return it.enemy.swordDrop === it.drop && !it.drop.discarded && !it.enemy.fading;
    if (it.player) { const pl = this.player; return !!pl?.swordLoose && !pl.swordGone && pl.sword === it.obj; }
    return false;
  }
  // Off the ground and into someone's hand: the mesh (null if it's gone).
  takeLooseSword(it) {
    if (!this.looseValid(it)) return null;
    if (it.floor) { it.floor.done = true; this.floorSwords = this.floorSwords.filter((f) => f !== it.floor); return it.obj; }
    if (it.drop) {
      const e = it.enemy;
      e.swordDrop = null;
      const empty = new THREE.Group(); // (what the corpse "holds" now: nothing)
      empty.userData.tipLocal = new THREE.Vector3(0, 1.04, 0);
      empty.userData.emptyHand = true;
      e.sword = empty;
      return it.obj;
    }
    if (it.player) return this.player.swordTaken?.() ?? null;
    return null;
  }
  // A sword stays in e's body (the player picked up another and left his in them): it's theirs now.
  leaveInBody(e, mesh, socket) {
    if (!e || e.gone || !e.impaled) { socket.removeFromParent(); this.dropSword(mesh, { vel: new THREE.Vector3(0, 0.5, 0) }); return; }
    if (e.strayIn) { e.strayIn.socket.removeFromParent(); this.dropSword(e.strayIn.mesh, { vel: new THREE.Vector3(0, 0.5, 0) }); }
    e.strayIn = { mesh, socket, im: e.impaled };
  }

  get enemies() { return this._enemies; }
  impale(enemy, opts) { enemy.impale(opts); }
  release(enemy, pullDir) { enemy.release(pullDir); }
  letGo(enemy) { enemy.letGo(); }
  regrab(enemy) { enemy.regrab(); }

  get colliders() {
    const out = this._colliders;
    out.length = 0;
    for (const e of this._enemies) if (!e.fading) e.colliders(out);
    return out;
  }

  // Nearest (first along a->b) hit of the segment against any body capsule, padded by pad metres.
  // exclude: an enemy (an archer's own arrow) or a Set of enemies to skip. Rolling enemies (i-frames) can't be hit.
  segmentHit(a, b, pad = 0, exclude = null) {
    let best = null, bestE = null;
    for (const e of this._enemies) {
      if (e.fading || e.invulnerable || (exclude && (exclude === e || exclude.has?.(e) || (exclude.faction && exclude.faction === e.faction)))) continue;
      const h = capsulesSegmentHit(a, b, e.caps, pad, e.bounds);
      if (h && (!best || h.score < best.score)) { best = h; bestE = e; }
    }
    // online (multiplayer.js): other people's fighters and, off the host, copies of the host's enemies.
    // localAttack: the player's own weapons (no exclude, or a thrown spear's hit set with no side) — allies on
    // a no-friendly-fire server are passed through.
    const localAttack = !exclude || (exclude instanceof Set && !exclude.faction);
    if (this.extraTargets) for (const e of this.extraTargets) {
      if (!e.alive || e.invulnerable || !e.caps?.length || (exclude && (exclude === e || exclude.has?.(e) || (exclude.faction && exclude.faction === e.faction)))) continue;
      if (localAttack && e.shielded) continue;
      const h = capsulesSegmentHit(a, b, e.caps, pad, e.bounds);
      if (h && (!best || h.score < best.score)) { best = h; bestE = e; }
    }
    if (!best) return null;
    return { enemy: bestE, ...capsuleHitInfo(a, b, best) };
  }

  applyHit(hit, opts = {}) {
    if (!hit || !hit.enemy || hit.enemy.fading || hit.enemy.disposed) return { killed: false, severity: 0 };
    return hit.enemy.receiveHit(hit, opts);
  }
}

// Wound decals + blood streaks on any rigged body. host: { gore, wounds, decalGeos, ownedMaterials }.
export function makeWoundVisual(host, wound, surf, type, dir, edge, power, hit, snap) {
  return Enemy.prototype._woundVisual.call(host, wound, surf, type, dir, edge, power, hit, snap);
}
