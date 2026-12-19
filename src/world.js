// The Fallen Kingdom: the walled courtyard of a collapsed palace. A ~54 m square arena dressed only with Quaternius
// models (CC0 — public/models/world/, see public/models/CREDITS.txt): the Modular Ruins pack for the architecture and
// statues, the Stylized Nature kit for rocks, paving stones and plants. Only the ground, sky and light are generated.
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { ImprovedNoise } from 'three/examples/jsm/math/ImprovedNoise.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SUN_DIR, HAZE, outerLand, vistaColor, dressSky, buildVista, scatterForest } from './vista.js';

const MODELS = import.meta.env.BASE_URL + 'models/world/';
export const ARENA_HALF = 27;   // the walkable square is ±27 m; the perimeter walls stand at ±29
const WALL = 29;
const EDGE = 28.1;               // how close to the perimeter walls a body can get (their inner faces are at ~28.5)
const K = 1.7;                  // the ruins pack is modelled small (2 m walls): scaled up to palace size
const CENTER = { x: 0, z: -3 }; // the open fighting ground: nothing solid within ~11 m of here
const perlin = new ImprovedNoise();

// Deterministic RNG so the world is the same every load.
function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function fbm(x, z, octaves = 4, seed = 1.7) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * perlin.noise(x * freq, z * freq, seed + i * 13.1);
    norm += amp; amp *= 0.5; freq *= 2.03;
  }
  return sum / norm;
}

// Raised stone platforms (tiled tops, short ramps all round). Rotated rectangles: w along x, d along z.
const PLATFORMS = [
  { x: -18.5, z: -16, w: 8, d: 6, h: 0.7, ramp: 1.5, rot: 0.12 },   // west dais: the stag statue
  { x: 19.5, z: 6.5, w: 6, d: 8, h: 0.9, ramp: 1.7, rot: 0 },       // the monument: the horse statue
  { x: -7, z: 20.5, w: 12, d: 4, h: 0.4, ramp: 1.2, rot: 0 },       // south terrace under the archway
  { x: 15.5, z: -20.5, w: 4, d: 4, h: 0.5, ramp: 1.2, rot: 0.3 },   // small north-east step
];
function platformT(p, x, z) { // 1 on the top, easing to 0 at the foot of the ramp
  const dx = x - p.x, dz = z - p.z, c = Math.cos(p.rot), s = Math.sin(p.rot);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  const qx = Math.abs(lx) - p.w / 2, qz = Math.abs(lz) - p.d / 2;
  return 1 - smoothstep(0, p.ramp, Math.hypot(Math.max(qx, 0), Math.max(qz, 0)));
}
function platformAt(x, z) {
  let best = 0;
  for (const p of PLATFORMS) best = Math.max(best, platformT(p, x, z));
  return best;
}

// Mostly flat, gently uneven ground; platforms. Outside the walls: a rubble bank, then the hill falls away into the
// valley and the land runs on to the mountains (vista.js).
export function heightAt(x, z) {
  let h = fbm(x * 0.045, z * 0.045, 3) * 0.4 + perlin.noise(x * 0.35, z * 0.35, 7.7) * 0.03;
  for (const p of PLATFORMS) {
    const t = platformT(p, x, z);
    if (t > 0) h += (p.h - h) * t;
  }
  return h + outerLand(x, z, WALL);
}
// Keep a position inside the courtyard (the walls, and the rubble in their gaps, are the edge of the map).
export function confine(p, pad = 0) {
  const L = EDGE - pad;
  if (p.x > L) p.x = L; else if (p.x < -L) p.x = -L;
  if (p.z > L) p.z = L; else if (p.z < -L) p.z = -L;
  return p;
}

// Past the walls (flown over them, or out through a breach): a thrown weapon there comes back to its thrower.
export function outside(p) { return Math.max(Math.abs(p.x), Math.abs(p.z)) > ARENA_HALF + 1.6; }

function normalAt(x, z, out = new THREE.Vector3()) {
  const e = 0.4;
  return out.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
}

