// Small skeletal helpers: world-space bone rotation, analytic two-bone IK, finger curl.
import * as THREE from 'three';

const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const IDENTITY = new THREE.Quaternion();

export function worldPos(o) { return new THREE.Vector3().setFromMatrixPosition(o.matrixWorld); }
export function worldQuat(o, out = new THREE.Quaternion()) { o.matrixWorld.decompose(_p, out, _s); return out; }

// Apply a world-space rotation to a bone (and refresh its children).
export function rotateBoneWorld(bone, delta) {
  const cur = worldQuat(bone, _q1);
  const parent = worldQuat(bone.parent, _q2).invert();
  bone.quaternion.copy(parent.multiply(delta.clone().multiply(cur)));
  bone.updateMatrixWorld(true);
}

// Analytic two-bone IK (shoulder -> elbow -> wrist), blended by weight.
// Both bones get a full orientation, not just an aim: the bone runs along its local +Y and the elbow hinge is its
// local Z (+Z on the right arm, -Z on the left: the rig is mirrored). Pinning the hinge stops the arm rolling
// about its own length from frame to frame (it used to spin when the target swung past the shoulder).
const _m = new THREE.Matrix4(), _tq = new THREE.Quaternion(), _cur = new THREE.Quaternion(), _par = new THREE.Quaternion();
function setWorldQuat(bone, target, weight) {
  worldQuat(bone, _cur);
  if (weight < 0.999) target = _cur.clone().slerp(target, weight);
  worldQuat(bone.parent, _par).invert();
  bone.quaternion.copy(_par.multiply(target));
  bone.updateMatrixWorld(true);
}
// World orientation for a bone running along dir (its local +Y) whose hinge axis h (a signed local ±X or ±Z)
// lies along the world vector hw.
function frameQuat(dir, h, hw, out) {
  const y = dir;
  let x, z;
  if (Math.abs(h.z) > 0.5) { z = hw.clone().multiplyScalar(Math.sign(h.z)); x = new THREE.Vector3().crossVectors(y, z).normalize(); z.crossVectors(x, y).normalize(); }
  else { x = hw.clone().multiplyScalar(Math.sign(h.x)); z = new THREE.Vector3().crossVectors(x, y).normalize(); x.crossVectors(y, z).normalize(); }
  return out.setFromRotationMatrix(_m.makeBasis(x, y, z));
}
// Hinge axes (local, signed) per limb. Arms: Z on both bones (mirrored L/R). Legs: the thigh on Z (mirrored),
// the shin on +X (both sides).
export const ARM_HINGE = { R: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)], L: [new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 0, -1)] };
export const LEG_HINGE = { R: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)], L: [new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0)] };

