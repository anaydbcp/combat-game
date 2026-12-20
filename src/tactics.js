// The STRONG brain (Esc menu: each war side, or the enemies in a normal fight). Same body, same kit, same damage,
// health and speeds as anyone else — only the decisions change:
//  - always carries everything (sword, spear, hammer, bow) and keeps switching to what suits the moment: the bow at
//    range and point-blank, a spear throw at someone busy, the spear from outside sword reach, the sword (cut or
//    unblockable thrust) in close, a boot to break a guard, the hammer to smash a guard aside or flatten someone,
//    a jump slam on anyone lying or kneeling;
//  - hit and run: a flurry, then out of reach and circling, back in the moment you commit;
//  - reads you almost perfectly (perfect blocks, a step off a stab the instant it's let go, rolls under a maul) and
//    comes straight back in after a dodge;
//  - rolls in to close the gap on an archer, hops off a drawn bow's line, keeps its range and its cover with the bow;
//  - fights in COMBOS (the library below thinkStrong): roll out / arrow at the head / spear thrown / hammer jump,
//    boot then thrust, cut-cut-thrust, bait-and-riposte, javelin then charge... chosen for the range, the weapons, what
//    the other one is doing and how they've been fighting (watch(): blocking, rolling, swinging, shooting), what has
//    already worked on them, and never the same one twice running;
//  - takes your sword when you leave it in them, and fights with two.
// Enemy (enemy.js) calls in here only when e.tac is set (setBrain('strong')).
import * as THREE from 'three';
import { SLASHES } from './moves.js';

export const STRONG_SKILL = 0.98;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = THREE.MathUtils.clamp;
const angleDelta = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
const _r = new THREE.Vector3(), _side = new THREE.Vector3(), _h = new THREE.Vector3();
const ATTACK_STATES = new Set(['slash', 'stab', 'stabCharge', 'spearPoke', 'hammerSwing', 'hammerDive', 'spearDive', 'spearThrow', 'hammerThrow']);
const KICK_REACH = 1.5;

export function newTactics() {
  return {
    mode: 'melee', kind: 'sword', planT: 0, swapCD: 0, jumpCD: rand(0.5, 2), kickCD: rand(0.5, 2), rollCD: rand(0.4, 1.4),
    spaceT: 0, throwCD: rand(1, 3), throwT: 0, baitT: 0, baitMax: rand(1, 2.2), arrowCD: 0, hopCD: rand(1, 3), uses: 0, chain: 0, blocked: 0, wasLow: false,
    combo: null, comboCD: rand(0.2, 0.8), recent: [], aimHead: null,
  };
}
export const strongDefenseCD = () => rand(0.15, 0.35);

// Is the one they're fighting right there in front of the boot (and not rolling, in the air, down or on a blade)?
export function kickTarget(e, foe) {
  if (!foe) return false;
  const dx = foe.position.x - e.position.x, dz = foe.position.z - e.position.z, d = Math.hypot(dx, dz);
  if (d > KICK_REACH || d < 1e-3) return false;
  if ((dx * Math.sin(e.facing) + dz * Math.cos(e.facing)) / d < 0.55) return false;
  if (foe === e.mgr.player) {
    if (foe.invulnerable || foe.airborne || foe.impaledBy || foe.skewer || ['dead', 'down', 'stagger', 'roll'].includes(foe.state)) return false;
    return typeof foe.stagger === 'function';
  }
  return !foe.down && !foe.invulnerable && !foe.jump && !!foe.alive;
}

// What the one they're fighting is doing right now.
function readFoe(e, dirP) {
  const f = e.foe, mgr = e.mgr, low = e._foeLow();
  if (f === mgr.player) {
    const attacking = ATTACK_STATES.has(f.state);
    return {
      isP: true, ready: true, weapon: f.weapon, aiming: f.weapon === 'bow' && !!f.aiming, aimingAtMe: mgr.playerAimingAt(e),
      attacking, attackingMe: attacking && f.forwardVec().dot(_r.copy(dirP).negate()) > 0.4, busy: mgr.playerVulnerable(),
      canBlock: f.weapon === 'sword' && !f.swordAway, blocking: f.state === 'block', low,
    };
  }
  const a = f.attack, attacking = !!a && a.kind !== 'pickup' && !a.hold;
  return {
    ready: !f.ai || f.ai.cooldown < 0.35 || !!f.ai.riposte, // (another fighter: could they swing at me right now?)
    isP: false, weapon: f.weapon === 'bow' ? 'bow' : (f.meleeKind ?? 'sword'), aiming: !!f.aiming, aimingAtMe: !!f.aiming && f.foe === e,
    attacking, attackingMe: attacking && f.foe === e, busy: e._foeVulnerable(), canBlock: !!f.canBlockWith, blocking: !!f.block, low,
  };
}

const has = (e, k) => !!e.kit?.[k] && !(k === 'sword' && e.swordless);

// From Enemy._behaviour (fighting, not mid-roll / attack / stagger). Fills desired, returns the way to face.
export function thinkStrong(e, dt, dist, dirP, targetYaw, desired) {
  const T = e.tac, ai = e.ai, mgr = e.mgr;
  T.planT -= dt; T.swapCD -= dt; T.jumpCD -= dt; T.kickCD -= dt; T.rollCD -= dt; T.spaceT -= dt; T.throwCD -= dt; T.hopCD -= dt; T.comboCD -= dt;
  if (e.jump) return targetYaw; // in the air: nothing to decide
  const F = readFoe(e, dirP);
  watch(e, F, dt, dist);
  ai.punish = mgr.isPunisher(e);
  // someone kneeling out in the open: a free arrow
  if (e.weapon === 'bow') {
    if (F.low && !ai.lowShot) { ai.lowShot = true; e.archer.cooldown = Math.min(e.archer.cooldown, rand(0.05, 0.3)); }
    if (!F.low) ai.lowShot = false;
  }
  // a combo under way: see it through (or drop it the moment it stops making sense)
  if (T.combo && !comboStillGood(e, T.combo, F, dist)) endCombo(e, false);
  const c = { e, F, dt, dist, dirP, desired, T };
  if (T.combo && runCombo(c)) return targetYaw;
  // the spear / hammer they threw is lying out there: go and get it when nobody's on them
  if (!ai.punish && !F.low) { const got = e._fetchTick(dt, dist, desired); if (got) return got.faceYaw ?? targetYaw; }
  // the next combo: what this moment (and this opponent) calls for
  const role = T.comboCD <= 0 && !e.attack && !e.swap ? comboRole(e, dist) : false;
  if (role) {
    const def = pickCombo(e, F, dist, role === 'ranged');
    if (def) { startCombo(e, def, F); if (runCombo(c)) return targetYaw; }
    else T.comboCD = rand(0.15, 0.3);
  }
  if (T.planT <= 0 || F.low !== T.wasLow || (e.swordless && (has(e, 'spear') || has(e, 'hammer')))) { T.planT = rand(0.25, 0.45); plan(e, F, dist); }
  T.wasLow = F.low;

  if (T.mode === 'bow') {
    if (e.weapon !== 'bow') {
      if (!e.swap && (dist > 3.4 || F.low || F.busy)) e._wantWeapon('bow');
      else if (!e.swap) { giveGround(desired, dirP); return targetYaw; } // back out of reach first
      if (dist < 2.5) giveGround(desired, dirP);
      return targetYaw;
    }
    if (e.swap) return targetYaw;
    return e._thinkArcher(dt, dist, dirP, targetYaw, desired);
  }
  // melee or a throw: the right thing in hand first
  const holding = e.weapon === 'sword' && !e.sword.userData.emptyHand && !e.swordless ? e.meleeKind : null;
  // a swap leaves you open for a moment: only out of their reach (or when they're down / busy)
  const safe = dist > 3.4 || F.low || F.busy || !holding;
  if (holding !== T.kind && !e.swap && !e.attack && has(e, T.kind) && safe && (T.swapCD <= 0 || !holding || T.mode === 'throw' || F.low)) {
    e._wantMelee(T.kind); T.swapCD = rand(1.6, 2.8); T.uses = 0;
  }
  if (e.swap || !holding) { if (dist < 2.5) giveGround(desired, dirP); else strafe(e, desired, dirP, 1.4); return targetYaw; }
  if (T.mode === 'throw') { throwPlay(e, F, dt, dist, dirP, desired); return targetYaw; }
  if (ai.role === 'reserve' && !ai.pressed && !ai.punish) { e._thinkReserve(dt, dist, dirP, desired); return targetYaw; }
  fight(e, F, dt, dist, dirP, desired);
  return targetYaw;
}

