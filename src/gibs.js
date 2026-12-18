// Gibs: a body blown apart. The skinned mesh is frozen in its current pose and cut along bone lines into parts
// (head, chest, arms, legs...), the cut-open insides render as raw meat, and everything flies — with chunks of
// meat, bone shards and a lot of blood. Pieces stay where they land (part of the scene).
import * as THREE from 'three';
import { snapshotSkinned } from './gore.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_CHUNKS = 600;
const rand = (a, b) => a + Math.random() * (b - a);
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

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

    const matCache = new Map();
    const matFor = (src) => { if (!matCache.has(src)) matCache.set(src, gibMaterial(src)); return matCache.get(src); };
    for (const [, list] of parts) {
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
        const m = new THREE.Mesh(geo, matFor(b.mesh.material));
        m.castShadow = true; m.receiveShadow = true;
        g.add(m);
      }
      this.scene.add(g);
      // thrown out from the middle of the body, and along the blow
      const out = c.clone().sub(center); out.y = Math.max(out.y, 0) * 0.5; if (out.lengthSq() < 1e-4) out.set(rand(-1, 1), 0, rand(-1, 1));
      out.normalize();
      const v = out.multiplyScalar(rand(2.5, 6) * power).addScaledVector(flatDir, rand(1, 4) * power).addScaledVector(UP, rand(2.5, 6.5) * power);
      this.add(g, v, { radius: Math.min(0.3, r * 0.55), spin: rand(4, 14), bleed: true, contact: Math.min(0.12, r * 0.35) });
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
      this.add(m, v, { radius: s, spin: rand(6, 20), bleed: i % 3 === 0, contact: s * 0.6, chunk: true });
    }
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(shardGeo, boneMat);
      m.scale.set(rand(0.012, 0.025), rand(0.04, 0.09), rand(0.012, 0.025));
      m.position.copy(center).add(_v.set(rand(-0.2, 0.2), rand(-0.2, 0.5), rand(-0.2, 0.2)));
      this.scene.add(m);
      const v = new THREE.Vector3(rand(-1, 1), rand(0.3, 1.5), rand(-1, 1)).normalize().multiplyScalar(rand(4, 10) * power);
      this.add(m, v, { radius: 0.03, spin: rand(10, 25), contact: 0.01, chunk: true });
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

  // Throw an existing object (a dropped weapon) as a piece. flat: it settles lying flat.
  add(obj, vel, { radius = 0.1, spin = 6, bleed = false, contact = 0.05, flat = false, chunk = false } = {}) {
    this.scene.attach(obj);
    // body parts and weapons stay for good; past a few hundred, the oldest little meat/bone chunks are cleared away
    if (chunk && (this.chunks = (this.chunks ?? 0) + 1) > MAX_CHUNKS) {
      const i = this.pieces.findIndex((p) => p.chunk && p.settled);
      if (i >= 0) { this.pieces[i].obj.removeFromParent(); this.pieces.splice(i, 1); this.chunks--; }
    }
    this.pieces.push({
      obj, vel: vel.clone(), radius, contact, flat, bleed, chunk, dripT: 0, age: 0, bounces: 0, settled: false,
      axis: new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize(), spin,
    });
  }

  update(dt) {
    const w = this.world;
    for (const p of this.pieces) {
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
  }
}
