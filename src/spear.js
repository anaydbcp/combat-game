// The spear: procedural poses (same pose language as moves.js — torso frame, x right / y up / z forward;
// hand = right-hand grip, blade = direction of the point, off = left hand further up the shaft)
// and the spear once it leaves your hands (thrown, stuck in a wall / the ground / a body).
import * as THREE from 'three';
import { SPEAR_TIP, SPEAR_BUTT, SPEAR_OFF } from './weapons.js';
import { clonePose } from './moves.js';

const UP = new THREE.Vector3(0, 1, 0);
const k = (t, hand, blade, twist = 0, lean = 0, off = SPEAR_OFF) => ({ t, hand, blade, twist, lean, off });
const smooth = THREE.MathUtils.smoothstep;
const rand = (a, b) => a + Math.random() * (b - a);

// Both hands on the shaft at the right hip, point forward at chest height.
export const SPEAR_GUARD = { hand: [0.2, 1.02, 0.02], blade: [-0.1, 0.2, 1], twist: -0.25, lean: 0, off: SPEAR_OFF };
// Drawn back for the flurry.
export const SPEAR_CHAMBER = { hand: [0.24, 1.08, -0.22], blade: [-0.06, 0.14, 1], twist: -0.5, lean: -0.05, off: 0.62 };

// One quick poke: a short jab straight out and back (it never goes deep enough to run anyone through).
const jab = (t0, t1, s = 1) => {
  const d = t1 - t0;
  return [
    k(t0 + d * 0.0, [0.22, 1.05, -0.06], [-0.06, 0.16, 1], -0.35, 0, 0.6),
    k(t0 + d * 0.42, [0.1, 1.2, 0.5 * s], [-0.02, 0.05, 1], 0.12, 0.14, 0.34),
    k(t0 + d * 0.62, [0.1, 1.19, 0.47 * s], [-0.02, 0.04, 1], 0.1, 0.12, 0.36),
    k(t0 + d * 1.0, [0.2, 1.04, 0.0], [-0.08, 0.18, 1], -0.25, 0, SPEAR_OFF),
  ];
};

export const POKE = {
  name: 'poke', duration: 0.46, active: [0.16, 0.42], lunge: [0.12, 0.4, 1.6], power: 0.55,
  keys: [k(0, ...Object.values(SPEAR_GUARD)), ...jab(0.08, 1)],
};

// LMB in the air: the plunging dive. Both hands high, the point turned down and forward; you drive yourself down
// at the crosshair on it. It skewers whatever it meets on the way down, then on landing it's driven into the
// ground ahead (whoever is lying there gets it through them) and wrenched back out of the dirt.
export const SPEAR_DIVE_HOLD = 0.22; // u: point down, held here while falling
export const SPEAR_DIVE_HIT = 0.4;  // u: the point in the dirt
export const SPEAR_DIVE = {
  name: 'spearDive', duration: 1.0, active: [0.16, SPEAR_DIVE_HIT + 0.04], lunge: [0, 0, 0], power: 1.0,
  keys: [
    k(0, ...Object.values(SPEAR_GUARD)),
    // overhand, the left hand above the right (off < 0: toward the butt), as you'd drive a stake
    k(SPEAR_DIVE_HOLD, [0.12, 1.55, 0.12], [-0.02, -0.55, 0.84], -0.1, -0.12, -0.3),
    k(SPEAR_DIVE_HIT, [0.04, 1.08, 0.34], [0, -0.8, 0.6], 0.05, 0.5, -0.3),
    k(0.62, [0.04, 1.1, 0.33], [0, -0.8, 0.6], 0.05, 0.46, -0.3),     // leaning on it, in the ground
    k(0.78, [0.16, 1.1, 0.2], [-0.05, -0.1, 1], -0.1, 0.15, 0.2),     // wrenched out
    k(1, ...Object.values(SPEAR_GUARD)),
  ],
};

