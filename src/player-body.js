// The player's body as something that can be cut: hit capsules on the skeleton, wound decals and blood streaks
// on the skinned mesh, bleeding wounds that clot over time, and the run-through (skewer) entry/exit wounds.
import * as THREE from 'three';
import { removeBandage, updateBandage, HealFx } from './bandage.js';
import { buildCapsules, updateCapsules, capsulesSegmentHit, capsuleHitInfo, makeWoundVisual, bluntBurst } from './enemy.js';
import { snapshotSkinned, raySnapshot, projectDecal, Gore, stainWeaponsAt } from './gore.js';
import { BodyStains } from './stains.js';

const rand = (a, b) => a + Math.random() * (b - a);
const UP = new THREE.Vector3(0, 1, 0);
const MAX_WOUND_DECALS = 36;
const FX_SCALE = 0.012;   // player bleed (blood points/s) -> litres/s for the drip / streak visuals


// By hit type and zone: [damage (of 100 blood), bleed (blood/s while fresh; clots over ~tau seconds)].
export const PLAYER_HIT = {
  slash: {
    skull: [26, 0.45], neck: [34, 1.5], chest: [19, 0.6], ribs: [19, 0.6], shoulder: [15, 0.45], belly: [21, 0.75],
    pelvis: [17, 0.55], upperarm: [12, 0.4], forearm: [10, 0.3], hand: [7, 0.2], thigh: [14, 0.5], shin: [10, 0.3], foot: [7, 0.2],
  },
  stab: {
    skull: [42, 0.8], neck: [42, 2.0], chest: [27, 1.2], ribs: [26, 1.1], shoulder: [16, 0.65], belly: [26, 1.2],
    pelvis: [22, 0.9], upperarm: [13, 0.55], forearm: [11, 0.4], hand: [7, 0.3], thigh: [16, 0.8], shin: [11, 0.45], foot: [7, 0.3],
  },
  blunt: { // a hammer: hits hard, bleeds little
    skull: [45, 0.3], neck: [36, 0.3], chest: [28, 0.2], ribs: [30, 0.2], shoulder: [22, 0.15], belly: [26, 0.2],
    pelvis: [22, 0.15], upperarm: [16, 0.1], forearm: [13, 0.1], hand: [9, 0.05], thigh: [18, 0.15], shin: [15, 0.1], foot: [9, 0.05],
  },
  arrow: {
    skull: [40, 0.5], neck: [36, 1.4], chest: [20, 0.7], ribs: [19, 0.65], shoulder: [11, 0.35], belly: [18, 0.7],
    pelvis: [15, 0.5], upperarm: [9, 0.3], forearm: [8, 0.25], hand: [5, 0.15], thigh: [11, 0.45], shin: [8, 0.25], foot: [5, 0.15],
  },
};

const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

