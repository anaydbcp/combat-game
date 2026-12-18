// Procedural world: sky, lighting, terrain, trees, rocks, ruins, grass, training targets.
// Everything here is generated in code — no downloaded assets.
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { ImprovedNoise } from 'three/examples/jsm/math/ImprovedNoise.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const WORLD_SIZE = 420;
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

function fbm(x, z, octaves = 5, seed = 1.7) {
  let amp = 1, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * perlin.noise(x * freq, z * freq, seed + i * 13.1);
    norm += amp; amp *= 0.5; freq *= 2.03;
  }
  return sum / norm;
}

export function heightAt(x, z) {
  const r = Math.hypot(x, z);
  const hills = fbm(x * 0.011, z * 0.011) * 22;
  const detail = fbm(x * 0.09, z * 0.09, 3, 5.3) * 0.35;
  const flatten = smoothstep(16, 70, r);          // flat-ish clearing around spawn
  const rim = Math.pow(smoothstep(110, 200, r), 1.6) * 45; // mountains enclose the map
  return hills * flatten + detail * (0.3 + flatten) + rim;
}

function normalAt(x, z, out = new THREE.Vector3()) {
  const e = 0.5;
  return out.set(heightAt(x - e, z) - heightAt(x + e, z), 2 * e, heightAt(x, z - e) - heightAt(x, z + e)).normalize();
}

function noiseTexture(size, repeat, base, variance) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const rnd = mulberry32(99);
  for (let i = 0; i < size * size; i++) {
    const x = i % size, y = (i / size) | 0;
    const n = perlin.noise(x * 0.08, y * 0.08, 3.3) * 0.5 + perlin.noise(x * 0.3, y * 0.3, 8.1) * 0.3 + (rnd() - 0.5) * 0.35;
    const v = Math.max(0, Math.min(255, (base + n * variance) * 255));
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildTerrain() {
  const seg = 320;
  const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const grass = new THREE.Color(0x3b4a1f), dry = new THREE.Color(0x6b6a3a), dirt = new THREE.Color(0x4d3f2c), rock = new THREE.Color(0x5d5b56);
  const c = new THREE.Color(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const y = heightAt(x, z);
    pos.setY(i, y);
    normalAt(x, z, n);
    const slope = 1 - n.y;
    const patch = fbm(x * 0.04, z * 0.04, 3, 9.9) * 0.5 + 0.5;
    c.copy(grass).lerp(dry, smoothstep(0.45, 0.75, patch));
    // worn dirt in the central clearing
    const r = Math.hypot(x, z);
    c.lerp(dirt, (1 - smoothstep(6, 15, r)) * 0.8 + smoothstep(0.55, 0.8, fbm(x * 0.15, z * 0.15, 2, 4.4) * 0.5 + 0.5) * 0.4);
    c.lerp(rock, smoothstep(0.18, 0.35, slope) + smoothstep(25, 45, y) * 0.6);
    colors.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0, map: noiseTexture(256, 90, 0.82, 0.35) });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

function rockGeometry(seed, detail = 2) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const d = 1 + perlin.noise(v.x * 1.6 + seed, v.y * 1.6, v.z * 1.6) * 0.45 + perlin.noise(v.x * 5 + seed, v.y * 5, v.z * 5) * 0.08;
    v.multiplyScalar(d);
    if (v.y < -0.3) v.y = -0.3 + (v.y + 0.3) * 0.3; // flatter underside
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

function pineGeometry() {
  const trunk = new THREE.CylinderGeometry(0.12, 0.28, 4, 7).translate(0, 2, 0);
  const parts = [];
  const layers = 5;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1);
    const r = 2.4 * (1 - t * 0.75), h = 3.2 - t * 1.2;
    const cone = new THREE.ConeGeometry(r, h, 9, 1, true).translate(0, 3 + i * 1.55 + h / 2, 0);
    // jitter so the cones are not perfectly regular
    const p = cone.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const n = perlin.noise(p.getX(k) * 1.3, p.getY(k) * 1.3 + i, p.getZ(k) * 1.3) * 0.35;
      p.setXYZ(k, p.getX(k) * (1 + n), p.getY(k) + n * 0.4, p.getZ(k) * (1 + n));
    }
    parts.push(cone);
  }
  const foliage = mergeGeometries(parts);
  foliage.computeVertexNormals();
  const merged = mergeGeometries([trunk, foliage], true); // two groups -> two materials
  return merged;
}