// ================================================================================================================
// Combos. A combo is a named run of steps, played through in order: each step waits for its moment (range, facing,
// the other's guard / roll / swing) and gives up if the moment never comes. Which combo is chosen depends on the range,
// what's in hand, what the other one has in hand and is doing, how they've been fighting (blocking a lot, rolling a
// lot, swinging a lot: watch()), what has already worked on them, and what was just done (nothing twice running).
// Steps (STEPS below): equip, roll, hop, range, strike (a cut / thrust / kick / poke / maul), throw, shoot, jumpSlam,
// bait (sit on the edge of their reach, sword up, until they commit: the perfect block opens a riposte), wait.
// ================================================================================================================
const AIR_T = 0.62;            // seconds a jump spends in the air (JUMP_SPEED / JUMP_GRAVITY in enemy.js, there and back)
const COMBO_MAX_T = 12;

// How this one fights, as watched by the strong (shared between them: they all learn the same opponent).
function habits(f) {
  return (f._read ??= { frame: -1, t: 0, atk: 0, rolls: 0, blocks: 0, jumps: 0, bowT: 0, swings: 0, blocked: 0, dodged: 0, landed: 0, prev: '', learn: {} });
}
function watch(e, F, dt, dist) {
  const f = e.foe, mgr = e.mgr, H = habits(f);
  if (H.frame === mgr.frame || dist > 8) return; // (once a frame, however many are watching)
  H.frame = mgr.frame;
  H.t += dt;
  const st = F.isP ? (f.airborne ? 'air' : f.state) : f.roll ? 'roll' : f.block ? 'block' : f.jump ? 'air' : F.attacking ? 'atk' : 'idle';
  if (st !== H.prev) {
    if (F.attacking && dist < 4.5) H.atk++;
    if (st === 'roll') H.rolls++;
    if (st === 'block') H.blocks++;
    if (st === 'air') H.jumps++;
    H.prev = st;
  }
  if (F.aiming) H.bowT += dt;
}
// 0..1 tendencies (with a prior, so a few seconds of watching don't swing it wildly)
function tendencies(f) {
  const H = habits(f), t = Math.max(H.t, 6);
  return {
    H,
    aggr: clamp(H.atk / t / 0.8, 0, 1),                         // swings at you about once a second or more: 1
    guard: clamp((H.blocks + 2 * H.blocked + 1) / (H.atk + H.blocks + 2 * H.swings + 4) * 2.2, 0, 1),
    roller: clamp((H.rolls + H.dodged + 0.5) / t / 0.35, 0, 1),
    jumper: clamp(H.jumps / t / 0.3, 0, 1),
    archer: clamp(H.bowT / t * 2, 0, 1),
  };
}

const holdingOf = (e) => e.swap ? null : e.weapon === 'bow' ? 'bow' : !e.sword?.userData.emptyHand && !e.swordless ? e.meleeKind : null;
const foeVel = (e) => { const f = e.foe; return (f === e.mgr.player ? f.vel : f.moveVel) ?? _h.set(0, 0, 0); };
// how far their weapon reaches (centre to centre), from what they hold
function foeReach(e, F) {
  if (!F.isP) return (e.foe.engageRange ?? 1.7) + 0.5;
  return { sword: 2.3, spear: 3.1, hammer: 2.2, bow: 1.4 }[F.weapon] ?? 2.3;
}
const faceOk = (e, dirP, tol = 0.45) => Math.abs(angleDelta(e.facing, Math.atan2(dirP.x, dirP.z))) < tol;
const foeRolling = (e) => { const f = e.foe; return f === e.mgr.player ? f.state === 'roll' && f.stateTime < 0.6 : !!f.roll || !!f.invulnerable; };
// Someone lying on the ground: where their torso is, and the way the body lies (feet -> head). Standing on that line
// past the head, facing them, the overhead / the thrust comes down on the trunk instead of the ground beside it.
const _t = new THREE.Vector3();
function lyingLine(e) {
  const f = e.foe, isP = f === e.mgr.player;
  if (!(isP ? f.state === 'down' : !!f.down)) return null;
  const bone = isP ? f.ik?.torso : f.bones?.Torso ?? f.bones?.Hips;
  if (!bone) return null;
  bone.getWorldPosition(_t);
  let ux = _t.x - f.position.x, uz = _t.z - f.position.z;
  const l = Math.hypot(ux, uz);
  if (l < 0.3) return null;
  ux /= l; uz /= l;
  return { x: _t.x, z: _t.z, ux, uz };
}
// steer to a spot (returns how far off it still is)
function goTo(e, desired, x, z, maxSp = 4.6) {
  const dx = x - e.position.x, dz = z - e.position.z, d = Math.hypot(dx, dz);
  if (d > 1e-3) desired.set(dx / d, 0, dz / d).multiplyScalar(clamp(d * 3, 0, maxSp));
  else desired.set(0, 0, 0);
  return d;
}
const SLAM_AT = 1.35, THRUST_AT = 1.3; // torso this far in front for the overhead / the downward thrust

const moveKind = { slash: 'sword', stab: 'sword', poke: 'spear', triple: 'spear', hswing: 'hammer', slam: 'hammer' };

