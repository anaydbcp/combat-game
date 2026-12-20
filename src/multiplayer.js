// Online play: other people's fighters in your world, and (in co-op / faction war) the host's AI.
//
// Authority:
//  - Each client owns its own fighter: ~20 times a second it sends a binary pose snapshot (root, every bone, each
//    weapon) plus a few flags; everyone else shows it as a RemotePlayer, ~110 ms behind and interpolated.
//  - The HOST owns the AI. It runs the EnemyManager as in single player and sends every enemy's pose ~12 times a
//    second; clients show them as EnemyPuppets (their own EnemyManager is in `puppet` mode: it spawns nothing).
//  - Hits are decided by whoever SWINGS: remote fighters and enemy puppets are listed in enemies.extraTargets, so
//    every weapon hits them through enemies.segmentHit / applyHit. A hit on a RemotePlayer is sent to its owner
//    (whose receiveAttack does the damage); a hit on an EnemyPuppet is sent to the host (whose Enemy takes it).
//    The host's enemies fight remote players through the code they already use against each other (faction war),
//    so their blows land on the RemotePlayer and are sent the same way.
//  - The host decides the rules (mode, sizes, friendly fire, respawns, toughness) and sends them in `meta`.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { PlayerBody } from './player-body.js';
import { createSword, createSpear, createHammer, createBow } from './weapons.js';
import { Enemy, capsulesSegmentHit, capsuleHitInfo, bloodBurst } from './enemy.js';
import { Net } from './net.js';
import { fadeDeadBody } from './gibs.js';

const PUBLIC_URL = import.meta.env.VITE_PUBLIC_URL || 'https://anaydbcp.github.io/combat-game/'; // where friends join from

// Toughness: how much of a blow's damage lands on a player (AI or player blows; the host picks online, you alone).
// Enemies themselves are never affected.
export const TOUGHNESS = { FRAGILE: 1.6, NORMAL: 1, TOUGH: 0.45, 'VERY TOUGH': 0.22 }; // x damage taken
// x bleeding that goes with each toughness (anything tougher than NORMAL bleeds at PVP_BLEED)
export const toughBleed = (name) => { const s = TOUGHNESS[name] ?? 1; return s > 1 ? 1.35 : s === 1 ? 1 : PVP_BLEED; };
export const PVP_BLEED = 0.3;   // x bleeding from wounds (with any toughness but NORMAL)
export const DUEL_REGEN = 2.5;  // x blood regeneration in a duel
// toughness: every player's (tough: per-player overrides by peer id); aiToughness: the host's AI soldiers'.
// lobby: 'war' while the host sets a war up.
export const DEFAULT_RULES = { mode: 'fight', friendlyFire: false, respawn: true, toughness: 'VERY TOUGH', tough: {}, aiToughness: 'NORMAL', lobby: null };

const SEND_RATE = 1 / 20;
const ENEMY_RATE = 1 / 12;
const META_RATE = 0.5;
const INTERP_DELAY = 110;      // ms behind the newest snapshot
const PERFECT_T = 0.15;        // seconds into a block that still counts as a perfect block (player.js PERFECT_BLOCK)
const ENEMY_PERFECT_T = 0.12;  // enemy.js PERFECT_BLOCK_T
// bones whose position is sent too; the rest only rotate. The feet hang off the Root in this rig and the ragdoll / leg
// IK move them, and the clips move the shoulders: with only Root/Body/Hips sent, a body lying on someone else's screen
// had its feet back where it had stood (legs stretched across the ground) and its shoulders off the chest.
const POSED_NAMES = ['Root', 'Body', 'Hips', 'ShoulderL', 'ShoulderR', 'FootL', 'FootR'];
const POSED_BONES = POSED_NAMES.length;
const posedOf = (bones) => (bones._posed ??= POSED_NAMES.map((n) => Math.max(0, bones.findIndex((b) => b.name === n))));
const WEAPON_SLOTS = ['sword', 'spear', 'hammer', 'bow'];
const F = { dead: 1, blocking: 2, inv: 4, down: 8, ghost: 16, aiming: 32, kneel: 64 };
const EF = { alive: 1, gibbed: 2, blocking: 4, down: 8, kneel: 16 };
const FACTION_CODE = { red: 0, blue: 1 };
const FACTION_NAME = ['red', 'blue'];
const ATTACK_KINDS = { slash: 'slash', stab: 'stab', spearPoke: 'poke', hammerSwing: 'hswing', hammerDive: 'slam', spearDive: 'poke' };
const PLAYER_SOUNDS = new Set(['swing', 'stabThrust', 'roll', 'bowRelease', 'hammerWhoosh', 'spearThrow', 'hammerThrow', 'jump', 'land']);

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const v3 = (a, i = 0) => new THREE.Vector3(a[i], a[i + 1], a[i + 2]);
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();

function bonesOf(model) {
  const out = [];
  model.traverse((o) => { if (o.isBone) out.push(o); });
  return out;
}

// ---------- binary poses ----------
// A body record: root + model transforms, the first POSED_BONES bone positions, every bone's rotation (int16),
// then the visible weapons (slot + position + rotation).
const recBytes = (n) => 4 * (16 + POSED_BONES * 3) + n * 8 + 1 + 4 * 29;
function writeRec(dv, o, root, model, bones, weapons) {
  const f = (x) => { dv.setFloat32(o, x, true); o += 4; };
  f(root.position.x); f(root.position.y); f(root.position.z);
  f(root.quaternion.x); f(root.quaternion.y); f(root.quaternion.z); f(root.quaternion.w); f(root.scale.x);
  f(model.position.x); f(model.position.y); f(model.position.z);
  f(model.quaternion.x); f(model.quaternion.y); f(model.quaternion.z); f(model.quaternion.w); f(model.scale.x);
  for (const i of posedOf(bones)) { const p = bones[i].position; f(p.x); f(p.y); f(p.z); }
  for (const b of bones) {
    const q = b.quaternion;
    dv.setInt16(o, Math.round(q.x * 32767), true); dv.setInt16(o + 2, Math.round(q.y * 32767), true);
    dv.setInt16(o + 4, Math.round(q.z * 32767), true); dv.setInt16(o + 6, Math.round(q.w * 32767), true);
    o += 8;
  }
  dv.setUint8(o++, weapons.length);
  for (const [slot, mesh] of weapons) {
    dv.setUint8(o++, slot);
    f(mesh.position.x); f(mesh.position.y); f(mesh.position.z);
    f(mesh.quaternion.x); f(mesh.quaternion.y); f(mesh.quaternion.z); f(mesh.quaternion.w);
  }
  return o;
}
function readRec(dv, o, n) {
  const f = () => { const x = dv.getFloat32(o, true); o += 4; return x; };
  const p = new Float32Array(16 + POSED_BONES * 3);
  for (let i = 0; i < p.length; i++) p[i] = f();
  const bq = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) { bq[i] = dv.getInt16(o, true) / 32767; o += 2; }
  const wp = {};
  const nw = dv.getUint8(o++);
  for (let i = 0; i < nw; i++) {
    const slot = dv.getUint8(o++);
    wp[slot] = [f(), f(), f(), f(), f(), f(), f()];
  }
  return { rec: { p, bq, wp }, o };
}
const toBuffer = (x) => (x instanceof ArrayBuffer ? x : x?.buffer ? x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength) : null);

