// Test harness for the enemy / gore system: orbit camera + simulated slashes, stabs and arrows.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createWorld } from './world.js';
import { createArrowMesh } from './weapons.js';
import { EnemyManager } from './enemy.js';

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.05, 6000);
const world = createWorld(scene, renderer);

let audio = null;
try {
  const mod = await import('./audio.js');
  audio = mod.createAudio?.() ?? null;
  addEventListener('pointerdown', () => audio?.unlock?.(), { once: false });
} catch (e) { console.warn('[lab] audio unavailable', e); }

const manager = new EnemyManager(scene, world, audio);
await manager.init();

const e0 = manager.enemies[0];
camera.position.set(e0.position.x + 1.2, e0.position.y + 1.7, e0.position.z + 3.2);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(e0.position.x, e0.position.y + 1.1, e0.position.z);
controls.update();

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ------------------------------------------------------------------------------------------------
const rand = (a, b) => a + Math.random() * (b - a);
const playerPos = new THREE.Vector3();
const living = () => manager.enemies.find((e) => e.alive) ?? manager.enemies[manager.enemies.length - 1];
const effects = []; // short-lived debug lines

function showSegment(a, b, color = 0xffffff, life = 0.5) {
  const g = new THREE.BufferGeometry().setFromPoints([a.clone(), b.clone()]);
  const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true }));
  scene.add(l);
  effects.push({ obj: l, life, t: 0 });
}

const ZONE_WEIGHTS = { chest: 3, ribs: 2, belly: 2, pelvis: 1, shoulder: 1, upperarm: 1.5, forearm: 1.5, thigh: 2, shin: 1, neck: 0, skull: 0, hand: 0.3, foot: 0.2 };
function pickTarget(enemy, zone) {
  let caps = enemy.caps.filter((c) => (zone ? c.zone === zone : (ZONE_WEIGHTS[c.zone] ?? 0) > 0));
  if (!caps.length) caps = enemy.caps;
  const total = caps.reduce((s, c) => s + (zone ? 1 : ZONE_WEIGHTS[c.zone]), 0);
  let r = Math.random() * total, cap = caps[0];
  for (const c of caps) { r -= zone ? 1 : ZONE_WEIGHTS[c.zone]; if (r <= 0) { cap = c; break; } }
  const s = rand(0.25, 0.75);
  return { cap, point: cap.pa.clone().lerp(cap.pb, s) };
}
function approachTo(p) {
  // from the camera (the "player") toward the target, kept fairly level
  const d = p.clone().sub(camera.position);
  d.y *= 0.35;
  return d.normalize();
}
function report(kind, hit, res) {
  if (!hit) { console.log(`[lab] ${kind}: miss`); return; }
  const st = hit.enemy.debugState();
  console.log(`[lab] ${kind} -> ${hit.part}/${hit.zone} sev=${res.severity.toFixed(2)} killed=${res.killed} blood=${st.blood} trauma=${st.trauma}`);
}

function slash({ zone, power = rand(0.6, 1), point, dir, edge: edgeIn, sweep = 0.6 } = {}) {
  const e = living();
  point = point ?? pickTarget(e, zone).point;
  const app = dir ?? approachTo(point);
  const edge = edgeIn ?? new THREE.Vector3().crossVectors(app, new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize()).normalize();
  // sweep the blade (grip -> tip, roughly along the approach) across the target along `edge`
  for (let k = -12; k <= 12; k++) {
    const off = edge.clone().multiplyScalar((k / 12) * sweep);
    const a = point.clone().addScaledVector(app, -0.95).add(off);
    const b = point.clone().addScaledVector(app, 0.2).add(off);
    const hit = manager.segmentHit(a, b, 0);
    if (hit) {
      showSegment(a, b, 0xdddddd);
      const res = manager.applyHit(hit, { type: 'slash', dir: edge, power, edge });
      report('slash', hit, res);
      return { hit, res };
    }
  }
  console.log('[lab] slash missed');
  return null;
}

function stab({ zone, power = rand(0.7, 1), point, dir } = {}) {
  const e = living();
  const p = point ?? pickTarget(e, zone).point;
  const app = dir ?? approachTo(p);
  const a = p.clone().addScaledVector(app, -1.0), b = p.clone().addScaledVector(app, 0.1);
  const hit = manager.segmentHit(a, b, 0);
  showSegment(a, b, 0xaaaaff);
  if (!hit) { console.log('[lab] stab missed'); return null; }
  const res = manager.applyHit(hit, { type: 'stab', dir: app, power });
  report('stab', hit, res);
  return { hit, res };
}

const flying = [];
function arrow({ zone, power = 0.95, point, speed = 50 } = {}) {
  const e = living();
  const p = point ?? pickTarget(e, zone).point;
  const dir = approachTo(p);
  const mesh = createArrowMesh();
  mesh.position.copy(p).addScaledVector(dir, -9);
  mesh.lookAt(mesh.position.clone().add(dir));
  scene.add(mesh);
  const vel = dir.clone().multiplyScalar(speed);
  vel.y += 9.81 * (9 / speed) / 2; // aim up a little to cancel the drop
  flying.push({ mesh, vel, power, age: 0 });
  return mesh;
}
function headshot() {
  const e = living();
  const cap = e.caps.find((c) => c.zone === 'skull');
  return arrow({ point: cap.pa.clone().lerp(cap.pb, 0.45) });
}
function neckSlash(power = 0.95) {
  const e = living();
  const cap = e.caps.find((c) => c.zone === 'neck');
  const tf = e._torsoFrame();
  return slash({ point: cap.pa.clone().lerp(cap.pb, 0.5), dir: tf.fwd.clone().negate(), edge: tf.left.clone().negate(), sweep: 0.08, power });
}
function heartStab(power = 0.95) {
  const e = living();
  const tf = e._torsoFrame();
  const heart = tf.chest.clone().lerp(tf.neck, 0.2).addScaledVector(tf.left, 0.035).addScaledVector(tf.fwd, 0.035);
  return stab({ point: heart.clone().addScaledVector(tf.fwd, 0.1), dir: tf.fwd.clone().negate(), power });
}

