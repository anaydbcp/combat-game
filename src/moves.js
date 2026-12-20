// Procedural sword moves. Each move is a set of keys sampled with smooth (non-uniform Catmull-Rom/Hermite)
// curves. Keys live in the torso frame: x = character's right, y = up from the ground, z = forward.
//   hand  — right-hand (grip) position
//   blade — direction the blade points (normalised after interpolation)
//   twist — torso yaw (negative turns the chest to the right, positive to the left)
//   lean  — torso pitch (positive bends forward)
//   off   — where the left hand goes: distance along the blade from the grip (negative = pommel, two-handed)

export const GUARD = { hand: [0.2, 1.1, 0.3], blade: [0.1, 0.7, 0.7], twist: 0, lean: 0, off: -0.13 };

const k = (t, hand, blade, twist = 0, lean = 0, off = -0.13) => ({ t, hand, blade, twist, lean, off });

export const SLASHES = [
  {
    name: 'forehand', // right to left, slightly descending
    duration: 0.74, active: [0.38, 0.66], lunge: [0.3, 0.55, 2.6],
    keys: [
      k(0.0, ...Object.values(GUARD)),
      k(0.3, [0.32, 1.5, 0.05], [0.55, 0.6, -0.58], -0.75, -0.05),
      k(0.4, [0.28, 1.4, 0.25], [0.9, 0.25, 0.35], -0.45, 0),
      k(0.5, [0.08, 1.25, 0.42], [0.05, 0.05, 1], 0.0, 0.1),
      k(0.62, [-0.12, 1.12, 0.35], [-0.85, -0.15, 0.5], 0.6, 0.15),
      k(0.78, [-0.1, 1.05, 0.28], [-0.85, -0.3, -0.2], 0.75, 0.1),
      k(1.0, ...Object.values(GUARD)),
    ],
  },
  {
    name: 'backhand', // low left rising to high right
    duration: 0.74, active: [0.38, 0.66], lunge: [0.3, 0.55, 2.6],
    keys: [
      k(0.0, ...Object.values(GUARD)),
      k(0.3, [-0.12, 1.05, 0.25], [-0.75, -0.35, -0.3], 0.7, 0.1),
      k(0.4, [-0.08, 1.12, 0.38], [-0.8, -0.2, 0.45], 0.45, 0.05),
      k(0.5, [0.1, 1.28, 0.42], [0.05, 0.15, 1], 0.0, 0),
      k(0.62, [0.3, 1.45, 0.3], [0.85, 0.35, 0.3], -0.55, -0.05),
      k(0.78, [0.32, 1.5, 0.15], [0.7, 0.55, -0.4], -0.7, -0.05),
      k(1.0, ...Object.values(GUARD)),
    ],
  },
  {
    name: 'overhead', // heavy vertical cut
    duration: 0.88, active: [0.42, 0.68], lunge: [0.36, 0.6, 3.0],
    keys: [
      k(0.0, ...Object.values(GUARD)),
      k(0.32, [0.12, 1.72, 0.0], [0.05, 0.35, -0.94], -0.25, -0.2),
      k(0.42, [0.1, 1.68, 0.18], [0.0, 1, 0.05], -0.15, -0.1),
      k(0.52, [0.05, 1.35, 0.42], [0, 0.0, 1], 0.05, 0.2),
      k(0.64, [0.02, 1.02, 0.38], [0, -0.6, 0.8], 0.1, 0.35),
      k(0.8, [0.05, 1.02, 0.32], [0.05, -0.62, 0.78], 0.1, 0.3),
      k(1.0, ...Object.values(GUARD)),
    ],
  },
];