// Worn tracks across the courtyard: from the middle to the sealed gate, the archway, the monument steps and the dais.
const PATHS = [[CENTER.x, CENTER.z - 6, 1.6, -27.5], [CENTER.x - 2, CENTER.z + 8, -7, 18.5], [CENTER.x + 7, CENTER.z + 3, 15.6, 6.5]];
function pathAt(x, z) {
  let best = 1e9;
  for (const [ax, az, bx, bz] of PATHS) {
    const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  const wobble = perlin.noise(x * 0.18, z * 0.18, 5.5) * 1.6 + perlin.noise(x * 0.7, z * 0.7, 2.5) * 0.4;
  return (1 - smoothstep(0.4, 1.9, best + wobble)) * (0.55 + 0.45 * smoothstep(-0.2, 0.3, perlin.noise(x * 0.09, z * 0.09, 8.1)));
}

// Fine ground detail as a tiling greyscale map (clumps, specks, little cracks) that modulates the vertex colours.
function groundDetail() {
  const N = 512, c = document.createElement('canvas');
  c.width = c.height = N;
  const ctx = c.getContext('2d'), img = ctx.createImageData(N, N), rnd = mulberry32(77);
  // tileable value noise: a random lattice that wraps, smoothly interpolated
  const lattice = (G) => { const L = new Float32Array(G * G); for (let i = 0; i < G * G; i++) L[i] = rnd() * 2 - 1; return { G, L }; };
  const octaves = [lattice(6), lattice(13), lattice(29), lattice(61)];
  const vnoise = ({ G, L }, x, y) => {
    const fx = x / N * G, fy = y / N * G, ix = Math.floor(fx), iy = Math.floor(fy);
    const tx = fx - ix, ty = fy - iy, sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const at = (i, j) => L[((j % G + G) % G) * G + ((i % G + G) % G)];
    const a = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * sx, b = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * sx;
    return a + (b - a) * sy;
  };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const clumps = vnoise(octaves[0], x, y) * 0.35 + vnoise(octaves[1], x, y) * 0.3 + vnoise(octaves[2], x, y) * 0.2 + vnoise(octaves[3], x, y) * 0.12;
    const speck = rnd() < 0.05 ? (rnd() - 0.5) * 0.5 : (rnd() - 0.5) * 0.08;
    const v = Math.max(0, Math.min(1, 0.88 + clumps * 0.28 + speck));
    const i = (y * N + x) * 4;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v * 255; img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildTerrain() {
  const size = 130, seg = 340;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  // stylised patches with fairly crisp edges: lush, faded and dry grass, dark moss, bare earth, trodden mud, stone
  const lush = new THREE.Color(0x5b6a35), faded = new THREE.Color(0x74773f), dry = new THREE.Color(0x8f8550), moss = new THREE.Color(0x3c4a26);
  const earth = new THREE.Color(0x6b5a41), mud = new THREE.Color(0x4e4234), stone = new THREE.Color(0x7b766b), rubble = new THREE.Color(0x5f5a52);
  const c = new THREE.Color(), far = new THREE.Color(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const y = heightAt(x, z), plat = platformAt(x, z);
    pos.setY(i, y - (plat > 0.98 ? 0.05 : 0)); // under the floor tiles
    normalAt(x, z, n);
    const big = fbm(x * 0.045, z * 0.045, 3, 9.9), mid = fbm(x * 0.13, z * 0.13, 2, 3.1);
    c.copy(lush).lerp(faded, smoothstep(-0.12, 0.02, big)).lerp(dry, smoothstep(0.12, 0.22, big + mid * 0.4));
    const edge = Math.max(Math.abs(x), Math.abs(z));
    c.lerp(moss, Math.max(smoothstep(23, 27.5, edge) * 0.75, smoothstep(0.18, 0.28, -mid) * 0.55)); // damp under the walls, and in hollows
    const r = Math.hypot(x - CENTER.x, z - CENTER.z);
    const bare = Math.max(1 - smoothstep(6, 13 + mid * 4, r), smoothstep(0.2, 0.3, mid + big * 0.5) * 0.8); // the fighting ground, bald spots
    c.lerp(earth, bare * 0.85);
    const track = pathAt(x, z);
    c.lerp(mud, track * 0.5);
    c.lerp(stone, smoothstep(0.05, 0.6, plat) * 0.9);                                 // platform ramps
    c.lerp(rubble, smoothstep(WALL + 0.5, WALL + 6, edge) * 0.7 + smoothstep(0.25, 0.5, 1 - n.y) * 0.5);
    const j = 1 + perlin.noise(x * 0.9, z * 0.9, 2.2) * 0.12 * (1 - smoothstep(WALL + 4, WALL + 16, edge)); // small-scale mottling
    c.multiplyScalar(j).lerp(vistaColor(x, z, y, n.y, far), smoothstep(WALL + 4, WALL + 16, edge)); // into the land beyond
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const map = groundDetail();
  map.repeat.set(size / 7, size / 7);
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, map });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------------------------------------------------------
// Model kit: every prop is a "proto" (a model normalised to stand centred on y = 0), placed many times and drawn as
// instanced meshes. Colliders come from each placement's footprint.
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

class Kit {
  constructor(colliders) {
    this.colliders = colliders;
    this.specs = new Map();  // proto name -> { file, node, scale, solid, shadow, surface, ground, list: [] }
  }
  def(name, file, node, opts = {}) {
    this.specs.set(name, { name, file, node, scale: 1, solid: true, shadow: true, surface: 'stone', ground: false, ...opts, list: [] });
  }
  // Layout happens before the models load, so it works on each proto's known size (filled in by `sizes`).
  place(name, x, z, o = {}) {
    const P = this.specs.get(name);
    if (!P) throw new Error('no proto ' + name);
    const s = typeof o.s === 'number' ? [o.s, o.s, o.s] : (o.s ?? [1, 1, 1]);
    const yaw = o.yaw ?? 0;
    _e.set(o.rx ?? 0, yaw, o.rz ?? 0, 'YXZ');
    _q.setFromEuler(_e);
    const size = P.size;
    // box of the placed (rotated, scaled) model around its base point
    const box = new THREE.Box3(new THREE.Vector3(-size.x / 2 * s[0], 0, -size.z / 2 * s[2]), new THREE.Vector3(size.x / 2 * s[0], size.y * s[1], size.z / 2 * s[2]));
    const rbox = box.clone().applyMatrix4(_m.makeRotationFromQuaternion(_q));
    let y = o.y;
    if (y == null) {
      // sit on the lowest ground under the footprint (sunk a little so nothing floats)
      let g = heightAt(x, z);
      for (const [cx, cz] of [[rbox.min.x, rbox.min.z], [rbox.max.x, rbox.min.z], [rbox.min.x, rbox.max.z], [rbox.max.x, rbox.max.z]]) g = Math.min(g, heightAt(x + cx * 0.8, z + cz * 0.8));
      y = g - rbox.min.y - (o.sink ?? 0.08) + (o.lift ?? 0);
    }
    const m = new THREE.Matrix4().compose(_v.set(x, y, z), _q, _s.set(s[0], s[1], s[2]));
    P.list.push(m);
    if (o.collide === false || (!P.solid && !o.collide)) return m;
    if (typeof o.collide === 'function') { o.collide(this, m); return m; }
    this.trace(P, m);
    return m;
  }

  // Colliders from the model's real shape: whatever of it stands between ankle and head height over the ground is
  // rasterised onto a fine grid (hollow insides filled), then covered with as few circles as it takes. So an arch
  // blocks only at its legs, a tree at its trunk and low boughs, a fallen statue along its actual body.
  trace(P, m) {
    const CELL = 0.25, LO = 0.2, HI = 1.9;
    const cells = new Set(), M = new THREE.Matrix4();
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
    const ox = m.elements[12], oz = m.elements[14];
    for (const part of P.parts) {
      M.multiplyMatrices(m, part.m);
      const pos = part.geo.attributes.position, idx = part.geo.index;
      const n = idx ? idx.count : pos.count;
      for (let t = 0; t < n; t += 3) {
        const i0 = idx ? idx.getX(t) : t, i1 = idx ? idx.getX(t + 1) : t + 1, i2 = idx ? idx.getX(t + 2) : t + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(M); b.fromBufferAttribute(pos, i1).applyMatrix4(M); c.fromBufferAttribute(pos, i2).applyMatrix4(M);
        const g = heightAt((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3);
        if (Math.max(a.y, b.y, c.y) < g + LO || Math.min(a.y, b.y, c.y) > g + HI) continue;
        const k = Math.min(40, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / (CELL * 0.7)));
        for (let i = 0; i <= k; i++) for (let j = 0; j <= k - i; j++) {
          p.copy(a).addScaledVector(_v.subVectors(b, a), i / k).addScaledVector(_s.subVectors(c, a), j / k);
          if (p.y < g + LO || p.y > g + HI) continue;
          cells.add(Math.round((p.x - ox) / CELL) + ',' + Math.round((p.z - oz) / CELL));
        }
      }
    }
    if (!cells.size) return;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const key of cells) { const [i, j] = key.split(',').map(Number); x0 = Math.min(x0, i); x1 = Math.max(x1, i); z0 = Math.min(z0, j); z1 = Math.max(z1, j); }
    x0 -= 1; z0 -= 1; x1 += 1; z1 += 1;
    const W = x1 - x0 + 1, H = z1 - z0 + 1, occ = new Uint8Array(W * H);
    for (const key of cells) { const [i, j] = key.split(',').map(Number); occ[(j - z0) * W + (i - x0)] = 1; }
    // fill hollow insides: anything the outside can't reach is solid
    const seen = new Uint8Array(W * H), stack = [0];
    seen[0] = 1;
    while (stack.length) {
      const q = stack.pop(), qx = q % W, qz = (q / W) | 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = qx + dx, nz = qz + dz;
        if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
        const ni = nz * W + nx;
        if (!seen[ni] && !occ[ni]) { seen[ni] = 1; stack.push(ni); }
      }
    }
    for (let i = 0; i < W * H; i++) if (!seen[i]) occ[i] = 1;
    // distance (in cells) to the nearest free cell, two-pass chamfer
    const D = new Float32Array(W * H);
    for (let i = 0; i < W * H; i++) D[i] = occ[i] ? 1e9 : 0;
    const relax = (i, nx, nz, w) => { if (nx >= 0 && nz >= 0 && nx < W && nz < H) D[i] = Math.min(D[i], D[nz * W + nx] + w); };
    for (let z = 0; z < H; z++) for (let x = 0; x < W; x++) { const i = z * W + x; if (!D[i]) continue; relax(i, x - 1, z, 1); relax(i, x, z - 1, 1); relax(i, x - 1, z - 1, 1.414); relax(i, x + 1, z - 1, 1.414); }
    for (let z = H - 1; z >= 0; z--) for (let x = W - 1; x >= 0; x--) { const i = z * W + x; if (!D[i]) continue; relax(i, x + 1, z, 1); relax(i, x, z + 1, 1); relax(i, x + 1, z + 1, 1.414); relax(i, x - 1, z + 1, 1.414); }
    // biggest circles first; a cell counts as covered a little outside a circle (bodies have their own radius)
    const order = [];
    for (let i = 0; i < W * H; i++) if (occ[i]) order.push(i);
    order.sort((i, j) => D[j] - D[i]);
    const covered = new Uint8Array(W * H);
    for (const i of order) {
      if (covered[i]) continue;
      const cx = i % W, cz = (i / W) | 0;
      const r = THREE.MathUtils.clamp((D[i] - 0.5) * CELL, 0.18, 1.3);
      this.colliders.push({ x: ox + (cx + x0) * CELL, z: oz + (cz + z0) * CELL, r });
      const rc = Math.ceil((r + 0.3) / CELL);
      for (let dz = -rc; dz <= rc; dz++) for (let dx = -rc; dx <= rc; dx++) {
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
        if (Math.hypot(dx, dz) * CELL <= r + 0.3) covered[nz * W + nx] = 1;
      }
    }
  }
  circle(x, z, r) { this.colliders.push({ x, z, r }); }

  // Instanced meshes for every proto that was placed. Far protos (the scenery beyond the walls) are split into
  // sectors around the courtyard so the ones out of view are culled, and never cast shadows or stop arrows.
  build(scene, targets, groundMats, wind) {
    const tuned = new Map();
    const tune = (mat, P) => {
      const key = mat.uuid + (P.ground ? ':ground' : '') + (P.sway ? ':sway' + P.sway : '');
      if (!tuned.has(key)) {
        const t = mat.clone();
        t.metalness = 0; t.roughness = Math.max(0.85, t.roughness ?? 1);
        if (t.map) t.map.anisotropy = 8;
        if (P.ground) groundMats.push(t);
        if (P.sway) addSway(t, P.sway, wind);
        tuned.set(key, t);
      }
      return tuned.get(key);
    };
    for (const P of this.specs.values()) {
      if (!P.list.length) continue;
      const groups = new Map();
      if (P.far) {
        for (const m of P.list) {
          const x = m.elements[12], z = m.elements[14];
          const key = Math.floor((Math.atan2(z, x) + Math.PI) / (Math.PI * 2) * 16) + (Math.hypot(x, z) > 260 ? 'f' : 'n');
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(m);
        }
      } else groups.set('all', P.list);
      for (const list of groups.values()) for (const part of P.parts) {
        const im = new THREE.InstancedMesh(part.geo, tune(part.mat, P), list.length);
        list.forEach((m, i) => im.setMatrixAt(i, _m.multiplyMatrices(m, part.m)));
        if (P.vary) { // tuft to tuft colour: a little lighter / darker, greener / yellower
          const col = new THREE.Color(), rnd = mulberry32(P.name.length * 131);
          for (let i = 0; i < list.length; i++) {
            const l = 1 - P.vary / 2 + rnd() * P.vary, w = (rnd() - 0.5) * P.vary;
            im.setColorAt(i, col.setRGB(l * (1 + w * 0.6), l, l * (1 - w * 0.5)));
          }
        }
        im.instanceMatrix.needsUpdate = true;
        im.computeBoundingSphere();
        im.castShadow = P.shadow; im.receiveShadow = !P.far;
        im.userData.surface = P.surface;
        scene.add(im);
        if (P.solid) targets.push(im);
      }
    }
  }
}