const STEPS = {
  // the weapon for the next part in hand (a swap is an opening: only out of their reach, or while they can't answer)
  equip(c, s) {
    const { e, F, dist, dirP, desired } = c;
    if (holdingOf(e) === s.kind) return 'next';
    if (s.kind !== 'bow' && !has(e, s.kind)) return 'fail';
    if (!e.swap) {
      const threat = dist < foeReach(e, F) + 0.7 && !F.busy && !F.low && F.ready;
      if (threat && (s.st.t < 0.9 || F.attackingMe)) { giveGround(c.desired, dirP, 2.6); strafe(e, desired, dirP, 1.2); return s.st.t > 2 ? 'fail' : 'run'; }
      if (s.kind === 'bow') e._wantWeapon('bow'); else e._wantMelee(s.kind);
    }
    if (dist < 2.6 && !F.low) giveGround(desired, dirP, 1.8); else strafe(e, desired, dirP, 1.3);
    return s.st.t > 2.2 ? 'fail' : 'run';
  },
  // 'back' (out of reach, opening the range), 'in' (closing it, a little off the line), 'side'
  roll(c, s) {
    const { e, dirP } = c;
    if (s.st.go) return e.roll ? 'run' : 'next';
    if (s.dir === 'in' && c.dist < 3) return 'next';                 // already there
    if (s.dir === 'back' && c.dist > 7) return 'next';
    if (e.roll || e.attack || e.jump) return s.st.t > 1 ? 'fail' : 'run';
    e._startRoll(s.dir, dirP);
    if (!e.roll) return 'fail';
    s.st.go = true; c.T.rollCD = rand(0.8, 1.4);
    return 'run';
  },
  // off the line with a hop (spoils a drawn bow's aim; the air is no place to be in reach of a blade)
  hop(c, s) {
    const { e, dirP } = c;
    if (s.st.go) return 'next'; // (thinkStrong doesn't come here while in the air: landed)
    if (c.dist < 3.2) return 'next';
    const side = _side.set(dirP.z, 0, -dirP.x).multiplyScalar(e.ai.strafeDir * 3.2);
    if (s.back) side.addScaledVector(dirP, -1.8);
    if (!e.hop(side)) return s.st.t > 0.6 ? 'next' : 'run';
    s.st.go = true; c.T.hopCD = rand(1, 2);
    return 'run';
  },
  // into a band of range (soft: carry on anyway when the time's up)
  range(c, s) {
    const { e, dist, dirP, desired } = c;
    if (dist >= s.min && dist <= s.max) return 'next';
    const want = (s.min + s.max) / 2;
    desired.copy(dirP).multiplyScalar(clamp((dist - want) * 2.4, -3.6, 4.8));
    strafe(e, desired, dirP, 0.8);
    return s.st.t > (s.time ?? 1.6) ? (s.soft ? 'next' : 'fail') : 'run';
  },
  // a cut / thrust / boot / poke / maul: closes to its range and goes the moment it can land
  strike(c, s) {
    const { e, F, dist, dirP, desired, T } = c;
    if (s.st.go) return e.attack ? 'run' : 'next';
    const k = holdingOf(e);
    if (s.move !== 'kick' && moveKind[s.move] !== k) return 'fail';
    if (s.move === 'kick' && !k) return 'fail';
    const reach = s.move === 'kick' ? KICK_REACH - 0.35 : e.engageRange;
    const side = _side.set(dirP.z, 0, -dirP.x);
    const L = (s.move === 'slam' || s.move === 'stab') ? lyingLine(e) : null;
    if (L) { // on the ground: from past their head, along the body
      const at = s.move === 'slam' ? SLAM_AT : THRUST_AT;
      const off = goTo(e, desired, L.x + L.ux * at, L.z + L.uz * at, 4.8);
      if (off < 0.4 && faceOk(e, dirP, 0.35) && e.mgr.canAttack(e, true)) {
        e.nextMove = s.move; e._startAttack(dist);
        if (!e.attack) return 'fail';
        s.st.go = true;
        return 'run';
      }
      return s.st.t > (s.time ?? 3) ? 'fail' : 'run';
    }
    const opening = F.busy || F.low || e.ai.riposte;
    // their swing is coming: the defence takes it, then straight back in. Mid-roll: wait for them to come up out of it
    // (the recovery is the opening). A blocker with the guard up: wait it out, unless it's the thrust / boot / maul
    // that goes through it.
    const guardUp = F.blocking && (s.move === 'slash' || s.move === 'poke' || s.move === 'triple');
    const hold = (F.attackingMe && !opening) || foeRolling(e) || guardUp;
    const r = hold ? reach + 0.5 : reach - 0.1;
    desired.copy(dirP).multiplyScalar(clamp((dist - r) * 2.4, -2.4, dist > 3.5 ? (F.low ? 5.4 : 4.6) : 2.8));
    if (dist < reach + 1.2 && !opening) desired.addScaledVector(side, e.ai.strafeDir * 0.7);
    if (!hold && dist < reach + 0.45 && (s.move === 'kick' || dist > reach - 0.65) && faceOk(e, dirP) && e.weakness < 0.8 && e.mgr.canAttack(e, true)) {
      if (s.move === 'kick' && !kickTarget(e, e.foe)) return s.st.t > (s.time ?? 2.4) ? 'fail' : 'run';
      e.nextMove = s.move === 'slash' ? null : s.move;
      e._startAttack(dist, s.move === 'slash' ? (s.idx ?? ((Math.random() * SLASHES.length) | 0)) : null);
      if (!e.attack) return 'fail';
      s.st.go = true;
      if (s.move === 'kick') T.kickCD = rand(1.2, 2.2);
      return 'run';
    }
    return s.st.t > (s.time ?? 2.4) ? 'fail' : 'run';
  },
  // the spear / hammer in hand, thrown: from out of reach, when they're not mid-roll and the line's clear
  throw(c, s) {
    const { e, F, dist, dirP, desired } = c, mgr = e.mgr;
    if (s.st.go) return e.attack?.kind === 'throw' ? 'run' : 'next';
    const k = holdingOf(e);
    if (k !== 'spear' && k !== 'hammer') return 'fail';
    const lo = s.min ?? 3.8;
    if (dist < lo) giveGround(desired, dirP, 3);
    else if (dist > 15) desired.copy(dirP).multiplyScalar(3.5);
    else strafe(e, desired, dirP, 0.9);
    if (dist >= lo && dist <= 16.5 && faceOk(e, dirP, 0.3) && !foeRolling(e) && !e.foe.invulnerable
      && mgr.lineClear(e.position, e.foe.position) && !mgr.friendlyInLine(e) && mgr.canThrow(e) && !e.attack) {
      e._startThrow();
      s.st.go = true; c.T.throwCD = rand(1.5, 3);
      return 'run';
    }
    return s.st.t > (s.time ?? 2.4) ? 'fail' : 'run';
  },
  // the bow: drawn and loosed (at the head when they're steady enough to hit it)
  shoot(c, s) {
    const { e, F, dist, dirP, desired, T } = c, A = e.archer, mgr = e.mgr;
    if (holdingOf(e) !== 'bow') return 'fail';
    s.st.shots ??= A.shots;
    if (A.shots > s.st.shots) { T.aimHead = null; return 'next'; }
    if (s.st.t > 2.8) { T.aimHead = null; return 'fail'; }
    const v = foeVel(e), steady = Math.hypot(v.x, v.z) < 1.6 || F.low || F.aiming || F.blocking;
    T.aimHead = s.head !== false && (steady || dist < 9);
    if (A.phase === 'idle') {
      const clear = e._shotClear(dist);
      if (A.cooldown <= 0 && clear && mgr.canShoot(e)) {
        A.phase = 'draw'; A.draw = 0; A.holdT = 0;
        A.err = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
      } else if (!clear && dist >= 2.3) strafe(e, desired, dirP, 1.8); // (a better angle)
    }
    if (dist < 2.4) giveGround(desired, dirP, 2.2);
    else strafe(e, desired, dirP, e.aiming ? 0.6 : 1.1);
    return 'run';
  },
  // up and down on them with the hammer, where they'll be when it lands
  jumpSlam(c, s) {
    const { e, F, dist, dirP, desired, T } = c, f = e.foe;
    if (s.st.go) return e.attack || e.jump ? 'run' : 'next';
    if (holdingOf(e) !== 'hammer') return 'fail';
    const v = foeVel(e), lead = F.low ? 0 : 0.55;
    const L = lyingLine(e);
    if (L) { // lying: line up past their head first, then come down on the trunk
      const ox = L.x + L.ux * 3.3, oz = L.z + L.uz * 3.3;
      const off = Math.hypot(ox - e.position.x, oz - e.position.z);
      const lx = L.x - e.position.x, lz = L.z - e.position.z, ld = Math.hypot(lx, lz);
      if (off > 0.7 && !s.st.lined) { goTo(e, desired, ox, oz, 4.8); return s.st.t > (s.time ?? 3.2) ? 'fail' : 'run'; }
      s.st.lined = true;
      if (ld > 4.4 || ld < 2.2 || !faceOk(e, dirP, 0.35) || !e.mgr.canAttack(e, true)) { goTo(e, desired, ox, oz, 2); return s.st.t > (s.time ?? 3.2) ? 'fail' : 'run'; }
      const sp = clamp((ld - SLAM_AT) / AIR_T, 1.2, 5.5);
      if (e.hop(_h.set(lx / ld * sp, 0, lz / ld * sp))) { e.nextMove = 'dive'; e._startAttack(dist); s.st.go = true; T.jumpCD = rand(1.2, 2.2); }
      return 'run';
    }
    const tx = f.position.x + v.x * lead - e.position.x, tz = f.position.z + v.z * lead - e.position.z, d = Math.hypot(tx, tz);
    if (d < 2.0) giveGround(desired, dirP, 2.4);
    else if (d > 4.3) desired.copy(dirP).multiplyScalar(clamp((d - 3.4) * 2.4, 1, 4.8));
    else strafe(e, desired, dirP, 0.5);
    const hold = (F.attackingMe && !F.busy && !F.low) || foeRolling(e);
    if (!hold && d >= 2.0 && d <= 4.4 && faceOk(e, dirP, 0.4) && e.mgr.canAttack(e, true)) {
      const sp = clamp((d - 1.1) / AIR_T, 1.2, 5.5);
      if (e.hop(_h.set(tx / d * sp, 0, tz / d * sp))) {
        e.nextMove = 'dive'; e._startAttack(dist);
        s.st.go = true; T.jumpCD = rand(1.2, 2.2);
        return 'run';
      }
    }
    return s.st.t > (s.time ?? 2.6) ? 'fail' : 'run';
  },
  // sword up on the edge of their reach, waiting for them to commit (a perfect block opens the riposte), or for an
  // opening of any kind. Gives up waiting after s.max and goes anyway.
  bait(c, s) {
    const { e, F, dist, dirP, desired } = c;
    if (e.ai.riposte || F.busy || F.low) return 'next';
    if (s.st.t > s.max) return 'next';
    const edge = foeReach(e, F) + 0.3;
    desired.copy(dirP).multiplyScalar(clamp((dist - edge) * 2.2, -3, 2.4));
    desired.addScaledVector(_side.set(dirP.z, 0, -dirP.x), e.ai.strafeDir * 1.5);
    return 'run';
  },
  // circle at a distance for a moment
  wait(c, s) {
    const { e, dist, dirP, desired } = c;
    if (s.st.t > s.time) return 'next';
    desired.copy(dirP).multiplyScalar(clamp((dist - (s.at ?? 4)) * 2, -2.5, 2.5));
    strafe(e, desired, dirP, 1.6);
    return 'run';
  },
};