function nameTag(text) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.font = '600 30px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,.65)'; g.strokeText(text, 128, 32);
  g.fillStyle = 'rgba(255,240,220,.92)'; g.fillText(text, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(0.9, 0.225, 1);
  s.renderOrder = 10;
  return s;
}

// Estimates the offset between a sender's clock and ours (lowest observed delay, drifting up slowly).
class PeerClock {
  constructor() { this.offset = null; }
  observe(ts, recv) { const o = recv - ts; if (this.offset === null || o < this.offset) this.offset = o; }
  tick(dt) { if (this.offset !== null) this.offset += dt * 2; } // 2 ms/s: recovers if the lowest delay was a fluke
}

// ---------- a body played back from snapshots ----------
class Puppet {
  constructor(mp, model, clock) {
    this.mp = mp;
    this.remote = true;
    this.clock = clock;
    this.snaps = [];
    this.vel = new THREE.Vector3();     // shoves land here and are ignored (the owner moves the body)
    this.moveVel = new THREE.Vector3(); // estimated from snapshots (enemies lead their throws / arrows with it)
    this.fading = false; this.disposed = false; this.impaled = null;
    this.root = new THREE.Group();
    this.model = model;
    this.root.add(model);
    mp.scene.add(this.root);
    this.position = this.root.position;
    this.bonesList = bonesOf(model);
    this.body = new PlayerBody(mp.gore, mp.audio);
    this.body.attach(model);
    this.bones = this.body.bones;
    const bow = createBow();
    this.weapons = [createSword(), createSpear(), createHammer(), bow.group];
    for (const w of this.weapons) { w.visible = false; mp.scene.add(w); }
    this.root.visible = false; // until the first snapshot
  }
  get caps() { return this.body.caps; }
  get bounds() { return this.body.bounds; }

  pushRec(ts, rec, recvT) {
    this.clock.observe(ts, recvT);
    const last = this.snaps[this.snaps.length - 1];
    if (last && ts > last.ts) {
      const dt = (ts - last.ts) / 1000;
      this.moveVel.set((rec.p[0] - last.rec.p[0]) / dt, 0, (rec.p[2] - last.rec.p[2]) / dt);
      if (this.moveVel.lengthSq() > 100) this.moveVel.setLength(10);
    }
    this.snaps.push({ ts, rec });
    if (this.snaps.length > 30) this.snaps.shift();
  }

  // Pose at local time t (ms). Returns false until there's something to show.
  pose(t) {
    const S = this.snaps;
    if (!S.length || this.clock.offset === null) return false;
    const ts = t - this.clock.offset;
    let a = S[0], b = S[S.length - 1];
    for (let i = 0; i < S.length; i++) {
      if (S[i].ts <= ts) a = S[i];
      if (S[i].ts >= ts) { b = S[i]; break; }
    }
    if (a.ts > b.ts) a = b;
    const k = b.ts > a.ts ? THREE.MathUtils.clamp((ts - a.ts) / (b.ts - a.ts), 0, 1) : 1;
    const A = a.rec, B = b.rec, P = A.p, Q = B.p;
    const lerp = (x, y) => x + (y - x) * k;
    this.root.position.set(lerp(P[0], Q[0]), lerp(P[1], Q[1]), lerp(P[2], Q[2]));
    this.root.quaternion.slerpQuaternions(_q1.fromArray(P, 3), _q2.fromArray(Q, 3), k);
    this.root.scale.setScalar(Q[7]);
    this.model.position.set(lerp(P[8], Q[8]), lerp(P[9], Q[9]), lerp(P[10], Q[10]));
    this.model.quaternion.slerpQuaternions(_q1.fromArray(P, 11), _q2.fromArray(Q, 11), k);
    this.model.scale.setScalar(Q[15]);
    const bl = this.bonesList, posed = posedOf(bl);
    for (let i = 0; i < POSED_BONES; i++) {
      const j = 16 + i * 3;
      bl[posed[i]].position.set(lerp(P[j], Q[j]), lerp(P[j + 1], Q[j + 1]), lerp(P[j + 2], Q[j + 2]));
    }
    for (let i = 0; i < bl.length; i++) bl[i].quaternion.slerpQuaternions(_q1.fromArray(A.bq, i * 4), _q2.fromArray(B.bq, i * 4), k).normalize();
    this.weapons.forEach((mesh, slot) => {
      const wa = A.wp[slot], wb = B.wp[slot];
      if (!wb) { mesh.visible = false; return; }
      mesh.visible = true;
      const from = wa ?? wb;
      mesh.position.set(lerp(from[0], wb[0]), lerp(from[1], wb[1]), lerp(from[2], wb[2]));
      // a weapon that jumped (a thrown one back in the hand): snap, don't sweep it across the field
      if (_v1.set(from[0], from[1], from[2]).distanceToSquared(_v2.set(wb[0], wb[1], wb[2])) > 9) mesh.position.copy(_v2);
      mesh.quaternion.slerpQuaternions(_q1.fromArray(from, 3), _q2.fromArray(wb, 3), k);
    });
    this.root.visible = true;
    this.root.updateMatrixWorld(true);
    this.body.updateCapsules();
    return true;
  }

  // What a blow from the local player looks like on this body straight away (the owner does the damage).
  showHit(hit, type, dir, power, edge, force, arrowMesh) {
    const info = this.body.wound({ type, hit, dir, edge: edge ?? null, power, bleed: 0.45, force: force ?? 1 });
    if (arrowMesh && info) this.body.embedArrow(arrowMesh, info.surf, dir, hit.bone);
    const a = this.mp.audio?.at ? this.mp.audio.at(hit.point) : this.mp.audio;
    if (type === 'slash') a?.fleshSlash?.(0.8);
    else if (type === 'blunt') { a?.boneHit?.(0.8); a?.kickImpact?.(0.7); }
    else a?.fleshStab?.(0.8);
  }
  // A wound reported over the network (someone else's blow): find the surface near the point and cut it.
  showWound(m) {
    if (!this.body.ready) return;
    const pt = v3(m.pt), dir = v3(m.dir).normalize();
    const h = this.body.segmentHit(pt.clone().addScaledVector(dir, -0.45), pt.clone().addScaledVector(dir, 0.45), 0.1);
    if (h) this.body.wound({ type: m.type, hit: h, dir, edge: m.edge ? v3(m.edge) : null, power: m.power ?? 0.8, bleed: 0.45, force: m.force ?? 1 });
  }