export function twoBoneIK(a, b, c, target, pole, weight, hinges = null) {
  if (weight < 0.001) return;
  const w = Math.min(1, weight);
  hinges ??= ARM_HINGE[a.name.endsWith('L') ? 'L' : 'R'];
  const pa = worldPos(a), pb = worldPos(b), pc = worldPos(c);
  const lab = pa.distanceTo(pb), lbc = pb.distanceTo(pc);
  const toT = target.clone().sub(pa);
  const d = THREE.MathUtils.clamp(toT.length(), 1e-4, (lab + lbc) * 0.999);
  const dir = toT.normalize();
  const cosA = THREE.MathUtils.clamp((lab * lab + d * d - lbc * lbc) / (2 * lab * d), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  const bend = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (bend.lengthSq() < 1e-8) bend.set(0, -1, 0).addScaledVector(dir, dir.y);
  if (bend.lengthSq() < 1e-8) bend.set(1, 0, 0);
  bend.normalize();
  const hinge = new THREE.Vector3().crossVectors(bend, dir).normalize(); // the joint's axis (sign in `hinges`)
  let elbow = pa.clone().addScaledVector(dir, cosA * lab).addScaledVector(bend, sinA * lab);
  let wrist = pa.clone().addScaledVector(dir, d);
  // part-weighted: blend the joint positions and the roll from the animated limb (never the rotations themselves,
  // which flip when they're far apart)
  if (w < 1) {
    elbow = pb.clone().lerp(elbow, w);
    elbow = pa.clone().addScaledVector(elbow.sub(pa).normalize(), lab);
    wrist = pc.clone().lerp(wrist, w);
  }
  const up = elbow.clone().sub(pa).normalize(), lo = wrist.clone().sub(elbow).normalize();
  const roll = (bone, axis, h) => {
    const ht = hinge.clone().addScaledVector(axis, -hinge.dot(axis));
    if (w >= 1) return ht.normalize();
    const hc = h.clone().applyQuaternion(worldQuat(bone, _cur)).multiplyScalar(Math.sign(h.x + h.z)); // current axis, unsigned
    hc.addScaledVector(axis, -hc.dot(axis));
    const v = hc.normalize().multiplyScalar(1 - w).addScaledVector(ht.normalize(), w);
    return v.lengthSq() > 1e-6 ? v.normalize() : ht;
  };
  const ha = roll(a, up, hinges[0]), hb = roll(b, lo, hinges[1]); // both read off the animated limb before either is moved
  setWorldQuat(a, frameQuat(up, hinges[0], ha, _tq), 1);
  setWorldQuat(b, frameQuat(lo, hinges[1], hb, _tq), 1);
}

// Turn a hand so its fist closes round a handle running along dir (the thumb toward +dir), keeping the hand as
// close to its current line as it can. Returns the centre of the fist (where the handle passes through).
// Rig: fingers along the wrist's local +Y, knuckle line along local X (thumb at -X on the right hand, +X on the
// left), palm facing local -Z.
export function gripHandle(wrist, dir, weight = 1) {
  if (weight < 0.001) return null;
  const side = wrist.name.endsWith('L') ? -1 : 1;
  const q = worldQuat(wrist, new THREE.Quaternion());
  const x = dir.clone().normalize().multiplyScalar(-side);
  const y = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  y.addScaledVector(x, -y.dot(x));
  if (y.lengthSq() < 1e-6) y.set(0, -1, 0).addScaledVector(x, x.y);
  y.normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  setWorldQuat(wrist, new THREE.Quaternion().setFromRotationMatrix(_m.makeBasis(x, y, z)), weight);
  return fistCenter(wrist);
}
export function fistCenter(wrist, out = new THREE.Vector3()) {
  const q = worldQuat(wrist, new THREE.Quaternion());
  return out.copy(worldPos(wrist)).add(new THREE.Vector3(0, 0.085, -0.03).applyQuaternion(q));
}

export function armLength(upper, lower, wrist) {
  return worldPos(upper).distanceTo(worldPos(lower)) + worldPos(lower).distanceTo(worldPos(wrist));
}

// Close the hand. The rig's knuckle line runs along each finger bone's local X and the palm faces local -Z,
// so the fingers fold about X (the metacarpals, *1, stay put; the thumb folds in across the palm).
const _ax = new THREE.Vector3(1, 0, 0), _az = new THREE.Vector3(0, 0, 1), _cq = new THREE.Quaternion();
export function curlFingers(wrist, amount) {
  if (amount < 0.001) return;
  wrist.traverse((o) => {
    if (o === wrist || o.name.endsWith('_end')) return;
    const m = /^(Index|Middle|Ring|Pinky|Thumb)(\d)/.exec(o.name);
    if (!m) return;
    const seg = +m[2];
    if (m[1] === 'Thumb') {
      if (seg >= 2) o.quaternion.multiply(_cq.setFromAxisAngle(_ax, -0.45 * amount));
      return;
    }
    if (seg < 2) return;
    const k = seg === 2 ? 0.9 : seg === 3 ? 1.0 : 0.55; // knuckle, middle joint, tip
    o.quaternion.multiply(_cq.setFromAxisAngle(_ax, -k * amount));
  });
  wrist.updateMatrixWorld(true);
}

// Closest distance between segments p1-q1 and p2-q2.
export function segmentDistance(p1, q1, p2, q2) {
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a <= 1e-9 && e <= 1e-9) return r.length();
  if (a <= 1e-9) { s = 0; t = THREE.MathUtils.clamp(f / e, 0, 1); }
  else {
    const c = d1.dot(r);
    if (e <= 1e-9) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); }
    else {
      const b = d1.dot(d2), denom = a * e - b * b;
      s = denom !== 0 ? THREE.MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((b - c) / a, 0, 1); }
    }
  }
  return p1.clone().addScaledVector(d1, s).sub(p2.clone().addScaledVector(d2, t)).length();
}
