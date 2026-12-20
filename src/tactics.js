// The STRONG brain (Esc menu: each war side, or the enemies in a normal fight). Same body, same kit, same damage,
// health and speeds as anyone else — only the decisions change:
//  - always carries everything (sword, spear, hammer, bow) and keeps switching to what suits the moment: the bow at
//    range and point-blank, a spear throw at someone busy, the spear from outside sword reach, the sword (cut or
//    unblockable thrust) in close, a boot to break a guard, the hammer to smash a guard aside or flatten someone,
//    a jump slam on anyone lying or kneeling;
//  - hit and run: a flurry, then out of reach and circling, back in the moment you commit;
//  - reads you almost perfectly (perfect blocks, a step off a stab the instant it's let go, rolls under a maul) and
//    comes straight back in after a dodge;
//  - rolls in to close the gap on an archer, hops off a drawn bow's line, keeps its range and its cover with the bow.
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
  T.planT -= dt; T.swapCD -= dt; T.jumpCD -= dt; T.kickCD -= dt; T.rollCD -= dt; T.spaceT -= dt; T.throwCD -= dt; T.hopCD -= dt;
  if (e.jump) return targetYaw; // in the air: nothing to decide
  const F = readFoe(e, dirP);
  ai.punish = mgr.isPunisher(e);
  // someone kneeling out in the open: a free arrow
  if (e.weapon === 'bow') {
    if (F.low && !ai.lowShot) { ai.lowShot = true; e.archer.cooldown = Math.min(e.archer.cooldown, rand(0.05, 0.3)); }
    if (!F.low) ai.lowShot = false;
  }
  // the spear / hammer they threw is lying out there: go and get it when nobody's on them
  if (!ai.punish && !F.low) { const got = e._fetchTick(dt, dist, desired); if (got) return got.faceYaw ?? targetYaw; }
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
  if (!e._foeAlive()) { T.chain = 0; return; }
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
function giveGround(desired, dirP) { desired.copy(dirP).multiplyScalar(-1.8); }
function strafe(e, desired, dirP, k) { desired.addScaledVector(_side.set(dirP.z, 0, -dirP.x), e.ai.strafeDir * k); }