  // things the player's weapons may call on a body: the owner's client handles them
  impale() {}

  dispose() {
    this.disposed = true;
    this.root.removeFromParent();
    for (const w of this.weapons) w.removeFromParent();
    this.body.clear();
  }
}

// Someone else's fighter. Duck-types the bits of an Enemy the player's weapons and the host's AI touch.
class RemotePlayer extends Puppet {
  constructor(mp, id) {
    super(mp, SkeletonUtils.clone(mp.template), new PeerClock());
    this.id = id;
    this.name = '';
    this.kills = 0; this.deaths = 0;
    this.flags = 0; this.blockT = 0; this.facing = 0; this.weapon = 'sword';
    this.side = null;   // faction war: 'red' | 'blue' | 'spectate'
    this.tag = null;
    this._attack = null;
  }
  get alive() { return !(this.flags & (F.dead | F.ghost)); }
  get down() { return !!(this.flags & F.down); }
  get invulnerable() { return !!(this.flags & F.inv); }
  get aiming() { return !!(this.flags & F.aiming); }
  get kneelW() { return this.flags & F.kneel ? 1 : 0; }
  get faction() { return this.mp.rules.mode === 'war' ? this.side : this.mp.rules.mode === 'fight' ? 'players' : undefined; }
  get attack() { return this._attack; } // what the host's AI reads to see a blow coming
  // On the same side as the local player, on a server without friendly fire: the local player's weapons pass by.
  get shielded() { return !this.mp.rules.friendlyFire && this.mp.allies(this); }

  setName(n) {
    if (n === this.name) return;
    this.name = n;
    if (this.tag) { this.tag.material.map.dispose(); this.tag.material.dispose(); this.tag.removeFromParent(); }
    this.tag = nameTag(n);
    this.mp.scene.add(this.tag);
  }

  push(m, rec, recvT) {
    this.pushRec(m.ts, rec, recvT);
    // the newest flags drive blocking / i-frames (as current as we can know them)
    this.flags = m.f; this.blockT = m.bt; this.facing = m.fy; this.weapon = m.w;
    this.kills = m.k; this.deaths = m.d; this.side = m.sd ?? null;
    this.setName(m.n || 'FIGHTER');
    // their current blow (for the AI to read): one object per swing, its progress updated
    if (m.ma) {
      const [kind, u, a0, a1, id] = m.ma;
      if (!this._attack || this._attack.id !== id) this._attack = { id, kind, u, active: [a0, a1], hold: false };
      else this._attack.u = u;
    } else this._attack = null;
  }

  update(dt, t) {
    if (!this.pose(t)) return;
    if (this.flags & F.ghost) { this.root.visible = false; for (const w of this.weapons) w.visible = false; } // spectating
    fadeDeadBody(this, !!(this.flags & F.dead) && !(this.flags & F.ghost), dt); // lying dead a while: fades out as their client sinks it
    this.body.update(dt, !this.alive, this.position);
    const head = this.bones.Head;
    if (this.tag && head) {
      this.tag.position.setFromMatrixPosition(head.matrixWorld);
      this.tag.position.y += 0.42;
      this.tag.visible = this.alive;
    }
    this.vel.set(0, 0, 0);
  }

  forward() { return new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing)); }

  // A blade meets this fighter (the local player's, or on the host an enemy's). Read from their latest snapshot.
  tryBlock(attackerPos) {
    if (!(this.flags & F.blocking)) return false;
    const to = attackerPos.clone().sub(this.position).setY(0).normalize();
    if (to.dot(this.forward()) <= 0.1) return false;
    const perfect = this.blockT <= PERFECT_T;
    this.mp.send({ t: 'blocked', to: this.id, perfect, fp: this.mp.vec(attackerPos) });
    return perfect ? 'perfect' : 'blocked';
  }

  // Any weapon hit this body here (via enemies.applyHit): the local player's, or on the host one of its enemies'.
  receiveHit(hit, opts = {}) {
    if (!this.alive) return { killed: false, severity: 0.1 };
    const mp = this.mp, pl = mp.player;
    const enemy = !!opts.attacker && opts.attacker !== pl && !opts.attacker.remote; // the host's AI
    const type = opts.type ?? 'slash';
    const dir = (opts.dir ?? pl.forwardVec()).clone().normalize();
    const power = opts.power ?? 0.8;
    let thrown = (!!opts.force && opts.force > 1) || !!opts.thrown, blockable = true, knockDown = false;
    const from = enemy ? opts.attacker.position : pl.position;
    if (enemy) {
      const a = opts.attacker.attack;
      if (type === 'stab' && a?.kind === 'stab') blockable = false; // a committed thrust
      // (an enemy's maul that takes them off their feet sends its own `knock`, via kickedDown)
    } else {
      thrown ||= (pl.weapon === 'spear' && !!pl.spearOut && !pl.spearOut.held) || (pl.weapon === 'hammer' && !!pl.hammerOut);
      if (type === 'stab') blockable = pl.weapon === 'spear' && !thrown; // sword stabs and thrown spears can't be blocked
      knockDown = type === 'blunt';
    }
    mp.send({
      t: 'hit', to: this.id, type, power, zone: hit.zone, thrown, force: opts.force ?? 1, blockable, knockDown, enemy,
      pt: mp.vec(hit.point), dir: mp.vec(dir), edge: opts.edge ? mp.vec(opts.edge) : null, fp: mp.vec(from),
    });
    mp.withSounds(this.id, () => this.showHit(hit, type, dir, power, opts.edge, opts.force, opts.arrowMesh)); // they hear their own
    return { killed: false, severity: 0.6 };
  }

  // the host's AI and the player's hammer: the owner's client does the falling
  kickedDown(dir) { this.mp.send({ t: 'knock', to: this.id, dir: this.mp.vec(dir ?? this.forward().negate()) }); }
  launch(v) { if (this.down || !this.alive) return; this.mp.send({ t: 'knock', to: this.id, dir: this.mp.vec(_v1.copy(v).setY(0).normalize()), hammer: true }); }
  recoil(dir) { this.mp.send({ t: 'stagger', to: this.id, dir: this.mp.vec(dir) }); }
  set block(v) {} // an enemy's maul knocking the guard aside (the owner's own block ends by itself)
  get block() { return null; }
  explode(dir) { this.mp.send({ t: 'gib', to: this.id, dir: this.mp.vec(dir) }); }

  dispose() {
    super.dispose();
    this.tag?.removeFromParent();
  }
}