function grassBladeGeometry() {
  // A tapered, slightly bent blade with 4 segments.
  const segs = 4, w = 0.045, h = 1;
  const verts = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, bend = t * t * 0.25, half = (w * (1 - t)) / 2;
    verts.push(-half, t * h, bend, half, t * h, bend);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function buildGrass(rnd, avoid) {
  const count = 90000;
  const geo = grassBladeGeometry();
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, side: THREE.DoubleSide });
  const uniforms = { uTime: { value: 0 } };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wp = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float sway = sin(uTime * 1.7 + wp.x * 0.35 + wp.z * 0.25) * 0.5 + sin(uTime * 3.1 + wp.x * 1.3) * 0.15;
        transformed.x += sway * 0.18 * position.y * position.y;
        transformed.z += sway * 0.08 * position.y * position.y;`);
    // Normals pointing up make blades shade like the ground instead of flickering.
    shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);');
  };
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler(), col = new THREE.Color();
  const base = new THREE.Color(0x4a5a22), tip = new THREE.Color(0x8a8a45);
  let placed = 0;
  for (let tries = 0; placed < count && tries < count * 3; tries++) {
    const r = Math.sqrt(rnd()) * 75, a = rnd() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (Math.hypot(x, z) < 9 && rnd() < 0.9) continue;             // trampled centre
    if (avoid(x, z)) continue;
    const density = fbm(x * 0.06, z * 0.06, 2, 2.2) * 0.5 + 0.5;
    if (rnd() > density * 1.4) continue;
    const y = heightAt(x, z);
    e.set((rnd() - 0.5) * 0.4, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.4);
    q.setFromEuler(e);
    const hgt = 0.25 + rnd() * 0.45 * (0.5 + density);
    s.set(1 + rnd() * 0.6, hgt, 1);
    p.set(x, y - 0.02, z);
    m.compose(p, q, s);
    mesh.setMatrixAt(placed, m);
    col.copy(base).lerp(tip, rnd() * 0.7 + density * 0.2);
    mesh.setColorAt(placed, col);
    placed++;
  }
  mesh.count = placed;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

function stoneMaterial() {
  return new THREE.MeshStandardMaterial({ color: 0x8a857a, roughness: 0.92, map: noiseTexture(128, 2, 0.8, 0.5) });
}

function buildRuins(colliders, targets) {
  const group = new THREE.Group();
  const mat = stoneMaterial();
  const rnd = mulberry32(7);
  const ringR = 15;
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.2;
    if (i === 3) continue; // gap in the ring
    const x = Math.cos(a) * ringR, z = Math.sin(a) * ringR;
    const broken = rnd() < 0.5;
    const h = broken ? 1.2 + rnd() * 2.2 : 5.5;
    const geo = new THREE.CylinderGeometry(0.55, 0.62, h, 14, 6);
    // chip the column
    const p = geo.attributes.position;
    for (let k = 0; k < p.count; k++) {
      const n = perlin.noise(p.getX(k) * 2 + i, p.getY(k) * 2, p.getZ(k) * 2) * 0.08;
      p.setXYZ(k, p.getX(k) * (1 + n), p.getY(k), p.getZ(k) * (1 + n));
    }
    geo.computeVertexNormals();
    const col = new THREE.Mesh(geo, mat);
    const y = heightAt(x, z);
    col.position.set(x, y + h / 2 - 0.1, z);
    col.rotation.set((rnd() - 0.5) * 0.06, rnd() * 6, (rnd() - 0.5) * 0.06);
    const basePlinth = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.45, 1.6), mat);
    basePlinth.position.set(x, y + 0.1, z);
    basePlinth.rotation.y = a;
    group.add(col, basePlinth);
    targets.push(col, basePlinth);
    colliders.push({ x, z, r: 0.95 });
    if (!broken) {
      const cap = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.4, 1.5), mat);
      cap.position.set(x, y + h, z);
      cap.rotation.y = a;
      group.add(cap); targets.push(cap);
    } else {
      // fallen fragment on the ground
      const fl = 1 + rnd() * 1.5;
      const frag = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, fl, 14), mat);
      const fa = a + (rnd() - 0.5) * 1.5, fx = x + Math.cos(fa) * 2.2, fz = z + Math.sin(fa) * 2.2;
      frag.position.set(fx, heightAt(fx, fz) + 0.4, fz);
      frag.rotation.set(Math.PI / 2, 0, rnd() * Math.PI);
      group.add(frag); targets.push(frag);
      colliders.push({ x: fx, z: fz, r: 0.8 });
    }
  }
  // Two broken wall segments outside the ring.
  for (const [x, z, rot, len] of [[-24, 8, 0.4, 9], [20, -18, -0.9, 7]]) {
    const wall = new THREE.Group();
    const blocks = 6;
    for (let row = 0; row < 4; row++) {
      for (let b = 0; b < blocks; b++) {
        if (row > 1 && rnd() < 0.35 + row * 0.12) continue;
        const bw = len / blocks;
        const block = new THREE.Mesh(new THREE.BoxGeometry(bw * 0.97, 0.58, 0.8), mat);
        block.position.set(-len / 2 + bw * (b + 0.5) + (row % 2) * bw * 0.25, 0.3 + row * 0.6, (rnd() - 0.5) * 0.06);
        block.rotation.y = (rnd() - 0.5) * 0.04;
        block.castShadow = block.receiveShadow = true;
        wall.add(block); targets.push(block);
      }
    }
    wall.position.set(x, heightAt(x, z) - 0.1, z);
    wall.rotation.y = rot;
    group.add(wall);
    for (let t = -len / 2; t <= len / 2; t += 0.8) {
      colliders.push({ x: x + Math.cos(rot) * t, z: z - Math.sin(rot) * t, r: 0.55 });
    }
  }
  group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return group;
}

// Training dummy that wobbles on a spring when hit.
function buildDummy(x, z, facing) {
  const root = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x5a4330, roughness: 0.9 });
  const straw = new THREE.MeshStandardMaterial({ color: 0xa88f55, roughness: 1, map: noiseTexture(64, 3, 0.85, 0.5) });
  const rope = new THREE.MeshStandardMaterial({ color: 0x6b5a3a, roughness: 1 });
  const pivot = new THREE.Group(); // wobbles around the base
  root.add(pivot);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 1.9, 8), wood); post.position.y = 0.95;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.9, 12), straw); body.position.y = 1.15;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 12, 10), straw); head.position.y = 1.78;
  const arms = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.3, 6), wood); arms.position.y = 1.45; arms.rotation.z = Math.PI / 2;
  const band1 = new THREE.Mesh(new THREE.TorusGeometry(0.265, 0.02, 6, 16), rope); band1.position.y = 0.85; band1.rotation.x = Math.PI / 2;
  const band2 = band1.clone(); band2.position.y = 1.45;
  pivot.add(post, body, head, arms, band1, band2);
  const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.42, 0.12, 10), wood); stand.position.y = 0.06;
  root.add(stand);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  root.position.set(x, heightAt(x, z), z);
  root.rotation.y = facing;
  const state = { ax: 0, az: 0, vx: 0, vz: 0 };
  return {
    root, pivot, hitMeshes: [body, head, post, arms],
    x, z, radius: 0.35,
    hit(dirWorld, strength = 1) {
      // convert world push dir into the dummy's local frame
      const local = dirWorld.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -root.rotation.y);
      state.vx += local.z * 3.2 * strength;
      state.vz += -local.x * 3.2 * strength;
    },
    update(dt) {
      const k = 60, d = 4.5;
      state.vx += (-k * state.ax - d * state.vx) * dt; state.ax += state.vx * dt;
      state.vz += (-k * state.az - d * state.vz) * dt; state.az += state.vz * dt;
      pivot.rotation.x = state.ax; pivot.rotation.z = state.az;
    },
  };
}

function buildArcheryTarget(x, z, facing) {
  const root = new THREE.Group();
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const rings = ['#e9e4d6', '#e9e4d6', '#222', '#222', '#2d6fb5', '#2d6fb5', '#c0392b', '#c0392b', '#e8c13a', '#e8c13a'];
  for (let i = 0; i < 10; i++) {
    ctx.beginPath(); ctx.arc(128, 128, 128 - i * 12.8, 0, Math.PI * 2); ctx.fillStyle = rings[i]; ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 1; ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const wood = new THREE.MeshStandardMaterial({ color: 0x5a4330, roughness: 0.9 });
  const strawSide = new THREE.MeshStandardMaterial({ color: 0xb59b5e, roughness: 1, map: noiseTexture(64, 4, 0.85, 0.5) });
  const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 });
  const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.28, 32), [strawSide, face, strawSide]);
  boss.rotation.x = Math.PI / 2;
  boss.position.set(0, 1.35, 0);
  boss.rotation.z = 0;
  const tilt = new THREE.Group(); tilt.rotation.x = -0.12; tilt.add(boss); root.add(tilt);
  for (const sx of [-0.45, 0.45]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.1, 0.08), wood);
    leg.position.set(sx, 1.0, -0.25); leg.rotation.x = -0.15; root.add(leg);
  }
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.08, 1.9, 0.08), wood);
  back.position.set(0, 0.9, -0.7); back.rotation.x = 0.4; root.add(back);
  root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  root.position.set(x, heightAt(x, z), z);
  root.rotation.y = facing;
  return { root, hitMeshes: [boss] };
}

export function createWorld(scene, renderer) {
  const rnd = mulberry32(1337);
  const colliders = [];      // {x, z, r} circles the player cannot walk through
  const arrowTargets = [];   // meshes arrows can stick into (terrain handled by heightAt)

  // --- Sky & light ---
  const sky = new Sky();
  sky.scale.setScalar(4500);
  const su = sky.material.uniforms;
  su.turbidity.value = 6; su.rayleigh.value = 1.6; su.mieCoefficient.value = 0.006; su.mieDirectionalG.value = 0.85;
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(62), THREE.MathUtils.degToRad(215));
  su.sunPosition.value.copy(sunDir);
  scene.add(sky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.add(sky.clone());
  scene.environment = pmrem.fromScene(envScene, 0.04).texture;
  scene.environmentIntensity = 0.55;

  const hemi = new THREE.HemisphereLight(0xbcd3ff, 0x4a4030, 0.6);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  const sc = sun.shadow.camera; sc.left = -45; sc.right = 45; sc.top = 45; sc.bottom = -45; sc.near = 1; sc.far = 250;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);
  scene.fog = new THREE.FogExp2(0xa9b8c4, 0.0065);

  // --- Terrain ---
  const terrain = buildTerrain();
  scene.add(terrain);

  // --- Ruins (arena ring at the centre) ---
  scene.add(buildRuins(colliders, arrowTargets));

  // --- Trees ---
  const pineGeo = pineGeometry();
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x3b2c20, roughness: 0.95, map: noiseTexture(64, 2, 0.75, 0.6) });
  const needleMat = new THREE.MeshStandardMaterial({ color: 0x23361f, roughness: 0.9, flatShading: true });
  const treeCount = 420;
  const trees = new THREE.InstancedMesh(pineGeo, [barkMat, needleMat], treeCount);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  let ti = 0;
  for (let tries = 0; ti < treeCount && tries < 6000; tries++) {
    const r = 28 + Math.pow(rnd(), 0.8) * 170, a = rnd() * Math.PI * 2;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (fbm(x * 0.02, z * 0.02, 2, 6.6) < -0.05) continue; // clustered forests with clearings
    if (normalAt(x, z).y < 0.82) continue;
    if (colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 2)) continue;
    const sc2 = 0.7 + rnd() * 0.7;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * Math.PI * 2);
    s.set(sc2, sc2 * (0.9 + rnd() * 0.3), sc2);
    p.set(x, heightAt(x, z) - 0.2, z);
    m.compose(p, q, s);
    trees.setMatrixAt(ti++, m);
    colliders.push({ x, z, r: 0.35 * sc2 + 0.1 });
  }
  trees.count = ti;
  trees.castShadow = true; trees.receiveShadow = true;
  scene.add(trees);
  arrowTargets.push(trees);

  // --- Rocks ---
  const rockMat = new THREE.MeshStandardMaterial({ color: 0x77736b, roughness: 0.93, map: noiseTexture(128, 1, 0.8, 0.55) });
  for (let v = 0; v < 6; v++) {
    const n = 30;
    const rocks = new THREE.InstancedMesh(rockGeometry(v * 3.7), rockMat, n);
    let ri = 0;
    for (let tries = 0; ri < n && tries < 500; tries++) {
      const r = 10 + rnd() * 160, a = rnd() * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 1.5)) continue;
      const big = rnd() < 0.25;
      const size = big ? 1.4 + rnd() * 2.2 : 0.25 + rnd() * 0.6;
      q.setFromEuler(new THREE.Euler(rnd() * 0.5, rnd() * Math.PI * 2, rnd() * 0.5));
      s.set(size * (0.8 + rnd() * 0.6), size * (0.5 + rnd() * 0.4), size * (0.8 + rnd() * 0.6));
      p.set(x, heightAt(x, z) + s.y * 0.15, z);
      m.compose(p, q, s);
      rocks.setMatrixAt(ri++, m);
      if (size > 0.5) colliders.push({ x, z, r: Math.max(s.x, s.z) * 0.85 });
    }
    rocks.count = ri;
    rocks.castShadow = true; rocks.receiveShadow = true;
    scene.add(rocks);
    arrowTargets.push(rocks);
  }

  // --- Grass ---
  const grass = buildGrass(mulberry32(42), (x, z) => colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r * 0.8));
  scene.add(grass.mesh);

  // --- Training targets ---
  const dummies = [buildDummy(4, 6, Math.PI), buildDummy(-3.5, 7.5, Math.PI * 0.85), buildDummy(0.5, 9.5, Math.PI * 1.1)];
  for (const d of dummies) {
    scene.add(d.root);
    arrowTargets.push(...d.hitMeshes);
    colliders.push({ x: d.x, z: d.z, r: d.radius });
  }
  const archery = [buildArcheryTarget(-6, -24, 0.1), buildArcheryTarget(5, -34, -0.05)];
  for (const t of archery) { scene.add(t.root); arrowTargets.push(...t.hitMeshes); colliders.push({ x: t.root.position.x, z: t.root.position.z, r: 0.7 }); }

  // Surface tags drive impact sounds.
  trees.userData.surface = 'wood';
  for (const d of dummies) for (const m of d.hitMeshes) m.userData.surface = 'straw';
  for (const t of archery) for (const m of t.hitMeshes) m.userData.surface = 'straw';
  for (const o of arrowTargets) o.userData.surface ??= 'stone';

  return {
    heightAt, colliders, arrowTargets, dummies, sun,
    update(dt, time, focus) {
      grass.uniforms.uTime.value = time;
      for (const d of dummies) d.update(dt);
      // keep the shadow frustum centred on the player
      sun.position.copy(focus).addScaledVector(sunDir, 120);
      sun.target.position.copy(focus);
    },
  };
}