// Wind: plants lean and shiver, more toward their tips (height above the instance's base), in slow gusts.
function addSway(mat, amount, wind) {
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uWind = wind;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWind;')
      .replace('#include <project_vertex>', `
        vec4 mvPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
        vec3 swayBase = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #else
        vec3 swayBase = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        #endif
        vec4 swayW = modelMatrix * mvPosition;
        float swayH = max(0.0, swayW.y - swayBase.y);
        float gust = 0.6 + 0.4 * sin(uWind * 0.35 + swayBase.x * 0.05 + swayBase.z * 0.04);
        float sw = (sin(uWind * 1.7 + swayBase.x * 0.45 + swayBase.z * 0.3) * 0.7 + sin(uWind * 3.3 + swayBase.x * 1.7) * 0.3) * gust;
        swayW.xz += vec2(0.8, 0.45) * sw * swayH * swayH * ${amount.toFixed(3)};
        mvPosition = viewMatrix * swayW;
        gl_Position = projectionMatrix * mvPosition;`);
  };
  mat.customProgramCacheKey = () => 'sway' + amount;
}

// A model's meshes with their transforms baked relative to a normalised frame: centred in x/z, base on y = 0,
// scaled by `scale`. Returns parts [{geo, mat, m}] (multi-material meshes come apart into one part per material).
function protoParts(node, norm) {
  const parts = [];
  node.traverse((o) => { if (o.isMesh) parts.push({ geo: o.geometry, mat: o.material, m: o.matrixWorld.clone() }); });
  for (const p of parts) p.m.premultiply(norm);
  return parts;
}
function protoFrame(node, scale) {
  const box = new THREE.Box3(), tmp = new THREE.Box3();
  node.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry.computeBoundingBox();
    box.union(tmp.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld));
  });
  const c = box.getCenter(new THREE.Vector3());
  const norm = new THREE.Matrix4().makeScale(scale, scale, scale).multiply(new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z));
  return { norm, size: box.getSize(new THREE.Vector3()).multiplyScalar(scale) };
}

