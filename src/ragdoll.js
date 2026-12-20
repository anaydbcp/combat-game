// Ragdoll-ish falls for the shared rig (player + enemies).
//
// A small Verlet skeleton: ~20 particles at the joints, a rigid pelvis block and a rigid chest block joined by a
// ball joint at the belly, limbs as distance chains with hinge knees/elbows (they never bend backwards), cone limits
// at the hips and neck, and collision with the terrain + trees/rocks. For a moment after it starts the particles are
// pulled toward the animated pose (the Death clip), so a fall keeps its shape and momentum, then it goes limp.
// The bones are then driven from the particles (orientations relative to the pose at the start, so the rig's own
// axes never matter). Living fighters never push a ragdoll and it never pushes them.
//
// host: { root (Object3D whose position is the fighter's position), groundAt(x, z), colliders() -> [{x, z, r}],
//         turn(dyaw) (rotate the fighter's facing; used when getting up), onLand?(speed) }
import * as THREE from 'three';
import { ARM_HINGE } from './ik.js';

const H = 1 / 120;          // fixed sub-step
const MAX_STEPS = 5;
const ITER = 7;
const GRAVITY = 11;         // a touch more than g: bodies drop heavily
const DAMP = 0.997;
const FRICTION = 0.32;      // share of sliding speed lost per sub-step in contact
const SLEEP_SPEED = 0.06;   // m/s
const SLEEP_TIME = 0.6;
const MAX_SPEED = 24;       // m/s: nothing on a body goes faster (a thrown hammer launches at ~10)
const SOLVE_SLACK = 0.4;    // m/s a particle may gain while the constraints are solved (they only pass speed on)

// [key, bone | [boneA, boneB, t], radius, mass, upper-body share of a push]
const PARTS = [
  ['hips', 'Hips', 0.12, 4, 0.35], ['hipL', 'UpperLegL', 0.09, 2, 0.3], ['hipR', 'UpperLegR', 0.09, 2, 0.3],
  ['belly', 'Torso', 0.12, 3, 0.6], ['chest', 'Chest', 0.12, 3, 0.9], ['shL', 'UpperArmL', 0.075, 1.5, 0.95],
  ['shR', 'UpperArmR', 0.075, 1.5, 0.95], ['neck', 'Neck', 0.075, 1, 1], ['head', ['Head', 'Head_end', 0.47], 0.125, 1.6, 1],
  ['elbL', 'LowerArmL', 0.05, 0.8, 0.85], ['elbR', 'LowerArmR', 0.05, 0.8, 0.85],
  ['wriL', 'WristL', 0.04, 0.5, 0.8], ['wriR', 'WristR', 0.04, 0.5, 0.8],
  ['handL', 'Middle2L', 0.035, 0.3, 0.8], ['handR', 'Middle2R', 0.035, 0.3, 0.8],
  ['kneeL', 'LowerLegL', 0.06, 1.5, 0.12], ['kneeR', 'LowerLegR', 0.06, 1.5, 0.12],
  ['ankL', 'LowerLegL_end', 0.05, 0.8, 0.03], ['ankR', 'LowerLegR_end', 0.05, 0.8, 0.03],
  ['toeL', 'FootL_end', 0.035, 0.4, 0.03], ['toeR', 'FootR_end', 0.035, 0.4, 0.03],
];
const I = {};
PARTS.forEach(([k], i) => { I[k] = i; });
const N = PARTS.length;

// Fixed lengths (taken from the pose when the fall starts).
const RIGID = [['hips', 'hipL', 'hipR', 'belly'], ['belly', 'chest', 'shL', 'shR', 'neck']];
const FIXED = [['neck', 'head'],
  ['shL', 'elbL'], ['elbL', 'wriL'], ['wriL', 'handL'], ['shR', 'elbR'], ['elbR', 'wriR'], ['wriR', 'handR'],
  ['hipL', 'kneeL'], ['kneeL', 'ankL'], ['ankL', 'toeL'], ['hipR', 'kneeR'], ['kneeR', 'ankR'], ['ankR', 'toeR']];