function visibleInTree(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

export class PlayerBody {
  constructor(gore, audio) {
    this.gore = gore;
    this.audio = audio;
    this.wounds = [];
    this.decalGeos = [];
    this.ownedMaterials = [];
    this.anchors = [];
    this.arrows = [];      // arrows stuck in you
    this.bandages = [];    // bound-up parts (bandage.js)
    this.healFx = new HealFx(gore.scene);
    this.pools = [];
    this.pool = null;
    this.bounds = { center: new THREE.Vector3(), radius: 1.2 };
    this.skewerFx = null;
    this.ready = false;
    this.deadT = 0;
  }

  attach(model) {
    this.model = model;
    this.stains ??= new BodyStains(this.gore, this.audio, this);
    this.bones = {};
    model.traverse((o) => { if ((o.isBone || o.name.endsWith('_end')) && !this.bones[o.name]) this.bones[o.name] = o; });
    this.caps = buildCapsules(this.bones);
    this.skinned = [];
    model.traverse((o) => { if (o.isMesh && visibleInTree(o)) this.skinned.push(o); });
    this.ready = this.caps.length > 0;
    this.updateCapsules();
  }

  updateCapsules() { if (this.ready) updateCapsules(this.caps, this.bounds); }

  segmentHit(a, b, pad = 0) {
    const best = capsulesSegmentHit(a, b, this.caps, pad, this.bounds);
    return best ? capsuleHitInfo(a, b, best) : null;
  }

  // A hit on the given zone as if struck from `from` (for scripted / debug hits).
  fakeHit(from, zone = 'chest') {
    const c = this.caps.find((k) => k.zone === zone) ?? this.caps[0];
    const mid = c.pa.clone().lerp(c.pb, 0.5);
    const a = from.clone().setY(mid.y);
    if (a.distanceToSquared(mid) < 1e-4) a.x += 1;
    return this.segmentHit(a, mid, 0.05);
  }

  _snapshot() {
    this.model.updateMatrixWorld(true);
    return snapshotSkinned(this.skinned);
  }

  _anchor(p, bone) {
    const o = new THREE.Object3D();
    o.position.copy(p);
    o.updateMatrixWorld(true);
    bone.attach(o);
    this.anchors.push(o);
    return o;
  }

  // Cut / puncture / bludgeon: wound decal, streaks, a spray of blood. Returns { wound, surf, snap }.
  // force (blunt only): how much heavier than a swing (a thrown hammer ~2.2) — a bigger bruise, a crushed skull.
  wound({ type, hit, dir, edge, power, bleed, force = 1 }) {
    dir = dir.clone().normalize();
    const snap = this._snapshot();
    let surf = null;
    if (type !== 'slash') surf = raySnapshot(snap, _v1.copy(hit.point).addScaledVector(dir, -0.3), dir, 0.6);
    if (!surf) surf = raySnapshot(snap, _v1.copy(hit.point).addScaledVector(hit.normal, 0.25), _v2.copy(hit.normal).negate(), 0.45);
    if (!surf) surf = { point: hit.point.clone(), normal: hit.normal.clone() };
    if (surf.normal.dot(hit.normal) < -0.2) surf.normal.copy(hit.normal);
    // the same spot again: the old wound tears open
    const reopened = this.wounds.some((w) => w.bone === hit.bone && w.anchor?.parent && w.anchor.getWorldPosition(_v3).distanceTo(surf.point) < 0.09);
    stainWeaponsAt(surf.point, dir, type, power);

    const wound = {
      type, part: hit.part, zone: hit.zone, bone: hit.bone, bleed0: bleed, age: 0, rate: 0,
      tau: type === 'stab' ? 14 : type === 'blunt' ? 16 : hit.zone === 'neck' ? 16 : 11, // a bludgeon seeps for longer
      dripT: rand(0.1, 0.5), streaks: [], anchor: null, force,
    };
    if (this.wounds.length < MAX_WOUND_DECALS) {
      makeWoundVisual(this, wound, surf, type, dir, edge ? edge.clone().normalize() : null, power, hit, snap);
      this.anchors.push(wound.anchor);
    } else wound.anchor = this._anchor(surf.point, hit.bone);
    this.wounds.push(wound);

    // blood out of the wound
    const g = this.gore, p = surf.point, n = surf.normal;
    if (type === 'slash') {
      const e = edge ?? dir;
      g.spray(p, _v2.copy(e).multiplyScalar(0.8).addScaledVector(n, 0.6).normalize(), { count: Math.round(25 + 40 * power), speed: 1.4 + 2 * power, spread: 0.3, size: 0.009 });
      g.spray(p, n, { count: 20, speed: 1.2, spread: 0.45, size: 0.007, upBias: 0.4 });
      g.puff(p, _v2.copy(e).add(n).normalize(), { count: 4, size: 0.14, speed: 1.4, alpha: 0.35 });
    } else if (type === 'blunt') { // burst skin: a ring of spatter round the hammer's face, not a jet
      bluntBurst(g, p, n, dir, (0.5 + 0.7 * power) * force, power, hit.zone === 'skull');
    } else {
      g.spray(p, _v2.copy(dir).negate().addScaledVector(n, 0.8).normalize(), { count: Math.round(25 + 35 * power), speed: 1.2 + 1.6 * power, spread: 0.35, size: 0.009 });
      g.puff(p, n, { count: 4, size: 0.13, speed: 1.1, alpha: 0.38 });
    }
    this.audio?.bloodSpurt?.(0.4 + 0.4 * power);
    return { wound, surf, snap, reopened };
  }

  // An arrow that hit you stays in, shaft out, until you respawn.
  embedArrow(arrow, surf, dir, bone) {
    const d = dir.clone().normalize();
    arrow.removeFromParent();
    arrow.position.copy(surf.point).addScaledVector(d, 0.1);
    arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d);
    arrow.updateMatrixWorld(true);
    bone.attach(arrow);
    this.arrows.push(arrow);
  }

  // The blade went all the way through: exit wound out the back, blood pouring off the point.
  skewer(hit, dir, info) {
    if (!info) return;
    const { surf, snap } = info;
    dir = dir.clone().normalize();
    const back = raySnapshot(snap, _v1.copy(surf.point).addScaledVector(dir, 0.9), _v2.copy(dir).negate(), 0.9);
    const exitPoint = back ? back.point.clone() : surf.point.clone().addScaledVector(dir, 0.28);
    const exitNormal = back ? back.normal.clone() : dir.clone();
    const exitWound = {
      type: 'stab', part: 'torso', zone: 'exit', bone: hit.bone, bleed0: 0.35, age: 0, rate: 0, tau: 14,
      dripT: 0.2, streaks: [], anchor: null,
    };
    makeWoundVisual(this, exitWound, { point: exitPoint, normal: exitNormal }, 'stab', dir, null, 1, { part: 'torso', zone: 'exit', bone: hit.bone }, snap);
    this.anchors.push(exitWound.anchor);
    this.wounds.push(exitWound);
    this.skewerFx = {
      entryA: this._anchor(surf.point, hit.bone), exitA: this._anchor(exitPoint, hit.bone), dir, dripT: 0, beatT: 0.4,
      entryWound: info.wound, exitWound,
    };
    const g = this.gore;
    g.spray(exitPoint, dir, { count: 50, speed: 3.4, spread: 0.28, size: 0.011 });
    g.spray(exitPoint, _v1.copy(dir).add(UP).normalize(), { count: 22, speed: 2.4, spread: 0.45, size: 0.009 });
    g.puff(exitPoint, dir, { count: 4, size: 0.16, speed: 2, alpha: 0.42 });
    this.audio?.boneHit?.(0.55);
    this.audio?.bloodSpurt?.(0.9);
  }

  // Off the blade: both holes gush. strength 0..1.
  endSkewer(strength = 1) {
    const s = this.skewerFx;
    if (!s) return;
    this.skewerFx = null;
    const en = new THREE.Vector3().setFromMatrixPosition(s.entryA.matrixWorld);
    const ex = new THREE.Vector3().setFromMatrixPosition(s.exitA.matrixWorld);
    const back = s.dir.clone().negate();
    const g = this.gore;
    g.spray(en, back.clone().addScaledVector(UP, 0.3).normalize(), { count: Math.round(25 + 50 * strength), speed: 2 + 2 * strength, spread: 0.3, size: 0.012 });
    g.spray(ex, s.dir, { count: Math.round(15 + 25 * strength), speed: 1.5 + 1.2 * strength, spread: 0.35, size: 0.011 });
    g.puff(en, back, { count: 4, size: 0.17, speed: 2, alpha: 0.42 });
    this.audio?.fleshSlash?.(0.4 + 0.3 * strength);
    this.audio?.bloodSpurt?.(0.6 + 0.4 * strength);
    // unplugged: the channel bleeds freely
    s.exitWound.bleed0 *= 1.2;
    if (s.entryWound) s.entryWound.bleed0 *= 1.15;
    for (const a of [s.entryA, s.exitA]) a.removeFromParent();
  }

  // Bleeding, drips, growing streaks. Returns the total bleed rate (blood points/s).
  update(dt, dead, position) {
    this.healFx.update(dt);
    if (!this.ready) return 0;
    this.stains?.update(dt);
    for (const b of this.bandages) updateBandage(b, dt);
    this.deadT = dead ? this.deadT + dt : 0;
    const post = dead ? 0.5 * Math.exp(-this.deadT / 12) : 1;
    let total = 0;
    for (const w of this.wounds) {
      w.age += dt;
      w.rate = w.bandaged ? 0 : w.bleed0 * Math.exp(-w.age / w.tau) * post; // bound up: it stops
      total += w.rate;
      const fx = w.rate * FX_SCALE;
      for (const s of w.streaks) {
        if (s.p < 1 && fx > 0.0008) {
          s.p = Math.min(1, s.p + dt * s.speed * (0.4 + Math.min(1.5, fx * 120)));
          Gore.setStreakProgress(s.mat, s.p);
        }
      }
      if (!w.anchor?.parent) continue;
      w.dripT -= dt;
      if (w.dripT <= 0 && fx > 0.0012) {
        w.dripT = THREE.MathUtils.clamp(0.006 / fx, 0.1, 4) * rand(0.6, 1.4);
        const s = w.streaks[0];
        const local = s ? _v2.copy(s.tip).multiplyScalar(Math.min(1, s.p)) : _v2.set(0, 0, 0.004);
        this.gore.drip(w.anchor.localToWorld(_v1.copy(local)), 0.004 + Math.min(0.004, fx * 0.2));
      }
    }
    const sk = this.skewerFx;
    if (sk) {
      const ex = _v1.setFromMatrixPosition(sk.exitA.matrixWorld), en = _v2.setFromMatrixPosition(sk.entryA.matrixWorld);
      sk.dripT -= dt;
      if (sk.dripT <= 0) {
        sk.dripT = 0.05;
        this.gore.drip(_v3.copy(ex).addScaledVector(sk.dir, rand(0.02, 0.22)), 0.011);
        this.gore.drip(en, 0.008);
      }
      sk.beatT -= dt;
      if (sk.beatT <= 0) {
        sk.beatT = rand(0.5, 0.75);
        this.gore.spray(en, _v3.copy(sk.dir).negate().addScaledVector(UP, 0.35).normalize(), { count: 12, speed: 1.5, spread: 0.25, size: 0.008 });
        this.gore.spray(ex, sk.dir, { count: 10, speed: 1.3, spread: 0.3, size: 0.008 });
        this.audio?.bloodSpurt?.(0.35);
      }
    }
    // lying dead: a pool spreads under the body
    if (dead && position && total > 0.01) {
      const hips = this.bones.Hips;
      const p = hips ? _v3.setFromMatrixPosition(hips.matrixWorld) : _v3.copy(position);
      if (!this.pool || Math.hypot(this.pool.center.x - p.x, this.pool.center.z - p.z) > 0.6) {
        this.pool = this.gore.createPool(p.x, p.z);
        this.pools.push(this.pool);
      }
      this.pool.add(total * FX_SCALE * 5 * dt);
    }
    return total;
  }

  // Fresh body (respawn): wounds, streaks and pools go.
  clear() {
    if (this.skewerFx) { this.skewerFx.entryA.removeFromParent(); this.skewerFx.exitA.removeFromParent(); this.skewerFx = null; }
    for (const a of this.anchors) a.removeFromParent();
    for (const a of this.arrows) a.removeFromParent();
    this.arrows = [];
    for (const b of this.bandages) removeBandage(b);
    this.bandages = [];
    for (const m of this.ownedMaterials) { m.map?.dispose(); m.dispose(); }
    for (const g of this.decalGeos) g.dispose();
    this.stains?.clear();
    this.anchors = []; this.ownedMaterials = []; this.decalGeos = []; this.pools = []; this.pool = null; this.wounds = [];
  }
}
