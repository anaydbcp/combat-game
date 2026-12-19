// Two-sword moves. Same pose language as moves.js (torso frame: x right, y up, z forward), one pose per hand.
// Left-hand poses are authored mirrored, as if they were right-hand poses: mirrorPose() flips them onto the left.
// A dual move carries two key tracks over the same normalised time: keys (right sword) and keysL (left sword).
import { SLASHES, clonePose } from './moves.js';

const k = (t, hand, blade, twist = 0, lean = 0) => ({ t, hand, blade, twist, lean, off: 0 });

// Both blades out in front, points up and splayed a little outward.
export const DUAL_GUARD = { hand: [0.24, 1.08, 0.3], blade: [0.32, 0.66, 0.68], twist: 0, lean: 0, off: 0 };
// Thrust chamber: both fists drawn back at the hips, points level and forward.
export const DUAL_CHAMBER = { hand: [0.2, 1.06, -0.06], blade: [0.04, 0.06, 1], twist: 0, lean: -0.08, off: 0 };
// Crossed guard: the two blades make an X in front of the face.
export const DUAL_BLOCK = { hand: [0.2, 1.42, 0.32], blade: [-0.78, 0.6, 0.12], twist: 0, lean: 0, off: 0 };
// Holding a body up on both points.
export const DUAL_LIFT = { hand: [0.16, 1.64, 0.36], blade: [0.04, 0.74, 0.68], twist: 0, lean: -0.16, off: 0 };
// Points down, ready to drive through something on the ground.
export const DUAL_SPIKE = { hand: [0.13, 1.28, 0.42], blade: [0.02, -1, 0.12], twist: 0, lean: 0.2, off: 0 };

export function mirrorPose(p, out = {}) {
  out.hand = [-p.hand[0], p.hand[1], p.hand[2]];
  out.blade = [-p.blade[0], p.blade[1], p.blade[2]];
  out.twist = -p.twist; out.lean = p.lean; out.off = p.off ?? 0;
  return out;
}

// A single-sword move's keys squeezed into [s0, s1] of a longer move: hold `start` before, `end` after.
function span(keys, s0, s1, start, end) {
  const inner = keys.slice(1, -1).map((key) => ({ ...clonePose(key), t: s0 + key.t * (s1 - s0) }));
  const out = [{ t: 0, ...clonePose(start) }];
  if (s0 > 0.001) out.push({ t: s0, ...clonePose(DUAL_GUARD) });
  out.push(...inner);
  if (s1 < 0.999) out.push({ t: s1, ...clonePose(end) });
  out.push({ t: 1, ...clonePose(end) });
  return out;
}
const mapWin = ([a, b], s0, s1) => [s0 + a * (s1 - s0), s0 + b * (s1 - s0)];
const mapLunge = ([a, b, v], s0, s1) => [s0 + a * (s1 - s0), s0 + b * (s1 - s0), v];

// Each slash in the cycle becomes a two-sword combination:
//   0: right forehand, then the left comes across the other way (two flat cuts)
//   1: right backhand, then left backhand (two rising cuts)
//   2: both swords overhead, a hair apart (a double chop)
export function dualSlash(combo, startR, startL) {
  const c = combo % 3;
  const m = SLASHES[c];
  const [r0, r1, l0, l1, duration] = c === 2 ? [0, 0.9, 0.08, 1, 0.98] : [0, 0.6, 0.4, 1, 1.08];
  return {
    name: `dual-${m.name}`, dual: true, duration,
    keys: span(m.keys, r0, r1, startR, DUAL_GUARD),
    keysL: span(m.keys, l0, l1, startL, DUAL_GUARD),
    active: mapWin(m.active, r0, r1), activeL: mapWin(m.active, l0, l1),
    lunge: mapLunge(m.lunge, r0, r1), lungeL: mapLunge(m.lunge, l0, l1),
    power: c === 2 ? 1 : 0.75,
  };
}

// Both points driven straight in together, side by side.
export function dualStab(startR, startL) {
  const thrust = [
    k(0.22, [0.13, 1.3, 0.56], [0.03, 0.0, 1], 0, 0.22),
    k(0.42, [0.13, 1.29, 0.54], [0.03, -0.02, 1], 0, 0.2),
  ];
  const keys = (start) => [{ t: 0, ...clonePose(start) }, ...thrust, { t: 1, ...clonePose(DUAL_GUARD) }];
  return { name: 'dual-stab', dual: true, duration: 0.62, active: [0.06, 0.36], activeL: [0.06, 0.36], keys: keys(startR), keysL: keys(startL) };
}

