// Gibs: a body blown apart. The skinned mesh is frozen in its current pose and cut along bone lines into parts
// (head, chest, arms, legs...), the cut-open insides render as raw meat, and everything flies — with chunks of
// meat, bone shards and a lot of blood. Pieces lie where they land for a while, then sink into the ground and are
// gone (nothing piles up). Also here: the sink-and-fade a dead fighter's body goes through (you, players online).
import * as THREE from 'three';
import { snapshotSkinned, forgetStainable } from './gore.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_CHUNKS = 600;
// how long pieces lie there before they go, and how long the going takes (seconds from the blast)
const PART_HOLD = 10, CHUNK_HOLD = 7, PIECE_SINK = 2.5;
// a dead body: lies there BODY_HOLD s, then sinks BODY_DEPTH m into the ground over BODY_SINK s, fading out
export const BODY_HOLD = 10, BODY_SINK = 3.5, BODY_DEPTH = 0.7;
const rand = (a, b) => a + Math.random() * (b - a);
const smooth = (k) => k * k * (3 - 2 * k);
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

// A copy of a material that can fade (its opacity), for bodies. Solid surfaces fade dithered (alphaHash): still drawn
// as opaque, in depth order. Made see-through (`transparent`) instead, a body's parts (torso, shoulders, neck, head
// are separate meshes on the same spot) were sorted against each other in an order that flipped from frame to frame,
// so whole parts dropped out and came back at different moments while it faded.
export function fadeCopy(m) {
  const c = m.clone();
  // (a shader tweak set on the material itself doesn't come along with clone(): blood stains, wounds)
  if (Object.hasOwn(m, 'onBeforeCompile')) c.onBeforeCompile = m.onBeforeCompile;
  if (Object.hasOwn(m, 'customProgramCacheKey')) c.customProgramCacheKey = m.customProgramCacheKey;
  if (!m.transparent) c.alphaHash = true; // (decals and the like are see-through already: they just fade)
  return c;
}
// The same on a material in place (fading in), and back to solid.
export function setFading(m, on) {
  if (m.transparent && !m.alphaHash) return;
  if (m.alphaHash !== on) { m.alphaHash = on; m.needsUpdate = true; }
}

// Fades everything under `root` (on copies of the materials, so nothing shared fades with it), and back.
export class BodyFade {
  constructor(root) {
    this.list = [];
    root.traverse((o) => {
      if (!(o.isMesh || o.isPoints) || !o.material) return;
      const orig = o.material, mats = Array.isArray(orig) ? orig : [orig];
      const clones = mats.map((m) => [fadeCopy(m), m.opacity ?? 1]);
      o.material = Array.isArray(orig) ? clones.map((c) => c[0]) : clones[0][0];
      this.list.push({ o, orig, clones, shadow: o.castShadow });
      o.castShadow = false;
    });
  }
  set(k) { for (const { clones } of this.list) for (const [c, op] of clones) c.opacity = op * k; }
  restore() {
    for (const { o, orig, clones, shadow } of this.list) { o.material = orig; o.castShadow = shadow; for (const [c] of clones) c.dispose(); }
    this.list = [];
  }
}

// One dead body's timeline: held for BODY_HOLD s, then fading out over BODY_SINK s. step() returns how far along
// the going is (0..1); `depth` is how deep the caller should have sunk it by now. done: gone (materials put back,
// the caller hides it). reset(): whole again (respawn).
export class CorpseFade {
  constructor() { this.t = 0; this.fade = null; this.done = false; this.depth = 0; }
  step(dt, root) {
    if (this.done) return 1;
    this.t += dt;
    const k = THREE.MathUtils.clamp((this.t - BODY_HOLD) / BODY_SINK, 0, 1);
    if (k <= 0) return 0;
    this.fade ??= new BodyFade(root);
    this.fade.set(1 - k);
    this.depth = BODY_DEPTH * smooth(k);
    if (k >= 1) { this.done = true; this.fade.restore(); this.fade = null; }
    return k;
  }
  reset() { this.fade?.restore(); this.fade = null; this.t = 0; this.done = false; this.depth = 0; }
}