// ---------------------------------------------------------------------------------------------------------------
// Every model the courtyard uses: name -> file (+ node inside the ruins pack), scale, and how it behaves.
const R = 'ruins.glb';
function defineKit(kit) {
  const ruins = (name, node, scale = K, o = {}) => kit.def(name, R, node ?? name, { scale, ...o });
  for (const n of ['Wall', 'Wall_Broken', 'Wall_Hole', 'Wall_Overgrown', 'Wall_Half', 'Wall_Double_Broken', 'Wall_Double_Hole',
    'Window_Bars_Overgrown', 'Window_Bars', 'Window_Open', 'Window_Open_Double', 'Window_Bars_Double_Overgrown',
    'Wall_ArchRound_Broken', 'Wall_ArchRound_Overgrown', 'Wall_ArchRound_Overgrown_Broken', 'Wall_ArchGothic', 'Wall_ArchRound',
    'Arch_Round', 'Arch_Gothic', 'Arch_Round_RoundColumn', 'Arch_Gothic_RoundColumn',
    'Column_Round', 'Column_Square', 'Column_Round_Short', 'Column_BridgeSupport', 'Support_Tall', 'Support_Center',
    'Bricks', 'Stairs', 'Curve_1_Overgrown', 'Rail_Straight', 'Rail_Divider', 'Statue_Stag', 'Statue_Fox']) ruins(n);
  ruins('Doors_GothicArch_Covered', null, K, { surface: 'wood' });
  ruins('Flag_Wall2', null, K, { solid: false, surface: 'wood' });
  ruins('Brick', null, K, { solid: false });
  ruins('Pot1_Broken', null, 1.2, { solid: false });
  ruins('Pot2_Broken', null, 1.2, { solid: false });
  ruins('Skull', null, 0.8, { solid: false, surface: 'wood' });
  for (const n of ['Floor_Squares', 'Floor_Diamond', 'Floor_SquareLarge', 'Floor_Standard_Half']) ruins(n, null, 1, { solid: false, ground: true, shadow: false });
  for (const n of ['DeadTree_1', 'DeadTree_3']) ruins(n, null, 1.9, { surface: 'wood' });
  ruins('Tree_3', null, 2, { surface: 'wood' });
  for (const n of ['Bush_2x1', 'Bush_1x1', 'Bush_Round', 'Bush_Large']) ruins(n, null, 1.1, { solid: false, surface: 'straw', sway: 0.03, vary: 0.25 });
  ruins('Grass', null, 0.55, { solid: false, shadow: false, surface: 'straw', sway: 0.35, vary: 0.35 });
  // Stylized Nature kit
  kit.def('rockA', 'rockM1.glb', null, { scale: 1, surface: 'stone' });
  kit.def('rockB', 'rockM2.glb', null, { scale: 1, surface: 'stone' });
  kit.def('rockC', 'rockM3.glb', null, { scale: 1, surface: 'stone' });
  kit.def('paveSq', 'pathSqW.glb', null, { scale: 1, solid: false, ground: true, shadow: false });
  kit.def('paveRd', 'pathRdW.glb', null, { scale: 1, solid: false, ground: true, shadow: false });
  kit.def('pebble', 'pebble.glb', null, { scale: 1, solid: false, shadow: false });
  kit.def('wisp', 'grassWispy.glb', null, { scale: 0.6, solid: false, shadow: false, surface: 'straw', sway: 0.3, vary: 0.35 });
  kit.def('clover', 'clover.glb', null, { scale: 0.45, solid: false, shadow: false, surface: 'straw', sway: 0.15, vary: 0.3 });
  kit.def('fern', 'fern.glb', null, { scale: 0.22, solid: false, shadow: false, surface: 'straw', sway: 0.12, vary: 0.25 });
  kit.def('deadTree', 'dead3.glb', null, { scale: 0.75, surface: 'wood' });
  kit.def('horseStatue', 'horse.glb', null, { scale: 1, surface: 'stone' }); // the horse on its pedestal
  // beyond the walls (scenery only: no colliders, shadows or hits)
  const far = { solid: false, shadow: false, far: true };
  ruins('farTree1', 'Tree_1', 1, { ...far, vary: 0.3 });
  ruins('farTree2', 'Tree_2', 1, { ...far, vary: 0.3 });
  ruins('farTree3', 'Tree_3', 1, { ...far, vary: 0.3 });
  ruins('farDead', 'DeadTree_2', 1, far);
  for (const n of ['Support_Tall', 'Wall_Broken', 'Wall_Double_Broken', 'Arch_Gothic', 'Column_Round', 'Window_Open_Double']) ruins('far_' + n, n, K * 2, far);
}

