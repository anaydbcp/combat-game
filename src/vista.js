// Beyond the walls. The palace stands on a hilltop: past a low rubble bank the land falls away into a wooded valley
// with lakes and rolling hills, ringed by mountains (tallest to the north, behind the palace, toward the low sun).
// Everything fades into a haze whose colour is computed per view direction, and the sky fades into the very same
// haze at the horizon, so the world never visibly ends. The ground, water, haze and clouds are generated; every
// object out there (trees, the far ruins) is a Quaternius model placed by world.js.
import * as THREE from 'three';
import { ImprovedNoise } from 'three/examples/jsm/math/ImprovedNoise.js';

export const SUN_DIR = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(64), THREE.MathUtils.degToRad(212));
export const WATER = -74;          // lake level in the valley (only its deepest hollows hold water)
// Height fog: density at the valley floor (HAZE.base), thinning with altitude, so far peaks stand out of it.
export const HAZE = { density: 0.003, base: -64, falloff: 1 / 110 };

const perlin = new ImprovedNoise();
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function fbm(x, z, octaves, seed) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * perlin.noise(x * freq, z * freq, seed + i * 13.1);
    norm += amp; amp *= 0.5; freq *= 2.03;
  }
  return sum / norm;
}
// Ridged noise for mountain crests: sharp ridges, each octave weighted by the one above it.
function ridged(x, z, octaves, seed) {
  let amp = 1, freq = 1, sum = 0, norm = 0, prev = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(perlin.noise(x * freq, z * freq, seed + i * 7.3) * 1.6);
    n = Math.max(0, n); n *= n;
    sum += n * amp * prev; prev = n;
    norm += amp; amp *= 0.5; freq *= 2.1;
  }
  return sum / norm;
}

// Height added outside the courtyard walls (0 inside). `wall` is the perimeter wall's distance from the centre.
export function outerLand(x, z, wall) {
  const ax = Math.abs(x), az = Math.abs(z), m = Math.max(ax, az);
  if (m <= wall) return 0;
  const rs = Math.sqrt(Math.sqrt(ax ** 4 + az ** 4)); // a rounded square: the hilltop follows the walls
  let h = smoothstep(wall + 0.5, wall + 5, m) * 1.6 * (1 - smoothstep(44, 58, rs)); // rubble banked against the walls
  h += fbm(x * 0.02, z * 0.02, 2, 4.4) * 1.4 * smoothstep(wall, wall + 15, m);
  // the brow of the hill, then the long slope down to the valley
  h -= 64 * Math.pow(smoothstep(46, 250, rs), 1.15);
  if (rs < 110) return h;
  const r = Math.hypot(x, z);
  // the valley floor (lakes in its hollows) and rolling hills further out
  h += (fbm(x * 0.0035, z * 0.0035, 3, 6.1) * 34 + fbm(x * 0.012, z * 0.012, 2, 8.8) * 6) * smoothstep(110, 330, r);
  h += ridged(x * 0.0021, z * 0.0021, 3, 2.2) * 95 * smoothstep(320, 950, r);
  if (r < 950) return h;
  // the mountains: tallest in the north-west quarter, where the sun hangs low
  const a = Math.atan2(x, -z); // 0 = north (-z), negative = west
  const bias = 0.45 + 0.55 * (0.5 + 0.5 * Math.cos(a + 0.35));
  const mass = fbm(x * 0.0005, z * 0.0005, 2, 3.3);
  h += (ridged(x * 0.0008, z * 0.0008, 4, 9.9) * 520 + mass * 140 + 60) * smoothstep(1000, 2300, r) * bias;
  h += smoothstep(2100, 3400, r) * 200 * (0.6 + 0.4 * bias);
  return h;
}

// How thickly the land is wooded here (0..1), given its height.
export function forestAt(x, z, y) {
  if (y < WATER + 1.5) return 0;
  const rs = Math.sqrt(Math.sqrt(x ** 4 + z ** 4));
  return smoothstep(-0.02, 0.22, fbm(x * 0.006, z * 0.006, 3, 5.5) + fbm(x * 0.03, z * 0.03, 2, 1.9) * 0.12)
    * smoothstep(72, 95, rs) * (1 - smoothstep(110, 240, y));
}

