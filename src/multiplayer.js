// Online PvP: other people's fighters in your world.
//
// Each client is the authority over its own fighter. ~20 times a second it sends a snapshot of its whole pose
// (root, every bone, each weapon's transform, a few flags); everyone else shows it as a RemotePlayer, played back
// ~110 ms behind and interpolated. Hits are decided by the ATTACKER: a RemotePlayer looks like one more body to
// enemies.segmentHit / applyHit, so every weapon (sword, spear, hammer, arrows, thrown spears / hammers) hits it
// through the code it already uses. The hit is sent to the victim, whose own receiveAttack does the damage, the
// wound and the reaction — scaled way down (PVP) so duels last.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { PlayerBody } from './player-body.js';
import { createSword, createSpear, createHammer, createBow } from './weapons.js';
import { Net } from './net.js';

// Player vs player: everyone is MUCH tougher so fights go on for a while.
export const PVP = {
  damage: 0.22,   // x every hit's damage
  bleed: 0.3,     // x how hard wounds bleed
  regen: 2.5,     // x passive blood regeneration
};

const SEND_RATE = 1 / 20;
const INTERP_DELAY = 110;   // ms behind the newest snapshot
const HIT_PERFECT = 0.15;   // seconds into a block that still counts as a perfect block (player.js PERFECT_BLOCK)
const WEAPONS = ['sword', 'spear', 'hammer', 'bow'];
const F = { dead: 1, blocking: 2, inv: 4, down: 8 };

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const v3 = (a, i = 0) => new THREE.Vector3(a[i], a[i + 1], a[i + 2]);
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3();

function bonesOf(model) {
  const out = [];
  model.traverse((o) => { if (o.isBone) out.push(o); });
  return out;
}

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

// Someone else's fighter. Duck-types the bits of an Enemy that the player's weapons touch.
class RemotePlayer {
  constructor(mp, id, template) {
    this.mp = mp;
    this.id = id;
    this.remote = true;
    this.name = '';
    this.kills = 0; this.deaths = 0;
    this.flags = 0; this.blockT = 0; this.facing = 0; this.weapon = 'sword';
    this.snaps = [];
    this.clock = new PeerClock();
    this.vel = new THREE.Vector3(); // shoves from pokes land here and are ignored (the victim moves themselves)
    this.fading = false; this.gibbed = false; this.impaled = null;

    this.root = new THREE.Group();
    this.model = SkeletonUtils.clone(template);
    this.root.add(this.model);
    mp.scene.add(this.root);
    this.position = this.root.position;
    this.bonesList = bonesOf(this.model);
    this.body = new PlayerBody(mp.gore, mp.audio);
    this.body.attach(this.model);
    this.bones = this.body.bones;

    const bow = createBow();
    this.weapons = { sword: createSword(), spear: createSpear(), hammer: createHammer(), bow: bow.group };
    for (const w of Object.values(this.weapons)) { w.visible = false; mp.scene.add(w); }
    this.tag = null;
    this.root.visible = false; // until the first snapshot
  }

  get alive() { return !(this.flags & F.dead); }
  get down() { return !!(this.flags & F.down); }
  get invulnerable() { return !!(this.flags & F.inv); }
  get caps() { return this.body.caps; }
  get bounds() { return this.body.bounds; }

  setName(n) {
    if (n === this.name) return;
    this.name = n;
    if (this.tag) { this.tag.material.map.dispose(); this.tag.material.dispose(); this.tag.removeFromParent(); }
    this.tag = nameTag(n);
    this.mp.scene.add(this.tag);
  }

  push(s, recvT) {
    this.clock.observe(s.ts, recvT);
    if (s.bn !== this.bonesList.length) { this.mp.warn(`pose mismatch (${s.bn} vs ${this.bonesList.length} bones)`); return; }
    this.snaps.push(s);
    if (this.snaps.length > 30) this.snaps.shift();
    // the newest flags drive blocking / i-frames (as current as we can know them)
    this.flags = s.f; this.blockT = s.bt; this.facing = s.fy; this.weapon = s.w;
    this.kills = s.k; this.deaths = s.d;
    this.setName(s.n || 'FIGHTER');
  }

