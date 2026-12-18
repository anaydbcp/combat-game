// Bandages: strips of linen wound round a body part over its wounds. Each is a short open sleeve on the bone, a
// touch fatter than the body there; it grows as it's wrapped, and the blood seeps through it in the middle.
import * as THREE from 'three';

const rand = (a, b) => a + Math.random() * (b - a);
let linenTex = null;
function linenTexture() {
  if (linenTex) return linenTex;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#d9d0bd';
  g.fillRect(0, 0, 128, 128);
  // the turns of the strip: slanted overlapping bands with darker edges
  for (let i = -4; i < 12; i++) {
    const y = i * 14;
    g.fillStyle = i % 2 ? 'rgba(255,250,236,0.35)' : 'rgba(120,105,80,0.12)';
    g.beginPath(); g.moveTo(0, y); g.lineTo(128, y + 22); g.lineTo(128, y + 34); g.lineTo(0, y + 12); g.fill();
    g.strokeStyle = 'rgba(90,75,55,0.35)'; g.lineWidth = 1.2;
    g.beginPath(); g.moveTo(0, y + 12); g.lineTo(128, y + 34); g.stroke();
  }
  // weave grain
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,245' : '110,95,70'},${rand(0.05, 0.12)})`;
    g.fillRect(Math.random() * 128, Math.random() * 128, rand(1, 3), 1);
  }
  linenTex = new THREE.CanvasTexture(c);
  linenTex.colorSpace = THREE.SRGBColorSpace;
  linenTex.wrapS = linenTex.wrapT = THREE.RepeatWrapping;
  return linenTex;
}

const _q = new THREE.Vector3();
function segDist(p, a, b) {
  const ab = _q.copy(b).sub(a), t = THREE.MathUtils.clamp(p.clone().sub(a).dot(ab) / Math.max(1e-9, ab.lengthSq()), 0, 1);
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}
// Clip a polygon (array of {p, n}) to the side of the plane where f(v) >= 0.
function clip(poly, f) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const A = poly[i], B = poly[(i + 1) % poly.length], fa = f(A.p), fb = f(B.p);
    if (fa >= 0) out.push(A);
    if ((fa >= 0) !== (fb >= 0)) {
      const t = fa / (fa - fb);
      out.push({ p: A.p.clone().lerp(B.p, t), n: A.n.clone().lerp(B.n, t).normalize() });
    }
  }
  return out;
}

const SEEP = new THREE.Color(0.42, 0.04, 0.03);
const LINEN = new THREE.Color(1, 1, 1);

