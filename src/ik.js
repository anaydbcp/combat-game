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
  // part-weighted roll: turn the animated hinge round the bone toward the IK's by w of the angle between them.
  // - The animated hinge is carried along with the bone's swing onto its new line (not projected onto it: an arm
  //   swung out sideways moves toward its own hinge axis and the projection went unstable).
  // - The angle is kept continuous from one frame to the next (a forearm whose rolls differ by about half a turn
  //   would otherwise take the short way round one way, then the other, and flick round).
  // (It used to mix the two axes linearly: when they pointed apart the mix passed through zero and the limb snapped
  // half a turn round in one frame, e.g. the arms spinning as the bow draw blended in.)
  const roll = (bone, axis, h) => {
    const ht = hinge.clone().addScaledVector(axis, -hinge.dot(axis));
    if (ht.lengthSq() < 1e-10) return null;
    ht.normalize();
    const ud = bone.userData;
    if (w >= 1) { ud.ikRollT = 0; return ht; }
    const q = worldQuat(bone, _cur);
    const yAnim = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const hc = h.clone().applyQuaternion(q).applyQuaternion(_q1.setFromUnitVectors(yAnim, axis)); // frameQuat's convention
    hc.addScaledVector(axis, -hc.dot(axis));
    if (hc.lengthSq() < 1e-10) return ht;
    hc.normalize();
    let ang = Math.atan2(_s.crossVectors(hc, ht).dot(axis), hc.dot(ht));
    const now = performance.now();
    if (ud.ikRollT && now - ud.ikRollT < 120) { // continuous with last frame, but never wound past ±1.25 half-turns
      let a2 = ang;
      while (a2 - ud.ikRoll > Math.PI) a2 -= 2 * Math.PI;
      while (a2 - ud.ikRoll < -Math.PI) a2 += 2 * Math.PI;
      if (Math.abs(a2) <= Math.PI * 1.25) ang = a2;
    }
    ud.ikRoll = ang; ud.ikRollT = now;
    return hc.applyAxisAngle(axis, ang * w);
  };
  const ha = roll(a, up, hinges[0]) ?? hinge, hb = roll(b, lo, hinges[1]) ?? hinge; // both read off the animated limb before either is moved
  setWorldQuat(a, frameQuat(up, hinges[0], ha, _tq), 1);
  setWorldQuat(b, frameQuat(lo, hinges[1], hb, _tq), 1);
}

// Two-bone IK for a leg on this rig, where the foot bones hang off the Root (an IK-style rig), not off the shin:
// moving the thigh and shin alone would leave the foot behind and smear the mesh. The foot is carried along:
// put at the shin's new end and turned with the shin, so it keeps its angle to it.
// The feet hang off the Root in this rig, not off the shins. In a blend between a clip that keys them (the runs) and
// one that doesn't (the idles) the foot went partway back to its rest spot while the leg went where the clips said: a
// foot up to 15 cm off the end of its leg (and legIK keeps whatever gap it's given). Call after the mixer, with the
// root's matrices current: each foot goes onto the end of its shin (its turn is kept).
const _sf = new THREE.Vector3();
export function seatFeet(pairs) { // [[foot, shinEnd], ...]
  for (const [ft, end] of pairs) {
    end.updateWorldMatrix(true, false);
    _sf.setFromMatrixPosition(end.matrixWorld);
    ft.position.copy(ft.parent.worldToLocal(_sf));
    ft.updateMatrixWorld(true);
  }
}

export function legIK(up, lo, ft, target, pole, weight, hinges) {
  if (weight < 0.001) return;
  if (ft.parent === lo) { twoBoneIK(up, lo, ft, target, pole, weight, hinges); return; }
  const shin0 = worldQuat(lo, new THREE.Quaternion());
  const len = worldPos(lo).distanceTo(worldPos(ft));
  const foot0 = worldQuat(ft, new THREE.Quaternion());
  const tip = worldPos(ft).sub(worldPos(lo)).applyQuaternion(shin0.clone().invert()); // the foot in the shin's frame
  twoBoneIK(up, lo, ft, target, pole, weight, hinges);
  const shin1 = worldQuat(lo, new THREE.Quaternion());
  const end = worldPos(lo).add(tip.applyQuaternion(shin1).setLength(len));
  ft.parent.updateMatrixWorld(true);
  ft.position.copy(ft.parent.worldToLocal(end));
  const delta = shin1.clone().multiply(shin0.invert());
  setWorldQuat(ft, delta.multiply(foot0), 1);
}

// A hand turned a long way round on its wrist (the IK and grips set it in world space, regardless of the forearm)
// collapses the skin there into a twisted knot. A real arm does that turning in the forearm: so the twist about the
// arm's line is shared, all but `keep` of it (and at most maxLower) going into a roll of the forearm about its own
// length; the hand's world orientation is left exactly as it was (and the wrist joint doesn't move).
// rest: the wrist's bind-pose local quaternion.
const _tw = new THREE.Quaternion(), _hw = new THREE.Quaternion();
export function spreadTwist(lower, wrist, rest, keep = 0.35, maxLower = 1.6) {
  const dq = _tw.copy(rest).invert().multiply(wrist.quaternion);
  let th = 2 * Math.atan2(dq.y, dq.w);
  if (th > Math.PI) th -= 2 * Math.PI; else if (th < -Math.PI) th += 2 * Math.PI;
  const a = THREE.MathUtils.clamp(th * (1 - keep), -maxLower, maxLower);
  if (Math.abs(a) < 0.02) return 0;
  worldQuat(wrist, _hw);
  lower.quaternion.multiply(_tw.setFromAxisAngle(_yAxis, a));
  lower.updateMatrixWorld(true);
  setWorldQuat(wrist, _hw.clone(), 1);
  return a;
}
const _yAxis = new THREE.Vector3(0, 1, 0);

// Limit how fast a chain of bones (parent first) may turn, relative to `frame` (the body's root): each bone's world
// orientation is moved from last frame's toward this frame's by at most maxStep radians. A safety net for blends
// between an animation and IK, which can be discontinuous: the limb then catches up over a few frames instead of
// spinning round in one. store: an array kept by the caller between frames (reset it to [] to start afresh).
export function limitTurn(bones, frame, maxStep, store) {
  const fq = worldQuat(frame, new THREE.Quaternion()), fqi = fq.clone().invert();
  const targets = bones.map((b) => worldQuat(b, new THREE.Quaternion()).premultiply(fqi)); // root-relative
  bones.forEach((b, i) => {
    const t = targets[i], prev = store[i];
    let q = t;
    if (prev) {
      const ang = prev.angleTo(t);
      if (ang > maxStep) q = prev.clone().slerp(t, maxStep / ang);
    }
    store[i] = q.clone();
    setWorldQuat(b, q.clone().premultiply(fq), 1);
  });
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
