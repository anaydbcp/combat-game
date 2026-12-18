// Other people's blood landing on a body (the player or an enemy): droplets that strike its capsules become stains
// projected onto the real skinned surface; oblique hits smear, drenched spots run down, stains dry dark and matte.
import * as THREE from 'three';
import { raySnapshot, projectDecal, Gore } from './gore.js';

const rand = (a, b) => a + Math.random() * (b - a);
const SPLAT_FLUSH = 0.05;     // seconds between turning landed droplets into stains (one body snapshot per flush)
const SPLAT_CLUSTER = 0.04;   // droplets landing this close together in one flush merge into one stain
const RUN_VOLUME = 1.2e-5;    // m^3 of blood landing in one spot before it runs (~12 ml: a real soaking)
const DRY_TIME = 75;          // seconds for a fresh stain to dry dark and matte
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();

// host: { ready, bounds, caps, segmentHit(a, b, pad), _snapshot() }
export class BodyStains {
  constructor(gore, audio, host, { maxSplats = 160, maxRuns = 30, perFlush = 10 } = {}) {
    this.gore = gore; this.audio = audio; this.host = host;
    this.maxSplats = maxSplats; this.maxRuns = maxRuns; this.perFlush = perFlush;
    this.splats = [];      // { anchor, geo, mat, age }
    this.runs = [];        // { anchor, geo, mat, p, target, speed }
    this.pending = [];     // droplets that hit this body since the last flush
    this.flushT = 0;
    this.dryT = 0;
    gore.receivers.push(this);
  }
  get ready() { return this.host.ready; }
  get bounds() { return this.host.ready ? this.host.bounds : null; }

    // Is this point on (or just inside) your skin? Droplets born here are your own blood leaving a wound.
  nearSurface(x, y, z) {
    const h = this.host;
    if (!h.ready) return false;
    const c0 = h.bounds.center;
    if ((x - c0.x) ** 2 + (y - c0.y) ** 2 + (z - c0.z) ** 2 > h.bounds.radius ** 2) return false;
    _v1.set(x, y, z);
    for (const c of h.caps) {
      _v2.subVectors(c.pb, c.pa);
      const t = THREE.MathUtils.clamp(_v3.subVectors(_v1, c.pa).dot(_v2) / Math.max(1e-8, _v2.lengthSq()), 0, 1);
      if (_v3.copy(c.pa).addScaledVector(_v2, t).distanceToSquared(_v1) < (c.r + 0.08) ** 2) return true;
    }
    return false;
  }
  dropletHit(a, b) { return this.host.ready ? this.host.segmentHit(a, b, 0.01) : null; }
  onDroplet(info, vel, size) {
    if (this.pending.length < 400) this.pending.push({ point: info.point, normal: info.normal, bone: info.bone, vel: vel.clone(), size });
  }