function runCombo(c) {
  const C = c.T.combo;
  C.t += c.dt;
  for (let n = 0; n < 4; n++) { // (a step that's already done hands straight on to the next, in the same frame)
    const s = C.steps[C.i];
    if (!s) { endCombo(c.e, true); return false; }
    if (!s.st) {
      s.st = { t: 0 };
      if (s.if && !s.if(c)) { C.i++; continue; }
    } else if (n === 0) s.st.t += c.dt;
    const r = STEPS[s.do](c, s);
    if (r === 'run') return true;
    if (r === 'fail') { endCombo(c.e, false); return false; }
    C.i++;
  }
  return true;
}
function startCombo(e, def, F) {
  const T = e.tac, f = e.foe;
  T.combo = { name: def.name, finisher: !!def.finisher, steps: def.steps.map((s) => ({ ...s, st: null })), i: 0, t: 0, foe: f, blood0: f.blood ?? 0, low0: F.low };
  T.recent.unshift(def.name); T.recent.length = Math.min(T.recent.length, 5);
}
function endCombo(e, finished) {
  const T = e.tac, C = T.combo;
  if (!C) return;
  T.combo = null;
  T.aimHead = null;
  (T.log ??= []).push(`${C.name}:${finished ? 'done' : 'gave up at ' + (C.steps[C.i]?.do ?? '?') + (C.steps[C.i]?.kind ?? C.steps[C.i]?.move ?? '')}`); // (dev: e.tac.log)
  if (T.log.length > 40) T.log.shift();
  const f = C.foe;
  if (f) { // what worked on them
    const lowNow = f === e.mgr.player ? f.state === 'down' || f.state === 'dead' : !!f.down || !f.alive;
    const won = (f.blood ?? 0) < C.blood0 - 0.5 || (lowNow && !C.low0);
    const L = (habits(f).learn[C.name] ??= { n: 0, hit: 0 });
    L.n++; if (won) L.hit++;
  }
  T.comboCD = finished ? rand(0.05, 0.45) : rand(0.2, 0.5);
  T.planT = 0;
  if (finished && Math.random() < 0.4) { T.spaceT = rand(0.3, 0.8); T.comboCD = Math.max(T.comboCD, T.spaceT * 0.8); } // out and circling for a beat, then the next one
}
function comboStillGood(e, C, F, dist) {
  if (C.foe !== e.foe || !e._foeAlive() || C.t > COMBO_MAX_T || e.weakness > 0.85) return false;
  if (F.low && !C.low0 && !C.finisher) { // they've gone down: stop what you were doing and finish them
    const s = C.steps[C.i];
    if (!s || !(s.do === 'jumpSlam' || (s.do === 'strike' && (s.move === 'stab' || s.move === 'slam')))) return false;
  }
  return true;
}
// who may start one: a fighter in the fight (not one waiting their turn in the ring, unless walked up to)
// ('ranged': an archer holding its place in a war party only plays the ones that never close in)
function comboRole(e, dist) {
  const ai = e.ai;
  if (ai.role === 'reserve' && !ai.pressed && !ai.punish) return false;
  if (ai.role === 'archer' && dist > 4.5 && !ai.punish) return 'ranged';
  return true;
}
const RANGED_STEPS = new Set(['equip', 'shoot', 'throw', 'hop', 'wait']);