// The charged attack: three pokes in quick succession (each its own hit window).
export const TRIPLE = {
  name: 'triple', duration: 1.05, power: 0.8,
  windows: [[0.04, 0.2], [0.37, 0.53], [0.7, 0.86]],
  lunges: [[0.02, 0.22, 2.2], [0.35, 0.55, 2.2], [0.68, 0.88, 2.4]],
  keys: [
    k(0, ...Object.values(SPEAR_CHAMBER)),
    k(0.13, [0.1, 1.22, 0.55], [-0.02, 0.04, 1], 0.12, 0.16, 0.32),
    k(0.27, [0.22, 1.1, -0.08], [-0.05, 0.12, 1], -0.35, 0.02, 0.58),
    k(0.46, [0.1, 1.28, 0.56], [-0.02, -0.02, 1], 0.14, 0.18, 0.32),
    k(0.6, [0.22, 1.12, -0.08], [-0.05, 0.12, 1], -0.4, 0.02, 0.58),
    k(0.79, [0.08, 1.16, 0.62], [-0.01, 0.06, 1], 0.18, 0.22, 0.3),
    k(0.9, [0.09, 1.15, 0.58], [-0.01, 0.06, 1], 0.16, 0.2, 0.32),
    k(1, ...Object.values(SPEAR_GUARD)),
  ],
};

// Javelin throw: the left hand lets go, the right takes it back over the shoulder, then whips it forward.
export const THROW_RELEASE = 0.56;
export const THROW = {
  name: 'throw', duration: 0.82,
  keys: [
    k(0, ...Object.values(SPEAR_GUARD)),
    k(0.3, [0.3, 1.72, -0.32], [-0.02, 0.22, 1], -0.75, -0.18, 9),
    k(0.44, [0.3, 1.74, -0.36], [-0.02, 0.24, 1], -0.8, -0.2, 9),
    k(0.56, [0.18, 1.66, 0.3], [-0.02, 0.1, 1], 0.2, 0.2, 9),
    k(0.75, [0.05, 1.3, 0.45], [0.1, -0.4, 1], 0.45, 0.3, 9),
    k(1, [0.2, 1.05, 0.15], [0.1, -0.6, 0.8], 0.2, 0.1, 9),
  ],
};

export const spearRecover = (from, duration = 0.4) => ({
  duration, keys: [{ t: 0, ...clonePose(from) }, { t: 1, ...clonePose(SPEAR_GUARD) }],
});