// A copy of one of the host's enemies, off the host.
class EnemyPuppet extends Puppet {
  constructor(mp, id, faction) {
    super(mp, mp.enemies._makeModel(faction), mp.hostClock);
    this.id = id;
    this.faction = faction;
    this.flags = EF.alive; this.blockT = 0; this.facing = 0;
    this.gibbed = false;
    this.wasAlive = true;
  }
  get alive() { return !!(this.flags & EF.alive); }
  get down() { return !!(this.flags & EF.down); }
  get kneelW() { return this.flags & EF.kneel ? 1 : 0; }
  get invulnerable() { return false; }
  get shielded() { return false; } // your blade still hurts your own side's soldiers (as in single player)

  update(dt, t) {
    if (!this.pose(t)) return;
    if (this.flags & EF.gibbed) {
      if (!this.gibbed) { // blown apart on the host: a burst of blood where they stood
        this.gibbed = true;
        const p = this.position.clone(); p.y += 0.9;
        bloodBurst(this.mp.gore, p, new THREE.Vector3(0, 1, 0), 1.4);
      }
      this.root.visible = false;
      for (const w of this.weapons) w.visible = false;
    }
    if (this.wasAlive && !this.alive && !this.gibbed) {
      const c = this.bones.Chest ?? this.bones.Hips;
      if (c) bloodBurst(this.mp.gore, _v1.setFromMatrixPosition(c.matrixWorld).clone(), this.forward().negate().setY(0.4).normalize(), 0.9);
    }
    this.wasAlive = this.alive;
    this.body.update(dt, !this.alive, this.position);
    this.vel.set(0, 0, 0);
  }
  forward() { return new THREE.Vector3(Math.sin(this.facing), 0, Math.cos(this.facing)); }

  // The local player's cut meets this enemy's guard (from the host's latest snapshot); the host's enemy gets its riposte.
  tryBlock(attackerPos) {
    if (!(this.flags & EF.blocking) || !this.alive) return false;
    const to = attackerPos.clone().sub(this.position).setY(0).normalize();
    if (to.dot(this.forward()) < 0.2) return false;
    const perfect = this.blockT <= ENEMY_PERFECT_T;
    this.mp.toHost({ t: 'eblock', id: this.id, fp: this.mp.vec(attackerPos) });
    return perfect ? 'perfect' : 'normal';
  }
  receiveHit(hit, opts = {}) {
    if (this.gibbed) return { killed: false, severity: 0 };
    const mp = this.mp, type = opts.type ?? 'slash';
    const dir = (opts.dir ?? mp.player.forwardVec()).clone().normalize();
    mp.toHost({
      t: 'ehit', id: this.id, type, power: opts.power ?? 0.7, force: opts.force ?? 1, zone: hit.zone,
      pt: mp.vec(hit.point), dir: mp.vec(dir), edge: opts.edge ? mp.vec(opts.edge) : null,
    });
    mp.withSounds(false, () => this.showHit(hit, type, dir, opts.power ?? 0.7, opts.edge, opts.force, opts.arrowMesh)); // the host's body makes the noise
    return { killed: false, severity: this.alive ? 0.6 : 0.1 };
  }
  launch(v) { if (this.alive) this.mp.toHost({ t: 'elaunch', id: this.id, v: this.mp.vec(v) }); }
  kickedDown() {}
  explode(dir) { this.mp.toHost({ t: 'egib', id: this.id, dir: this.mp.vec(dir) }); }

  dispose() {
    super.dispose();
    for (const m of this.model.userData.materials ?? []) m.dispose();
  }
}

export class Multiplayer {
  constructor({ scene, player, enemies, arrows, audio }) {
    this.scene = scene; this.player = player; this.enemies = enemies; this.arrows = arrows; this.audio = audio;
    this.gore = enemies.gore;
    this.net = new Net();
    this.avatars = new Map();   // peer id -> RemotePlayer
    this.puppets = new Map();   // host's enemy id -> EnemyPuppet (clients only)
    this.hostClock = new PeerClock();
    this.rules = { ...DEFAULT_RULES };
    this.meta = null;           // clients: the host's game state (wave, tallies, war result...)
    this.sendT = 0; this.enemyT = 0; this.metaT = 0;
    this.kills = 0; this.deaths = 0;
    this.lastHitBy = null;
    this.feed = [];             // [{ text, t }]
    this.sounds = [];           // positional sounds played here this tick, for everyone else
    this.handling = false;      // true while acting on a message: what it causes isn't echoed back out
    this.name = localStorage.getItem('combat.name') || `FIGHTER ${Math.floor(Math.random() * 90 + 10)}`;
    // your toughness when playing alone (online the host's rules.toughness decides)
    this.soloToughness = TOUGHNESS[localStorage.getItem('combat.toughness')] ? localStorage.getItem('combat.toughness') : 'NORMAL';
    this.soloAiToughness = TOUGHNESS[localStorage.getItem('combat.aiToughness')] ? localStorage.getItem('combat.aiToughness') : 'NORMAL';
    this.onChange = null;       // menu re-render
    this.onRules = null;        // (rules, reset) => the game switches mode / starts over
    this.template = null;
    this.localBones = null;
    this.nextEnemyId = 1;
    this.attackSeq = 0; this.lastMelee = null;

    this.net.onMessage = (m) => { this.handling = true; try { this.onMessage(m); } finally { this.handling = false; } };
    this.net.onPeerLeave = (id) => {
      if (id === '*') this.clearRemote();
      else this.removeAvatar(id);
      this.onChange?.();
    };
    this.net.onStatus = () => this.onChange?.();
    enemies.extraTargets = []; // bodies the player's weapons can hit
    enemies.extraFoes = [];    // people the host's enemies can fight

    // arrows: everyone sees everyone's fly (only for show — the shooter's side decides what they hit)
    const fire = arrows.fire.bind(arrows);
    arrows.fire = (origin, velocity, opts = {}) => {
      const r = fire(origin, velocity, opts);
      if (this.active && !opts.remote && (!opts.owner || this.isHost)) this.send({ t: 'arrow', o: this.vec(origin), v: this.vec(velocity), e: opts.owner?.netId ?? null });
      return r;
    };
    // positional sounds: what happens here is heard there (not the ones a message caused: no echoes)
    if (audio?.at) {
      const at = audio.at;
      let api = null, pos = null;
      const rec = {};
      for (const k of Object.keys(at(null))) {
        rec[k] = (...args) => {
          if (this.sounds.length < 48) this.sounds.push([k, pos, args.map((x) => (typeof x === 'number' ? r4(x) : typeof x === 'string' || typeof x === 'boolean' ? x : null)), skip]);
          return api[k](...args);
        };
      }
      let skip = null;
      audio.at = (p, opts) => {
        const a = at(p, opts);
        // not echoed: sounds a message caused (except the host's enemies taking a client's blow: everyone else hears it)
        const x = this.sndX !== undefined ? this.sndX : this.woundBy ?? null;
        if (!this.active || !p || x === false || (this.handling && !this.woundBy)) return a;
        api = a; pos = this.vec(p); skip = x;
        return rec;
      };
    }
    // the host: every wound on one of its enemies is shown to everyone
    const mp = this;
    const receiveHit = Enemy.prototype.receiveHit;
    Enemy.prototype.receiveHit = function (hit, opts = {}) {
      const res = receiveHit.call(this, hit, opts);
      if (mp.active && mp.isHost && this.netId && hit?.point) {
        mp.send({
          t: 'ew', id: this.netId, x: mp.woundBy ?? null, type: opts.type ?? 'slash', power: opts.power ?? 0.7, force: opts.force ?? 1,
          pt: mp.vec(hit.point), dir: mp.vec(opts.dir ?? _v1.set(0, 0, 1)), edge: opts.edge ? mp.vec(opts.edge) : null,
        });
      }
      return res;
    };
  }