// ---- the library ----
const eq = (kind) => ({ do: 'equip', kind });
const roll = (dir) => ({ do: 'roll', dir });
const hit = (move, idx, extra) => ({ do: 'strike', move, idx, ...extra });
const shoot = (head = true) => ({ do: 'shoot', head });
const toss = (min) => ({ do: 'throw', min });
const slamJump = { do: 'jumpSlam' };
const range = (min, max, time = 1.6, soft = true) => ({ do: 'range', min, max, time, soft });
const bait = (max) => ({ do: 'bait', max });
const hop = (back = false) => ({ do: 'hop', back });
const onlyIf = (fn, step) => ({ ...step, if: fn });
const low = (c) => c.F.low;
const up = (c) => !c.F.low;
const far = (d) => (c) => c.dist > d;
// (x: the situation — see situation())
const COMBOS = [
  // roll out, an arrow at the head, the spear after it, then down on them with the hammer
  { name: 'storm', need: ['spear', 'hammer'], band: [0, 6], steps: [roll('back'), eq('bow'), shoot(), eq('spear'), range(4.5, 11, 1.2), toss(4.2), eq('hammer'), slamJump, onlyIf(low, hit('slam'))],
    score: (x) => 1.1 * (x.dist < 3.5 ? 1 : 0.7) * (1.4 - x.aggr * 0.6) * (x.hurt > 0.3 ? 1.4 : 1) },
  // the boot into a guard, the thrust while they're off balance
  { name: 'boot-thrust', need: ['sword'], band: [0, 4], steps: [eq('sword'), hit('kick'), hit('stab')],
    score: (x) => 0.6 + 1.4 * x.guard + (x.F.canBlock ? 0.4 : 0) },
  // cut, cut, then the thrust they can't parry
  { name: 'cut-cut-thrust', need: ['sword'], band: [0, 4.5], steps: [eq('sword'), hit('slash', 0), hit('slash', 1), hit('stab')],
    score: (x) => 0.7 + 1.1 * x.guard + (x.blockOpen ? 0.6 : 0) },
  // cut, boot, overhead
  { name: 'cut-boot-overhead', need: ['sword'], band: [0, 4], steps: [eq('sword'), hit('slash', 1), hit('kick'), hit('slash', 2)],
    score: (x) => 0.6 + 0.8 * x.guard + (x.blockOpen ? 0.5 : 0) },
  // their guard's down (just used / on cooldown): a storm of cuts
  { name: 'flurry', need: ['sword'], band: [0, 3.6], steps: [eq('sword'), hit('slash', 0), hit('slash', 1), hit('slash', 2)],
    score: (x) => (x.blockOpen ? 2.2 : 0.25) * (1.2 - x.roller * 0.5) },
  // two swords: double cuts into the double thrust (which can tear them apart)
  { name: 'twin-fangs', need: ['sword'], band: [0, 4.5], steps: [eq('sword'), hit('slash', 0), hit('slash', 1), hit('stab')],
    score: (x) => (x.dual ? 3.2 : 0) },
  { name: 'twin-skewer', need: ['sword'], band: [0, 5.5], steps: [eq('sword'), onlyIf(far(3.2), roll('in')), hit('stab'), hit('slash', 2)],
    score: (x) => (x.dual ? 2.2 + x.guard : 0) },
  // sword up, wait for them to swing, perfect block, riposte thrust, cut
  { name: 'riposte', need: ['sword'], band: [0, 5], steps: [eq('sword'), bait(2.6), hit('stab'), hit('slash', 0)],
    score: (x) => (x.F.isP || x.F.weapon !== 'bow' ? 0.4 + 2.2 * x.aggr : 0) * (x.dual ? 1.3 : 1) },
  // let them roll, then run them through on the way up
  { name: 'read-the-roll', need: ['sword'], band: [0, 4.5], steps: [eq('sword'), hit('slash', 2), hit('stab'), hit('kick')],
    score: (x) => 0.3 + 2 * x.roller },
  // roll in under the bow and thrust
  { name: 'roll-in-thrust', need: ['sword'], band: [3, 7.5], steps: [eq('sword'), roll('in'), hit('stab'), hit('slash', 0)],
    score: (x) => (x.F.aiming || x.F.weapon === 'bow' ? 2.4 : 0.5) + (x.F.busy ? 0.8 : 0) },
  // the spear's reach: two jabs from where a sword can't answer, the flurry if they're caught
  { name: 'spear-fence', need: ['spear'], band: [1.6, 5.5], steps: [eq('spear'), range(2.3, 3.2, 1), hit('poke'), hit('poke'), hit('triple')],
    score: (x) => (x.F.weapon === 'sword' || x.F.weapon === 'hammer' ? 1.3 : 0.5) * (x.dist > 2.4 ? 1.3 : 0.8) },
  // jab, boot, jab
  { name: 'spear-boot', need: ['spear'], band: [0, 4.5], steps: [eq('spear'), hit('kick'), hit('triple')],
    score: (x) => 0.5 + 0.9 * x.guard },
  // a javelin, then in behind it while they're still getting out of its way
  { name: 'javelin-charge', need: ['spear', 'sword'], band: [5, 14], steps: [eq('spear'), toss(5), eq('sword'), onlyIf(far(3.4), roll('in')), hit('stab'), hit('slash', 1)],
    score: (x) => 1.3 + (x.F.busy || x.F.aiming ? 1 : 0) },
  // step back out of reach and throw the spear point-blank
  { name: 'backstep-javelin', need: ['spear'], band: [0, 4], steps: [roll('back'), eq('spear'), toss(3.8), eq('sword'), hit('stab')],
    score: (x) => 0.6 + 0.8 * (1 - x.aggr) + (x.hurt > 0.3 ? 0.6 : 0) },
  // the maul: smash the guard aside, the overhead if they're down, else the boot and the swing again
  { name: 'guard-smasher', need: ['hammer'], band: [0, 4.2], steps: [eq('hammer'), hit('hswing'), onlyIf(low, hit('slam')), onlyIf(up, hit('kick')), onlyIf(up, hit('hswing'))],
    score: (x) => 0.5 + 1.6 * x.guard + (x.F.blocking ? 0.8 : 0) },
  // boot, then the overhead while they stagger
  { name: 'boot-maul', need: ['hammer'], band: [0, 4], steps: [eq('hammer'), hit('kick'), hit('slam')],
    score: (x) => 0.6 + x.guard },
  // up and down on them with the hammer, then the swing (or the overhead if it put them down)
  { name: 'leaping-maul', need: ['hammer'], band: [1.8, 8], steps: [eq('hammer'), slamJump, onlyIf(low, hit('slam')), onlyIf(up, hit('hswing'))],
    score: (x) => 1.2 + (x.F.busy || x.F.aiming ? 0.9 : 0) + (x.jumpOk ? 0 : -0.8) },
  // the hammer thrown (it knocks them flat), then in with the sword before they're up
  { name: 'hurl-and-skewer', need: ['hammer', 'sword'], band: [5, 13], steps: [eq('hammer'), toss(5), eq('sword'), onlyIf(far(3.2), roll('in')), hit('stab')],
    score: (x) => 1.1 + (x.F.busy ? 0.6 : 0) },
  // the spear and the hammer thrown one after the other, then in
  { name: 'double-javelin', need: ['spear', 'hammer'], band: [6, 15], steps: [eq('spear'), toss(5.5), eq('hammer'), toss(5), eq('sword'), roll('in'), hit('stab')],
    score: (x) => 0.9 + x.archer * 1.2 },
  // an arrow to the head, then the hammer from the sky
  { name: 'arrow-maul', need: ['hammer'], band: [5, 13], steps: [eq('bow'), shoot(), eq('hammer'), range(2.4, 4.2, 2.2, false), slamJump, onlyIf(low, hit('slam'))],
    score: (x) => 1.1 + (x.jumpOk ? 0.3 : -0.6) },
  // two arrows, then the sword when they come
  { name: 'double-tap', need: [], band: [6, 30], steps: [eq('bow'), shoot(), shoot(false), shoot()],
    score: (x) => 0.7 + x.archer * 0.5 + (x.dist > 12 ? 1.4 : 0) + (x.hurt > 0.4 ? 0.6 : 0) },
  // a hop off the line of their bow, an arrow back at them
  { name: 'hop-shot', need: [], band: [6, 26], steps: [hop(), eq('bow'), shoot(), hop(), shoot()],
    score: (x) => (x.F.aiming || x.F.weapon === 'bow' ? 1.8 : 0.3) },
  // out of reach and an arrow in them from point-blank, then in with the spear
  { name: 'backstep-shot', need: ['spear'], band: [0, 4], steps: [roll('back'), eq('bow'), shoot(), eq('spear'), hit('poke'), hit('triple')],
    score: (x) => 0.5 + 0.8 * (1 - x.aggr) + (x.hurt > 0.3 ? 0.5 : 0) },
  // an arrow and then the spear thrown after it before they've settled
  { name: 'arrow-javelin', need: ['spear'], band: [6, 15], steps: [eq('bow'), shoot(), eq('spear'), toss(5), eq('sword')],
    score: (x) => 1.0 + x.archer * 0.6 },
  // a sword cut to draw the block, then the maul through the guard
  { name: 'cut-then-maul', need: ['sword', 'hammer'], band: [0, 4], steps: [eq('sword'), hit('slash', 0), roll('back'), eq('hammer'), slamJump],
    score: (x) => 0.5 + 0.9 * x.guard + (x.jumpOk ? 0.2 : -0.4) },
  // jab from range, then step in with the sword
  { name: 'poke-then-thrust', need: ['spear', 'sword'], band: [2, 5.5], steps: [eq('spear'), hit('poke'), roll('back'), eq('sword'), roll('in'), hit('stab')],
    score: (x) => 0.6 + 0.6 * x.guard },
  // ---- they're down / kneeling: finish it ----
  { name: 'fin-sky', finisher: true, need: ['hammer'], band: [1.8, 9], steps: [eq('hammer'), slamJump, onlyIf(low, hit('slam'))], score: (x) => 3 },
  { name: 'fin-maul', finisher: true, need: ['hammer'], band: [0, 6], steps: [eq('hammer'), hit('slam'), hit('slam')], score: (x) => 2.6 },
  { name: 'fin-thrust', finisher: true, need: ['sword'], band: [0, 6], steps: [eq('sword'), hit('stab'), hit('stab')], score: (x) => (x.dual ? 2.4 : 1.1) },
  { name: 'fin-javelin', finisher: true, need: ['spear'], band: [5, 15], steps: [eq('spear'), toss(5), eq('hammer'), slamJump], score: (x) => 1.6 },
  { name: 'fin-arrow', finisher: true, need: [], band: [7, 30], steps: [eq('bow'), shoot(), shoot()], score: (x) => 1.4 },
];