// LMB in the air: a leaping overhead cut. Hauled up behind the head on the way up and brought down hard through
// whatever is in front as you come down (a heavier hit than the ground overhead).
export const AIR_CUT = {
  name: 'airCut', duration: 0.66, active: [0.34, 0.64], lunge: [0.12, 0.5, 2.4], power: 1.15,
  keys: [
    k(0.0, ...Object.values(GUARD)),
    k(0.24, [0.1, 1.86, -0.04], [0.02, 0.32, -0.95], -0.1, -0.32),   // up behind the head, arched back
    k(0.34, [0.08, 1.82, 0.2], [0.0, 1, 0.12], -0.05, -0.18),
    k(0.46, [0.04, 1.42, 0.5], [0, 0.0, 1], 0.05, 0.25),
    k(0.58, [0.02, 0.98, 0.46], [0, -0.72, 0.7], 0.08, 0.48),        // all the way down
    k(0.78, [0.04, 1.0, 0.4], [0.04, -0.66, 0.75], 0.08, 0.4),
    k(1.0, ...Object.values(GUARD)),
  ],
};

// Hold-to-stab: chamber while held, then a straight lunging thrust.
export const STAB_CHAMBER = { hand: [0.22, 1.12, -0.05], blade: [-0.05, 0.08, 1], twist: -0.55, lean: -0.05, off: -0.13 };
export const STAB = {
  name: 'stab', duration: 0.62, active: [0.06, 0.36],
  keys: [
    k(0.0, ...Object.values(STAB_CHAMBER)),
    // hand/blade angled right to cancel the chest twist: the point drives straight down the centre line
    k(0.22, [0.15, 1.3, 0.55], [0.36, 0.0, 1], 0.35, 0.25),
    k(0.42, [0.15, 1.29, 0.52], [0.36, -0.02, 1], 0.33, 0.22),
    k(1.0, ...Object.values(GUARD)),
  ],
};

// High horizontal guard; left hand braces the flat of the blade.
export const BLOCK = { hand: [0.22, 1.48, 0.3], blade: [-0.92, 0.3, 0.1], twist: -0.15, lean: 0, off: 0.45 };

// ---- sampling ----
const FIELDS = ['hand', 'blade'];
const SCALARS = ['twist', 'lean', 'off'];

function hermite(p0, m0, p1, m1, s, h) {
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * h * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * h * m1;
}

function tangent(keys, i, get) {
  if (i === 0 || i === keys.length - 1) return 0; // ease in/out at the ends
  return (get(keys[i + 1]) - get(keys[i - 1])) / (keys[i + 1].t - keys[i - 1].t);
}

// Returns a pose object { hand:[x,y,z], blade:[x,y,z] (unit), twist, lean, off } at normalised time u.
export function samplePose(keys, u, out = {}) {
  u = Math.min(1, Math.max(0, u));
  let i = 0;
  while (i < keys.length - 2 && u > keys[i + 1].t) i++;
  const a = keys[i], b = keys[i + 1], h = b.t - a.t;
  const s = h > 0 ? (u - a.t) / h : 0;
  for (const f of FIELDS) {
    const v = (out[f] ??= [0, 0, 0]);
    for (let c = 0; c < 3; c++) {
      const get = (key) => key[f][c];
      v[c] = hermite(get(a), tangent(keys, i, get), get(b), tangent(keys, i + 1, get), s, h);
    }
  }
  const bl = out.blade, len = Math.hypot(bl[0], bl[1], bl[2]) || 1;
  bl[0] /= len; bl[1] /= len; bl[2] /= len;
  for (const f of SCALARS) {
    const get = (key) => key[f];
    out[f] = hermite(get(a), tangent(keys, i, get), get(b), tangent(keys, i + 1, get), s, h);
  }
  return out;
}

export function clonePose(p) {
  return { hand: [...p.hand], blade: [...p.blade], twist: p.twist, lean: p.lean, off: p.off };
}

// Build a move's keys starting from an arbitrary current pose (for seamless combos / transitions).
export function keysFrom(startPose, move) {
  return [{ t: 0, ...clonePose(startPose) }, ...move.keys.slice(1)];
}

export function lerpPose(a, b, w, out = {}) {
  out.hand = a.hand.map((v, i) => v + (b.hand[i] - v) * w);
  const bl = a.blade.map((v, i) => v + (b.blade[i] - v) * w);
  const len = Math.hypot(...bl) || 1;
  out.blade = bl.map((v) => v / len);
  for (const f of SCALARS) out[f] = a[f] + (b[f] - a[f]) * w;
  return out;
}