const C = {
  grass: new THREE.Color(0x5f6c36), dry: new THREE.Color(0x857f48), forest: new THREE.Color(0x2c3a1f),
  rock: new THREE.Color(0x77736a), rockDark: new THREE.Color(0x58554f), snow: new THREE.Color(0xe6eaee),
  shore: new THREE.Color(0x6e6450), rubble: new THREE.Color(0x5f5a52),
};
// Ground colour out here (y = height, ny = how flat: the normal's y).
export function vistaColor(x, z, y, ny, out) {
  out.copy(C.grass).lerp(C.dry, smoothstep(0.02, 0.25, fbm(x * 0.008, z * 0.008, 2, 1.1)));
  out.lerp(C.forest, forestAt(x, z, y) * 0.9);
  out.lerp(C.rubble, 1 - smoothstep(48, 62, Math.sqrt(Math.sqrt(x ** 4 + z ** 4))));      // the hilltop by the walls
  out.lerp(C.rock, Math.max(smoothstep(0.82, 0.6, ny), smoothstep(160, 330, y) * 0.85)); // cliffs, then above the trees
  out.lerp(C.rockDark, smoothstep(0.6, 0.4, ny) * 0.6);
  const snowLine = 420 + perlin.noise(x * 0.004, z * 0.004, 3.3) * 90;
  out.lerp(C.snow, smoothstep(snowLine, snowLine + 70, y) * smoothstep(0.45, 0.7, ny));
  out.lerp(C.shore, (1 - smoothstep(WATER + 0.3, WATER + 2.2, y)) * 0.8);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Haze. Replaces three's fog: optical depth along the actual ray through height fog, coloured by view direction
// (warm and bright toward the sun, cool away from it). Mixed in output colour space, after tone mapping, exactly as
// three mixes its own fog, so the sky (patched below) can blend into the identical colour.
const v3 = (v) => `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;
const HAZE_FN = /* glsl */`
vec3 hazeColor(vec3 dir) {
  float s = max(dot(dir, ${v3(SUN_DIR)}), 0.0);
  vec3 c = mix(vec3(0.64, 0.71, 0.79), vec3(0.76, 0.79, 0.82), smoothstep(-0.2, 0.7, s));
  c = mix(c, vec3(0.95, 0.89, 0.78), pow(s, 12.0) * 0.6);
  return c;
}`;
THREE.ShaderChunk.fog_pars_vertex = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogView;
#endif`;
THREE.ShaderChunk.fog_vertex = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogView = mvPosition.xyz;
#endif`;
THREE.ShaderChunk.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogView;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  ${HAZE_FN}
#endif`;
THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  {
    vec3 fogOff = (vec4(vFogView, 0.0) * viewMatrix).xyz; // camera -> fragment, in world space
    float fogD = length(fogOff);
    vec3 fogDir = fogOff / max(fogD, 1e-4);
    #ifdef FOG_EXP2
      float fogT = ${HAZE.falloff.toFixed(6)} * fogOff.y;
      float fogI = abs(fogT) > 1e-3 ? (1.0 - exp(-fogT)) / fogT : 1.0;
      float fogOD = fogDensity * exp(-${HAZE.falloff.toFixed(6)} * (cameraPosition.y - (${HAZE.base.toFixed(1)}))) * fogD * fogI;
      float fogFactor = 1.0 - exp(-fogOD);
    #else
      float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #endif
    gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(fogDir), fogFactor);
  }
#endif`;

