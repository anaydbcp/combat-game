// Steel-on-steel sparks: short-lived bright streaks thrown off where blades meet.
// Each spark is a line segment (head + a tail trailing along its velocity), additive-blended so it glows.
import * as THREE from 'three';

const MAX = 160;
const GRAVITY = 9.8;
const rand = (a, b) => a + Math.random() * (b - a);

export class Sparks {
  constructor(scene) {
    this.pos = new Float32Array(MAX * 3);
    this.vel = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX);   // seconds left
    this.span = new Float32Array(MAX);   // starting life
    this.next = 0;
    this.verts = new Float32Array(MAX * 6);
    this.colors = new Float32Array(MAX * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.verts, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    this.lines = new THREE.LineSegments(geo, this.mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 5;
    scene.add(this.lines);
  }

  // A burst at `point`. `strength` 0..1 scales count and speed (perfect deflects throw a big shower).
  burst(point, strength = 1) {
    const n = Math.round(6 + 34 * strength);
    for (let k = 0; k < n; k++) {
      const i = this.next; this.next = (this.next + 1) % MAX;
      const sp = rand(2, 7.5) * (0.5 + 0.5 * strength);
      // spray in all directions, biased upward
      const th = Math.random() * Math.PI * 2, y = rand(-0.4, 1);
      const r = Math.sqrt(1 - y * y);
      this.pos.set([point.x, point.y, point.z], i * 3);
      this.vel.set([Math.cos(th) * r * sp, y * sp + 1.2, Math.sin(th) * r * sp], i * 3);
      this.life[i] = this.span[i] = rand(0.12, 0.38) * (0.6 + 0.4 * strength);
    }
  }

  update(dt) {
    const P = this.pos, V = this.vel, L = this.life, S = this.span, vt = this.verts, c = this.colors;
    for (let i = 0; i < MAX; i++) {
      const o = i * 3, o6 = i * 6;
      if (L[i] <= 0) {
        vt.fill(0, o6, o6 + 6); c.fill(0, o6, o6 + 6);
        continue;
      }
      L[i] -= dt;
      V[o + 1] -= GRAVITY * dt;
      const drag = Math.exp(-dt * 2.5);
      V[o] *= drag; V[o + 1] *= drag; V[o + 2] *= drag;
      P[o] += V[o] * dt; P[o + 1] += V[o + 1] * dt; P[o + 2] += V[o + 2] * dt;
      const f = Math.max(0, L[i] / S[i]);
      const tail = 0.018; // seconds of motion the streak spans
      vt[o6] = P[o]; vt[o6 + 1] = P[o + 1]; vt[o6 + 2] = P[o + 2];
      vt[o6 + 3] = P[o] - V[o] * tail; vt[o6 + 4] = P[o + 1] - V[o + 1] * tail; vt[o6 + 5] = P[o + 2] - V[o + 2] * tail;
      // white-hot head cooling to orange, tail dimmer
      const hr = 3 * f + 0.4, hg = 2.4 * f * f + 0.15, hb = 1.6 * f * f * f;
      c[o6] = hr; c[o6 + 1] = hg; c[o6 + 2] = hb;
      c[o6 + 3] = hr * 0.35; c[o6 + 4] = hg * 0.25; c[o6 + 5] = hb * 0.1;
    }
    this.lines.geometry.attributes.position.needsUpdate = true;
    this.lines.geometry.attributes.color.needsUpdate = true;
  }
}