// A strip wound tight round one body part: the body's own surface between t = a..b along the part (cap.pa -> cap.pb),
// only where that part is the nearest one (so a torso wrap doesn't pick up the arm beside it), pushed out a few mm.
// Built in world space from a skinned-mesh snapshot (gore.snapshotSkinned) and tied to `bone`.
// wounds: world points the blood seeps through at.
export function createBandage(bone, snap, caps, cap, a, b, wounds, soak = 0.5) {
  const axis = cap.pb.clone().sub(cap.pa).normalize();
  const u0 = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) > 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0)).normalize();
  const v0 = new THREE.Vector3().crossVectors(axis, u0);
  const tOf = (p) => p.clone().sub(cap.pa).dot(axis);
  const mine = (p) => {
    let best = Infinity, who = null;
    for (const c of caps) {
      const d = segDist(p, c.pa, c.pb) - c.r;
      if (d < best) { best = d; who = c; }
    }
    return who === cap || who?.part === cap.part;
  };
  const OFF = cap.part === 'head' ? 0.006 : 0.005;
  const pos = [], nor = [], uv = [], col = [];
  const tmp = new THREE.Vector3();
  for (const part of snap) {
    const P = part.pos, I = part.index;
    // smooth normals keyed by position (the model's seams split vertices)
    const key = (i) => `${Math.round(P[i * 3] * 2000)},${Math.round(P[i * 3 + 1] * 2000)},${Math.round(P[i * 3 + 2] * 2000)}`;
    const acc = new Map();
    const tri = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const fn = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
    const keep = [];
    for (let k = 0; k < I.length; k += 3) {
      for (let j = 0; j < 3; j++) tri[j].fromArray(P, I[k + j] * 3);
      const ts = tri.map(tOf);
      if (Math.max(...ts) < a || Math.min(...ts) > b) continue;
      const c = tmp.copy(tri[0]).add(tri[1]).add(tri[2]).multiplyScalar(1 / 3);
      if (!mine(c)) continue;
      fn.crossVectors(e1.subVectors(tri[1], tri[0]), e2.subVectors(tri[2], tri[0]));
      for (let j = 0; j < 3; j++) {
        const kk = key(I[k + j]);
        if (!acc.has(kk)) acc.set(kk, new THREE.Vector3());
        acc.get(kk).add(fn);
      }
      keep.push(k);
    }
    for (const k of keep) {
      let poly = [0, 1, 2].map((j) => ({ p: new THREE.Vector3().fromArray(P, I[k + j] * 3), n: acc.get(key(I[k + j])).clone().normalize() }));
      poly = clip(poly, (p) => tOf(p) - a);
      if (poly.length >= 3) poly = clip(poly, (p) => b - tOf(p));
      if (poly.length < 3) continue;
      // around-the-limb texture coords (fix the wrap seam per polygon)
      const us = poly.map((v) => {
        const r = v.p.clone().sub(cap.pa);
        return (Math.atan2(r.dot(v0), r.dot(u0)) / (Math.PI * 2) + 1) % 1;
      });
      for (let j = 1; j < us.length; j++) { if (us[j] - us[0] > 0.5) us[j] -= 1; else if (us[0] - us[j] > 0.5) us[j] += 1; }
      for (let j = 1; j + 1 < poly.length; j++) {
        for (const q of [0, j, j + 1]) {
          const v = poly[q];
          const p = v.p.clone().addScaledVector(v.n, OFF);
          pos.push(p.x, p.y, p.z); nor.push(v.n.x, v.n.y, v.n.z);
          uv.push(us[q] * 2, tOf(v.p) / 0.07);
          // blood soaking through round the wounds
          let w = 0;
          for (const wp of wounds) w = Math.max(w, 1 - THREE.MathUtils.smoothstep(p.distanceTo(wp), 0.015, 0.06 + 0.05 * soak));
          const c = LINEN.clone().lerp(SEEP, w * Math.min(0.95, 0.35 + soak));
          col.push(c.r, c.g, c.b);
        }
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const map = linenTexture().clone();
  map.needsUpdate = true;
  map.offset.set(Math.random(), Math.random());
  const tint = rand(0.92, 1.02);
  const mat = new THREE.MeshStandardMaterial({
    map, vertexColors: true, color: new THREE.Color(tint, tint * 0.98, tint * 0.93), roughness: 0.95,
    side: THREE.DoubleSide, transparent: true, opacity: 0,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.updateMatrixWorld(true);
  bone.attach(mesh);
  const center = cap.pa.clone().addScaledVector(axis, (a + b) / 2);
  return { mesh, mat, age: 0, center, tris: pos.length / 9 };
}

// It pops on (fades in over a moment, a little proud, then settles tight).
export function updateBandage(bd, dt) {
  if (bd.age >= 0.35) return;
  bd.age = Math.min(0.35, bd.age + dt);
  const k = bd.age / 0.35;
  bd.mat.opacity = k;
  if (k >= 1) { bd.mat.transparent = false; bd.mat.needsUpdate = true; }
}

export function removeBandage(b) {
  b.mesh.removeFromParent();
  b.mesh.geometry.dispose(); b.mat.map?.dispose(); b.mat.dispose();
}

// Green healing motes: soft glowing points that swirl up round a spot and fade. One pool for the player.
const MAX_MOTES = 400;
let moteTex = null;
function moteTexture() {
  if (moteTex) return moteTex;
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(200,255,190,0.9)');
  grad.addColorStop(1, 'rgba(60,255,90,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 32, 32);
  moteTex = new THREE.CanvasTexture(c);
  return moteTex;
}

export class HealFx {
  constructor(scene) {
    this.pos = new Float32Array(MAX_MOTES * 3);
    this.col = new Float32Array(MAX_MOTES * 3);
    this.motes = [];
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    geo.setDrawRange(0, 0);
    this.points = new THREE.Points(geo, new THREE.PointsMaterial({
      size: 0.055, map: moteTexture(), vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, sizeAttenuation: true,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  // A few motes orbiting a body part (center, axis along the limb, radius out from it).
  swirl(center, axis, radius, count = 3) {
    const u = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
    const v = new THREE.Vector3().crossVectors(axis, u);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, r = radius * rand(1.1, 1.8);
      this._add(center.clone().addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r).addScaledVector(axis, rand(-0.06, 0.06)),
        { center: center.clone(), u, v, a, r, spin: rand(4, 7) * (Math.random() < 0.5 ? -1 : 1), rise: rand(0.15, 0.4), life: rand(0.6, 1.1) });
    }
  }

  // A soft burst outward (a bandage going on, an arrow coming out).
  burst(p, count = 24, speed = 0.9) {
    for (let i = 0; i < count; i++) {
      const d = new THREE.Vector3(rand(-1, 1), rand(-0.3, 1), rand(-1, 1)).normalize().multiplyScalar(speed * rand(0.4, 1));
      this._add(p.clone(), { vel: d, life: rand(0.5, 1.0) });
    }
  }

  // Lazy motes drifting up off the whole body while you're healing fast.
  drift(p, spread = 0.25) {
    this._add(p.clone().add(new THREE.Vector3(rand(-spread, spread), rand(-0.6, 0.5), rand(-spread, spread))),
      { vel: new THREE.Vector3(rand(-0.05, 0.05), rand(0.25, 0.5), rand(-0.05, 0.05)), life: rand(0.9, 1.6), small: true });
  }

  _add(p, o) {
    if (this.motes.length >= MAX_MOTES) this.motes.shift();
    this.motes.push({ p, age: 0, ...o });
  }

  update(dt) {
    const ms = this.motes;
    let n = 0;
    for (let i = ms.length - 1; i >= 0; i--) if ((ms[i].age += dt) >= ms[i].life) ms.splice(i, 1);
    for (const m of ms) {
      if (m.center) { // orbit, climbing
        m.a += m.spin * dt;
        m.center.y += m.rise * dt;
        m.r *= Math.exp(-dt * 0.8);
        m.p.copy(m.center).addScaledVector(m.u, Math.cos(m.a) * m.r).addScaledVector(m.v, Math.sin(m.a) * m.r);
      } else {
        m.p.addScaledVector(m.vel, dt);
        m.vel.multiplyScalar(Math.exp(-dt * 2.2));
        m.vel.y += 0.25 * dt;
      }
      const k = m.age / m.life;
      const fade = Math.min(1, k * 6) * (1 - k) * (m.small ? 0.3 : 0.55); // kept faint: a hint, not a light show
      this.pos[n * 3] = m.p.x; this.pos[n * 3 + 1] = m.p.y; this.pos[n * 3 + 2] = m.p.z;
      this.col[n * 3] = 0.35 * fade; this.col[n * 3 + 1] = 1.0 * fade; this.col[n * 3 + 2] = 0.45 * fade;
      n++;
    }
    const geo = this.points.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.setDrawRange(0, n);
  }
}