// A body posed from elsewhere (another player online: their own client sinks it and the snapshots carry that): it
// fades out on the same clock while they're dead and is hidden once gone; alive again, it's whole again.
export function fadeDeadBody(o, dead, dt) {
  if (!dead) { if (o.corpse) { o.corpse.reset(); o.corpse = null; } return; }
  o.corpse ??= new CorpseFade();
  if (o.corpse.step(dt, o.root) >= 1) o.root.visible = false;
}

// Every bone maps to the part it ends up in (walking up the hierarchy to the first named one).
const PART_OF = {
  Head: 'head', Neck: 'head',
  Chest: 'chest', ShoulderL: 'chest', ShoulderR: 'chest',
  Torso: 'belly', Abdomen: 'belly', Hips: 'pelvis',
  UpperArmL: 'upperArmL', UpperArmR: 'upperArmR', LowerArmL: 'forearmL', LowerArmR: 'forearmR', WristL: 'handL', WristR: 'handR',
  UpperLegL: 'thighL', UpperLegR: 'thighR', LowerLegL: 'shinL', LowerLegR: 'shinR', FootL: 'footL', FootR: 'footR',
};

// The insides of a cut-open part (its back faces) show as raw meat.
function gibMaterial(src) {
  const m = src.clone();
  m.side = THREE.DoubleSide;
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\n  if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.32, 0.025, 0.02);');
  };
  m.customProgramCacheKey = () => 'gib-inside';
  return m;
}

const meatMats = [0x5a0a08, 0x7a1410, 0x3d0605].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.05 }));
const boneMat = new THREE.MeshStandardMaterial({ color: 0xd8cfb8, roughness: 0.7 });
const meatGeos = [new THREE.IcosahedronGeometry(1, 0), new THREE.DodecahedronGeometry(1, 0), new THREE.TetrahedronGeometry(1, 0)];
const shardGeo = new THREE.TetrahedronGeometry(1, 0);

export class Gibs {
  constructor(scene, world, gore, audio) {
    this.scene = scene;
    this.world = world;
    this.gore = gore;
    this.audio = audio;
    this.pieces = [];
  }

  // Blow `enemy` apart. dir: the blow's direction (pieces are thrown mostly that way). power 0..1.
  explode(enemy, dir = new THREE.Vector3(0, -1, 0), power = 1) {
    enemy.root.updateMatrixWorld(true);
    const bones = enemy.bones;
    const center = new THREE.Vector3();
    if (bones.Abdomen) center.setFromMatrixPosition(bones.Abdomen.matrixWorld); else center.copy(enemy.position).setY(enemy.position.y + 0.9);
    const ground = this.world.heightAt(center.x, center.z);
    const meshes = enemy.skinned.filter((m) => m.visible && m.geometry?.attributes.position);
    const snaps = snapshotSkinned(meshes);
    const flatDir = dir.clone(); if (flatDir.lengthSq() < 1e-6) flatDir.set(0, -1, 0); flatDir.normalize();

    // per mesh: bucket triangles by the part their first vertex's strongest bone belongs to
    const parts = new Map(); // part -> [{ mat, tris: number[] (world xyz) }]
    meshes.forEach((mesh, mi) => {
      const snap = snaps[mi], geo = mesh.geometry;
      const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
      const boneList = mesh.skeleton?.bones;
      const partOfVertex = new Array(snap.count);
      const cache = new Map();
      const resolve = (bone) => {
        if (cache.has(bone)) return cache.get(bone);
        let b = bone, p = null;
        while (b && !p) { p = PART_OF[b.name] ?? null; b = b.parent; }
        cache.set(bone, p ?? 'belly');
        return p ?? 'belly';
      };
      for (let i = 0; i < snap.count; i++) {
        if (!si || !boneList) { partOfVertex[i] = 'belly'; continue; }
        let best = 0, bw = -1;
        for (let k = 0; k < 4; k++) {
          const w = k === 0 ? sw.getX(i) : k === 1 ? sw.getY(i) : k === 2 ? sw.getZ(i) : sw.getW(i);
          if (w > bw) { bw = w; best = k === 0 ? si.getX(i) : k === 1 ? si.getY(i) : k === 2 ? si.getZ(i) : si.getW(i); }
        }
        partOfVertex[i] = resolve(boneList[best]);
      }
      const idx = snap.index, P = snap.pos;
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const part = partOfVertex[a];
        let list = parts.get(part);
        if (!list) parts.set(part, (list = []));
        let bucket = list.find((x) => x.mesh === mesh);
        if (!bucket) list.push((bucket = { mesh, tris: [] }));
        bucket.tris.push(P[a * 3], P[a * 3 + 1], P[a * 3 + 2], P[b * 3], P[b * 3 + 1], P[b * 3 + 2], P[c * 3], P[c * 3 + 1], P[c * 3 + 2]);
      }
    });