function situation(e, F, dist) {
  const f = e.foe, P = tendencies(f), mgr = e.mgr;
  const blockOpen = F.isP ? !F.canBlock || (f.blockCooldown ?? 0) > 0.3 || F.busy : !F.canBlock || (f.defenseCD ?? 0) > 0.3;
  return {
    F, dist, hold: holdingOf(e), hurt: e.weakness, dual: !!e.sword2 && has(e, 'sword'), blockOpen, jumpOk: true,
    aggr: P.aggr, guard: P.guard, roller: P.roller, archer: P.archer, jumper: P.jumper, learn: P.H.learn, mgr,
  };
}
// the weapon the combo starts with (its first equip), and whether changing to it right now is safe
function firstKind(def) { return def.steps.find((s) => s.do === 'equip')?.kind ?? null; }
function pickCombo(e, F, dist, rangedOnly = false) {
  const T = e.tac, x = situation(e, F, dist);
  const opts = [];
  let tot = 0;
  for (const def of COMBOS) {
    if (def.need.some((k) => !has(e, k))) continue;
    if (dist < def.band[0] || dist > def.band[1]) continue;
    if (!!def.finisher !== F.low) continue;
    if (rangedOnly && !(def.ranged ??= def.steps.every((st) => RANGED_STEPS.has(st.do) && st.kind !== 'sword'))) continue;
    let s = def.score(x);
    if (!(s > 0)) continue;
    // the first weapon: in hand already (best), or reached with a roll out first, or swapped in a safe moment
    const k = firstKind(def), opensWithRoll = def.steps[0].do === 'roll' && def.steps[0].dir === 'back';
    if (k && k !== x.hold && !opensWithRoll) {
      const exposed = dist < foeReach(e, F) + 0.7 && !F.busy && !F.low;
      s *= exposed ? 0.3 : 0.8;
    } else if (k === x.hold) s *= 1.35;
    // what's already worked on this one counts for more; what keeps failing, less
    const L = x.learn[def.name];
    if (L) s *= 0.5 + (L.hit + 1) / (L.n + 2);
    // never the same thing twice running
    const ri = T.recent.indexOf(def.name);
    if (ri >= 0) s *= [0.08, 0.3, 0.55, 0.75, 0.9][ri];
    s *= s; // (sharpen: the good choices win much more often, the rest still turn up)
    opts.push([def, s]); tot += s;
  }
  if (!opts.length) return null;
  let r = Math.random() * tot;
  for (const [def, s] of opts) if ((r -= s) <= 0) return def;
  return opts[opts.length - 1][0];
}