// ---------------------------------------------------------------------------------------------------------------
// The layout. x right, z toward the camera at spawn (the palace front is north, at -z).
function layout(kit) {
  const rnd = mulberry32(2024);
  const ri = (a, b) => a + rnd() * (b - a);
  const W = (n) => kit.specs.get(n).size.x; // width of a wall piece (they all run along local x)

  // ---- perimeter: a run of wall pieces along a side; '_' leaves a breach choked with rubble ----
  const rubbleHeap = (x, z, yaw, big = 1) => {
    kit.place('Bricks', x, z, { yaw: yaw + ri(-0.4, 0.4), s: big, sink: 0.15 });
    kit.place(['rockA', 'rockB', 'rockC'][(rnd() * 3) | 0], x + ri(-1.2, 1.2), z + ri(-1.2, 1.2), { yaw: ri(0, 6.3), s: ri(0.6, 0.9) * big, sink: 0.3 });
    for (let i = 0; i < 3; i++) kit.place('Brick', x + ri(-2, 2), z + ri(-2, 2), { yaw: ri(0, 6.3), rx: ri(-0.3, 0.3), sink: 0.05 });
  };
  const run = (ax, az, bx, bz, seq, o = {}) => {
    const len = Math.hypot(bx - ax, bz - az), ux = (bx - ax) / len, uz = (bz - az) / len;
    const yaw = Math.atan2(-uz, ux);
    let t = 0, i = 0;
    while (t < len - 0.4) {
      const token = seq[i++ % seq.length], name = token === 'Gate' ? 'Wall_ArchGothic' : token;
      const w = name === '_' ? 2 * K : W(name);
      const tm = Math.min(t + w / 2, len - w / 2), x = ax + ux * tm, z = az + uz * tm;
      // the walls themselves need no colliders: confine() keeps everyone inside, and blades / arrows hit the meshes
      if (name === '_') {
        const k = (WALL - 0.7) / WALL; // heap the rubble just inside the breach
        rubbleHeap(Math.abs(x) > WALL - 0.5 ? x * k : x, Math.abs(z) > WALL - 0.5 ? z * k : z, yaw);
      } else {
        kit.place(name, x, z, { yaw, sink: 0.12, collide: false });
        if (token === 'Gate') kit.place('Doors_GothicArch_Covered', x, z, { yaw, sink: 0.05, collide: false }); // sealed
        // a second storey on some of the palace front
        if (o.upper && kit.specs.get(name).size.y < 2.2 * K && rnd() < o.upper) {
          const up = ['Wall_Broken', 'Window_Open', 'Window_Bars', 'Wall_Double_Broken', 'Wall_Hole'][(rnd() * 5) | 0];
          kit.place(up, x, z, { yaw, lift: kit.specs.get(name).size.y - 0.04, sink: 0.12, collide: false });
        }
      }
      t += w;
      if (o.piers && i % o.piers === 0 && t < len - 1) kit.place(o.pier ?? 'Column_Square', ax + ux * t, az + uz * t, { yaw, sink: 0.1, s: o.pierS ?? 1, collide: false });
    }
  };
  // North: the palace front, two storeys in places, a sealed gate in the middle.
  run(-WALL, -WALL, WALL, -WALL, ['Wall', 'Window_Open_Double', 'Wall_Hole', 'Wall_Broken', 'Wall_ArchGothic', 'Window_Bars_Double_Overgrown',
    'Wall', 'Gate', 'Wall', 'Window_Open_Double', 'Wall_Overgrown', '_', 'Wall_Double_Broken', 'Wall_ArchRound_Overgrown'],
  { upper: 0.6, piers: 2, pier: 'Column_BridgeSupport', pierS: 1.08 });
  // West and east: older curtain walls, broken.
  run(-WALL, -WALL, -WALL, WALL, ['Wall', 'Wall_Broken', 'Wall_Overgrown', 'Window_Bars_Overgrown', 'Wall_ArchRound_Broken', 'Wall_Double_Broken',
    '_', 'Wall_Hole', 'Wall', 'Wall_Broken', 'Wall_ArchRound_Overgrown_Broken', 'Wall_Double_Broken', 'Wall_Overgrown', 'Wall', 'Window_Bars'], { piers: 3 });
  run(WALL, WALL, WALL, -WALL, ['Wall_Overgrown', 'Wall', 'Wall_Double_Broken', 'Wall_Broken', 'Wall_ArchRound_Overgrown', 'Window_Bars_Overgrown',
    'Wall_Hole', '_', 'Wall_Double_Broken', 'Wall', 'Wall_ArchRound_Broken', 'Wall_Broken', 'Wall', 'Window_Bars_Overgrown', 'Wall_Half'], { piers: 3 });
  // South (behind the camera at spawn): mostly fallen, so it never blocks the view.
  run(WALL, WALL, -WALL, WALL, ['Wall_Double_Broken', 'Wall_Broken', '_', 'Wall_Double_Broken', 'Wall_Double_Hole', 'Wall_Broken', 'Wall_Double_Broken',
    '_', 'Wall_Double_Broken', 'Wall_Broken', 'Wall_Double_Broken', 'Wall_Double_Hole', '_', 'Wall_Broken', 'Wall_Double_Broken', 'Wall_Double_Broken'], {});
  for (const [x, z] of [[-WALL, -WALL], [WALL, -WALL], [-WALL, WALL], [WALL, WALL]]) kit.place('Support_Tall', x, z, { yaw: x * z > 0 ? 0 : Math.PI / 2, s: 1.2, sink: 0.1, collide: false });
  // tattered banners on the palace front
  for (const x of [-13.6, 13.6]) kit.place('Flag_Wall2', x, -WALL + 0.45, { lift: 2.3, sink: 0 });

  // ---- beyond the walls: the collapsed palace (north) and dead woods, as silhouettes ----
  run(-16, -35, 16, -35, ['Window_Open_Double', 'Wall_ArchGothic', 'Window_Bars_Double_Overgrown', '_', 'Window_Open_Double', 'Wall_ArchRound_Overgrown',
    'Window_Open_Double', 'Wall_ArchGothic'], { upper: 0.9, piers: 2, pier: 'Support_Tall', pierS: 1.3 });
  const far = { collide: false };
  kit.place('Support_Center', -21, -39, { ...far, s: 1.4, sink: 0.2 });
  kit.place('Support_Center', 22, -40, { ...far, s: 1.5, yaw: 0.2, sink: 0.2 });
  kit.place('Arch_Gothic_RoundColumn', 0, -41, { ...far, s: 1.6, sink: 0.2 });
  kit.place('Column_Round', -9, -39, { ...far, s: 1.3, sink: 0.2 });
  kit.place('Column_Round', 9, -40, { ...far, s: 1.3, sink: 0.2 });
  kit.place('Column_Round', 14, -37.5, { ...far, rz: Math.PI / 2, yaw: 0.4, sink: 0.25 });
  for (const [x, z, s] of [[-40, -20, 1], [-38, 8, 1.15], [-42, 26, 0.9], [40, -26, 1.1], [39, 14, 0.95], [-26, 42, 1], [6, 41, 1.15], [30, 40, 0.9], [-36, -38, 1], [37, -40, 1.05]]) {
    kit.place('deadTree', x, z, { yaw: ri(0, 6.3), s, sink: 0.3, collide: false });
  }
  for (let i = 0; i < 26; i++) {
    const side = i % 4, a = ri(-WALL - 6, WALL + 6), d = WALL + ri(3, 10);
    const [x, z] = side === 0 ? [a, -d - 4] : side === 1 ? [a, d] : side === 2 ? [-d, a] : [d, a];
    kit.place(['rockA', 'rockB', 'rockC'][i % 3], x, z, { yaw: ri(0, 6.3), s: ri(1.1, 2.2), sink: 0.4, collide: false });
  }

  // ---- platforms: tiled tops, broken in places ----
  const tiles = ['Floor_Squares', 'Floor_SquareLarge', 'Floor_Diamond', 'Floor_Squares', 'Floor_Standard_Half'];
  for (const p of PLATFORMS) {
    const nx = Math.max(1, Math.round(p.w / 2)), nz = Math.max(1, Math.round(p.d / 2));
    const sx = p.w / nx / 2, sz = p.d / nz / 2, c = Math.cos(p.rot), s = Math.sin(p.rot);
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
      if (rnd() < 0.12) continue; // a missing slab: bare stone shows
      const lx = (i + 0.5) * sx * 2 - p.w / 2, lz = (k + 0.5) * sz * 2 - p.d / 2;
      const x = p.x + lx * c + lz * s, z = p.z - lx * s + lz * c;
      kit.place(tiles[(rnd() * tiles.length) | 0], x, z, { yaw: -p.rot + ((rnd() * 4) | 0) * Math.PI / 2, s: [sx * 1.01, 1, sz * 1.01], y: p.h - 0.115, collide: false });
    }
  }
  // steps and a broken balustrade framing the platforms
  kit.place('Stairs', -18.5 + 0.5, -16 + 3 + 1.0, { yaw: Math.PI, s: [1.1, 0.42, 0.75], sink: 0.02, collide: false });
  kit.place('Rail_Straight', -22.6, -16.4, { yaw: Math.PI / 2 + 0.12, s: 1.0, sink: 0.05 });
  kit.place('Rail_Divider', -22.4, -18.9, { sink: 0.05 });
  kit.place('Rail_Straight', 22.6, 8.5, { yaw: Math.PI / 2, s: 1.0, sink: 0.05 });
  kit.place('Stairs', 16.0, 6.5, { yaw: -Math.PI / 2, s: [1.3, 0.55, 0.9], sink: 0.02, collide: false });

  // ---- the great statues, still standing on their pedestals ----
  kit.place('Statue_Stag', -18.5, -16, { yaw: Math.PI / 2 - 0.12, s: 1.25, sink: 0.1 });   // on the west dais
  kit.place('Statue_Fox', 11, 16.5, { yaw: 2.08, s: 1.3, sink: 0.1 });                    // side-on to the courtyard
  kit.place('horseStatue', 19.7, 6.5, { yaw: -Math.PI / 2, s: 2.1, sink: 0.05 });          // on the monument, facing in

  // ---- colonnade (west) and lone columns ----
  kit.place('Column_Round', -23.5, -5, { sink: 0.1 });
  kit.place('Column_Round_Short', -23.5, 1.5, { s: [K / 1.7 * 1.4, 1, K / 1.7 * 1.4], sink: 0.1 });
  kit.place('Column_Round', -23.5, 8, { sink: 0.1 });
  kit.place('Column_Round_Short', -23.5, 14.5, { s: [1.4, 0.8, 1.4], sink: 0.1 });
  kit.place('Column_Round', -19.8, 4.2, { rz: Math.PI / 2, yaw: 1.15, sink: 0.22 });                 // fallen across
  kit.place('Column_Round', 24.5, -13, { sink: 0.1 });
  kit.place('Column_Round_Short', 24.5, 19, { s: [1.4, 1, 1.4], sink: 0.1 });
  kit.place('Column_Round', 20.5, 21.5, { rz: Math.PI / 2, yaw: -0.5, sink: 0.22 });

  // ---- archways ----
  kit.place('Arch_Round_RoundColumn', -7, 20.5, { y: 0.4 - 0.05 });           // on the south terrace
  kit.place('Arch_Gothic', 22.5, -6, { yaw: Math.PI / 2, sink: 0.1 });
  kit.place('Wall_ArchRound_Broken', -13.5, 4, { yaw: 0.45, sink: 0.12 });

  // ---- low broken walls: cover ----
  kit.place('Wall_Double_Broken', 7.5, -14.5, { yaw: 0.25, s: [1, 0.75, 1], sink: 0.1 });
  kit.place('Wall_Double_Broken', 10.8, -15.3, { yaw: 0.25, s: [1, 0.55, 1], sink: 0.1 });
  kit.place('Wall_Broken', -16, -6.5, { yaw: Math.PI / 2, sink: 0.12 });
  kit.place('Wall_Half', -16, -9.4, { yaw: Math.PI / 2, sink: 0.12 });
  kit.place('Curve_1_Overgrown', 4, 22, { yaw: Math.PI, sink: 0.12 });

  // ---- rubble ----
  rubbleHeap(4.5, -22.5, 0.3, 1.1);
  rubbleHeap(-22.5, 22.5, 1.2, 1.15);
  rubbleHeap(23, 24, 2.1, 1.2);
  rubbleHeap(-24, -24, 0.7, 1);
  rubbleHeap(23.5, -24, 2.5, 0.9);
  kit.place('rockA', -2, 24.5, { yaw: 1, s: 0.8, sink: 0.35 });
  kit.place('rockC', 25, 2.5, { yaw: 2.4, s: 0.85, sink: 0.3 });
  kit.place('rockB', -25.2, -12, { yaw: 0.3, s: 0.75, sink: 0.3 });
  for (let i = 0; i < 14; i++) { // loose blocks and potsherds strewn about
    const a = ri(0, 6.3), r = ri(9, 24), x = Math.cos(a) * r, z = Math.sin(a) * r;
    kit.place(i % 5 === 0 ? 'Pot1_Broken' : i % 7 === 0 ? 'Pot2_Broken' : 'Brick', x, z, { yaw: ri(0, 6.3), rx: ri(-0.25, 0.25), sink: 0.04 });
  }
  for (const [x, z] of [[-10.8, -13], [13.5, 13.2], [-20, 18]]) kit.place('Skull', x, z, { yaw: ri(0, 6.3), sink: 0.03 });

  // ---- old paving in the courtyard: worn flagstones, mostly gone ----
  for (let i = 0; i < 40; i++) {
    const a = ri(0, 6.3), r = Math.sqrt(rnd()) * 13, x = CENTER.x + Math.cos(a) * r, z = CENTER.z + Math.sin(a) * r;
    if (fbm(x * 0.18, z * 0.18, 2, 3.3) < -0.05) continue;
    kit.place(rnd() < 0.7 ? 'paveSq' : 'paveRd', x, z, { yaw: ((rnd() * 4) | 0) * Math.PI / 2 + ri(-0.06, 0.06), s: [ri(0.9, 1.1), 0.5, ri(0.9, 1.1)], y: heightAt(x, z) - 0.06 });
  }
  for (let i = 0; i < 60; i++) {
    const a = ri(0, 6.3), r = ri(2, 20), x = CENTER.x + Math.cos(a) * r, z = CENTER.z + Math.sin(a) * r;
    kit.place('pebble', x, z, { yaw: ri(0, 6.3), s: ri(0.6, 1.4), sink: 0.03 });
  }

  // ---- trees and overgrowth ----
  kit.place('DeadTree_3', -16.5, 11.5, { yaw: 0.8, sink: 0.1 });
  kit.place('DeadTree_1', 21, -22.5, { yaw: 2.2, sink: 0.1 });
  kit.place('DeadTree_3', 18.5, 24.5, { yaw: 4.1, s: 1.1, sink: 0.1 });
  kit.place('Tree_3', -24.5, 19.5, { yaw: 1.3, sink: 0.1 });
  const bushes = ['Bush_2x1', 'Bush_1x1', 'Bush_Round', 'Bush_Large'];
  for (let i = 0; i < 26; i++) {
    const side = i % 4, a = ri(-26, 26), d = ri(25.6, 27.6);
    const [x, z] = side === 0 ? [a, -d] : side === 1 ? [a, d] : side === 2 ? [-d, a] : [d, a];
    kit.place(bushes[(rnd() * 4) | 0], x, z, { yaw: ri(0, 6.3), s: ri(0.8, 1.3), sink: 0.15 });
  }

  // ---- ground cover: grass tufts, thick under the walls, sparse on the trampled ground ----
  const blocked = (x, z, pad) => kit.colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + pad);
  let tufts = 0;
  for (let tries = 0; tufts < 2600 && tries < 20000; tries++) {
    const x = ri(-WALL + 0.5, WALL - 0.5), z = ri(-WALL + 0.5, WALL - 0.5);
    const edge = Math.max(Math.abs(x), Math.abs(z)), r = Math.hypot(x - CENTER.x, z - CENTER.z);
    const clump = smoothstep(-0.05, 0.25, fbm(x * 0.16, z * 0.16, 2, 2.2));     // grows in clumps
    const want = (0.15 + smoothstep(18, 27, edge) * 0.7 + smoothstep(9, 16, r) * 0.3) * (0.25 + clump)
      - platformAt(x, z) * 0.9 - pathAt(x, z) * 0.8;
    if (rnd() > want || blocked(x, z, 0.1)) continue;
    const roll = rnd();
    const kind = roll < 0.7 ? 'Grass' : roll < 0.88 ? 'wisp' : roll < 0.97 ? 'clover' : 'fern';
    kit.place(kind, x, z, { yaw: ri(0, 6.3), s: kind === 'fern' ? ri(0.8, 1.2) : ri(0.55, 1.2) * (0.8 + clump * 0.4), sink: 0.03 });
    tufts++;
  }

  // ---- beyond the hill: forests down the slopes and across the valley ----
  const treeH = { farTree1: 10, farTree2: 13, farTree3: 12, farDead: 9 };
  scatterForest(heightAt, rnd, (kind, x, z, s, yaw) => kit.place(kind, x, z, { yaw, s: s * treeH[kind] / kit.specs.get(kind).size.y, sink: 0.4, collide: false }));
  // ---- and on two far hilltops, what is left of the kingdom's watchtowers ----
  for (const [a0, a1] of [[0.35, 1.1], [-2.6, -1.9]]) {
    let best = null;
    for (let i = 0; i < 400; i++) {
      const a = ri(a0, a1), r = ri(300, 620), x = Math.sin(a) * r, z = -Math.cos(a) * r, y = heightAt(x, z);
      if (!best || y > best.y) best = { x, z, y };
    }
    const { x, z } = best, yaw = Math.atan2(x, z);
    kit.place('far_Support_Tall', x, z, { yaw, s: 1.2, sink: 1 });
    kit.place('far_Window_Open_Double', x + Math.cos(yaw) * 9, z - Math.sin(yaw) * 9, { yaw, sink: 1 });
    kit.place('far_Wall_Double_Broken', x - Math.cos(yaw) * 8, z + Math.sin(yaw) * 8, { yaw: yaw + 0.2, sink: 1 });
    kit.place('far_Arch_Gothic', x + Math.sin(yaw) * 10, z + Math.cos(yaw) * 10, { yaw: yaw + Math.PI / 2, sink: 1 });
    kit.place('far_Column_Round', x - Math.sin(yaw) * 9, z - Math.cos(yaw) * 9, { sink: 1 });
    kit.place('far_Wall_Broken', x + Math.sin(yaw + 1) * 12, z + Math.cos(yaw + 1) * 12, { yaw: yaw + 1.3, sink: 1 });
  }
}