    for (const [, list] of parts) {
      // each part its own materials (it fades out on its own) and geometry: both thrown away when it's gone
      const matCache = new Map();
      const matFor = (src) => { if (!matCache.has(src)) matCache.set(src, gibMaterial(src)); return matCache.get(src); };
      const geos = [];
      // one group per part (one mesh per source material), centred on the part's centroid
      const all = list.flatMap((b) => b.tris);
      if (all.length < 9) continue;
      const c = new THREE.Vector3();
      for (let i = 0; i < all.length; i += 3) c.x += all[i], c.y += all[i + 1], c.z += all[i + 2];
      c.divideScalar(all.length / 3);
      const g = new THREE.Group();
      g.position.copy(c);
      let r = 0;
      for (const b of list) {
        const arr = new Float32Array(b.tris.length);
        for (let i = 0; i < b.tris.length; i += 3) {
          arr[i] = b.tris[i] - c.x; arr[i + 1] = b.tris[i + 1] - c.y; arr[i + 2] = b.tris[i + 2] - c.z;
          r = Math.max(r, Math.hypot(arr[i], arr[i + 1], arr[i + 2]));
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        geo.computeVertexNormals();
        geos.push(geo);
        const m = new THREE.Mesh(geo, matFor(b.mesh.material));
        m.castShadow = true; m.receiveShadow = true;
        g.add(m);
      }
      this.scene.add(g);
      // thrown out from the middle of the body, and along the blow
      const out = c.clone().sub(center); out.y = Math.max(out.y, 0) * 0.5; if (out.lengthSq() < 1e-4) out.set(rand(-1, 1), 0, rand(-1, 1));
      out.normalize();
      const v = out.multiplyScalar(rand(2.5, 6) * power).addScaledVector(flatDir, rand(1, 4) * power).addScaledVector(UP, rand(2.5, 6.5) * power);
      this.add(g, v, { radius: Math.min(0.3, r * 0.55), spin: rand(4, 14), bleed: true, contact: Math.min(0.12, r * 0.35),
        own: { geos, mats: [...matCache.values()] }, size: r });
    }

    // meat and bone
    for (let i = 0; i < 28; i++) {
      const s = rand(0.025, 0.075);
      const m = new THREE.Mesh(meatGeos[i % 3], meatMats[i % 3]);
      m.scale.set(s * rand(0.7, 1.4), s * rand(0.6, 1.1), s * rand(0.7, 1.4));
      m.position.copy(center).add(_v.set(rand(-0.25, 0.25), rand(-0.3, 0.5), rand(-0.25, 0.25)));
      m.castShadow = true;
      this.scene.add(m);
      const v = new THREE.Vector3(rand(-1, 1), rand(0.4, 1.6), rand(-1, 1)).normalize().multiplyScalar(rand(3, 9) * power).addScaledVector(flatDir, rand(0, 3));
      this.add(m, v, { radius: s, spin: rand(6, 20), bleed: i % 3 === 0, contact: s * 0.6, chunk: true, size: s * 1.4 });
    }
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(shardGeo, boneMat);
      m.scale.set(rand(0.012, 0.025), rand(0.04, 0.09), rand(0.012, 0.025));
      m.position.copy(center).add(_v.set(rand(-0.2, 0.2), rand(-0.2, 0.5), rand(-0.2, 0.2)));
      this.scene.add(m);
      const v = new THREE.Vector3(rand(-1, 1), rand(0.3, 1.5), rand(-1, 1)).normalize().multiplyScalar(rand(4, 10) * power);
      this.add(m, v, { radius: 0.03, spin: rand(10, 25), contact: 0.01, chunk: true, size: 0.09 });
    }