// Bow, steel or a throw — and which steel.
function plan(e, F, dist) {
  const T = e.tac, ai = e.ai, mgr = e.mgr;
  const melee = ['sword', 'spear', 'hammer'].filter((k) => has(e, k));
  const inBow = e.weapon === 'bow' && !e.swap;
  const prev = T.mode;
  let mode = 'melee';
  if (!melee.length) mode = 'bow';
  else if (F.low) mode = dist > 11 ? 'bow' : 'melee';                       // someone down: in for the kill (or a free arrow)
  else if (dist < 2.6) mode = 'melee';
  else if (ai.role === 'archer') mode = dist < 4.2 && F.weapon !== 'bow' ? 'melee' : 'bow';
  else if (ai.role === 'reserve' && !ai.pressed) {           // waiting their turn: a spear or a hammer thrown from the line
    mode = dist > 6 && dist < 15 && !ai.fetch && T.throwCD <= 0 && (has(e, 'spear') || has(e, 'hammer')) && mgr.canThrow(e) && Math.random() < 0.12 ? 'throw' : 'melee';
  }
  else if (F.weapon === 'bow' && dist < 22) mode = 'melee';                 // an archer: get in on him
  else if (inBow && dist < 8 && !F.attackingMe && Math.random() < 0.55) mode = 'bow'; // one more point-blank arrow first
  else if (dist > (inBow ? 9 : 15)) mode = 'bow';                           // ranging
  else if (dist > 5.5 && !ai.fetch && T.throwCD <= 0 && (has(e, 'spear') || has(e, 'hammer')) && mgr.canThrow(e) && Math.random() < 0.45) mode = 'throw';
  if (prev === 'throw' && T.throwT > 0 && mode !== 'bow' && dist > 4.5 && !ai.fetch) mode = 'throw'; // see it through
  if (mode === 'throw' && prev !== 'throw') {
    T.throwT = 2.6;
    T.kind = has(e, 'spear') && (!has(e, 'hammer') || F.low || Math.random() < 0.6) ? 'spear' : 'hammer';
  } else if (mode === 'melee' && (prev !== 'melee' || !has(e, T.kind) || F.low !== T.wasLow || Math.random() < 0.25)) {
    T.kind = pickKind(e, F, dist);
  }
  if (mode === 'throw' && T.throwT <= 0) { mode = 'melee'; T.kind = pickKind(e, F, dist); T.throwCD = rand(2, 4); }
  T.mode = mode;
}

function pickKind(e, F, dist) {
  const T = e.tac;
  if (F.low) return has(e, 'hammer') ? 'hammer' : has(e, 'spear') ? 'spear' : 'sword';
  const w = { sword: 0, spear: 0, hammer: 0 };
  if (has(e, 'sword')) w.sword = dist < 2.6 ? 3.2 : 1.6;
  if (has(e, 'spear')) w.spear = dist > 2.6 ? 1.8 : 0.5;                      // outreaches a sword
  if (has(e, 'hammer')) w.hammer = F.blocking || T.blocked >= 2 ? 3 : F.busy ? 1.4 : 0.55; // smashes a guard aside, knocks them flat
  if (F.weapon === 'spear' && w.sword) w.sword += 1;                          // inside a spear's reach
  if (e.sword2 && w.sword) w.sword *= 2.5;                                    // two blades: that's the power
  // keep changing: what's in hand loses its pull after a couple of goes, but nobody swaps for nothing
  const cur = e.meleeKind;
  if (w[cur]) w[cur] *= T.uses >= 2 ? 0.35 : 1.6;
  let r = Math.random() * (w.sword + w.spear + w.hammer);
  for (const k of ['sword', 'spear', 'hammer']) { if ((r -= w[k]) <= 0 && w[k] > 0) return k; }
  return has(e, cur) ? cur : ['sword', 'spear', 'hammer'].find((k) => has(e, k)) ?? 'sword';
}

// Up close with steel.
function fight(e, F, dt, dist, dirP, desired) {
  const T = e.tac, ai = e.ai, mgr = e.mgr, ENGAGE = e.engageRange;
  const facingOk = Math.abs(angleDelta(e.facing, Math.atan2(dirP.x, dirP.z))) < 0.5;
  const side = _side.set(dirP.z, 0, -dirP.x);
  // hit and run: out of their reach for a moment after a flurry, circling, waiting for them to commit
  if (T.spaceT > 0 && !F.busy && !F.low && !ai.riposte) {
    const want = ENGAGE + 1.0;
    desired.copy(dirP).multiplyScalar(clamp((dist - want) * 2.4, -3.4, 2.6));
    desired.addScaledVector(side, ai.strafeDir * 2.4);
    maybeHop(e, dt, desired, 0.35);
    return;
  }
  // a jump slam on someone lying or kneeling
  if (F.low && e.meleeKind === 'hammer' && dist > 2.0 && dist < 4.6 && T.jumpCD <= 0 && facingOk && mgr.canAttack(e, true)) {
    if (e.hop(_h.copy(dirP).multiplyScalar(clamp((dist - 1.1) / 0.62, 1.2, 5.5)))) { e.nextMove = 'dive'; e._startAttack(dist); T.jumpCD = rand(2, 3.5); }
    return;
  }
  // close the gap with a roll: on an archer, on someone busy, or just to get inside
  if (!F.low && dist > ENGAGE + 1.6 && dist < ENGAGE + 4.2 && T.rollCD <= 0 && !F.attackingMe && (F.aiming || (F.busy && !F.attacking))) {
    e._startRoll('in', dirP); T.rollCD = rand(1.4, 2.8); ai.cooldown = 0;
    return;
  }
  // the boot: into a guard, a drawn bow, or just to knock them off balance
  if (dist < KICK_REACH && T.kickCD <= 0 && !F.low && facingOk && !F.attackingMe && mgr.canAttack(e, F.busy)
    && (F.canBlock || F.blocking || F.weapon === 'bow' || F.aiming || Math.random() < 0.3) && kickTarget(e, e.foe)) {
    e.nextMove = 'kick'; e._startAttack(dist); T.kickCD = rand(2.2, 4);
    return;
  }
  // never swing into a swing that's coming at them (the defence takes it), and against another fighter, go when they
  // can't answer (their recovery) — otherwise sit on the edge of their reach until they commit
  // (not for ever: someone who won't commit gets taken to anyway, and so does anyone looking the other way)
  const f = e.foe;
  const lookingAway = !F.isP && (Math.sin(f.facing) * -dirP.x + Math.cos(f.facing) * -dirP.z) < 0.3;
  const opening = F.busy || F.low || ai.riposte || lookingAway || T.baitT > T.baitMax;
  if (F.attackingMe && !(F.busy || F.low || ai.riposte)) ai.cooldown = Math.max(ai.cooldown, 0.05);
  else if (!F.isP && !opening && F.ready && F.weapon !== 'bow') {
    T.baitT += dt;
    ai.cooldown = Math.max(ai.cooldown, 0.05);
    const edge = (e.foe.engageRange ?? 1.7) + 0.55;
    desired.copy(dirP).multiplyScalar(clamp((dist - edge) * 2.2, -3, 2.2));
    desired.addScaledVector(side, ai.strafeDir * 1.6);
    return;
  }
  e.nextMove = chooseMove(e, F);
  e._thinkMelee(dt, dist, dirP, desired);
  if (e.attack) { T.baitT = 0; T.baitMax = rand(1, 2.2); return; }
  e.nextMove = null;
  // not swinging: never standing square in front of them
  if (dist < ENGAGE + 1.2 && !F.busy) desired.addScaledVector(side, ai.strafeDir * 1.3);
  // too close for the spear / hammer: step back into its range
  if (e.meleeKind !== 'sword' && dist < ENGAGE - 0.5) desired.addScaledVector(dirP, -2.2);
  maybeHop(e, dt, desired, 0.12);
}