  async init(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const model = gltf.scene;
    model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
        if (o.material) { o.material.roughness = Math.max(o.material.roughness ?? 0.8, 0.6); o.material.metalness = 0; }
      }
    });
    const backpack = model.getObjectByName('Backpack');
    if (backpack) backpack.visible = false;
    this.template = model;
  }

  get active() { return this.net.online; }
  get isHost() { return this.net.isHost; }
  get isClient() { return this.active && !this.net.isHost; }
  get playerCount() { return this.avatars.size + 1; }
  // The local player's side: faction war = the side they picked; co-op = everyone's on one side.
  get mySide() { return this.rules.mode === 'war' ? this.enemies.playerSide : this.rules.mode === 'fight' ? 'players' : null; }
  allies(r) {
    const s = this.mySide;
    if (!s || s === 'spectate') return false;
    return this.rules.mode === 'fight' || r.side === s;
  }
  // How tough the local fighter is against every blow (AI or player): online the host's rule (everyone's, or the one
  // the host set for you), alone your own choice. aiToughness: the same for the AI (the host's / yours alone).
  get toughness() { return this.active ? this.toughnessOf(this.net.id) : this.soloToughness; }
  toughnessOf(id) { return this.rules.tough?.[id] ?? this.rules.toughness; }
  get aiToughness() { return this.active ? this.rules.aiToughness ?? 'NORMAL' : this.soloAiToughness; }
  setSoloToughness(t) { this.soloToughness = t; localStorage.setItem('combat.toughness', t); }
  setSoloAiToughness(t) { this.soloAiToughness = t; localStorage.setItem('combat.aiToughness', t); }
  applyToughness() {
    const t = this.toughness;
    this.player.damageScale = TOUGHNESS[t] ?? 1;
    this.player.bleedScale = toughBleed(t);
    const a = this.aiToughness; // only matters where the AI really lives (alone, or the host)
    this.enemies.toughScale = { dmg: TOUGHNESS[a] ?? 1, bleed: toughBleed(a) };
  }

  setName(n) {
    this.name = (n || '').trim().slice(0, 16).toUpperCase() || 'FIGHTER';
    localStorage.setItem('combat.name', this.name);
  }
  host(rules) { if (import.meta.env.VITE_JOIN_ONLY === '1') return; this.rules = { ...this.rules, ...rules }; this.net.host(); }
  join(code) { this.joinedGame = false; this.net.join(code); }
  leave() { this.net.leave(); this.clearRemote(); this.kills = 0; this.deaths = 0; this.meta = null; this.joinedGame = false; }
  clearRemote() {
    for (const a of this.avatars.values()) a.dispose();
    this.avatars.clear();
    this.clearPuppets();
    this.enemies.extraTargets.length = 0;
    this.enemies.extraFoes.length = 0;
  }
  clearPuppets() {
    for (const p of this.puppets.values()) { p.dispose(); this.untarget(p); }
    this.puppets.clear();
    for (const m of this.looseMeshes ?? []) m?.removeFromParent();
    this.looseMeshes = []; this.looseData = null;
  }
  untarget(o) {
    for (const L of [this.enemies.extraTargets, this.enemies.extraFoes]) { const i = L.indexOf(o); if (i >= 0) L.splice(i, 1); }
  }
  shareLink() {
    // hosting from your own machine: the link has to point at the public site, not at localhost
    const local = /^(localhost|127\.|\[::1\]|0\.0\.0\.0|192\.168\.|10\.)/.test(location.hostname) || location.hostname.endsWith('.local');
    const u = new URL(local ? PUBLIC_URL : location.href);
    u.search = ''; u.hash = '';
    u.searchParams.set('room', this.net.code);
    return u.toString();
  }

  vec(v) { return [r4(v.x), r4(v.y), r4(v.z)]; }
  send(m) { this.net.send(m); }
  toHost(m) { if (!this.isHost) this.net.send(m); } // a client's only connection is the host
  // Sounds played inside fn: x = false keeps them here; a peer id sends them to everyone but that peer.
  withSounds(x, fn) { const was = this.sndX; this.sndX = x; try { fn(); } finally { this.sndX = was; } }
  addFeed(text) { this.feed.push({ text, t: performance.now() }); if (this.feed.length > 4) this.feed.shift(); }

  // ---------- the host's rules ----------
  // The host changed something. reset: start the battle over for everyone.
  publishRules(reset = false) {
    if (!this.active || !this.isHost) return;
    this.sendMeta();
    if (reset) this.send({ t: 'reset' });
  }
  sendMeta() {
    const E = this.enemies;
    const count = (f) => E.enemies.filter((e) => e.alive && e.faction === f).length;
    this.send({
      t: 'meta', rules: this.rules, wave: E.wave, kills: E.kills, lost: E.lost, alive: E.aliveCount, party: E.partySize,
      sizes: { ...E.factionSize }, counts: { red: count('red'), blue: count('blue') },
      armies: { red: E.armies.red?.label ?? null, blue: E.armies.blue?.label ?? null },
      result: E.result ? { winner: E.result.winner, left: E.result.left } : null,
      warAngle: E.warAngle, arena: [E.arena.x, E.arena.z], skill: { ...E.skill },
    });
  }

  avatar(id) {
    let a = this.avatars.get(id);
    if (!a && this.template) {
      a = new RemotePlayer(this, id);
      this.avatars.set(id, a);
      this.enemies.extraTargets.push(a);
      this.enemies.extraFoes.push(a);
      if (this.isHost) this.sendMeta(); // someone new: tell them what game this is
      this.onChange?.();
    }
    return a;
  }
  removeAvatar(id) {
    const a = this.avatars.get(id);
    if (!a) return;
    if (a.name) this.addFeed(`${a.name} LEFT`);
    a.dispose();
    this.avatars.delete(id);
    this.untarget(a);
  }

  // A spot to (re)appear. Duel: on a ring round the middle, away from everyone. Co-op: near a teammate.
  // War: with your side.
  spawnPoint(heightAt) {
    const E = this.enemies, mode = this.rules.mode;
    let p = null;
    if (mode === 'war') {
      const side = E.playerSide === 'blue' ? 'blue' : 'red';
      const a = E.warAngle + (side === 'red' ? 0 : Math.PI) + (Math.random() - 0.5) * 0.8;
      p = new THREE.Vector3(E.arena.x + Math.sin(a) * 9, 0, E.arena.z + Math.cos(a) * 9);
    } else if (mode === 'fight') {
      const mates = [...this.avatars.values()].filter((r) => r.alive && r.root.visible);
      const m = mates[Math.floor(Math.random() * mates.length)];
      const a = Math.random() * Math.PI * 2;
      p = m ? m.position.clone().add(new THREE.Vector3(Math.sin(a) * 3, 0, Math.cos(a) * 3)) : new THREE.Vector3(Math.sin(a) * 2, 0, Math.cos(a) * 2);
    } else {
      let bestD = -1;
      for (let i = 0; i < 12; i++) {
        const ang = Math.random() * Math.PI * 2, r = 7 + Math.random() * 6;
        const c = new THREE.Vector3(Math.sin(ang) * r, 0, Math.cos(ang) * r);
        let d = 99;
        for (const r2 of this.avatars.values()) d = Math.min(d, Math.hypot(r2.position.x - c.x, r2.position.z - c.z));
        if (d > bestD) { bestD = d; p = c; }
      }
    }
    p.y = heightAt(p.x, p.z);
    return p;
  }

  // Colliders for the local player's movement: other fighters and the enemy copies.
  colliders(out) {
    for (const a of this.avatars.values()) if (a.alive && a.root.visible) out.push({ x: a.position.x, z: a.position.z, r: 0.32 });
    for (const p of this.puppets.values()) if (p.alive && p.root.visible && !p.down) out.push({ x: p.position.x, z: p.position.z, r: 0.32 });
    return out;
  }

  // ---------- going out ----------
  playerSnapshot() {
    const pl = this.player;
    if (!pl.model) return null;
    this.localBones ??= bonesOf(pl.model);
    const weapons = [];
    // only what's in hand, and any weapon out in the world (thrown, stuck in a wall, lying about)
    const out = { sword: pl.swordAway || !!pl.lodged, spear: !!pl.spearOut, hammer: !!pl.hammerOut, bow: false };
    WEAPON_SLOTS.forEach((w, slot) => {
      const mesh = w === 'bow' ? pl.bow?.group : pl[w];
      if (mesh && mesh.visible && mesh.parent && !pl.ghost && pl.groundAt && (w === pl.weapon || out[w])) weapons.push([slot, mesh]);
    });
    const buf = new ArrayBuffer(recBytes(this.localBones.length));
    const len = writeRec(new DataView(buf), 0, pl.root, pl.model, this.localBones, weapons);
    const dead = pl.state === 'dead';
    const f = (dead ? F.dead : 0) | (pl.blocking ? F.blocking : 0) | (pl.invulnerable ? F.inv : 0) | (pl.state === 'down' ? F.down : 0)
      | (pl.ghost ? F.ghost : 0) | (pl.aiming ? F.aiming : 0) | (pl.state === 'bandage' ? F.kneel : 0);
    // the blow under way, for the host's AI to read (one id per swing)
    let ma = null;
    const kind = ATTACK_KINDS[pl.state];
    if (kind && pl.melee?.active) {
      if (pl.melee !== this.lastMelee) { this.lastMelee = pl.melee; this.attackSeq++; }
      ma = [kind, r4(pl.stateTime / pl.melee.duration), pl.melee.active[0], pl.melee.active[1], this.attackSeq];
    }
    return {
      t: 's', ts: performance.now(), n: this.name, w: pl.weapon, f, bt: r4(pl.stateTime), fy: r4(pl.facing),
      k: this.kills, d: this.deaths, sd: this.rules.mode === 'war' || this.rules.lobby === 'war' ? this.enemies.playerSide : null, ma, // sides count while the host sets a war up too
      bn: this.localBones.length, pose: buf.slice(0, len),
    };
  }

  // The host: every enemy's pose. Corpses that have settled are only refreshed now and then.
  enemySnapshot() {
    const E = this.enemies, list = E.enemies.filter((e) => !e.disposed);
    if (!list.length) {
      if (this.sentEmpty) return null;
      this.sentEmpty = true;
    } else this.sentEmpty = false;
    this.esTick = (this.esTick ?? 0) + 1;
    for (const e of list) e.netId ??= this.nextEnemyId++;
    const n = list.length ? (list[0]._netBones ??= bonesOf(list[0].model)).length : 0;
    const posed = list.filter((e) => !e.netSent || e.alive || (e.deathT ?? 0) < 6 || (e.netId + this.esTick) % 12 === 0);
    const buf = new ArrayBuffer(4 + list.length * 2 + posed.length * (20 + recBytes(n))), dv = new DataView(buf);
    let o = 0;
    dv.setUint16(o, list.length, true); o += 2;
    for (const e of list) { dv.setUint16(o, e.netId, true); o += 2; }
    dv.setUint16(o, posed.length, true); o += 2;
    for (const e of posed) {
      e.netSent = true;
      e._netBones ??= bonesOf(e.model);
      const b = e.block;
      const blocking = !!b && e.alive && !e.swordless && b.t >= 0.04 && b.t <= 0.55;
      const flags = (e.alive ? EF.alive : 0) | (e.gibbed ? EF.gibbed : 0) | (blocking ? EF.blocking : 0) | (e.down ? EF.down : 0) | (e.kneelW > 0.3 ? EF.kneel : 0);
      dv.setUint16(o, e.netId, true); dv.setUint8(o + 2, FACTION_CODE[e.faction] ?? 0); dv.setUint8(o + 3, flags); o += 4;
      dv.setFloat32(o, blocking ? b.t : 0, true); dv.setFloat32(o + 4, e.facing, true);
      dv.setFloat32(o + 8, e.moveVel?.x ?? 0, true); dv.setFloat32(o + 12, e.moveVel?.z ?? 0, true); o += 16;
      const weapons = [];
      const melee = e.sword;
      if (melee && !melee.userData?.emptyHand && melee.visible && melee.parent && e.weapon !== 'bow') weapons.push([e.meleeKind === 'spear' ? 1 : e.meleeKind === 'hammer' ? 2 : 0, melee]);
      if (e.weapon === 'bow' && e.bow?.group?.visible && e.bow.group.parent) weapons.push([3, e.bow.group]);
      o = writeRec(dv, o, e.root, e.model, e._netBones, weapons);
    }
    // spears / hammers in flight or lying where they fell
    const lw = (E.thrown ?? []).filter((t) => !t.obj.gone && t.obj.mesh).map((t) => {
      const m = t.obj.mesh;
      return [t.kind === 'spear' ? 1 : 2, ...this.vec(m.position), ...m.quaternion.toArray().map(r4)];
    });
    return { t: 'es', ts: performance.now(), bn: n, buf: buf.slice(0, o), lw };
  }

  update(dt) {
    this.applyToughness();
    if (!this.active) return;
    this.sendT -= dt;
    if (this.sendT <= 0) {
      this.sendT = SEND_RATE;
      const s = this.playerSnapshot();
      if (s) this.send(s);
      if (this.sounds.length) { this.send({ t: 'snd', s: this.sounds }); this.sounds = []; }
    }
    if (this.isHost) {
      this.enemyT -= dt;
      if (this.enemyT <= 0 && this.rules.mode !== 'pvp') {
        this.enemyT = ENEMY_RATE;
        const s = this.enemySnapshot();
        if (s) this.send(s);
      }
      this.metaT -= dt;
      if (this.metaT <= 0) { this.metaT = META_RATE; this.sendMeta(); }
    }
    const now = performance.now();
    this.hostClock.tick(dt);
    for (const a of this.avatars.values()) { a.clock.tick(dt); a.update(dt, now - INTERP_DELAY); }
    for (const p of this.puppets.values()) p.update(dt, now - INTERP_DELAY);
    this.updateLoose();
    while (this.feed.length && now - this.feed[0].t > 5000) this.feed.shift();
  }

  // Clients: the host's thrown spears / hammers.
  updateLoose() {
    const L = this.looseData;
    if (!L) return;
    const M = (this.looseMeshes ??= []);
    L.forEach((w, i) => {
      let m = M[i];
      if (!m || m.userData.kind !== w[0]) {
        m?.removeFromParent();
        m = M[i] = w[0] === 1 ? createSpear() : createHammer();
        m.userData.kind = w[0];
        this.scene.add(m);
      }
      m.visible = true;
      const k = m.userData.placed ? 0.5 : 1;
      m.position.lerp(_v1.set(w[1], w[2], w[3]), k);
      m.quaternion.slerp(_q1.set(w[4], w[5], w[6], w[7]), k);
      m.userData.placed = true;
    });
    for (let i = L.length; i < M.length; i++) if (M[i]) M[i].visible = false;
  }

  // ---------- coming in ----------
  onMessage(m) {
    const now = performance.now();
    switch (m.t) {
      case 's': {
        const a = this.avatar(m.from);
        const buf = toBuffer(m.pose);
        if (!a || !buf) break;
        if (m.bn !== a.bonesList.length) { console.warn('[multiplayer] pose mismatch'); break; }
        a.push(m, readRec(new DataView(buf), 0, m.bn).rec, now);
        break;
      }
      case 'es': if (!this.isHost) this.onEnemies(m, now); break;
      case 'leave': this.removeAvatar(m.from); this.onChange?.(); break;
      case 'meta': if (!this.isHost) this.onMeta(m); break;
      case 'reset': if (!this.isHost) { this.clearPuppets(); this.onRules?.(this.rules, true); } break;
      case 'hit': this.onHit(m); break;
      case 'blocked': this.player.remoteBlocked?.(m.perfect, v3(m.fp)); break; // your guard caught it on their screen
      case 'blockedYou': { // their guard was up on their own screen: your blade rebounds
        const a = this.avatars.get(m.from);
        if (a) this.player.recoilFromBlock(a, m.perfect);
        break;
      }
      case 'knock': {
        const pl = this.player;
        if (pl.state === 'dead' || pl.ghost || pl.airborne || pl.state === 'down') break;
        pl.knockDown(v3(m.dir), { hammer: !!m.hammer });
        if (m.hammer) pl.emit('hammered', { dir: v3(m.dir) });
        break;
      }
      case 'stagger': if (this.player.state !== 'dead') this.player.stagger(v3(m.dir).negate(), 2.2, 0.5); break;
      case 'gib': { // a hammer slam on you lying there
        const pl = this.player;
        if (!pl.ghost && !pl.gibbed && pl.explode) { this.lastHitBy = { id: m.from, t: now }; pl.explode(v3(m.dir), 1, this.enemies.gibs); }
        break;
      }
      case 'wound': { // someone cut another player: show it (the one who did it already has)
        const a = this.avatars.get(m.from);
        if (a && m.att !== this.net.id) a.showWound(m);
        break;
      }
      case 'ew': { // the host's enemy took a wound
        const p = this.puppets.get(m.id);
        if (p && m.x !== this.net.id) p.showWound(m);
        break;
      }
      case 'died': {
        const victim = this.avatars.get(m.from)?.name ?? 'SOMEONE';
        if (m.by === this.net.id) { this.kills++; this.addFeed(`YOU KILLED ${victim}`); }
        else {
          const killer = m.by ? this.avatars.get(m.by)?.name : null;
          this.addFeed(killer ? `${killer} KILLED ${victim}` : `${victim} FELL`);
        }
        break;
      }
      case 'ekill': this.kills++; break; // the host says your blow finished one of its enemies
      case 'arrow': {
        const owner = m.e != null ? this.puppets.get(m.e) : this.avatars.get(m.from);
        this.arrows.fire(v3(m.o), v3(m.v), { owner: owner ?? null, remote: true });
        const arr = this.arrows.arrows[this.arrows.arrows.length - 1];
        if (arr) arr.harmless = true; // only for show: the shooter's side decides what it hit
        break;
      }
      case 'snd': {
        const au = this.audio;
        if (!au?.at) break;
        for (const [k, p, args, x] of m.s) { if (!p || x === this.net.id) continue; try { au.at(v3(p))[k]?.(...args); } catch (e) { /* never break on a sound */ } }
        break;
      }
      case 'pe': this.onPlayerEvent(m); break;
      // ---- the host: clients' blows on its enemies ----
      case 'ehit': if (this.isHost) this.onEnemyHit(m); break;
      case 'eblock': if (this.isHost) this.enemyById(m.id)?.tryBlock(v3(m.fp)); break;
      case 'elaunch': {
        const e = this.isHost && this.enemyById(m.id);
        if (e && e.alive && !e.impaled && !e.gibbed) e.launch(v3(m.v));
        break;
      }
      case 'egib': {
        const e = this.isHost && this.enemyById(m.id);
        if (e && !e.gibbed) e.explode(v3(m.dir), 1.2);
        break;
      }
    }
  }

  enemyById(id) { return this.enemies.enemies.find((e) => e.netId === id && !e.disposed) ?? null; }

  onMeta(m) {
    const before = this.rules;
    this.rules = m.rules;
    this.meta = m;
    const E = this.enemies;
    E.wave = m.wave; E.kills = m.kills; E.lost = m.lost; E.partySize = m.party; Object.assign(E.factionSize, m.sizes);
    E.armies = { red: m.armies.red ? { label: m.armies.red } : null, blue: m.armies.blue ? { label: m.armies.blue } : null };
    if (m.result && !E.result) E.result = { ...m.result, t: E.time };
    if (!m.result) E.result = null;
    E.warAngle = m.warAngle; E.arena.set(m.arena[0], E.arena.y, m.arena[1]);
    if (m.skill) Object.assign(E.skill, m.skill); // shown in the war setup (the host's AI is the one that thinks)
    if (!this.joinedGame || before.mode !== m.rules.mode) { this.joinedGame = true; this.clearPuppets(); this.onRules?.(this.rules, true); }
    else this.onRules?.(this.rules, false);
  }

  onEnemies(m, now) {
    const buf = toBuffer(m.buf);
    if (!buf) return;
    const dv = new DataView(buf);
    let o = 0;
    const nAll = dv.getUint16(o, true); o += 2;
    const ids = new Set();
    for (let i = 0; i < nAll; i++) { ids.add(dv.getUint16(o, true)); o += 2; }
    for (const [id, p] of this.puppets) if (!ids.has(id)) { p.dispose(); this.untarget(p); this.puppets.delete(id); }
    const nPosed = dv.getUint16(o, true); o += 2;
    for (let i = 0; i < nPosed; i++) {
      const id = dv.getUint16(o, true), faction = FACTION_NAME[dv.getUint8(o + 2)] ?? 'red', flags = dv.getUint8(o + 3); o += 4;
      const blockT = dv.getFloat32(o, true), facing = dv.getFloat32(o + 4, true); o += 16;
      const r = readRec(dv, o, m.bn);
      o = r.o;
      let p = this.puppets.get(id);
      if (!p) {
        p = new EnemyPuppet(this, id, faction);
        if (p.bonesList.length !== m.bn) { p.dispose(); continue; }
        this.puppets.set(id, p);
        this.enemies.extraTargets.push(p);
      }
      p.flags = flags; p.blockT = blockT; p.facing = facing;
      p.pushRec(m.ts, r.rec, now);
    }
    this.looseData = m.lw;
  }

  // Someone's weapon (a player's, or the host's enemy's) hit the local fighter on their screen.
  onHit(m) {
    const pl = this.player;
    if (pl.state === 'dead' || pl.ghost || !pl.body?.ready) return;
    const pt = v3(m.pt), dir = v3(m.dir).normalize(), from = v3(m.fp);
    let hit = pl.body.segmentHit(pt.clone().addScaledVector(dir, -0.45), pt.clone().addScaledVector(dir, 0.45), 0.1);
    if (!hit) hit = pl.body.fakeHit(from, m.zone);
    if (!m.enemy) this.lastHitBy = { id: m.from, t: performance.now() };
    const o = { type: m.type, power: m.power, from, hit, dir, edge: m.edge ? v3(m.edge) : null, skewer: false, blockable: m.blockable, knockDown: !!m.knockDown };
    if (m.force > 1) o.force = m.force;
    // lands softer by the host's toughness setting, a player's blow or a soldier's alike (applyToughness)
    this.applyToughness();
    const res = pl.receiveAttack(o);
    if ((res === 'blocked' || res === 'perfect') && m.type !== 'blunt' && m.type !== 'arrow') this.send({ t: 'blockedYou', to: m.from, perfect: res === 'perfect' });
    if ((res === 'hit' || res === 'skewered') && hit) {
      this.send({ t: 'wound', att: m.from, type: m.type, power: m.power, force: m.force, pt: this.vec(hit.point), dir: m.dir, edge: m.edge });
    }
  }

  // The host: a client's blow on one of its enemies. Found on the real body near where the client saw it land.
  onEnemyHit(m) {
    const e = this.enemyById(m.id);
    if (!e || e.gibbed || e.fading) return;
    const pt = v3(m.pt), dir = v3(m.dir).normalize();
    let a = pt.clone().addScaledVector(dir, -0.5), b = pt.clone().addScaledVector(dir, 0.5);
    let h = capsulesSegmentHit(a, b, e.caps, 0.12, e.bounds);
    if (!h) { // it moved a little since: aim at the body from the side the blow came
      const c = e.bounds.center.clone();
      a = pt.clone().add(pt.clone().sub(c).setLength(0.6)); b = c;
      h = capsulesSegmentHit(a, b, e.caps, 0.12, e.bounds);
    }
    if (!h) return;
    const hit = { enemy: e, ...capsuleHitInfo(a, b, h) };
    const was = e.alive;
    this.woundBy = m.from;
    let res;
    try { res = this.enemies.applyHit(hit, { type: m.type, dir, power: m.power, edge: m.edge ? v3(m.edge) : null, force: m.force, attacker: this.avatars.get(m.from) }); }
    finally { this.woundBy = null; }
    if (was && (res?.killed || !e.alive)) this.send({ t: 'ekill', to: m.from });
  }

  // Sounds of the local player's own moves (swings, rolls, the bow), played where their fighter is for everyone else.
  playerEvent(name, d = {}) {
    if (this.active && PLAYER_SOUNDS.has(name)) this.send({ t: 'pe', n: name, p: r4(d.power ?? d.speed ?? 1) });
  }
  onPlayerEvent(m) {
    const a = this.avatars.get(m.from), au = this.audio;
    if (!a || !au?.at) return;
    const at = au.at(_v1.copy(a.position).setY(a.position.y + 1.2));
    switch (m.n) {
      case 'swing': case 'hammerWhoosh': case 'spearThrow': case 'hammerThrow': at.swordSwing(m.p); break;
      case 'stabThrust': at.stabThrust(m.p); break;
      case 'roll': at.roll(); break;
      case 'bowRelease': at.bowRelease(m.p); break;
      case 'jump': case 'land': at.footstep(Math.min(1, 0.5 + m.p * 0.05)); break;
    }
  }

  // The local fighter died: whoever hit them last (recently) gets the kill.
  onLocalDeath() {
    if (!this.active) return;
    this.deaths++;
    const by = this.lastHitBy && performance.now() - this.lastHitBy.t < 15000 ? this.lastHitBy.id : null;
    this.send({ t: 'died', by });
    const killer = by ? this.avatars.get(by)?.name : null;
    this.addFeed(killer ? `${killer} KILLED YOU` : 'YOU FELL');
    this.lastHitBy = null;
  }

  scoreboard() {
    const war = this.rules.mode === 'war';
    const rows = [{ name: this.name, kills: this.kills, deaths: this.deaths, you: true, side: war ? this.enemies.playerSide : null }];
    for (const a of this.avatars.values()) if (a.name) rows.push({ name: a.name, kills: a.kills, deaths: a.deaths, side: war ? a.side : null });
    return rows.sort((x, y) => y.kills - x.kills || x.deaths - y.deaths);
  }
}