  // Turn the droplets that struck you into stains on the real body surface. Oblique hits smear into elongated
  // stains along their travel; a drenched spot runs down under gravity.
  _flushSplats() {
    const drops = this.pending;
    this.pending = [];
    // merge droplets that landed close together this flush
    const clusters = [];
    for (const d of drops) {
      const vol = d.size ** 3 * 4.19;
      let c = clusters.find((k) => k.bone === d.bone && k.point.distanceToSquared(d.point) < SPLAT_CLUSTER ** 2);
      if (!c) { c = { point: d.point.clone(), normal: new THREE.Vector3(), vel: new THREE.Vector3(), bone: d.bone, vol: 0, area: 0, n: 0 }; clusters.push(c); }
      c.normal.addScaledVector(d.normal, vol);
      c.vel.addScaledVector(d.vel, vol);
      c.vol += vol;
      // a drop spreads on impact to a few times its diameter (more when it lands fast)
      const speed = d.vel.length();
      const spread = 2 * d.size * (1.6 + 0.22 * speed);
      c.area += spread * spread;
      c.n++;
    }
    clusters.sort((a, b) => b.vol - a.vol);
    const snap = this.host._snapshot();
    for (const c of clusters.slice(0, this.perFlush)) {
      const n = c.normal.normalize();
      const v = c.vel.multiplyScalar(1 / c.vol);
      // find the actual skin / clothing surface under the capsule point
      const surf = raySnapshot(snap, _v1.copy(c.point).addScaledVector(n, 0.12), _v2.copy(n).negate(), 0.25);
      const p = surf ? surf.point : c.point;
      const sn = surf && surf.normal.dot(n) > 0.2 ? surf.normal : n;
      // impact angle: the grazing part of the velocity stretches the stain along the surface
      const vn = Math.abs(v.dot(sn));
      const vt = _v3.copy(v).addScaledVector(sn, -v.dot(sn));
      const stretch = Math.min(2.2, vt.length() / Math.max(vn, 0.4));
      const yAxis = vt.lengthSq() > 1e-6 ? vt.clone().normalize() : new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1));
      const sx = THREE.MathUtils.clamp(Math.sqrt(c.area) * 1.15, 0.012, 0.15);
      const sy = sx * (1 + 0.6 * stretch);
      this._addStain(snap, p, sn, yAxis, sx, sy, c.bone);
      // enough blood in one place runs down
      const down = _v3.set(0, -1, 0).addScaledVector(sn, sn.y);
      if (c.vol > RUN_VOLUME && down.length() > 0.4) this._addRun(snap, p, sn, down.normalize(), c.vol, c.bone);
    }
    if (drops.length > 2) this.audio?.bloodSplat?.(Math.min(1, drops.length / 25));
  }

  _anchorAt(p, n, yAxis) {
    const x = new THREE.Vector3().crossVectors(yAxis, n);
    const y = new THREE.Vector3().crossVectors(n, x);
    const a = new THREE.Object3D();
    a.position.copy(p);
    a.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x.normalize(), y.normalize(), n));
    a.updateMatrixWorld(true);
    return a;
  }

  _addStain(snap, p, n, yAxis, sx, sy, bone) {
    const geo = projectDecal(snap, p, n, yAxis, sx, sy, 0.08, 0.0025);
    if (!geo) return;
    const anchor = this._anchorAt(p, n, yAxis);
    geo.applyMatrix4(anchor.matrixWorld.clone().invert());
    geo.computeBoundingSphere();
    const mat = this.gore.makeImpactMaterial();
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 3; m.receiveShadow = true; m.userData.decal = true;
    anchor.add(m);
    bone.attach(anchor);
    this.splats.push({ anchor, geo, mat, age: 0 });
    if (this.splats.length > this.maxSplats) this._dropSplat(this.splats.shift());
  }
  _dropSplat(s) { s.anchor.removeFromParent(); s.geo.dispose(); s.mat.dispose(); }

  _addRun(snap, p, n, down, vol, bone) {
    const len = THREE.MathUtils.clamp(0.06 + Math.cbrt(vol) * 22, 0.08, 0.35), wid = rand(0.018, 0.03);
    const c = p.clone().addScaledVector(down, len / 2 - 0.004);
    const geo = projectDecal(snap, c, n, down.clone().negate(), wid, len, 0.1, 0.0028);
    if (!geo) return;
    const anchor = this._anchorAt(c, n, down.clone().negate());
    geo.applyMatrix4(anchor.matrixWorld.clone().invert());
    geo.computeBoundingSphere();
    const mat = this.gore.makeStreakMaterial();
    Gore.setStreakProgress(mat, 0.02);
    const m = new THREE.Mesh(geo, mat);
    m.renderOrder = 4; m.receiveShadow = true; m.userData.decal = true;
    anchor.add(m);
    bone.attach(anchor);
    // more blood runs further; it slows as it goes (viscous, thinning film)
    this.runs.push({ anchor, geo, mat, p: 0.02, target: THREE.MathUtils.clamp(vol / (RUN_VOLUME * 4), 0.35, 1), speed: rand(0.25, 0.45) });
    if (this.runs.length > this.maxRuns) this._dropRun(this.runs.shift());
  }
  _dropRun(r) { r.anchor.removeFromParent(); r.geo.dispose(); r.mat.map?.dispose(); r.mat.dispose();
  }

  update(dt) {
    this.flushT -= dt;
    if (this.pending.length && this.flushT <= 0) { this.flushT = SPLAT_FLUSH; this._flushSplats(); }
    for (const r of this.runs) {
      if (r.p >= r.target) continue;
      r.p = Math.min(r.target, r.p + dt * r.speed * (1.15 - r.p / r.target));
      Gore.setStreakProgress(r.mat, r.p);
    }
    // stains dry: bright wet red -> dark brown, glossy -> matte
    this.dryT -= dt;
    if (this.dryT <= 0) {
      const step = 0.5 - this.dryT;
      this.dryT = 0.5;
      for (const s of this.splats) {
        s.age += step;
        const k = Math.min(1, s.age / DRY_TIME);
        s.mat.color.setRGB(1 - 0.45 * k, 1 - 0.6 * k, 1 - 0.55 * k);
        s.mat.roughness = 0.2 + 0.6 * k;
      }
    }
  }

  // Fresh body / gone: every stain goes.
  clear() {
    for (const sp of this.splats) this._dropSplat(sp);
    for (const r of this.runs) this._dropRun(r);
    this.splats = []; this.runs = []; this.pending = [];
  }
  dispose() {
    this.clear();
    const i = this.gore.receivers.indexOf(this);
    if (i >= 0) this.gore.receivers.splice(i, 1);
  }
}
