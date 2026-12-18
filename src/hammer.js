// The war hammer: procedural poses (same pose language as moves.js / spear.js — torso frame, x right / y up /
// z forward; hand = right-hand grip, blade = direction of the head, off = left hand along the handle) and the
// hammer once it leaves your hands (thrown end over end, lying on the ground).
import * as THREE from 'three';
import { HAMMER_HEAD, HAMMER_FACE, HAMMER_OFF } from './weapons.js';
import { clonePose } from './moves.js';

const UP = new THREE.Vector3(0, 1, 0);
const k = (t, hand, blade, twist = 0, lean = 0, off = HAMMER_OFF) => ({ t, hand, blade, twist, lean, off });
const rand = (a, b) => a + Math.random() * (b - a);
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _ray = new THREE.Raycaster();
// A thrown hammer hits this many times harder than a swing (enemy.js _assess `force`): it never gibs anyone.
export const THROWN_FORCE = 2.2;

// Held across the body, head up by the right shoulder.
export const HAMMER_GUARD = { hand: [0.12, 1.0, 0.22], blade: [0.35, 0.85, 0.2], twist: -0.2, lean: 0, off: HAMMER_OFF };
// Raised straight up over the head for the downslam.
export const HAMMER_CHAMBER = { hand: [0.05, 1.72, -0.02], blade: [0.02, 0.55, -0.85], twist: -0.15, lean: -0.15, off: HAMMER_OFF };

// LMB: a big, slow, wide swing from the right. The long wind-up is easy to read (most will get out of the way);
// whoever it catches is knocked off their feet.
export const SWING = {
  name: 'hammerSwing', duration: 1.4, active: [0.5, 0.66], lunge: [0.44, 0.64, 2.3], power: 1,
  keys: [
    k(0, ...Object.values(HAMMER_GUARD)),
    k(0.3, [0.32, 1.42, -0.12], [0.55, 0.6, -0.6], -0.85, -0.1),
    k(0.44, [0.36, 1.48, -0.18], [0.5, 0.62, -0.62], -1.0, -0.12),  // all the way back: the weight hangs there
    k(0.54, [0.12, 1.28, 0.52], [0.12, 0.1, 1], 0.05, 0.2),
    k(0.62, [-0.15, 1.1, 0.5], [-0.8, -0.05, 0.62], 0.6, 0.26),
    k(0.74, [-0.26, 0.92, 0.25], [-0.75, -0.55, 0.3], 0.75, 0.22),  // the weight carries it round and down
    k(0.86, [-0.2, 0.92, 0.22], [-0.55, -0.6, 0.45], 0.55, 0.15),
    k(1, ...Object.values(HAMMER_GUARD)),
  ],
};

// Hold LMB, release: brought straight down into the ground in front of you. Bodies lying there burst apart.
export const SLAM_HIT = 0.36; // the head meets the ground
export const SLAM = {
  name: 'hammerSlam', duration: 1.05, active: [0.12, SLAM_HIT + 0.02], lunge: [0.05, 0.3, 1.8], power: 1,
  keys: [
    k(0, ...Object.values(HAMMER_CHAMBER)),
    k(0.16, [0.04, 1.62, 0.38], [0.02, 0.6, 0.8], -0.05, 0.15),
    k(SLAM_HIT, [0.02, 0.78, 0.6], [0, -0.86, 0.5], 0, 0.75),
    k(0.6, [0.02, 0.8, 0.58], [0, -0.86, 0.5], 0, 0.72),             // stays down a moment
    k(1, ...Object.values(HAMMER_GUARD)),
  ],
};

// Jump + LMB in the air: hauled up overhead (held there until you come down), then driven into the ground on landing.
// Anyone it catches on the way down takes the head; around the impact, bodies lying on the ground burst apart and
// anyone standing is battered and thrown off their feet.
export const DIVE_HOLD = 0.2;   // u: chambered overhead, held here while falling
export const DIVE_HIT = 0.34;   // u: the head meets the ground
export const DIVE = {
  name: 'hammerDive', duration: 1.0, active: [DIVE_HOLD, DIVE_HIT + 0.02], power: 1, lunge: [0, 0, 0],
  keys: [
    k(0, ...Object.values(HAMMER_GUARD)),
    k(DIVE_HOLD, ...Object.values(HAMMER_CHAMBER)),
    k(DIVE_HIT, [0.02, 0.72, 0.62], [0, -0.88, 0.48], 0, 0.8),
    k(0.62, [0.02, 0.75, 0.6], [0, -0.88, 0.48], 0, 0.75),            // stays buried a moment
    k(1, ...Object.values(HAMMER_GUARD)),
  ],
};
export const DIVE_RADIUS = 2.3;  // around the impact point