// Simple two-key move between poses (same pose on both hands, mirrored).
export function dualTo(startR, startL, pose, duration, poseL = pose) {
  return {
    dual: true, duration, active: [2, 2], activeL: [2, 2],
    keys: [{ t: 0, ...clonePose(startR) }, { t: 1, ...clonePose(pose) }],
    keysL: [{ t: 0, ...clonePose(startL) }, { t: 1, ...clonePose(poseL) }],
  };
}

export function dualBlock(startR, startL, window) {
  const dur = window + 0.25, raise = 0.1 / dur, hold = window / dur;
  const keys = (start) => [{ t: 0, ...clonePose(start) }, { t: raise, ...clonePose(DUAL_BLOCK) }, { t: hold, ...clonePose(DUAL_BLOCK) }, { t: 1, ...clonePose(DUAL_GUARD) }];
  return { dual: true, duration: dur, active: [2, 2], activeL: [2, 2], keys: keys(startR), keysL: keys(startL) };
}

// Throw a body off both points: swing them forward and down, the body slides off at RELEASE.
export const THROW_RELEASE = 0.42;
export function dualThrow(startR, startL) {
  const keys = (start) => [
    { t: 0, ...clonePose(start) },
    k(0.18, [0.16, 1.78, 0.18], [0.04, 0.9, 0.3], 0, -0.3),   // heave it back up
    k(0.45, [0.16, 1.32, 0.66], [0.04, -0.15, 1], 0, 0.32),   // and fling it forward off the steel
    k(0.62, [0.18, 1.18, 0.6], [0.06, -0.35, 0.92], 0, 0.25),
    { t: 1, ...clonePose(DUAL_GUARD) },
  ];
  return { dual: true, duration: 0.85, active: [2, 2], activeL: [2, 2], keys: keys(startR), keysL: keys(startL) };
}

// Enemy two-sword thrust: both fists drawn back to the hips (a clear tell), then both points driven in together.
// holdU: where it stops if they're through someone (held there, then torn apart or pulled / kicked off).
export function dualStabCharged(startR, startL) {
  const keys = (start) => [
    { t: 0, ...clonePose(start) },
    { t: 0.38, ...clonePose(DUAL_CHAMBER) },
    { t: 0.46, ...clonePose(DUAL_CHAMBER) },
    k(0.58, [0.13, 1.3, 0.58], [0.03, 0.0, 1], 0, 0.24),
    k(0.72, [0.13, 1.29, 0.54], [0.03, -0.02, 1], 0, 0.2),
    { t: 1, ...clonePose(DUAL_GUARD) },
  ];
  return { name: 'dual-stab', dual: true, duration: 1.05, active: [0.5, 0.68], activeL: [0.5, 0.68], holdU: 0.62, lunge: [0.46, 0.62, 2.6],
    keys: keys(startR), keysL: keys(startL), power: 1 };
}

// The finisher: both blades out wide at the waist, then swept in together and crossed through the middle (a
// scissor cut). Opens the belly right across: on someone already weak it cuts them in half.
export function dualScissor(startR, startL) {
  const keys = (start) => [
    { t: 0, ...clonePose(start) },
    k(0.34, [0.5, 1.24, 0.02], [0.75, 0.08, -0.65], -0.35, -0.1),   // drawn back wide at the side
    k(0.44, [0.48, 1.22, 0.2], [0.9, 0.04, 0.4], -0.2, 0),
    k(0.54, [0.2, 1.18, 0.5], [0.1, 0.02, 1], 0, 0.1),              // through the middle
    k(0.64, [-0.12, 1.16, 0.42], [-0.85, 0, 0.5], 0.15, 0.12),      // and on across
    k(0.8, [-0.05, 1.12, 0.32], [-0.8, -0.15, -0.1], 0.1, 0.08),
    { t: 1, ...clonePose(DUAL_GUARD) },
  ];
  return { name: 'dual-scissor', dual: true, duration: 1.1, active: [0.44, 0.66], activeL: [0.46, 0.68], lunge: [0.36, 0.6, 2.8],
    keys: keys(startR), keysL: keys(startL), power: 1, finisher: true };
}