function chooseMove(e, F) {
  const k = e.meleeKind, r = Math.random();
  if (k === 'spear') return (F.low || F.busy) && r < 0.65 ? 'triple' : 'poke';
  if (k === 'hammer') return F.low ? 'slam' : F.blocking || F.canBlock ? 'hswing' : r < 0.6 ? 'hswing' : 'slam';
  if (F.low) return 'stab';
  if (e.ai.riposte) return r < 0.7 ? 'stab' : 'slash';             // the riposte: straight through them
  if (F.busy) return r < 0.6 ? 'stab' : 'slash';                 // an opening: run them through
  if (F.canBlock || F.blocking) return r < 0.55 ? 'stab' : 'slash'; // into a guard: the thrust can't be parried
  return r < 0.35 ? 'stab' : 'slash';
}

// A spear or hammer in hand, at throwing distance: wait for the moment (they're busy, down, looking elsewhere).
function throwPlay(e, F, dt, dist, dirP, desired) {
  const T = e.tac, ai = e.ai, mgr = e.mgr;
  T.throwT -= dt;
  const want = clamp(dist, 6.5, 12);
  desired.copy(dirP).multiplyScalar(clamp((dist - want) * 1.5, -2.5, 2.5));
  desired.addScaledVector(_side.set(dirP.z, 0, -dirP.x), ai.strafeDir * 1.6);
  if (dist < 5 || dist > 16 || e.attack || Math.abs(angleDelta(e.facing, Math.atan2(dirP.x, dirP.z))) > 0.35) return;
  if (e.foe.invulnerable) return; // mid-roll: wait for it
  const good = F.low || F.busy || (F.attacking && !F.attackingMe) || (F.aiming && !F.aimingAtMe);
  if (!good && Math.random() > dt * 1.5) return;
  if (!mgr.lineClear(e.position, e.foe.position) || mgr.friendlyInLine(e) || !mgr.canThrow(e)) return;
  e._startThrow();
  T.throwCD = rand(4, 8); T.throwT = 0; T.planT = rand(0.8, 1.2);
}

// After every attack (Enemy._updateAttack): chain, go straight back in, or step out and re-think.
export function afterAttack(e, a, dist) {
  const T = e.tac, ai = e.ai;
  T.uses++;
  T.blocked = Math.max(0, T.blocked - 0.5);
  ai.cooldown = rand(0.15, 0.5);
  if (e.foe && a.kind !== 'throw' && a.kind !== 'pickup' && a.kind !== 'pluck') { // how they dealt with it
    const H = habits(e.foe);
    H.swings++;
    if (a.res === 'blocked' || a.res === 'perfect') H.blocked++;
    else if (a.res === 'hit' || a.res === 'skewered') H.landed++;
    else if (a.dodged) H.dodged++;
  }
  if (!e._foeAlive()) { T.chain = 0; if (T.combo) endCombo(e, true); return; }
  if (T.combo) { ai.cooldown = 0; return; } // the combo says what's next
  const ENGAGE = e.engageRange;
  if (a.kind === 'kick') { // the boot landed: they're off balance, straight in with steel; missed: re-think
    if (a.done) { ai.cooldown = 0; T.spaceT = 0; T.chain = 0; } else T.planT = 0;
    return;
  }
  if (T.chain < 2 && dist < ENGAGE + 0.5 && e.weakness < 0.6) {
    if (a.kind === 'slash' && Math.random() < 0.6) {
      T.chain++;
      if (Math.random() < 0.25) { e.nextMove = 'stab'; e._startAttack(dist); }
      else e._startAttack(dist, ((a.idx ?? 0) + 1) % SLASHES.length);
      return;
    }
    if (a.kind === 'poke' && Math.random() < 0.45) { T.chain++; e.nextMove = 'poke'; e._startAttack(dist); return; }
  }
  T.chain = 0;
  if (Math.random() < 0.55) T.spaceT = rand(0.5, 1.1); // hit and run
  if (T.uses >= 2 || Math.random() < 0.3) T.planT = 0;  // (and quite likely something else in hand next)
}

// Every frame (Enemy._behaviour): an arrow in the air that will hit them in the next moment — roll out from under it
// (the roll's untouchable stretch starts almost at once). Also out of a wind-up, and out of their own draw.
const _c = new THREE.Vector3();
export function dodgeArrows(e) {
  const list = e.mgr.arrows?.arrows;
  if (!list?.length || e.roll || e.jump || e.reactT > 0 || e.down || e.ai.care?.kneel || e.impaled || e.lifted) return;
  const a0 = e.attack;
  if (a0 && (a0.hold || a0.stuck || a0.kind === 'pickup' || a0.kind === 'throw' || a0.u >= a0.active[0])) return; // committed
  const c = e.bounds.center;
  for (const a of list) {
    if (a.stuck || a.dodged?.has(e)) continue;
    const o = a.owner;
    if (o ? o === e || o.faction === e.faction : !e.mgr.playerHostileTo(e)) continue;
    const v = a.vel, vv = v.lengthSq();
    if (vv < 1) continue;
    _c.copy(c).sub(a.mesh.position);
    const t = _c.dot(v) / vv;
    if (t < 0 || t > 0.45) continue;
    if (_c.addScaledVector(v, -t).length() > 1.0) continue; // passing wide
    (a.dodged ??= new Set()).add(e);
    if (Math.random() > 0.95) continue;
    e._startRoll('side', _r.set(-v.x, 0, -v.z).normalize()); // across the arrow's line
    if (e.tac) e.tac.rollCD = Math.max(e.tac.rollCD, 0.6);
    return;
  }
}

// A hop now and then while moving about: harder to read, harder to hit.
function maybeHop(e, dt, desired, rate) {
  const T = e.tac;
  if (T.hopCD > 0 || e.attack || Math.random() > dt * rate) return;
  if (e.foe && Math.hypot(e.foe.position.x - e.position.x, e.foe.position.z - e.position.z) < 3.5) return; // not in reach: no defence in the air
  const sp = Math.hypot(desired.x, desired.z);
  if (sp < 1) return;
  T.hopCD = rand(1.5, 3.5);
  e.hop(_h.copy(desired).multiplyScalar(Math.max(1, 3 / sp)));
}
function giveGround(desired, dirP, k = 1.8) { desired.copy(dirP).multiplyScalar(-k); }
function strafe(e, desired, dirP, k) { desired.addScaledVector(_side.set(dirP.z, 0, -dirP.x), e.ai.strafeDir * k); }