    // the blood
    const g = this.gore;
    for (let i = 0; i < 9; i++) {
      const d = new THREE.Vector3(rand(-1, 1), rand(0.1, 1.2), rand(-1, 1)).normalize();
      g.spray(center, d, { count: 55, speed: rand(4, 8) * power, spread: 0.45, size: 0.016, upBias: 0.3 });
    }
    g.spray(center, flatDir, { count: 90, speed: 7 * power, spread: 0.5, size: 0.014 });
    g.puff(center, UP, { count: 16, size: 0.5, speed: 3, alpha: 0.65, life: 1.6 });
    g.puff(center, flatDir, { count: 10, size: 0.35, speed: 4, alpha: 0.55 });
    const pool = g.createPool(center.x, center.z);
    pool.add(0.9);
    g.puff(_v.set(center.x, ground + 0.1, center.z), UP, { count: 8, size: 0.5, speed: 1.4, alpha: 0.25, life: 1.4 }); // dust
    const au = this.audio?.at ? this.audio.at(center) : this.audio;
    au?.boneHit?.(1); au?.fleshStab?.(1); au?.bloodSpurt?.(1); au?.fleshSlash?.(1); au?.bodyFall?.();
    return center;
  }

  // Cut in two at the waist (two blades torn out through the middle, or a scissor cut across it). The frozen body is
  // split by a plane through the belly (arms go with the top, legs with the bottom): the top half drops and rolls
  // over onto its back, the legs stand a moment and then topple; both cut ends pump blood for a few seconds.
  // host: { root, bones (Hips, Abdomen, Chest...), skinned }. o: { y (cut height, default the belly),
  // across (the cut's sideways direction), fall (which way the top goes) }.
  halve(host, { y = null, across = null, fall = null } = {}) {
    host.root.updateMatrixWorld(true);
    const B = host.bones;
    const hips = new THREE.Vector3().setFromMatrixPosition(B.Hips.matrixWorld);
    const chest = new THREE.Vector3().setFromMatrixPosition((B.Chest ?? B.Abdomen).matrixWorld);
    const up = chest.clone().sub(hips); if (up.lengthSq() < 1e-6) up.set(0, 1, 0); up.normalize();
    const cut = B.Abdomen ? new THREE.Vector3().setFromMatrixPosition(B.Abdomen.matrixWorld) : hips.clone().lerp(chest, 0.4);
    if (y != null) cut.addScaledVector(up, THREE.MathUtils.clamp((y - cut.y) / Math.max(0.3, up.y), -0.12, 0.12));
    const meshes = host.skinned.filter((m) => m.visible && m.geometry?.attributes.position);
    const snaps = snapshotSkinned(meshes);
    const UPPER = new Set(['head', 'chest', 'upperArmL', 'upperArmR', 'forearmL', 'forearmR', 'handL', 'handR']);
    const LOWER = new Set(['thighL', 'thighR', 'shinL', 'shinR', 'footL', 'footR']);
    const halves = { upper: [], lower: [] }; // [{ mesh, tris }]
    meshes.forEach((mesh, mi) => {
      const snap = snaps[mi], geo = mesh.geometry;
      const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, boneList = mesh.skeleton?.bones;
      const cache = new Map();
      const partOf = (i) => {
        if (!si || !boneList) return 'belly';
        let best = 0, bw = -1;
        for (let k = 0; k < 4; k++) {
          const w = k === 0 ? sw.getX(i) : k === 1 ? sw.getY(i) : k === 2 ? sw.getZ(i) : sw.getW(i);
          if (w > bw) { bw = w; best = k === 0 ? si.getX(i) : k === 1 ? si.getY(i) : k === 2 ? si.getZ(i) : si.getW(i); }
        }
        const bone = boneList[best];
        if (cache.has(bone)) return cache.get(bone);
        let b = bone, p = null;
        while (b && !p) { p = PART_OF[b.name] ?? null; b = b.parent; }
        cache.set(bone, p ?? 'belly');
        return p ?? 'belly';
      };
      const idx = snap.index, P = snap.pos;
      const lists = { upper: null, lower: null };
      for (let t = 0; t + 2 < idx.length; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const part = partOf(a);
        let side;
        if (UPPER.has(part)) side = 'upper';
        else if (LOWER.has(part)) side = 'lower';
        else { // the trunk: whichever side of the cut its middle is
          const mx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3 - cut.x, my = (P[a * 3 + 1] + P[b * 3 + 1] + P[c * 3 + 1]) / 3 - cut.y, mz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3 - cut.z;
          side = mx * up.x + my * up.y + mz * up.z > 0 ? 'upper' : 'lower';
        }
        if (!lists[side]) halves[side].push((lists[side] = { mesh, tris: [] }));
        lists[side].tris.push(P[a * 3], P[a * 3 + 1], P[a * 3 + 2], P[b * 3], P[b * 3 + 1], P[b * 3 + 2], P[c * 3], P[c * 3 + 1], P[c * 3 + 2]);
      }
    });
    const ground = this.world.heightAt(cut.x, cut.z);
    const side = across ? across.clone().setY(0).normalize() : new THREE.Vector3(1, 0, 0);
    let fallDir = fall ? fall.clone().setY(0) : new THREE.Vector3().crossVectors(side, UP);
    if (fallDir.lengthSq() < 1e-6) fallDir.set(0, 0, 1);
    fallDir.normalize();
    if (!fall && Math.random() < 0.5) fallDir.negate();
    const out = {};
    for (const key of ['upper', 'lower']) {
      const list = halves[key];
      const all = list.flatMap((b) => b.tris);
      if (all.length < 9) continue;
      const matCache = new Map(), geos = [];
      const matFor = (src) => { if (!matCache.has(src)) matCache.set(src, gibMaterial(src)); return matCache.get(src); };
      // the pivot: the top half turns about its middle, the legs about their feet
      const c = new THREE.Vector3();
      for (let i = 0; i < all.length; i += 3) c.x += all[i], c.y += all[i + 1], c.z += all[i + 2];
      c.divideScalar(all.length / 3);
      if (key === 'lower') c.set(hips.x, ground, hips.z);
      const g = new THREE.Group();
      g.position.copy(c);
      for (const b of list) {
        const arr = new Float32Array(b.tris.length);
        for (let i = 0; i < b.tris.length; i += 3) { arr[i] = b.tris[i] - c.x; arr[i + 1] = b.tris[i + 1] - c.y; arr[i + 2] = b.tris[i + 2] - c.z; }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        geo.computeVertexNormals();
        geos.push(geo);
        const m = new THREE.Mesh(geo, matFor(b.mesh.material));
        m.castShadow = true; m.receiveShadow = true;
        g.add(m);
      }
      // the cut face: raw meat with the spine through it
      const capN = up.clone().multiplyScalar(key === 'upper' ? -1 : 1);
      const capGeo = new THREE.CircleGeometry(0.13, 10);
      geos.push(capGeo);
      const cap = new THREE.Mesh(capGeo, meatMats[1]);
      cap.position.copy(cut).sub(c).addScaledVector(capN, -0.01);
      cap.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), capN);
      cap.scale.set(1.15, 0.8, 1);
      g.add(cap);
      const spine = new THREE.Mesh(shardGeo, boneMat);
      spine.scale.set(0.025, 0.025, 0.04);
      spine.position.copy(cut).sub(c).addScaledVector(fallDir, -0.07).addScaledVector(capN, 0.015);
      g.add(spine);
      this.scene.add(g);
      const half = {
        key, g, cutLocal: cut.clone().sub(c), nLocal: capN.clone(), t: 0, phase: key === 'upper' ? 'fly' : 'stand',
        stand: rand(0.45, 0.85), angle: 0, w: key === 'upper' ? rand(2.6, 3.6) : 0.15,
        axis: new THREE.Vector3().crossVectors(UP, key === 'upper' ? fallDir : fallDir.clone().negate()).normalize(),
        q0: g.quaternion.clone(), pivot: c.clone(), vel: key === 'upper' ? fallDir.clone().multiplyScalar(rand(1, 1.6)).addScaledVector(UP, rand(0.4, 1)) : null,
        sprayT: 0, beatT: 0,
      };
      if (key === 'upper') half.lowest = Math.max(0.12, c.y - ground - 0.02); // how far its middle sits above the ground at first
      const piece = { obj: g, vel: new THREE.Vector3(), radius: 0.3, contact: 0.1, flat: false, bleed: false, chunk: false, own: { geos, mats: [...matCache.values()] },
        dripT: 0, age: 0, bounces: 0, settled: false, axis: half.axis, spin: 0, life: 0, hold: PART_HOLD * rand(0.95, 1.1), depth: 1.1, sunk: 0, fading: false,
        step: (dt) => this._halfStep(half, dt) };
      this.pieces.push(piece);
      out[key] = g;
    }
    // what bursts out as it parts
    const gr = this.gore;
    for (let i = 0; i < 10; i++) {
      const d = side.clone().multiplyScalar(i % 2 ? 1 : -1).addScaledVector(UP, rand(-0.2, 0.6)).add(new THREE.Vector3(rand(-0.4, 0.4), 0, rand(-0.4, 0.4))).normalize();
      gr.spray(cut, d, { count: 50, speed: rand(3, 6.5), spread: 0.35, size: 0.015, upBias: 0.2 });
    }
    gr.spray(cut, UP, { count: 80, speed: 4, spread: 0.6, size: 0.012, upBias: 0.5 });
    gr.puff(cut, side, { count: 8, size: 0.16, speed: 3, alpha: 0.5, life: 0.6 });
    gr.puff(cut, side.clone().negate(), { count: 8, size: 0.16, speed: 3, alpha: 0.5, life: 0.6 });
    for (let i = 0; i < 12; i++) { // guts and gristle
      const s = rand(0.03, 0.07);
      const m = new THREE.Mesh(meatGeos[i % 3], meatMats[i % 3]);
      m.scale.set(s * rand(0.7, 1.5), s * rand(0.6, 1.1), s * rand(0.7, 1.5));
      m.position.copy(cut).add(_v.set(rand(-0.1, 0.1), rand(-0.1, 0.1), rand(-0.1, 0.1)));
      m.castShadow = true;
      this.scene.add(m);
      const v = side.clone().multiplyScalar((i % 2 ? 1 : -1) * rand(1.5, 4)).addScaledVector(UP, rand(1, 3)).add(new THREE.Vector3(rand(-1, 1), 0, rand(-1, 1)));
      this.add(m, v, { radius: s, spin: rand(6, 16), bleed: true, contact: s * 0.6, chunk: true, size: s * 1.4 });
    }
    gr.createPool(cut.x, cut.z).add(1.4);
    const au = this.audio?.at ? this.audio.at(cut) : this.audio;
    au?.fleshSlash?.(1); au?.fleshStab?.(1); au?.boneHit?.(0.8); au?.bloodSpurt?.(1);
    return cut;
  }

  // One half of a body cut in two: falling / toppling (no general physics: a top half rolls onto its back, the legs
  // fall over like a felled post), and the cut end pumping blood (hard at first, in beats, dying away).
  _halfStep(h, dt) {
    const g = h.g, w = this.world;
    h.t += dt;
    if (h.phase === 'fly') { // the top half: drops, turning over as it goes
      h.vel.y -= 9.81 * dt;
      g.position.addScaledVector(h.vel, dt);
      h.angle = Math.min(1.5, h.angle + h.w * dt);
      const lie = 0.12 + (h.lowest - 0.12) * Math.max(0, Math.cos(h.angle)) ** 2; // upright: its middle high; on its back: low
      const gy = w.heightAt(g.position.x, g.position.z);
      if (g.position.y < gy + lie && h.vel.y < 0) {
        g.position.y = gy + lie;
        const impact = -h.vel.y;
        h.vel.set(h.vel.x * 0.3, impact > 2 ? impact * 0.15 : 0, h.vel.z * 0.3);
        if (impact > 1.5) { this.audio?.at?.(g.position)?.bodyFall?.(); this.gore.spray(g.position, UP, { count: 25, speed: 1.4, spread: 0.6, size: 0.013 }); }
        if (h.angle >= 1.45 || impact < 0.6) { h.phase = 'roll'; }
      }
      g.quaternion.copy(_q.setFromAxisAngle(h.axis, h.angle)).multiply(h.q0);
    } else if (h.phase === 'roll') { // on the ground: settle onto its back
      h.angle = Math.min(1.5, h.angle + 2.5 * dt);
      h.vel.multiplyScalar(Math.exp(-dt * 5));
      g.position.addScaledVector(h.vel.setY(0), dt);
      g.position.y = w.heightAt(g.position.x, g.position.z) + 0.12 + (h.lowest - 0.12) * Math.max(0, Math.cos(h.angle)) ** 2;
      g.quaternion.copy(_q.setFromAxisAngle(h.axis, h.angle)).multiply(h.q0);
      if (h.angle >= 1.5) h.phase = 'rest';
    } else if (h.phase === 'stand') { // the legs: a moment upright, knees going...
      if (h.t > h.stand) h.phase = 'topple';
    } else if (h.phase === 'topple') { // ...then over like a post
      h.w += (9.81 / 0.6) * Math.sin(Math.max(0.05, h.angle)) * dt;
      h.angle = Math.min(1.45, h.angle + h.w * dt);
      g.quaternion.copy(_q.setFromAxisAngle(h.axis, h.angle)).multiply(h.q0);
      if (h.angle >= 1.45) { h.phase = 'rest'; this.audio?.at?.(g.position)?.bodyFall?.(); this.gore.spray(g.localToWorld(h.cutLocal.clone()), UP, { count: 30, speed: 1.6, spread: 0.6, size: 0.013 }); }
    }
    g.updateMatrixWorld(true);
    // the fountain: the cut end pumps in beats for a couple of seconds, then pours, then oozes
    if (h.t < 6) {
      const at = g.localToWorld(h.cutLocal.clone()), n = h.nLocal.clone().applyQuaternion(g.quaternion);
      const strength = h.t < 2.2 ? 1 : Math.max(0, 1 - (h.t - 2.2) / 3.8);
      h.beatT -= dt;
      if (h.beatT <= 0 && h.t < 3.5) {
        h.beatT = rand(0.45, 0.6);
        for (let i = 0; i < 3; i++) this.gore.spray(at, n.clone().add(new THREE.Vector3(rand(-0.25, 0.25), rand(0, 0.3), rand(-0.25, 0.25))).normalize(), { count: Math.round(26 * strength), speed: rand(3.5, 5.5) * (0.5 + 0.5 * strength), spread: 0.08, size: 0.024, upBias: 0.2 });
      }
      h.sprayT -= dt;
      if (h.sprayT <= 0) {
        h.sprayT = 0.05;
        this.gore.spray(at, n, { count: Math.max(2, Math.round(14 * strength)), speed: 1 + 2.5 * strength, spread: 0.4, size: 0.014, upBias: 0.1 });
        if (Math.random() < 0.3) this.gore.drip(at, 0.012);
      }
    }
  }

  // Throw an existing object (a dropped weapon) as a piece. flat: it settles lying flat.
  // own: { geos, mats } made for this piece alone (disposed when it's gone; anything else is shared and is left be).
  // size: about how far it reaches from its middle (how deep it has to sink to be out of sight).
  add(obj, vel, { radius = 0.1, spin = 6, bleed = false, contact = 0.05, flat = false, chunk = false, own = null, size = 0.5 } = {}) {
    this.scene.attach(obj);
    // everything goes in time (see _expire); past a few hundred, the oldest little meat/bone chunks go at once
    if (chunk && (this.chunks = (this.chunks ?? 0) + 1) > MAX_CHUNKS) {
      const i = this.pieces.findIndex((p) => p.chunk && p.settled);
      if (i >= 0) { this._remove(this.pieces[i]); this.pieces.splice(i, 1); }
    }
    this.pieces.push({
      obj, vel: vel.clone(), radius, contact, flat, bleed, chunk, own, dripT: 0, age: 0, bounces: 0, settled: false,
      axis: new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), spin,
      life: 0, hold: (chunk ? CHUNK_HOLD : PART_HOLD) * rand(0.9, 1.1), depth: size + 0.15, sunk: 0, fading: false,
    });
  }

  // Out of the scene for good; what was made for it alone is freed.
  _remove(p) {
    p.obj.removeFromParent();
    forgetStainable(p.obj); // (a weapon that flew off: nothing to stain any more)
    if (p.chunk) this.chunks--;
    for (const g of p.own?.geos ?? []) g.dispose();
    for (const m of p.own?.mats ?? []) m.dispose();
  }

  // A piece that has lain long enough sinks into the ground (a body part fading out as it goes). true: gone.
  _expire(p, dt) {
    const k = Math.min(1, (p.life - p.hold) / PIECE_SINK);
    const d = p.depth * smooth(k);
    p.obj.position.y -= d - p.sunk;
    p.sunk = d;
    if (p.own && !p.fading) {
      p.fading = true;
      p.obj.traverse((o) => { if (o.isMesh) o.castShadow = false; });
      for (const m of p.own.mats) setFading(m, true); // (dithered: a see-through part showed its own insides through it)
    }
    if (p.own) for (const m of p.own.mats) m.opacity = 1 - k;
    p.obj.updateMatrixWorld(true);
    return k >= 1;
  }

  update(dt) {
    const w = this.world;
    let gone = false;
    for (const p of this.pieces) {
      p.life += dt;
      if (p.life > p.hold) { if (this._expire(p, dt)) { this._remove(p); p.removed = gone = true; } continue; }
      if (p.step) { p.step(dt); continue; } // (a half body: its own motion)
      if (p.settled) continue;
      const o = p.obj;
      p.age += dt;
      p.vel.y -= 9.81 * dt;
      o.position.addScaledVector(p.vel, dt);
      if (p.spin > 0.05) o.quaternion.premultiply(_q.setFromAxisAngle(p.axis, p.spin * dt));
      // trees, rocks, ruins
      for (const c of w.colliders ?? []) {
        const dx = o.position.x - c.x, dz = o.position.z - c.z, min = c.r + p.radius * 0.5, d2 = dx * dx + dz * dz;
        if (d2 < min * min && d2 > 1e-8 && o.position.y < w.heightAt(c.x, c.z) + 2.2) {
          const d = Math.sqrt(d2), k = (min - d) / d;
          o.position.x += dx * k; o.position.z += dz * k;
          const nx = dx / d, nz = dz / d, vn = p.vel.x * nx + p.vel.z * nz;
          if (vn < 0) { p.vel.x -= 1.4 * vn * nx; p.vel.z -= 1.4 * vn * nz; }
          if (p.bleed && Math.abs(vn) > 1.5) this.gore.spray(o.position, _v.set(-nx, 0.2, -nz), { count: 20, speed: 1.5, spread: 0.5, size: 0.012 });
        }
      }
      // blood trailing off the pieces in flight
      if (p.bleed && p.age < 1.6) {
        p.dripT -= dt;
        if (p.dripT <= 0) { p.dripT = 0.035; this.gore.drip(o.position, 0.012); }
      }
      const g = w.heightAt(o.position.x, o.position.z) + p.contact;
      if (o.position.y <= g && p.vel.y < 0) {
        o.position.y = g;
        const impact = -p.vel.y;
        if (p.bleed && impact > 2) this.gore.spray(o.position, UP, { count: 14, speed: 1.2, spread: 0.6, size: 0.012 });
        if (impact > 3 && p.bounces < 2) this.audio?.at?.(o.position)?.bodyFall?.();
        p.bounces++;
        p.vel.y = impact > 1.5 ? impact * 0.25 : 0;
        p.vel.x *= 0.55; p.vel.z *= 0.55;
        p.spin *= 0.5;
        if (p.flat && !p.restQ) {
          const fwd = new THREE.Vector3(0, 1, 0).applyQuaternion(o.quaternion).setY(0);
          const yaw = fwd.lengthSq() > 1e-4 ? Math.atan2(fwd.x, fwd.z) : rand(0, 6.28);
          p.restQ = new THREE.Quaternion().setFromAxisAngle(UP, yaw).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
        }
        if (p.vel.lengthSq() < 0.25 && impact < 1.5) {
          p.vel.set(0, 0, 0); p.spin = 0;
          if (!p.restQ) p.settled = true;
        }
      }
      if (p.restQ) {
        o.quaternion.slerp(p.restQ, Math.min(1, dt * 10));
        p.spin = 0;
        if (p.vel.lengthSq() < 0.01 && o.quaternion.angleTo(p.restQ) < 0.01) p.settled = true;
      }
      // sliding along the ground
      if (o.position.y <= g + 0.001 && p.vel.y === 0) { p.vel.x *= Math.exp(-dt * 6); p.vel.z *= Math.exp(-dt * 6); }
      o.updateMatrixWorld(true);
    }
    if (gone) this.pieces = this.pieces.filter((p) => !p.removed);
  }
}