function updateArrows(dt) {
  const prev = new THREE.Vector3();
  for (let i = flying.length - 1; i >= 0; i--) {
    const f = flying[i];
    f.age += dt;
    prev.copy(f.mesh.position);
    f.vel.y -= 9.81 * dt;
    const next = prev.clone().addScaledVector(f.vel, dt);
    const hit = manager.segmentHit(prev, next, 0);
    if (hit) {
      const dir = f.vel.clone().normalize();
      const res = manager.applyHit(hit, { type: 'arrow', dir, power: f.power, arrowMesh: f.mesh });
      report('arrow', hit, res);
      flying.splice(i, 1);
      continue;
    }
    f.mesh.position.copy(next);
    f.mesh.lookAt(next.clone().add(f.vel));
    if (next.y < world.heightAt(next.x, next.z) || f.age > 3) flying.splice(i, 1);
  }
}

let rapidQueue = [];
function rapid(n = 12) {
  const kinds = ['slash', 'slash', 'stab', 'arrow'];
  for (let i = 0; i < n; i++) rapidQueue.push({ t: i * 0.22, kind: kinds[(Math.random() * kinds.length) | 0] });
}

// capsule debug view
let capViz = null;
function toggleCapsules() {
  if (capViz) { for (const m of capViz) m.removeFromParent(); capViz = null; return; }
  capViz = [];
  for (const e of manager.enemies) for (const c of e.caps) {
    const len = c.pa.distanceTo(c.pb);
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(c.r, len, 4, 10), new THREE.MeshBasicMaterial({ color: 0x33ff88, wireframe: true, transparent: true, opacity: 0.35 }));
    m.userData.cap = c;
    scene.add(m);
    capViz.push(m);
  }
}
function updateCapsuleViz() {
  if (!capViz) return;
  for (const m of capViz) {
    const c = m.userData.cap;
    m.position.copy(c.pa).add(c.pb).multiplyScalar(0.5);
    const d = c.pb.clone().sub(c.pa).normalize();
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
  }
}

// ------------------------------------------------------------------------------------------------
let timeScale = 1, paused = false;
addEventListener('keydown', (ev) => {
  switch (ev.code) {
    case 'Digit1': slash(); break;
    case 'Digit2': stab(); break;
    case 'Digit3': arrow(); break;
    case 'Digit4': headshot(); break;
    case 'Digit5': neckSlash(); break;
    case 'Digit6': heartStab(); break;
    case 'KeyK': rapid(); break;
    case 'KeyC': toggleCapsules(); break;
    case 'KeyT': timeScale = timeScale === 1 ? 10 : 1; break;
    case 'KeyP': paused = !paused; break;
    case 'KeyR': living()?.alive && living().die('debug'); break;
    case 'KeyD': console.log(JSON.stringify(living().debugState(), null, 1)); break;
  }
});

function simulate(seconds, step = 1 / 30) {
  for (let t = 0; t < seconds; t += step) { manager.update(step, playerPos); updateArrows(step); }
  return living()?.debugState();
}

const stateEl = document.getElementById('state');
const clock = new THREE.Clock();
let time = 0, stateTimer = 0;
function frame() {
  requestAnimationFrame(frame);
  const raw = Math.min(clock.getDelta(), 1 / 20);
  playerPos.set(camera.position.x, world.heightAt(camera.position.x, camera.position.z), camera.position.z);
  if (!paused) {
    for (let i = 0; i < timeScale; i++) {
      const dt = raw;
      time += dt;
      if (rapidQueue.length) {
        for (const q of rapidQueue) q.t -= dt;
        while (rapidQueue.length && rapidQueue[0].t <= 0) {
          const q = rapidQueue.shift();
          q.kind === 'slash' ? slash() : q.kind === 'stab' ? stab() : arrow();
        }
      }
      manager.update(dt, playerPos);
      updateArrows(dt);
    }
  }
  for (let i = effects.length - 1; i >= 0; i--) {
    const f = effects[i];
    f.t += raw;
    f.obj.material.opacity = 1 - f.t / f.life;
    if (f.t >= f.life) { f.obj.removeFromParent(); f.obj.geometry.dispose(); effects.splice(i, 1); }
  }
  updateCapsuleViz();
  world.update(raw, time, living()?.position ?? playerPos);
  controls.update();
  renderer.render(scene, camera);
  stateTimer -= raw;
  if (stateTimer <= 0) {
    stateTimer = 0.2;
    const s = living()?.debugState();
    if (s) stateEl.textContent = `alive ${s.alive}  blood ${s.blood.toFixed(2)} L  trauma ${s.trauma.toFixed(0)}  weak ${s.weakness}\nbleed ${(s.bleedRate * 1000).toFixed(1)} mL/s  wounds ${s.wounds.length}  enemies ${manager.enemies.length}  x${timeScale}\n` +
      s.wounds.slice(-8).map((w) => `${w.type} ${w.zone}${w.organ ? '(' + w.organ + ')' : ''} ${(w.rate * 1000).toFixed(1)}mL/s`).join('\n');
  }
}
frame();

window.lab = { THREE, scene, camera, renderer, controls, world, manager, slash, stab, arrow, headshot, neckSlash, heartStab, rapid, simulate, toggleCapsules, living, setTimeScale: (s) => (timeScale = s), pause: (p = true) => (paused = p) };