// RMB: heaved over the right shoulder and hurled end over end. The left hand lets go at the top.
export const HURL_RELEASE = 0.55;
export const HURL = {
  name: 'hammerThrow', duration: 0.95,
  keys: [
    k(0, ...Object.values(HAMMER_GUARD)),
    k(0.32, [0.3, 1.62, -0.3], [0.15, 0.2, -1], -0.8, -0.2, -0.3),
    k(0.42, [0.3, 1.66, -0.32], [0.12, 0.35, -0.95], -0.85, -0.22, 2),
    k(HURL_RELEASE, [0.12, 1.7, 0.35], [0, 0.95, 0.3], 0.15, 0.22, 9),
    k(0.75, [0.05, 1.25, 0.5], [0.05, -0.3, 1], 0.4, 0.3, 9),
    k(1, [0.15, 1.0, 0.2], [0.1, -0.6, 0.8], 0.15, 0.1, 9),
  ],
};

export const hammerRecover = (from, duration = 0.45) => ({
  duration, keys: [{ t: 0, ...clonePose(from) }, { t: 1, ...clonePose(HAMMER_GUARD) }],
});

// Bending down to pick it up off the ground.
export const PICKUP = {
  duration: 0.6,
  keys: [
    k(0, ...Object.values(HAMMER_GUARD)),
    k(0.4, [0.12, 0.42, 0.5], [0.3, 0.1, 1], 0, 0.55, 9),
    k(0.55, [0.12, 0.42, 0.5], [0.3, 0.1, 1], 0, 0.55, 9),
    k(1, ...Object.values(HAMMER_GUARD)),
  ],
};
export const PICKUP_GRAB = 0.45;

// ---------------------------------------------------------------------------------------------
// A thrown hammer: flies spinning end over end; the first body it meets takes a crushing blow and is knocked
// flying (never gibbed); walls knock it back; then it drops and lies there until picked up.
export class LooseHammer {
  constructor(sys, mesh) {
    this.sys = sys;
    this.mesh = mesh;
    this.mode = 'flight';
    this.vel = new THREE.Vector3();
    this.spinAxis = new THREE.Vector3(1, 0, 0);
    this.spin = 0;
    this.hitSomeone = false;
    this.prevHead = null;
    this.bounces = 0;
    // thrown by an enemy (sys.owner): it can hit the player (sys.player), never the thrower or his side;
    // gone = picked up again (no longer a LooseHammer)
    this.owner = sys.owner ?? null;
    this.gone = false;
    sys.scene.attach(mesh);
  }

  head(out = new THREE.Vector3()) { return this.mesh.localToWorld(out.set(0, HAMMER_HEAD, 0)); }
  grip(out = new THREE.Vector3()) { return out.copy(this.mesh.position); }

  throw(pos, vel, spinAxis, spin = -15) {
    this.mesh.position.copy(pos);
    this.vel.copy(vel);
    this.spinAxis.copy(spinAxis).normalize();
    this.spin = spin;
    this.mode = 'flight';
    this.origin = pos.clone();
    this.mesh.updateMatrixWorld(true);
    this.prevHead = this.head();
  }