// Mesh orientation for a spear pointing along dir (+Y of the model is the point).
export function spearQuat(dir, out = new THREE.Quaternion()) {
  const y = dir.clone().normalize();
  let x = new THREE.Vector3().crossVectors(y, UP);
  if (x.lengthSq() < 1e-6) x.set(1, 0, 0);
  x.normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

const WALL_PEN = { wood: 0.24, stone: 0.15, straw: 0.3 };
const MAX_SKEWER = 3;
const BODY_DEPTH = 0.55;   // a fresh body sits this far back from the point (point well out of their back)
const BODY_GAP = 0.47;     // and pushes the ones already on the shaft this much further down it
const IMPALE_PARTS = new Set(['torso', 'abdomen', 'neck', 'head']);
const _ray = new THREE.Raycaster();

// A spear out of the player's hands. modes: flight | wall | ground | body
//   wall / ground: point buried; bodies skewered on it in flight are pinned there (victims)
//   body: lodged in one body (victims[0]), riding along on its bone
export class LooseSpear {
  constructor(sys, mesh) {
    this.sys = sys;            // { scene, world, enemies, emit }
    this.mesh = mesh;
    this.mode = 'flight';
    this.grip = new THREE.Vector3();
    this.dir = new THREE.Vector3(0, 0, 1);
    this.vel = new THREE.Vector3();
    this.victims = [];         // { enemy, im, along, target, off }
    this.hitSet = new Set();
    this.slide = 0;            // pulled back along the shaft (while the player wrenches it out)
    this.age = 0;
    this.held = false;         // the player has hold of it (stuck from a poke / being pulled)
    // thrown by an enemy (sys.owner): it can hit the player (sys.player), never the thrower or his side;
    // gone = it's out of play as a LooseSpear (lodged in the player, or picked up again)
    this.owner = sys.owner ?? null;
    if (this.owner) this.hitSet.faction = this.owner.faction; // segmentHit's exclude skips a whole side
    this.gone = false;
    sys.scene.attach(mesh);
  }

  get tip() { return this.grip.clone().addScaledVector(this.dir, SPEAR_TIP); }

  throw(grip, vel) {
    this.mode = 'flight';
    this.grip.copy(grip);
    this.origin = grip.clone();
    this.vel.copy(vel);
    this.dir.copy(vel).normalize();
    this.place();
  }

  // Bury the point at `point` (a wall, tree, rock, or the ground).
  stick(point, dir, surface, kind = 'wall') {
    this.mode = kind;
    this.surface = surface;
    this.dir.copy(dir).normalize();
    const pen = kind === 'ground' ? 0.3 : (WALL_PEN[surface] ?? 0.15);
    this.grip.copy(point).addScaledVector(this.dir, pen - SPEAR_TIP);
    this.vel.set(0, 0, 0);
    this.wobble = 1;
    this.wallPoint = point.clone();
    // bodies on the shaft are driven up against the wall and nailed there
    if (kind === 'wall' && this.victims.length) {
      let along = pen + 0.26;
      for (const v of [...this.victims].sort((a, b) => a.along - b.along)) {
        v.target = Math.min(SPEAR_TIP - 0.08, along);
        along += BODY_GAP;
        if (!v.enemy.gone) v.enemy.pin?.(point);
      }
      this.sys.emit('spearPinned', { point: point.clone(), surface, count: this.victims.length });
    } else if (kind === 'ground' && this.victims.length) {
      this.dropVictims(); // shouldn't really happen (a laden spear rides along the ground)
    }
    this.place();
  }

  // Lodged in a body: ride on the bone the point went into.
  lodgeIn(v) {
    this.mode = 'body';
    const im = v.enemy.impaled;
    this.host = v;
    const s = new THREE.Object3D();
    s.position.copy(this.grip);
    s.quaternion.copy(spearQuat(this.dir));
    this.sys.scene.add(s);
    s.updateMatrixWorld(true);
    im.bone.attach(s);
    this.socket = s;
    this.victims = [v];
  }

  // Bodies slide off the butt end and fall (the spear has stopped without a wall to pin them to).
  dropVictims(keep = null) {
    const back = this.dir.clone().negate();
    for (const v of this.victims) {
      if (v === keep || v.enemy.gone) continue;
      const e = v.enemy;
      if (e.impaled === v.im) e.release(back);
      if (e.alive) e.kickedDown?.(this.dir.clone().setY(0).normalize());
    }
    this.victims = keep ? [keep] : [];
  }

  // The player wrenches it free: everything on it comes off (nailed bodies are torn off the wall).
  releaseAll(pullDir) {
    for (const v of this.victims) {
      if (!v.enemy.gone && v.enemy.impaled === v.im) v.enemy.release(pullDir);
    }
    this.victims = [];
    this.socket?.removeFromParent();
    this.socket = null;
    this.host = null;
  }

  // Current pose (with any pull-back along the shaft).
  pose() {
    if (this.mode === 'body' && this.socket) {
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      this.socket.updateWorldMatrix(true, false);
      this.socket.matrixWorld.decompose(p, q, s);
      this.grip.copy(p);
      this.dir.set(0, 1, 0).applyQuaternion(q);
      return { grip: p.addScaledVector(this.dir, -this.slide), quat: q, dir: this.dir.clone() };
    }
    let quat = spearQuat(this.dir);
    if (this.wobble > 0.01) {
      const side = new THREE.Vector3().crossVectors(this.dir, UP).normalize();
      quat = new THREE.Quaternion().setFromAxisAngle(side, 0.05 * this.wobble * Math.sin(this.age * 38)).multiply(quat);
    }
    return { grip: this.grip.clone().addScaledVector(this.dir, -this.slide), quat, dir: this.dir.clone() };
  }

  place() {
    const { grip, quat } = this.pose();
    // the pivot of a wobble is the point in the wall, not the grip
    this.mesh.position.copy(grip);
    this.mesh.quaternion.copy(quat);
    if (this.mode === 'wall' || this.mode === 'ground') {
      const tipNow = new THREE.Vector3(0, SPEAR_TIP, 0).applyQuaternion(quat).add(grip);
      const tipRest = this.tip.addScaledVector(this.dir, -this.slide);
      this.mesh.position.add(tipRest.sub(tipNow));
    }
    this.mesh.updateMatrixWorld(true);
  }

  // Shortest distance (on the ground plane) from p to the shaft, and the point on it.
  distanceTo(p) {
    const { grip, dir } = this.pose();
    const a = grip.clone().addScaledVector(dir, SPEAR_BUTT), b = grip.clone().addScaledVector(dir, SPEAR_TIP);
    const abx = b.x - a.x, abz = b.z - a.z;
    const t = THREE.MathUtils.clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / (abx * abx + abz * abz || 1), 0, 1);
    return Math.hypot(a.x + abx * t - p.x, a.z + abz * t - p.z);
  }

  update(dt) {
    if (this.gone) return;
    this.age += dt;
    this.wobble = (this.wobble ?? 0) * Math.exp(-dt * 5);
    this.victims = this.victims.filter((v) => !v.enemy.gone);
    if (this.mode === 'flight') this.fly(dt);
    else if (this.mode === 'body') {
      const v = this.host;
      // the body it was in is gone (faded) or it came out some other way: it falls to the ground
      if (!v || v.enemy.gone || v.enemy.impaled !== v.im || !this.socket?.parent) this.fallOut();
    }
    // nailed bodies slide down the shaft to the wall
    if (this.mode === 'wall') {
      for (const v of this.victims) {
        if (v.target !== undefined) v.along += (v.target - v.along) * Math.min(1, dt * 18);
      }
    }
    if (this.mode === 'flight' || this.mode === 'wall') this.carryVictims();
    this.place();
  }

  // Bodies ride the shaft: each stays where it was run through.
  carryVictims() {
    const tip = this.tip;
    for (const v of this.victims) {
      const e = v.enemy;
      const entry = tip.clone().addScaledVector(this.dir, -v.along);
      e.position.x = entry.x + v.off.x;
      e.position.z = entry.z + v.off.z;
      e.vel?.set(0, 0, 0);
    }
  }

  fallOut() {
    this.socket?.removeFromParent();
    this.socket = null;
    this.host = null;
    this.victims = [];
    const w = this.sys.world;
    const flat = this.dir.clone().setY(0);
    if (flat.lengthSq() < 1e-4) flat.set(1, 0, 0);
    flat.normalize();
    this.dir.copy(flat);
    this.grip.y = w.heightAt(this.grip.x, this.grip.z) + 0.04;
    this.mode = 'ground';
    this.lying = true;
    this.slide = 0;
  }

  fly(dt) {
    const { world, enemies } = this.sys;
    const laden = this.victims.length > 0;
    const speed = this.vel.length();
    if (laden) {
      // carrying bodies: driven along the ground, slowing hard
      const decel = 10 + 4 * this.victims.length;
      const ns = Math.max(0, speed - decel * dt);
      this.vel.multiplyScalar(speed > 1e-4 ? ns / speed : 0);
    } else {
      this.vel.y -= 7 * dt; // a heavy, fast, flat javelin
      this.vel.multiplyScalar(1 - 0.02 * dt);
    }
    const prevTip = this.tip;
    const step = this.vel.clone().multiplyScalar(dt);
    if (laden) {
      this.grip.add(step);
      this.grip.y = world.heightAt(this.grip.x, this.grip.z) + this.rideH;
    } else {
      this.grip.add(step);
      if (this.vel.lengthSq() > 1e-4 && !this.harmless) this.dir.copy(this.vel).normalize(); // knocked aside: it tumbles as it was
    }
    const tip = this.tip;
    const seg = tip.clone().sub(prevTip);
    const segLen = seg.length();

    // walls, trees, rocks, targets
    if (segLen > 1e-5) {
      _ray.set(prevTip, seg.clone().divideScalar(segLen));
      _ray.near = 0; _ray.far = segLen + 0.02;
      const hit = _ray.intersectObjects(world.arrowTargets, false)[0];
      if (hit) {
        const surface = hit.object.userData.surface ?? 'stone';
        const d = world.dummies?.find((dm) => dm.hitMeshes.includes(hit.object));
        if (d) d.hit(this.dir.clone().setY(0).normalize(), 1.5);
        this.grip.addScaledVector(this.dir, -(tip.distanceTo(hit.point)));
        this.stick(hit.point, this.dir, surface, 'wall');
        this.sys.emit('spearWall', { point: hit.point.clone(), surface });
        return;
      }
    }

    // the player (an enemy's throw)
    if (this.owner && !this.harmless && !this.passedPlayer && !laden && segLen > 1e-5 && this.hitPlayer(prevTip, tip)) return;

    // bodies
    if (enemies && !this.harmless && segLen > 1e-5) {
      const from = prevTip.clone().addScaledVector(this.dir, -0.35); // the head is wide: test a little behind the point too
      const h = enemies.segmentHit(from, tip, 0.03, this.hitSet);
      if (h) {
        this.hitSet.add(h.enemy);
        this.hitBody(h);
        if (this.mode !== 'flight') return;
      }
    }

    // the ground
    const g = world.heightAt(tip.x, tip.z);
    if (!laden && this.harmless && tip.y <= g + 0.05) { this.fallOut(); return; } // knocked aside: it clatters down flat
    if (!laden && tip.y <= g) {
      let lo = 0, hi = 1;
      const p = new THREE.Vector3();
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) / 2;
        p.copy(prevTip).addScaledVector(seg, mid);
        if (p.y > world.heightAt(p.x, p.z)) lo = mid; else hi = mid;
      }
      p.copy(prevTip).addScaledVector(seg, hi);
      this.stick(p, this.dir, 'ground', 'ground');
      this.sys.emit('spearGround', { point: p.clone() });
      return;
    }

    if (laden && this.vel.length() < 1.2) {
      // stopped without anything behind them to pin them to: they fall off the shaft — the last one run through
      // goes down with it still in them
      const front = this.victims.reduce((a, b) => (a.along < b.along ? a : b));
      this.dropVictims(front);
      front.enemy.kickedDown?.(this.dir.clone().setY(0).normalize());
      this.lodgeIn(front);
      return;
    }
    if (this.age > 10) this.fallOut();
  }

  // An enemy's javelin meeting the player. Returns true if the flight is over for this frame.
  hitPlayer(prevTip, tip) {
    const pl = this.sys.player;
    if (!pl?.body?.ready || pl.state === 'dead' || pl.ghost || this.sys.enemies?.playerHostileTo?.(this.owner) === false) return false;
    const from = prevTip.clone().addScaledVector(this.dir, -0.35);
    const ph = pl.body.segmentHit(from, tip, 0.03);
    if (!ph) return false;
    const res = pl.hitByThrown?.({ kind: 'spear', hit: ph, dir: this.dir.clone(), from: this.origin ?? from, attacker: this.owner, mesh: this.mesh });
    this.passedPlayer = true;
    if (res === 'dodged' || res === 'ignored' || !res) return false; // rolled under it: it flies on
    if (res === 'lodged') { this.mode = 'player'; this.gone = true; this.victims = []; return true; } // the player's now
    if (res === 'blocked') {
      // knocked out of the air by the blade
      const side = new THREE.Vector3().crossVectors(this.dir, UP).normalize().multiplyScalar(rand(-1, 1) * 2.5);
      this.vel.set(-this.dir.x * 1.5, 2.2, -this.dir.z * 1.5).add(side);
      this.sys.emit('spearWall', { point: ph.point.clone(), surface: 'stone' });
    } else {
      // tore into them and dropped at their feet
      this.vel.set(this.dir.x * 1.2, 1.2, this.dir.z * 1.2);
    }
    this.harmless = true;
    return true;
  }

  hitBody(h) {
    const { enemies } = this.sys;
    const e = h.enemy;
    const speed = this.vel.length();
    const power = THREE.MathUtils.clamp(speed / 40, 0.5, 1);
    const dir = this.dir.clone();
    const canSkewer = IMPALE_PARTS.has(h.part) && !e.remote && !e.impaled && !e.lifted && !e.air && !e.nailed && !e.down
      && this.victims.length < MAX_SKEWER && speed > 6;
    if (canSkewer) {
      // through them and out the back: they're on the shaft now
      e.impale({ bone: h.bone, entry: h.point.clone(), dir: dir.clone() });
      const res = enemies.applyHit(h, { type: 'stab', dir, power, attacker: this.owner });
      for (const v of this.victims) v.along = Math.min(SPEAR_TIP - 0.1, v.along + BODY_GAP);
      const off = e.position.clone().sub(h.point).setY(0);
      this.victims.push({ enemy: e, im: e.impaled, along: BODY_DEPTH, off });
      if (this.victims.length === 1) {
        // from here it's shoving bodies along the ground, not flying
        this.rideH = THREE.MathUtils.clamp(this.grip.y - this.sys.world.heightAt(this.grip.x, this.grip.z), 0.7, 1.4);
        this.vel.y = 0;
        this.dir.y *= 0.25; this.dir.normalize();
        this.vel.copy(this.dir).multiplyScalar(Math.min(speed, 12.5));
      } else this.vel.multiplyScalar(0.82);
      this.sys.emit('spearSkewer', { point: h.point.clone(), part: h.part, n: this.victims.length, ...res });
      return;
    }
    // a limb, or someone it can't carry: it tears through / glances and shoves them hard
    const res = enemies.applyHit(h, { type: 'stab', dir, power: power * 0.85, attacker: this.owner, thrown: true });
    if (!e.impaled) e.vel?.addScaledVector(dir.clone().setY(0).normalize(), 3.5);
    this.vel.multiplyScalar(0.6);
    this.sys.emit('spearGraze', { point: h.point.clone(), part: h.part, ...res });
  }

  // Abandoned (the player respawned with a new one): it stays where it is as part of the scene.
  abandon() {
    this.held = false;
    this.abandoned = true;
  }
}

export { rand, smooth };