export function createWorld(scene, renderer) {
  const colliders = [];      // {x, z, r} circles nothing can walk through
  const arrowTargets = [];   // meshes arrows / blades / blood can hit (the ground is handled by heightAt)
  const groundMaterials = []; // walkable surfaces the ground blood paints onto (the terrain, then the floor tiles)

  // --- Sky & light: overcast, a low warm sun breaking through ---
  const sky = new Sky();
  sky.scale.setScalar(4500);
  const su = sky.material.uniforms;
  su.turbidity.value = 14; su.rayleigh.value = 0.55; su.mieCoefficient.value = 0.012; su.mieDirectionalG.value = 0.88;
  const sunDir = SUN_DIR;
  su.sunPosition.value.copy(sunDir);
  dressSky(sky); // clouds, and a horizon that melts into the haze
  scene.add(sky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(sky.clone());
  scene.environment = pmrem.fromScene(envScene, 0.04).texture;
  scene.environmentIntensity = 0.35;

  const hemi = new THREE.HemisphereLight(0xb9c2cc, 0x4d4638, 1.0);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffd9a8, 2.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const sc = sun.shadow.camera; sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 250;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  scene.fog = new THREE.FogExp2(0x9a9a94, HAZE.density); // height haze, coloured per view direction (vista.js)

  // --- Ground ---
  const terrain = buildTerrain();
  scene.add(terrain);
  groundMaterials.push(terrain.material);
  scene.add(buildVista(heightAt, terrain.material.map, 65)); // the land beyond, out to the mountains

  // --- The courtyard: Quaternius models. Loaded, measured, laid out, then instanced (main awaits `ready`). ---
  const wind = { value: 0 };
  const ready = (async () => {
    const kit = new Kit(colliders);
    defineKit(kit);
    const loader = new GLTFLoader(), packs = new Map();
    const pack = (f) => {
      if (!packs.has(f)) packs.set(f, loader.loadAsync(MODELS + f).then((g) => { g.scene.updateMatrixWorld(true); return g.scene; }));
      return packs.get(f);
    };
    await Promise.all([...kit.specs.values()].map(async (P) => {
      const root = await pack(P.file);
      P.node = P.node ? root.getObjectByName(P.node) : root;
      if (!P.node) throw new Error('world: missing model ' + P.name);
      const f = protoFrame(P.node, P.scale);
      P.base = f.norm; P.size = f.size; P.parts = protoParts(P.node, P.base);
    }));
    layout(kit);
    kit.build(scene, arrowTargets, groundMaterials, wind);
  })();

  return {
    heightAt, confine, outside, colliders, arrowTargets, dummies: [], sun, terrain, renderer, groundMaterials, ready,
    bounds: { half: ARENA_HALF },
    update(dt, time, focus) {
      wind.value = time;
      su.uTime.value = time;
      // keep the shadow frustum centred on the player
      sun.position.copy(focus).addScaledVector(sunDir, 120);
      sun.target.position.copy(focus);
    },
  };
}