  // Pose the avatar at render time t (local ms).
  update(dt, t) {
    const S = this.snaps;
    if (!S.length) return;
    const ts = t - this.clock.offset; // on the sender's clock
    let a = S[0], b = S[0];
    for (let i = 0; i < S.length; i++) {
      if (S[i].ts <= ts) a = S[i];
      if (S[i].ts >= ts) { b = S[i]; break; }
      b = S[i];
    }
    const k = b.ts > a.ts ? THREE.MathUtils.clamp((ts - a.ts) / (b.ts - a.ts), 0, 1) : 1;
    const P = a.p, Q = b.p;
    const lerp = (x, y) => x + (y - x) * k;
    this.root.position.set(lerp(P[0], Q[0]), lerp(P[1], Q[1]), lerp(P[2], Q[2]));
    this.root.quaternion.slerpQuaternions(_q1.fromArray(P, 3), _q2.fromArray(Q, 3), k);
    this.root.scale.setScalar(Q[7]);
    this.model.position.set(lerp(P[8], Q[8]), lerp(P[9], Q[9]), lerp(P[10], Q[10]));
    this.model.quaternion.slerpQuaternions(_q1.fromArray(P, 11), _q2.fromArray(Q, 11), k);
    this.model.scale.setScalar(Q[15]);
    const bl = this.bonesList;
    for (let i = 0; i < bl.length; i++) {
      bl[i].quaternion.slerpQuaternions(_q1.fromArray(a.b, i * 4), _q2.fromArray(b.b, i * 4), k);
      const j = i * 3;
      bl[i].position.set(lerp(a.bp[j], b.bp[j]), lerp(a.bp[j + 1], b.bp[j + 1]), lerp(a.bp[j + 2], b.bp[j + 2]));
    }
    for (const w of WEAPONS) {
      const mesh = this.weapons[w], A = a.wp[w], B = b.wp[w];
      if (!A || !B || !B[7]) { mesh.visible = false; continue; }
      mesh.visible = true;
      mesh.position.set(lerp(A[0], B[0]), lerp(A[1], B[1]), lerp(A[2], B[2]));
      // a weapon that jumped (thrown one back in the hand): snap, don't sweep it across the field
      if (_v1.set(A[0], A[1], A[2]).distanceToSquared(_v2.set(B[0], B[1], B[2])) > 9) mesh.position.copy(_v2);
      mesh.quaternion.slerpQuaternions(_q1.fromArray(A, 3), _q2.fromArray(B, 3), k);
    }
    this.root.visible = true;
    this.root.updateMatrixWorld(true);
    this.body.updateCapsules();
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

  // The local player's blade meets this fighter. Blocking is read from their latest snapshot.
  tryBlock(attackerPos) {
    if (!(this.flags & F.blocking)) return false;
    const to = attackerPos.clone().sub(this.position).setY(0).normalize();
    if (to.dot(this.forward()) <= 0.1) return false;
    const perfect = this.blockT <= HIT_PERFECT;
    this.mp.send({ t: 'blocked', to: this.id, perfect, fp: this.mp.vec(this.mp.player.position) });
    return perfect ? 'perfect' : 'blocked';
  }

  // Any of the local player's weapons hit this body (via enemies.applyHit).
  receiveHit(hit, opts = {}) {
    if (!this.alive) return { killed: false, severity: 0.1 };
    const mp = this.mp, pl = mp.player;
    const type = opts.type ?? 'slash';
    const dir = (opts.dir ?? pl.forwardVec()).clone().normalize();
    const power = opts.power ?? 0.8;
    const thrown = !!opts.force || (pl.weapon === 'spear' && !!pl.spearOut && !pl.spearOut.held) || (pl.weapon === 'hammer' && !!pl.hammerOut);
    mp.send({
      t: 'hit', to: this.id, type, power, zone: hit.zone, part: hit.part, thrown, force: opts.force ?? 1,
      blockable: type === 'stab' ? pl.weapon === 'spear' && !thrown : true, // sword stabs and thrown spears can't be blocked
      pt: mp.vec(hit.point), dir: mp.vec(dir), edge: opts.edge ? mp.vec(opts.edge) : null, fp: mp.vec(pl.position),
    });
    // the wound shows on them straight away (their own client does the damage)
    const info = this.body.wound({ type, hit, dir, edge: opts.edge ?? null, power, bleed: 0.45, force: opts.force ?? 1 });
    if (opts.arrowMesh && info) this.body.embedArrow(opts.arrowMesh, info.surf, dir, hit.bone);
    const a = mp.audio?.at ? mp.audio.at(hit.point) : mp.audio;
    if (type === 'slash') a?.fleshSlash?.(0.8);
    else if (type === 'blunt') { a?.boneHit?.(0.8); a?.kickImpact?.(0.7); }
    else a?.fleshStab?.(0.8);
    return { killed: false, severity: 0.6 };
  }

  // things the player's weapons may call on an enemy: the victim's own client handles them
  launch() {}
  kickedDown() {}
  impale() {}

  dispose() {
    this.root.removeFromParent();
    for (const w of Object.values(this.weapons)) w.removeFromParent();
    this.tag?.removeFromParent();
    this.body.clear();
  }
}

// Estimates the offset between a sender's clock and ours (lowest observed delay, drifting up slowly).
class PeerClock {
  constructor() { this.offset = null; }
  observe(ts, recv) {
    const o = recv - ts;
    if (this.offset === null || o < this.offset) this.offset = o;
  }
  tick(dt) { if (this.offset !== null) this.offset += dt * 2; } // 2 ms/s: recovers if the lowest delay was a fluke
}

export class Multiplayer {
  constructor({ scene, player, enemies, arrows, audio }) {
    this.scene = scene; this.player = player; this.enemies = enemies; this.arrows = arrows; this.audio = audio;
    this.gore = enemies.gore;
    this.net = new Net();
    this.avatars = new Map();
    this.sendT = 0;
    this.kills = 0; this.deaths = 0;
    this.lastHitBy = null;
    this.feed = [];          // [{ text, t }]
    this.name = localStorage.getItem('combat.name') || `FIGHTER ${Math.floor(Math.random() * 90 + 10)}`;
    this.onChange = null;    // the menu re-renders
    this.template = null;
    this.localBones = null;
    this.warned = false;

    this.net.onMessage = (m) => this.onMessage(m);
    this.net.onPeerLeave = (id) => {
      if (id === '*') { for (const a of this.avatars.values()) a.dispose(); this.avatars.clear(); }
      else this.removeAvatar(id);
      this.onChange?.();
    };
    this.net.onStatus = () => this.onChange?.();
    // remote fighters are bodies the player's weapons can hit
    enemies.extraTargets = [];

    // the player's own arrows: everyone else sees them fly (theirs never hit anything here — the shooter decides)
    const fire = arrows.fire.bind(arrows);
    arrows.fire = (origin, velocity, opts = {}) => {
      const r = fire(origin, velocity, opts);
      if (!opts.owner && !opts.remote && this.active) this.send({ t: 'arrow', o: this.vec(origin), v: this.vec(velocity) });
      return r;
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
  get inRoom() { return this.net.status === 'online' || this.net.status === 'connecting'; }
  get playerCount() { return this.avatars.size + 1; }

  setName(n) {
    this.name = (n || '').trim().slice(0, 16).toUpperCase() || 'FIGHTER';
    localStorage.setItem('combat.name', this.name);
  }
  host() { this.net.host(); }
  join(code) { this.net.join(code); }
  leave() {
    this.net.leave();
    for (const a of this.avatars.values()) a.dispose();
    this.avatars.clear();
    this.enemies.extraTargets.length = 0;
    this.kills = 0; this.deaths = 0;
  }
  shareLink() {
    const u = new URL(location.href);
    u.search = ''; u.hash = '';
    u.searchParams.set('room', this.net.code);
    return u.toString();
  }

  vec(v) { return [r4(v.x), r4(v.y), r4(v.z)]; }
  send(m) { this.net.send(m); }
  warn(msg) { if (!this.warned) { this.warned = true; console.warn('[multiplayer]', msg); } }
  addFeed(text) { this.feed.push({ text, t: performance.now() }); if (this.feed.length > 4) this.feed.shift(); }

  avatar(id) {
    let a = this.avatars.get(id);
    if (!a && this.template) {
      a = new RemotePlayer(this, id, this.template);
      this.avatars.set(id, a);
      this.enemies.extraTargets.push(a);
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
    const t = this.enemies.extraTargets, i = t.indexOf(a);
    if (i >= 0) t.splice(i, 1);
  }

  // A spot to (re)appear: on a ring round the middle, as far from everyone else as possible.
  spawnPoint(heightAt) {
    let best = null, bestD = -1;
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2, r = 7 + Math.random() * 6;
      const p = new THREE.Vector3(Math.sin(ang) * r, 0, Math.cos(ang) * r);
      let d = 99;
      for (const a of this.avatars.values()) d = Math.min(d, Math.hypot(a.position.x - p.x, a.position.z - p.z));
      if (d > bestD) { bestD = d; best = p; }
    }
    best.y = heightAt(best.x, best.z);
    return best;
  }

  // ---------- the local fighter going out ----------
  snapshot() {
    const pl = this.player;
    if (!pl.model) return null;
    this.localBones ??= bonesOf(pl.model);
    const R = pl.root, M = pl.model;
    const p = [...this.vec(R.position), ...R.quaternion.toArray().map(r4), r4(R.scale.x),
      ...this.vec(M.position), ...M.quaternion.toArray().map(r4), r4(M.scale.x)];
    const b = new Array(this.localBones.length * 4), bp = new Array(this.localBones.length * 3);
    this.localBones.forEach((bone, i) => {
      const q = bone.quaternion, v = bone.position;
      b[i * 4] = r4(q.x); b[i * 4 + 1] = r4(q.y); b[i * 4 + 2] = r4(q.z); b[i * 4 + 3] = r4(q.w);
      bp[i * 3] = r4(v.x); bp[i * 3 + 1] = r4(v.y); bp[i * 3 + 2] = r4(v.z);
    });
    const wp = {};
    // only what's in hand, and any weapon out in the world (thrown, stuck in a wall, lying about)
    const out = { sword: pl.swordAway || !!pl.lodged, spear: !!pl.spearOut, hammer: !!pl.hammerOut, bow: false };
    for (const w of WEAPONS) {
      const mesh = w === 'bow' ? pl.bow?.group : pl[w];
      if (!mesh) continue;
      const vis = mesh.visible && mesh.parent && !pl.ghost && !!pl.groundAt && (w === pl.weapon || out[w]);
      wp[w] = [...this.vec(mesh.position), ...mesh.quaternion.toArray().map(r4), vis ? 1 : 0];
    }
    const dead = pl.state === 'dead';
    const f = (dead ? F.dead : 0) | (pl.blocking ? F.blocking : 0) | (pl.invulnerable ? F.inv : 0) | (pl.state === 'down' ? F.down : 0);
    return {
      t: 's', ts: performance.now(), n: this.name, w: pl.weapon, f, bt: r4(pl.stateTime), fy: r4(pl.facing),
      k: this.kills, d: this.deaths, bn: this.localBones.length, p, b, bp, wp,
    };
  }

  update(dt) {
    if (!this.active) return;
    this.sendT -= dt;
    if (this.sendT <= 0) {
      this.sendT = SEND_RATE;
      const s = this.snapshot();
      if (s) this.send(s);
    }
    const now = performance.now();
    for (const a of this.avatars.values()) {
      a.clock.tick(dt);
      if (a.clock.offset !== null) a.update(dt, now - INTERP_DELAY);
    }
    while (this.feed.length && now - this.feed[0].t > 5000) this.feed.shift();
  }

  // ---------- messages ----------
  onMessage(m) {
    const now = performance.now();
    switch (m.t) {
      case 's': {
        const a = this.avatar(m.from);
        if (a) a.push(m, now);
        break;
      }
      case 'leave': this.removeAvatar(m.from); this.onChange?.(); break;
      case 'hit': this.onHit(m); break;
      case 'blocked': this.player.remoteBlocked?.(m.perfect, v3(m.fp)); break; // they saw your guard catch it
      case 'blockedYou': { // their guard was up on their own screen: your blade rebounds
        const a = this.avatars.get(m.from);
        if (a) this.player.recoilFromBlock(a, m.perfect);
        break;
      }
      case 'wound': { // someone else cut them: show it
        const a = this.avatars.get(m.from);
        if (!a || m.att === this.net.id || !a.body.ready) break;
        const pt = v3(m.pt), dir = v3(m.dir).normalize();
        const h = a.body.segmentHit(pt.clone().addScaledVector(dir, -0.4), pt.clone().addScaledVector(dir, 0.4), 0.1);
        if (h) a.body.wound({ type: m.type, hit: h, dir, edge: m.edge ? v3(m.edge) : null, power: m.power, bleed: 0.45, force: m.force ?? 1 });
        break;
      }
      case 'died': {
        const victim = this.avatars.get(m.from)?.name ?? 'SOMEONE';
        if (m.by === this.net.id) { this.kills++; this.addFeed(`YOU KILLED ${victim}`); }
        else {
          const killer = m.by ? this.avatars.get(m.by)?.name : null;
          this.addFeed(killer ? `${killer} KILLED ${victim}` : `${victim} DIED`);
        }
        break;
      }
      case 'arrow': {
        const a = this.avatars.get(m.from);
        this.arrows.fire(v3(m.o), v3(m.v), { owner: a ?? null, remote: true });
        const arr = this.arrows.arrows[this.arrows.arrows.length - 1];
        if (arr) arr.harmless = true; // only for show: the shooter's own client decides what it hit
        break;
      }
    }
  }

  // Someone's weapon hit the local fighter (on their screen).
  onHit(m) {
    const pl = this.player;
    if (pl.state === 'dead' || pl.ghost || !pl.body?.ready) return;
    const pt = v3(m.pt), dir = v3(m.dir).normalize(), from = v3(m.fp);
    let hit = pl.body.segmentHit(pt.clone().addScaledVector(dir, -0.45), pt.clone().addScaledVector(dir, 0.45), 0.1);
    if (!hit) hit = pl.body.fakeHit(from, m.zone);
    this.lastHitBy = { id: m.from, t: performance.now() };
    const o = { type: m.type, power: m.power, from, hit, dir, edge: m.edge ? v3(m.edge) : null, skewer: false };
    if (m.type === 'stab') o.blockable = !!m.blockable;
    if (m.type === 'blunt') {
      o.knockDown = true;
      if (m.force > 1) { o.force = m.force; o.blockable = false; }
    }
    const res = pl.receiveAttack(o);
    if ((res === 'blocked' || res === 'perfect') && m.type !== 'blunt' && m.type !== 'arrow') this.send({ t: 'blockedYou', to: m.from, perfect: res === 'perfect' });
    if ((res === 'hit' || res === 'skewered') && hit) {
      this.send({ t: 'wound', att: m.from, type: m.type, power: m.power, force: m.force, pt: this.vec(hit.point), dir: m.dir, edge: m.edge });
    }
  }

  // The local fighter died: whoever hit them last (recently) gets the kill.
  onLocalDeath() {
    if (!this.active) return;
    this.deaths++;
    const by = this.lastHitBy && performance.now() - this.lastHitBy.t < 15000 ? this.lastHitBy.id : null;
    this.send({ t: 'died', by });
    const killer = by ? this.avatars.get(by)?.name : null;
    this.addFeed(killer ? `${killer} KILLED YOU` : 'YOU DIED');
    this.lastHitBy = null;
  }

  scoreboard() {
    const rows = [{ name: this.name, kills: this.kills, deaths: this.deaths, you: true }];
    for (const a of this.avatars.values()) if (a.name) rows.push({ name: a.name, kills: a.kills, deaths: a.deaths });
    return rows.sort((x, y) => y.kills - x.kills || x.deaths - y.deaths);
  }
}