// Ranges, as fractions of the distance in the rig's rest pose: what bends how far.
const RANGES = [
  ['hipL', 'shL', 0.86, 1.05], ['hipR', 'shR', 0.86, 1.05], ['hips', 'neck', 0.84, 1.02], // the spine: bend + twist
  ['head', 'shL', 0.78, 1.14], ['head', 'shR', 0.78, 1.14], ['head', 'chest', 0.84, 1.04], // the neck
  // (folding limits only: how straight a limb gets is the bones' business — a cap here fights them and buzzes)
  ['shL', 'wriL', 0.3, 9], ['shR', 'wriR', 0.3, 9], ['elbL', 'handL', 0.55, 9], ['elbR', 'handR', 0.55, 9],
  ['hipL', 'ankL', 0.28, 9], ['hipR', 'ankR', 0.28, 9], ['kneeL', 'toeL', 0.88, 1.1], ['kneeR', 'toeR', 0.88, 1.1],
  ['kneeL', 'kneeR', 0.55, 4], ['ankL', 'ankR', 0.45, 6], ['handL', 'chest', 0.25, 3], ['handR', 'chest', 0.25, 3],
  ['kneeL', 'chest', 0.45, 3], ['kneeR', 'chest', 0.45, 3],
];

// Bones driven from the particles, in hierarchy order. frame: which particle frame turns it; mix: [a, b, t] blend
// of two frames; pos: 'rigid' (carried by the pelvis) or 'ankle' (feet are not children of the legs in this rig).
const DRIVE = [
  ['Body', 'pelvis', 'rigid'], ['Hips', 'pelvis', 'rigid'], ['Abdomen', ['pelvis', 'chest', 0.33]], ['Torso', ['pelvis', 'chest', 0.66]],
  ['Chest', 'chest'], ['Neck', ['chest', 'head', 0.5]], ['Head', 'head'],
  ['ShoulderL', 'chest'], ['UpperArmL', 'upL'], ['LowerArmL', 'loL'], ['WristL', 'handL'],
  ['ShoulderR', 'chest'], ['UpperArmR', 'upR'], ['LowerArmR', 'loR'], ['WristR', 'handR'],
  ['UpperLegL', 'thighL'], ['LowerLegL', 'shinL'], ['UpperLegR', 'thighR'], ['LowerLegR', 'shinR'],
  ['FootL', 'footL', 'ankle', 'LowerLegL'], ['FootR', 'footR', 'ankle', 'LowerLegR'],
];
const FRAMES = ['pelvis', 'chest', 'head', 'upL', 'loL', 'handL', 'upR', 'loR', 'handR', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3(), _t = new THREE.Vector3();

// Slerp that keeps both ends' signs as given (no short-path flip): a and b are tracked continuously, so the blend
// between two body frames never snaps round when they've turned far apart (the twist between them nearing 180°).
function slerpKeep(a, b, t, out) {
  let d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
  d = Math.max(-1, Math.min(1, d));
  const th = Math.acos(d), s = Math.sin(th);
  if (s < 1e-5) return out.copy(a).slerp(b, t);
  const wa = Math.sin((1 - t) * th) / s, wb = Math.sin(t * th) / s;
  return out.set(a.x * wa + b.x * wb, a.y * wa + b.y * wb, a.z * wa + b.z * wb, a.w * wa + b.w * wb).normalize();
}

// Orientation of a frame whose +Y runs along y and whose +X lies along xh (made perpendicular).
function basisQuat(y, xh, out) {
  _y.copy(y).normalize();
  _x.copy(xh).addScaledVector(_y, -xh.dot(_y));
  if (_x.lengthSq() < 1e-10) { _x.set(1, 0, 0).addScaledVector(_y, -_y.x); if (_x.lengthSq() < 1e-10) _x.set(0, 0, 1); }
  _x.normalize();
  _z.crossVectors(_x, _y);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}

// Set a bone's world transform (pos optional), keeping its matrixWorld current for its children.
function setWorld(bone, pos, quat) {
  const p = bone.parent;
  if (pos) bone.position.copy(pos).applyMatrix4(_inv.copy(p.matrixWorld).invert());
  p.matrixWorld.decompose(_t, _q2, _s);
  bone.quaternion.copy(_q2.invert().multiply(quat));
  bone.updateMatrix();
  bone.matrixWorld.multiplyMatrices(p.matrixWorld, bone.matrix);
}

export class Ragdoll {
  constructor(model, host) {
    this.model = model;
    this.host = host;
    this.bones = {};
    model.traverse((o) => { if (o.name && !this.bones[o.name]) this.bones[o.name] = o; });
    this.ok = PARTS.every(([, b]) => (Array.isArray(b) ? this.bones[b[0]] && this.bones[b[1]] : this.bones[b]))
      && DRIVE.every(([n]) => this.bones[n]);
    // the rest pose (as loaded), for joint ranges
    this.rest = [];
    model.traverse((o) => { if (o.isBone || o.type === 'Bone' || o.name.endsWith('_end')) this.rest.push([o, o.position.clone(), o.quaternion.clone()]); });
    this.p = Array.from({ length: N }, () => new THREE.Vector3());
    this.o = Array.from({ length: N }, () => new THREE.Vector3());
    this.tg = Array.from({ length: N }, () => new THREE.Vector3());
    this.tgPrev = Array.from({ length: N }, () => new THREE.Vector3());
    this.tv = Array.from({ length: N }, () => new THREE.Vector3()); // how far the animated pose moves per sub-step
    this.sp = new Float32Array(N);                                  // speed (per sub-step) before the solve
    this.gy = new Float32Array(N);
    this.w = PARTS.map(([, , , m]) => 1 / m);
    this.cons = [];
    this.B0inv = {}; this.Bq = {};
    for (const f of FRAMES) { this.B0inv[f] = new THREE.Quaternion(); this.Bq[f] = new THREE.Quaternion(); }
    this.Q0 = DRIVE.map(() => new THREE.Quaternion());
    this.off0 = DRIVE.map(() => new THREE.Vector3());
    this.wq = DRIVE.map(() => new THREE.Quaternion()); // last written world rotations (for getting up)
    this.wp = DRIVE.map(() => new THREE.Vector3());
    this.armRef = [new THREE.Vector3(), new THREE.Vector3()]; // elbow hinge, chest frame (L, R)
    this.legRef = [new THREE.Vector3(), new THREE.Vector3()]; // knee hinge, pelvis frame
    this.active = false;
    this.lastRoot = new THREE.Vector3();
  }

  // ---- reading the skeleton ----
  _read(out) {
    for (let i = 0; i < N; i++) {
      const b = PARTS[i][1];
      if (Array.isArray(b)) {
        _a.setFromMatrixPosition(this.bones[b[0]].matrixWorld);
        _b.setFromMatrixPosition(this.bones[b[1]].matrixWorld);
        out[i].lerpVectors(_a, _b, b[2]);
      } else out[i].setFromMatrixPosition(this.bones[b].matrixWorld);
    }
  }
  _restPositions() {
    const saved = this.rest.map(([o]) => [o.position.clone(), o.quaternion.clone()]);
    for (const [o, p, q] of this.rest) { o.position.copy(p); o.quaternion.copy(q); }
    this.model.updateMatrixWorld(true);
    const out = Array.from({ length: N }, () => new THREE.Vector3());
    this._read(out);
    this.rest.forEach(([o], i) => { o.position.copy(saved[i][0]); o.quaternion.copy(saved[i][1]); });
    this.model.updateMatrixWorld(true);
    return out;
  }

  // ---- body frames from the particles ----
  _pelvisAxes(R, U, F) {
    const p = this.p;
    R.subVectors(p[I.hipR], p[I.hipL]).normalize();
    U.subVectors(p[I.belly], p[I.hips]); U.addScaledVector(R, -U.dot(R)).normalize();
    F.crossVectors(U, R);
  }
  _chestAxes(R, U, F) {
    const p = this.p;
    R.subVectors(p[I.shR], p[I.shL]).normalize();
    U.subVectors(p[I.neck], p[I.belly]); U.addScaledVector(R, -U.dot(R)).normalize();
    F.crossVectors(U, R);
  }
  // Hinge of a limb a-b-c (cross(bend, dir), the convention ik.js uses); ref when it's too straight to tell.
  _hinge(a, b, c, ref, out) {
    const p = this.p;
    _d.subVectors(p[c], p[a]);
    const L2 = _d.lengthSq();
    if (L2 < 1e-8) return out.copy(ref);
    const t = _c.subVectors(p[b], p[a]).dot(_d) / L2;
    _c.subVectors(p[b], p[a]).addScaledVector(_d, -t); // bend
    if (_c.lengthSq() < 4e-4 * L2) return out.copy(ref);
    out.crossVectors(_c, _d).normalize();
    return out.dot(ref) < 0 ? out.copy(ref) : out;
  }
  _frames(out) {
    const p = this.p;
    const R = new THREE.Vector3(), U = new THREE.Vector3(), F = new THREE.Vector3();
    this._pelvisAxes(R, U, F);
    basisQuat(U, R, out.pelvis);
    const legW = [0, 1].map((s) => new THREE.Vector3().copy(this.legRef[s]).applyMatrix3(_m3(R, U, F)));
    this._chestAxes(R, U, F);
    basisQuat(U, R, out.chest);
    basisQuat(_a.subVectors(p[I.head], p[I.neck]), R, out.head);
    const armW = [0, 1].map((s) => new THREE.Vector3().copy(this.armRef[s]).applyMatrix3(_m3(R, U, F)));
    const h = new THREE.Vector3();
    for (const [s, S] of [[0, 'L'], [1, 'R']]) {
      this._hinge(I['sh' + S], I['elb' + S], I['wri' + S], armW[s], h);
      basisQuat(_a.subVectors(p[I['elb' + S]], p[I['sh' + S]]), h, out['up' + S]);
      basisQuat(_a.subVectors(p[I['wri' + S]], p[I['elb' + S]]), h, out['lo' + S]);
      basisQuat(_a.subVectors(p[I['hand' + S]], p[I['wri' + S]]), h, out['hand' + S]);
      this._hinge(I['hip' + S], I['knee' + S], I['ank' + S], legW[s], h);
      basisQuat(_a.subVectors(p[I['knee' + S]], p[I['hip' + S]]), h, out['thigh' + S]);
      basisQuat(_a.subVectors(p[I['ank' + S]], p[I['knee' + S]]), h, out['shin' + S]);
      basisQuat(_a.subVectors(p[I['toe' + S]], p[I['ank' + S]]), h, out['foot' + S]);
    }
  }

  // ---- start / stop ----
  // vel: the body's own velocity; push: extra velocity, given mostly to the upper body (a blow to the chest
  // topples them); drive: how hard (1/s) the particles chase the animation at first, fading out over driveFade s
  // after driveHold s; follow: the fighter's position follows the body once it's limp.
  start({ vel = null, push = null, drive = 0, driveHold = 0, driveFade = 0.35, follow = true, alive = false } = {}) {
    if (!this.ok) return false;
    // (from the fighter's root down: the root may have moved since its matrix was last made — the body then started
    // where it had stood a moment ago, metres off, and was yanked across to the drawn one)
    this.host.root.updateMatrixWorld(true);
    const rest = this._restPositions();
    this._read(this.p);
    const p = this.p;
    this.cons = [];
    const dist = (a, b) => p[I[a]].distanceTo(p[I[b]]);
    for (const set of RIGID) {
      for (let i = 0; i < set.length; i++) for (let j = i + 1; j < set.length; j++) {
        const L = dist(set[i], set[j]);
        this.cons.push([I[set[i]], I[set[j]], L, L]);
      }
    }
    for (const [a, b] of FIXED) { const L = dist(a, b); this.cons.push([I[a], I[b], L, L]); }
    for (const [a, b, lo, hi] of RANGES) {
      const r = rest[I[a]].distanceTo(rest[I[b]]), now = dist(a, b);
      this.cons.push([I[a], I[b], Math.min(lo * r, now), Math.max(hi * r, now)]);
    }
    // hinges from the rig's own joint axes (bone-local, see ik.js), kept in the body frames
    const R = new THREE.Vector3(), U = new THREE.Vector3(), F = new THREE.Vector3(), wq = new THREE.Quaternion();
    this._chestAxes(R, U, F);
    for (const [s, S] of [[0, 'L'], [1, 'R']]) {
      const hw = ARM_HINGE[S][0].clone().applyQuaternion(this.bones['UpperArm' + S].getWorldQuaternion(wq));
      this.armRef[s].set(hw.dot(R), hw.dot(U), hw.dot(F)).normalize();
    }
    // knees: anatomical, the pelvis's own right axis (so they bend straight forward), whatever stance the clip had
    // them in (the idle has the left leg turned out, which made a sideways "knee")
    // (cross(bend, dir) with the knee forward and the shin down is minus the right axis)
    for (const s of [0, 1]) this.legRef[s].set(-1, 0, 0);
    // the frames now, and each driven bone's orientation relative to its frame
    this._frames(this.B0inv);
    for (const f of FRAMES) this.B0inv[f].invert();
    DRIVE.forEach(([n], i) => {
      const b = this.bones[n];
      b.getWorldQuaternion(this.Q0[i]);
      this.off0[i].setFromMatrixPosition(b.matrixWorld).sub(p[I.hips]);
    });
    this.hips0 = p[I.hips].clone();
    if (this.rqPrev) for (const f in this.rqPrev) this.rqPrev[f].identity(); // Rq starts at identity: track from there
    this.pelvisQ0inv = this.B0inv.pelvis.clone();
    // velocities
    for (let i = 0; i < N; i++) {
      _a.set(0, 0, 0);
      if (vel) _a.add(vel);
      if (push) _a.addScaledVector(push, PARTS[i][4]);
      this.o[i].copy(p[i]).addScaledVector(_a, -H);
    }
    // The drive chases a clip (the Death clip, restarted from its first, standing frame). A body that isn't on its
    // feet (lying, getting up, kneeling: knocked down again, or killed on the way up) would be yanked upright at tens
    // of m/s and thrown back down: it goes limp from where it is instead.
    if (drive > 0) {
      const standH = rest[I.head].y - Math.min(rest[I.toeL].y, rest[I.toeR].y);
      const headH = p[I.head].y - this.host.groundAt(p[I.head].x, p[I.head].z);
      if (headH < 0.8 * standH) drive = 0;
    }
    this.drive = drive; this.driveHold = driveHold; this.driveFade = Math.max(1e-3, driveFade);
    this.tgOk = false;
    this.t = 0; this.acc = 0; this.stillT = 0; this.asleep = false; this.airT = 0;
    this.follow = follow; this.followOff = null;
    this.alive = alive;
    this.recover = null;
    this.active = true;
    this.lastRoot.copy(this.host.root.position);
    return true;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.recover = null;
    // bones the clips may not key go back to rest; the mixer sets the rest next frame
    for (const [o, p, q] of this.rest) { o.position.copy(p); o.quaternion.copy(q); }
  }

  wake() { this.asleep = false; this.stillT = 0; }

  // Call before the clips run. Bones the clips don't key (Hips, Abdomen, Neck, the shoulders in most of them) are left
  // alone by the mixer, so whatever the ragdoll wrote into them stayed there: a fighter got up still bent and twisted
  // the way they had lain. While the ragdoll has the body, and once after it lets go, every bone starts from rest.
  preMixer() {
    if (!this.active && !this.dirty) return;
    for (const [o, p, q] of this.rest) { o.position.copy(p); o.quaternion.copy(q); }
    this.dirty = this.active;
  }

  // Knock the body: every particle within radius of point gets vel (falling off with distance).
  impulse(point, vel, radius = 0.45) {
    if (!this.active || this.recover) return;
    for (let i = 0; i < N; i++) {
      const d = this.p[i].distanceTo(point);
      if (d > radius) continue;
      const k = 1 - d / radius;
      this.o[i].addScaledVector(vel, -H * k);
    }
    this.wake();
  }
  // The whole body thrown (launched, kicked): extra velocity, upper body weighted by `upper`.
  addVelocity(vel, upper = 0) {
    if (!this.active || this.recover) return;
    for (let i = 0; i < N; i++) this.o[i].addScaledVector(vel, -H * (1 - upper + upper * PARTS[i][4] * 1.4));
    this.wake();
  }

  get pelvis() { return this.p[I.hips]; }
  get head() { return this.p[I.head]; }
  get grounded() { return this.airT === 0; }
  // A point on the body nearest to p (for hits on a lying body).
  nearest(point) {
    let best = 0, bd = Infinity;
    for (let i = 0; i < N; i++) { const d = this.p[i].distanceToSquared(point); if (d < bd) { bd = d; best = i; } }
    return this.p[best];
  }

  // ---- per frame (after the mixer and the host's root are updated) ----
  update(dt, frozen = false) {
    if (!this.active) return;
    if (this.recover) { this._recoverStep(dt); return; }
    const root = this.host.root.position;
    // carried by something else (a spear on its way, a shove of the root): the body goes along
    const dx = root.x - this.lastRoot.x, dz = root.z - this.lastRoot.z;
    if (dx * dx + dz * dz > 1e-10) {
      for (let i = 0; i < N; i++) { this.p[i].x += dx; this.p[i].z += dz; this.o[i].x += dx; this.o[i].z += dz; }
      if (dx * dx + dz * dz > 1e-6) this.wake();
    }
    this.t += dt;
    const k = this._driveNow();
    if (k > 0) {
      // the animated pose, and how fast it moves (the body takes on that motion, not the gap to it)
      for (let i = 0; i < N; i++) this.tgPrev[i].copy(this.tg[i]);
      this._read(this.tg);
      const fresh = !this.tgOk || dt <= 1e-5;
      for (let i = 0; i < N; i++) {
        if (fresh) this.tv[i].set(0, 0, 0);
        else this.tv[i].subVectors(this.tg[i], this.tgPrev[i]).multiplyScalar(H / dt);
        // root moves (carried along above) aren't the clip's motion
        if (!fresh) { this.tv[i].x -= dx * H / dt; this.tv[i].z -= dz * H / dt; }
        if (this.tv[i].lengthSq() > (MAX_SPEED * H) ** 2) this.tv[i].setLength(MAX_SPEED * H);
      }
      this.tgOk = true;
    } else this.tgOk = false;
    if (!this.asleep) {
      this.acc = Math.min(this.acc + dt, MAX_STEPS * H);
      while (this.acc >= H) { this.acc -= H; this._step(k); }
    }
    if (this.follow && k === 0) {
      const pv = this.p[I.hips];
      if (!this.followOff) this.followOff = new THREE.Vector2(pv.x - root.x, pv.z - root.z);
      root.x = pv.x - this.followOff.x; root.z = pv.z - this.followOff.y;
      root.y = this.host.groundAt(root.x, root.z);
      this.host.root.updateMatrixWorld(true);
    }
    this.lastRoot.copy(root);
    if (frozen && this.asleep && this.written) return; // nothing moved and nothing overwrote the bones
    this._write();
  }

  _driveNow() {
    if (this.drive <= 0) return 0;
    const t = this.t - this.driveHold;
    if (t <= 0) return this.drive;
    if (t >= this.driveFade) { this.drive = 0; return 0; }
    return this.drive * (1 - t / this.driveFade);
  }

  _step(k) {
    const p = this.p, o = this.o, w = this.w, host = this.host;
    // integrate
    // (Verlet: every position correction becomes velocity. Unchecked, the constraints fighting each other on a hard
    // landing pumped bodies up to 30-90 m/s: corpses tumbling across the yard, launched fighters flying about.)
    let maxV2 = 0;
    const kd = k > 0 ? 1 - Math.exp(-k * H) : 0;
    for (let i = 0; i < N; i++) {
      _a.subVectors(p[i], o[i]).multiplyScalar(DAMP);
      if (kd > 0) _a.lerp(this.tv[i], kd); // take on the animation's motion...
      if (_a.lengthSq() > (MAX_SPEED * H) ** 2) _a.setLength(MAX_SPEED * H);
      o[i].copy(p[i]);
      p[i].add(_a);
      p[i].y -= GRAVITY * H * H;
      if (kd > 0) { // ...and close the gap to its pose without that becoming speed
        _b.subVectors(this.tg[i], p[i]).multiplyScalar(kd);
        p[i].add(_b); o[i].add(_b);
      }
      this.sp[i] = p[i].distanceTo(o[i]);
      const v2 = _a.lengthSq();
      if (v2 > maxV2) maxV2 = v2;
      this.gy[i] = host.groundAt(p[i].x, p[i].z);
    }
    const cols = host.colliders?.() ?? [];
    for (let it = 0; it < ITER; it++) {
      for (const [a, b, lo, hi] of this.cons) {
        _a.subVectors(p[b], p[a]);
        const len = _a.length();
        if (len < 1e-7) continue;
        const L = len < lo ? lo : len > hi ? hi : len;
        if (L === len) continue;
        const ws = w[a] + w[b], f = (len - L) / (len * ws);
        p[a].addScaledVector(_a, f * w[a]);
        p[b].addScaledVector(_a, -f * w[b]);
      }
      this._limits();
      if (it === ITER - 1 || it % 2 === 1) this._collide(cols, it === ITER - 1);
    }
    // the solve passes speed between parts, it doesn't make any: no particle leaves it faster than it went in
    for (let i = 0; i < N; i++) {
      _a.subVectors(p[i], o[i]);
      const s = _a.length(), cap = this.sp[i] + SOLVE_SLACK * H;
      if (s > cap) o[i].copy(p[i]).addScaledVector(_a, -cap / s);
    }
    // sleep when nothing's moving
    if (k === 0 && maxV2 < (SLEEP_SPEED * H) ** 2) {
      this.stillT += H;
      if (this.stillT > SLEEP_TIME && this.airT === 0) this.asleep = true;
    } else this.stillT = 0;
  }

  _collide(cols, last) {
    const p = this.p, o = this.o;
    let contacts = 0, impact = 0;
    for (let i = 0; i < N; i++) {
      const r = PARTS[i][2];
      const floor = this.gy[i] + r;
      let hit = false;
      if (p[i].y < floor) {
        if (last) impact = Math.max(impact, (o[i].y - p[i].y) / H);
        p[i].y = floor;
        hit = true;
      }
      for (const c of cols) {
        const dx = p[i].x - c.x, dz = p[i].z - c.z, min = c.r + r;
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min || d2 < 1e-10 || p[i].y > this.gy[i] + 3) continue;
        const d = Math.sqrt(d2), f = (min - d) / d;
        p[i].x += dx * f; p[i].z += dz * f;
        hit = true;
      }
      if (hit && last) {
        contacts++;
        // inelastic, with friction: what's left of the sliding speed is what didn't scrape off
        if (o[i].y < p[i].y) o[i].y = p[i].y;
        o[i].x = p[i].x - (p[i].x - o[i].x) * (1 - FRICTION);
        o[i].z = p[i].z - (p[i].z - o[i].z) * (1 - FRICTION);
      }
    }
    if (!last) return;
    if (contacts === 0) this.airT += H;
    else {
      if (this.airT > 0.25) this.host.onLand?.(impact);
      this.airT = 0;
    }
  }

  // Joints that only bend one way, and how far hips / necks / shoulders go.
  _limits() {
    const p = this.p;
    const R = new THREE.Vector3(), U = new THREE.Vector3(), F = new THREE.Vector3();
    const h = new THREE.Vector3(), ref = new THREE.Vector3(), u = new THREE.Vector3();
    // legs: knees bend forward only, and only in their hinge plane; thighs stay in a cone
    this._pelvisAxes(R, U, F);
    for (const [s, S, side] of [[0, 'L', -1], [1, 'R', 1]]) {
      const hip = I['hip' + S], knee = I['knee' + S], ank = I['ank' + S];
      ref.copy(R).multiplyScalar(this.legRef[s].x).addScaledVector(U, this.legRef[s].y).addScaledVector(F, this.legRef[s].z);
      this._fixHinge(hip, knee, ank, ref, 1);
      const L = p[knee].distanceTo(p[hip]);
      u.subVectors(p[knee], p[hip]);
      let x = u.dot(R) / L, y = u.dot(U) / L, z = u.dot(F) / L;
      const x0 = x, y0 = y, z0 = z;
      z = Math.max(z, -0.38);               // not far behind
      y = Math.min(y, 0.62);                // knee no higher than the chest
      x = side > 0 ? Math.min(Math.max(x, -0.3), 0.75) : Math.max(Math.min(x, 0.3), -0.75); // splay out, cross in a bit
      if (x !== x0 || y !== y0 || z !== z0) this._place(knee, hip, R, U, F, x, y, z, L);
    }
    // arms: elbows never bend backwards (the hinge may roll with the upper arm)
    this._chestAxes(R, U, F);
    for (const [s, S] of [[0, 'L'], [1, 'R']]) {
      const sh = I['sh' + S], elb = I['elb' + S], wri = I['wri' + S];
      ref.copy(R).multiplyScalar(this.armRef[s].x).addScaledVector(U, this.armRef[s].y).addScaledVector(F, this.armRef[s].z);
      const ok = this._fixHinge(sh, elb, wri, ref, 0);
      if (ok) {
        this._hinge(sh, elb, wri, ref, h);
        this.armRef[s].set(h.dot(R), h.dot(U), h.dot(F)).normalize();
      }
      const L = p[elb].distanceTo(p[sh]);
      u.subVectors(p[elb], p[sh]);
      const z = u.dot(F) / L;
      if (z < -0.72) this._place(elb, sh, R, U, F, u.dot(R) / L, u.dot(U) / L, -0.72, L);
    }
    // head: tilts so far and no further
    {
      const L = p[I.head].distanceTo(p[I.neck]);
      u.subVectors(p[I.head], p[I.neck]);
      let x = u.dot(R) / L, y = u.dot(U) / L, z = u.dot(F) / L;
      const x0 = x, y0 = y, z0 = z;
      y = Math.max(y, 0.4); x = Math.max(-0.6, Math.min(0.6, x)); z = Math.max(-0.5, Math.min(0.75, z));
      if (x !== x0 || y !== y0 || z !== z0) this._place(I.head, I.neck, R, U, F, x, y, z, L);
    }
  }
  // Move particle i (most of the way) to `from` + the (normalised) direction (x, y, z) in frame R, U, F, length L.
  // Position-only corrections, like every other constraint (shifting the old position too fed the fights between
  // constraints back in as velocity: buzzing limbs).
  _place(i, from, R, U, F, x, y, z, L) {
    const p = this.p;
    _b.copy(R).multiplyScalar(x).addScaledVector(U, y).addScaledVector(F, z).normalize().multiplyScalar(L).add(p[from]);
    _c.subVectors(_b, p[i]).multiplyScalar(0.8);
    p[i].add(_c);
  }
  // The middle joint of a-b-c on the wrong side of its hinge: back onto the line.
  // planar: how strongly the bend is kept in the hinge plane (knees 1, elbows 0). Returns true if the bend was fine.
  _fixHinge(a, b, c, ref, planar) {
    const p = this.p;
    _d.subVectors(p[c], p[a]);
    const L2 = _d.lengthSq();
    if (L2 < 1e-8) return false;
    const t = _c.subVectors(p[b], p[a]).dot(_d) / L2;
    const line = _a.copy(p[a]).addScaledVector(_d, t);
    const bend = _c.subVectors(p[b], line);
    const want = _b.crossVectors(_d, ref).normalize(); // the side the joint should poke out to
    const along = bend.dot(want);
    let ok = true;
    if (along < 0.004) { // straight or backwards
      ok = false;
      // bent backwards: back onto the line (no further: a straight limb is fine, and pushing it past the line only
      // fights the length constraints, which makes it buzz)
      if (along < 0) p[b].addScaledVector(want, -along);
    }
    if (planar > 0) { // no bending sideways
      const side = bend.dot(ref) * planar * 0.5;
      p[b].addScaledVector(ref, -side);
    }
    return ok;
  }

  // ---- bones from the particles ----
  _write() {
    this._frames(this.Bq);
    const Rq = {};
    // (each kept on the same side as last time: a rotation's two signs are the same turn, but a blend of two frames
    // needs them on matching sides or the result jumps)
    const prev = this.rqPrev ?? (this.rqPrev = {});
    for (const f of FRAMES) {
      const q = Rq[f] = this.Bq[f].clone().multiply(this.B0inv[f]);
      const pq = prev[f] ?? (prev[f] = new THREE.Quaternion());
      if (q.x * pq.x + q.y * pq.y + q.z * pq.z + q.w * pq.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      pq.copy(q);
    }
    const pelvisR = Rq.pelvis;
    for (let i = 0; i < DRIVE.length; i++) {
      const [n, fr, pos, leg] = DRIVE[i];
      const bone = this.bones[n];
      const q = this.wq[i];
      if (Array.isArray(fr)) slerpKeep(Rq[fr[0]], Rq[fr[1]], fr[2], q).multiply(this.Q0[i]);
      else q.copy(Rq[fr]).multiply(this.Q0[i]);
      let wp = null;
      if (pos === 'rigid') wp = this.wp[i].copy(this.off0[i]).applyQuaternion(pelvisR).add(this.p[I.hips]);
      else if (pos === 'ankle') {
        const lower = this.bones[leg], end = this.bones[leg + '_end'];
        wp = this.wp[i].copy(end.position).applyMatrix4(lower.matrixWorld);
      }
      setWorld(bone, wp, q);
      if (!wp) this.wp[i].setFromMatrixPosition(bone.matrixWorld);
    }
    this.model.updateMatrixWorld(true);
    this.written = true;
  }

  // ---- getting up: blend from the body as it lies into the animation (the Death clip played backwards) ----
  // turn: false keeps the fighter facing the way it is (only shifted onto the body): for getting up into a roll.
  beginRecover(dur = 0.45, { turn = true } = {}) {
    if (!this.active) return;
    this.recover = { t: 0, dur, aligned: false, turn };
  }
  _recoverStep(dt) {
    const rc = this.recover, root = this.host.root;
    root.updateMatrixWorld(true);
    if (!rc.aligned) {
      rc.aligned = true;
      // turn and shift the fighter so the animated body lies where (and the way) the real one does
      const hipsI = 1, headI = 6;
      const fh = this.wp[hipsI], fhd = this.wp[headI];
      const ah = _a.setFromMatrixPosition(this.bones.Hips.matrixWorld), ahd = _b.setFromMatrixPosition(this.bones.Head.matrixWorld);
      const yawF = Math.atan2(fhd.x - fh.x, fhd.z - fh.z), yawA = Math.atan2(ahd.x - ah.x, ahd.z - ah.z);
      let dy = yawF - yawA;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      if (rc.turn) this.host.turn?.(dy);
      root.updateMatrixWorld(true);
      ah.setFromMatrixPosition(this.bones.Hips.matrixWorld);
      root.position.x += fh.x - ah.x; root.position.z += fh.z - ah.z;
      root.position.y = this.host.groundAt(root.position.x, root.position.z);
      root.updateMatrixWorld(true);
    }
    rc.t += dt;
    const k = THREE.MathUtils.smoothstep(rc.t / rc.dur, 0, 1);
    // the animated pose first (before anything is overwritten)
    const aq = DRIVE.map(([n]) => this.bones[n].getWorldQuaternion(new THREE.Quaternion()));
    const ap = DRIVE.map(([n]) => new THREE.Vector3().setFromMatrixPosition(this.bones[n].matrixWorld));
    for (let i = 0; i < DRIVE.length; i++) {
      const [n, , pos] = DRIVE[i];
      _q.copy(this.wq[i]).slerp(aq[i], k);
      const wp = pos ? _c.copy(this.wp[i]).lerp(ap[i], k) : null;
      setWorld(this.bones[n], wp, _q);
    }
    this.model.updateMatrixWorld(true);
    if (rc.t >= rc.dur) { this.active = false; this.recover = null; }
  }
}

// Columns R, U, F as a Matrix3 (frame-local -> world).
const _M3 = new THREE.Matrix3();
function _m3(R, U, F) {
  return _M3.set(R.x, U.x, F.x, R.y, U.y, F.y, R.z, U.z, F.z);
}