// Sky: soft drifting clouds, and the horizon dissolving into the haze. Call once on a three Sky before first render.
export function dressSky(sky) {
  const mat = sky.material;
  mat.uniforms.uTime = { value: 0 };
  mat.fragmentShader = mat.fragmentShader
    .replace('void main() {', /* glsl */`
      uniform float uTime;
      ${HAZE_FN}
      float cHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      float cNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x), mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      float cFbm(vec2 p) {
        float s = 0.0, a = 0.5;
        for (int i = 0; i < 5; i++) { s += a * cNoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
        return s;
      }
      void main() {`)
    .replace('#include <colorspace_fragment>', /* glsl */`#include <colorspace_fragment>
      {
        vec3 dir = direction;
        if (dir.y > 0.0) {
          vec2 p = dir.xz / (dir.y + 0.1) * 1.3 + vec2(uTime * 0.006, uTime * 0.0025);
          float n = cFbm(p);
          float cov = smoothstep(0.47, 0.78, n) * smoothstep(0.0, 0.2, dir.y);
          float lit = clamp((n - cFbm(p + ${v3(SUN_DIR)}.xz * 0.12)) * 4.0 + 0.55, 0.0, 1.0); // brighter on the sun side
          float sunS = max(dot(dir, ${v3(SUN_DIR)}), 0.0);
          vec3 cloud = mix(vec3(0.56, 0.59, 0.64), vec3(0.96, 0.93, 0.87), lit);
          cloud += vec3(1.0, 0.82, 0.6) * pow(sunS, 10.0) * 0.45 * (1.0 - smoothstep(0.5, 0.9, n)); // silver linings
          gl_FragColor.rgb = mix(gl_FragColor.rgb, cloud, cov * 0.88);
        }
        gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(dir), 1.0 - smoothstep(-0.02, 0.2, dir.y));
      }`);
  mat.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------------------------
// The land out to the mountains: a polar grid, fine near the walls and ever coarser outward. Whatever of it would fall
// inside the courtyard terrain's square is pulled out onto that square's edge, tucked a few cm under it, so the two
// meet without a seam (no depth offset: at grazing angles that pushes far land behind the lakes). `map` is the
// courtyard ground's detail texture (same world-space tiling), so the ground looks the same where they meet.
export function buildVista(heightAt, map, innerHalf) {
  const R0 = 64, R1 = 3600, RINGS = 130, SEG = 400;
  const n = (RINGS + 1) * SEG;
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), nor = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  const c = new THREE.Color(), nv = new THREE.Vector3();
  for (let i = 0; i <= RINGS; i++) {
    const ring = R0 * Math.pow(R1 / R0, i / RINGS);
    for (let j = 0; j < SEG; j++) {
      const a = (j / SEG) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a), k = i * SEG + j;
      const edge = (innerHalf - 0.3) / Math.max(Math.abs(ca), Math.abs(sa)); // the courtyard ground's square, this way
      const r = Math.max(ring, edge), x = ca * r, z = sa * r, e = Math.max(0.4, r * 0.012);
      const y = heightAt(x, z) - (ring <= edge ? 0.05 : 0);
      nv.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
      pos.set([x, y, z], k * 3);
      nor.set([nv.x, nv.y, nv.z], k * 3);
      vistaColor(x, z, y, nv.y, c);
      col.set([c.r, c.g, c.b], k * 3);
      uv.set([(x + innerHalf) / (innerHalf * 2), (innerHalf - z) / (innerHalf * 2)], k * 2);
    }
  }
  const idx = [];
  for (let i = 0; i < RINGS; i++) for (let j = 0; j < SEG; j++) {
    const a = i * SEG + j, b = i * SEG + (j + 1) % SEG, c2 = a + SEG, d = b + SEG;
    idx.push(a, b, c2, b, d, c2); // counter-clockwise seen from above
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0, map });
  const land = new THREE.Mesh(geo, mat);
  land.receiveShadow = true;

  // Lakes: one sheet of still water at WATER; it shows wherever the valley dips below it.
  const water = new THREE.Mesh(
    new THREE.CircleGeometry(R1, 96).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x3b5560, roughness: 0.12, metalness: 0.0, envMapIntensity: 1.6 }));
  water.position.y = WATER;
  const group = new THREE.Group();
  group.add(land, water);
  return group;
}

// Where the far forests stand: deterministic scatter over the valley slopes. Calls place(kind, x, z, scale, yaw).
export function scatterForest(heightAt, rnd, place) {
  const kinds = ['farTree1', 'farTree1', 'farTree1', 'farTree1', 'farTree3', 'farTree3', 'farTree2', 'farDead'];
  let n = 0;
  for (let tries = 0; n < 950 && tries < 40000; tries++) {
    const a = rnd() * Math.PI * 2, r = 70 + Math.pow(rnd(), 1.6) * 900;
    const x = Math.cos(a) * r, z = Math.sin(a) * r, y = heightAt(x, z);
    const e = 2;
    const ny = 2 * e / Math.hypot(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e));
    if (ny < 0.8 || rnd() > forestAt(x, z, y)) continue;
    place(kinds[(rnd() * kinds.length) | 0], x, z, 0.8 + rnd() * 0.5, rnd() * 6.3);
    n++;
  }
  return n;
}