  // Horizontal distance from p to the handle.
  distanceTo(p) {
    const a = this.mesh.localToWorld(_v1.set(0, -0.4, 0)), b = this.mesh.localToWorld(_v2.set(0, HAMMER_HEAD, 0));
    const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
    const t = l2 > 1e-6 ? THREE.MathUtils.clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / l2, 0, 1) : 0;
    return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
  }

  update(dt) {
    if (this.mode === 'flight' && !this.gone) this.fly(dt);
  }

  // An enemy's hammer meeting the player: a crushing blow (player.hitByThrown), never gibs. True if it hit.
  hitPlayer(prev, head, grip) {
    const S = this.sys, pl = S.player;
    if (!pl?.body?.ready || pl.state === 'dead' || pl.ghost || this.vel.lengthSq() < 36 || S.enemies?.playerHostileTo?.(this.owner) === false) return false; // (spent after a bounce: harmless)
    const ph = pl.body.segmentHit(prev, head, 0.15) ?? pl.body.segmentHit(grip, head, 0.08);
    if (!ph) return false;
    const res = pl.hitByThrown?.({ kind: 'hammer', hit: ph, dir: this.vel.clone().normalize(), from: this.origin ?? grip, attacker: this.owner, mesh: this.mesh });
    if (res === 'dodged' || res === 'ignored' || !res) return false;
    this.hitSomeone = true;
    const flat = _v1.set(this.vel.x, 0, this.vel.z);
    if (flat.lengthSq() < 1e-4) flat.set(0, 0, 1);
    flat.normalize();
    if (res === 'guardBroken') S.emit('hammerWall', { point: ph.point.clone(), surface: 'stone' }); // steel on steel
    // it stops dead and drops
    this.vel.set(-flat.x * 1.2, 1.5, -flat.z * 1.2);
    this.spin *= 0.3;
    return true;
  }

  fly(dt) {
    const S = this.sys, m = this.mesh;
    this.vel.y -= 9.81 * dt;
    m.position.addScaledVector(this.vel, dt);
    m.quaternion.premultiply(_q.setFromAxisAngle(this.spinAxis, this.spin * dt));
    m.updateMatrixWorld(true);
    const head = this.head();
    const prev = this.prevHead ?? head.clone();
    this.prevHead = head.clone();
    const grip = this.grip();

    // bodies: the head (and the handle, fat) through anyone in the way
    if (!this.hitSomeone && this.owner && this.hitPlayer(prev, head, grip)) return;
    if (!this.hitSomeone && S.enemies) {
      let hit = S.enemies.segmentHit(prev, head, 0.18, this.owner) ?? S.enemies.segmentHit(grip, head, 0.1, this.owner);
      if (hit && !hit.enemy.gibbed) { this.strike(hit); return; }
    }
    // trees, rocks, ruins: it clangs off them
    const d = _v1.subVectors(head, prev);
    const len = d.length();
    if (len > 1e-4 && S.world?.arrowTargets) {
      _ray.set(prev, d.divideScalar(len));
      _ray.near = 0; _ray.far = len + 0.1;
      const h = _ray.intersectObjects(S.world.arrowTargets, false)[0];
      if (h) {
        const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : d.clone().negate();
        if (n.dot(this.vel) > 0) n.negate();
        this.vel.reflect(n).multiplyScalar(0.3);
        this.spin *= -0.5;
        m.position.addScaledVector(n, 0.12);
        S.emit('hammerWall', { point: h.point.clone(), surface: h.object.userData.surface ?? 'stone' });
      }
    }
    // the ground
    const lowest = Math.min(head.y - 0.12, grip.y - 0.4 * Math.abs(_v2.set(0, 1, 0).applyQuaternion(m.quaternion).y));
    const g = S.world.heightAt(m.position.x, m.position.z);
    if (lowest <= g && this.vel.y < 0) {
      m.position.y += g - lowest;
      const impact = -this.vel.y;
      if (impact > 3 && this.bounces < 2) {
        this.bounces++;
        this.vel.y = impact * 0.28;
        this.vel.x *= 0.5; this.vel.z *= 0.5;
        this.spin *= 0.4;
        S.emit('hammerGround', { point: head.clone(), hard: true });
      } else this.settle();
    }
  }

  strike(hit) {
    const S = this.sys, e = hit.enemy;
    this.hitSomeone = true;
    const flat = _v1.set(this.vel.x, 0, this.vel.z);
    if (flat.lengthSq() < 1e-4) flat.set(0, 0, 1);
    flat.normalize();
    const lying = !!e.down || !e.alive;
    // No gibbing (user): a crushing blow instead — THROWN_FORCE x the trauma of a swing (caved skulls, folded
    // chests, snapped limbs), a bludgeon wound, a ring of spatter, and the body is knocked clean off its feet.
    const res = S.enemies.applyHit(hit, { type: 'blunt', dir: this.vel.clone().normalize(), power: 1, force: THROWN_FORCE, attacker: this.owner });
    if (!e.gibbed) {
      const v = lying
        ? flat.clone().multiplyScalar(rand(2.5, 3.5)).setY(rand(1.6, 2.3))   // on the floor: bounced along it
        : flat.clone().multiplyScalar(rand(7, 9)).setY(rand(4.2, 5.4));      // standing: hurled off their feet
      e.launch?.(v);
    }
    S.emit('hammerHit', { point: hit.point.clone(), enemy: e, thrown: true, killed: !!res?.killed, severity: res?.severity ?? 1 });
    // the hammer stops dead and drops
    this.vel.set(-flat.x * 1.2, 1.5, -flat.z * 1.2);
    this.spin *= 0.3;
  }

  settle() {
    const m = this.mesh;
    this.mode = 'ground';
    this.vel.set(0, 0, 0);
    // lying on its side, handle along the ground
    const h = _v1.set(0, 1, 0).applyQuaternion(m.quaternion).setY(0);
    if (h.lengthSq() < 1e-4) h.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    h.normalize();
    const x = new THREE.Vector3().crossVectors(h, UP).normalize();
    const z = new THREE.Vector3().crossVectors(x, h);
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, h, z));
    const headP = m.position.clone().addScaledVector(h, HAMMER_HEAD);
    const gh = this.sys.world.heightAt(headP.x, headP.z), gg = this.sys.world.heightAt(m.position.x, m.position.z);
    m.position.y = Math.max(gh + 0.08, gg + 0.03);
    m.updateMatrixWorld(true);
    this.sys.emit('hammerGround', { point: headP, hard: false });
  }
}

export { HAMMER_FACE };
