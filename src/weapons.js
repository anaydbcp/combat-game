// Weapons: Quaternius models (sword, spear, bow, hammer — CC0, see public/models/CREDITS.txt), procedural arrows,
// arrow ballistics. Models are loaded once by loadWeaponModels(); the create* functions clone them synchronously
// (falling back to the old procedural meshes if a model failed to load).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { makeStainable } from './gore.js';

const steel = new THREE.MeshStandardMaterial({ color: 0xc9ccd1, metalness: 1, roughness: 0.28 });
const darkSteel = new THREE.MeshStandardMaterial({ color: 0x5c5f63, metalness: 0.9, roughness: 0.45 });
const leather = new THREE.MeshStandardMaterial({ color: 0x3a2518, roughness: 0.85 });
const wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, roughness: 0.7 });
const fletch = new THREE.MeshStandardMaterial({ color: 0xe4ddd0, roughness: 0.9, side: THREE.DoubleSide });

// Where each weapon sits on a body, in bone-local space (position in metres, rotation as Euler radians).
// Shared by the player and enemies (same rig).
export const SOCKETS = {
  swordHand: { bone: 'WristR', pos: new THREE.Vector3(0, 0.09, 0.02), rot: new THREE.Euler(0, 0, Math.PI / 2) },
  swordBack: { bone: 'Chest', pos: new THREE.Vector3(0.0, 0.15, -0.14), rot: new THREE.Euler(0, 0, 2.5) },
  bowHand:   { bone: 'WristL', pos: new THREE.Vector3(0, 0.07, 0.0), rot: new THREE.Euler(0, 0, 0) },
  bowBack:   { bone: 'Chest', pos: new THREE.Vector3(0.0, 0.05, -0.16), rot: new THREE.Euler(0, 0, -0.7) },
  spearHand: { bone: 'WristR', pos: new THREE.Vector3(0, 0.09, 0.02), rot: new THREE.Euler(0, 0, Math.PI / 2) },
  hammerHand: { bone: 'WristR', pos: new THREE.Vector3(0, 0.09, 0.02), rot: new THREE.Euler(0, 0, -Math.PI / 2) }, // hangs head-down at your side
  hammerBack: { bone: 'Chest', pos: new THREE.Vector3(-0.05, -0.25, -0.22), rot: new THREE.Euler(0, 0, 0.35) },  // head up over the right shoulder
  spearBack: { bone: 'Chest', pos: new THREE.Vector3(0.05, -0.3, -0.2), rot: new THREE.Euler(0, 0, -0.35) }, // head up over the left shoulder
};

// ---------- loaded models ----------
const TEMPLATES = {};
// How each model is fitted: scale (model units -> metres), where the right-hand grip sits (model units, before
// scaling, along the model's +Y), and a yaw so the edge / string faces the way the code expects.
const FIT = {
  sword: { url: import.meta.env.BASE_URL + 'models/weapons/sword.glb', scale: 1.04 / 1.919, grip: 0, yaw: 0 },          // tip lands 1.04m up the blade
  spear: { url: import.meta.env.BASE_URL + 'models/weapons/spear.glb', scale: 2.25 / 9.72, grip: -2.155 + 0.5 / (2.25 / 9.72), yaw: 0 }, // right hand 0.5m up from the butt
  bow: { url: import.meta.env.BASE_URL + 'models/weapons/bow.glb', scale: 0.71, grip: 0, yaw: -Math.PI / 2 },           // string side (+X in the model) -> +Z
  hammer: { url: import.meta.env.BASE_URL + 'models/weapons/hammer.glb', scale: 0.55, grip: -0.103, yaw: 0 },        // 1.4m maul; right hand 0.4m up from the pommel
};

export async function loadWeaponModels() {
  const loader = new GLTFLoader();
  await Promise.all(Object.entries(FIT).map(async ([name, f]) => {
    try {
      const gltf = await loader.loadAsync(f.url);
      const inner = new THREE.Group();
      inner.add(gltf.scene);
      gltf.scene.updateMatrixWorld(true);
      // bake: scale to metres, grip to the origin, yaw so the model faces our conventions
      const holder = new THREE.Group();
      holder.add(inner);
      inner.scale.setScalar(f.scale);
      inner.position.y = -f.grip * f.scale;
      holder.rotation.y = f.yaw;
      holder.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        const m = o.material;
        const metal = /steel/i.test(m.name);
        m.metalness = metal ? 0.75 : 0;
        m.roughness = metal ? (/light/i.test(m.name) ? 0.28 : 0.4) : 0.75;
        if (metal) m.color.multiplyScalar(1.6);
      });
      TEMPLATES[name] = holder;
    } catch (err) {
      console.warn(`weapon model ${name} failed to load; using the procedural one`, err);
    }
  }));
}

// A fresh copy of a loaded model. Steel materials are cloned per copy (each blade glints / stains on its own).
function instance(name) {
  const t = TEMPLATES[name];
  if (!t) return null;
  const g = new THREE.Group();
  const c = t.clone(true);
  const steel = [], all = [];
  c.traverse((o) => {
    if (!o.isMesh) return;
    o.material = o.material.clone();
    all.push(o.material);
    if (/steel/i.test(o.material.name)) {
      o.material.emissive = new THREE.Color(0xfff2d6);
      o.material.emissiveIntensity = 0;
      steel.push(o.material);
    }
  });
  g.add(c);
  g.userData.steelMats = steel;
  g.userData.allMats = all;
  return g;
}

export function createSword() {
  const g = instance('sword') ?? createProceduralSword();
  g.userData.tipLocal ??= new THREE.Vector3(0, 1.04, 0);
  return makeStainable(g, [new THREE.Vector3(0, 0.14, 0), g.userData.tipLocal.clone()], 0.15);
}

// Spear: right-hand grip at the origin, point along +Y. The left hand holds the shaft SPEAR_OFF further up.
export const SPEAR_TIP = 2.25 - 0.5;   // grip -> point
export const SPEAR_BUTT = -0.5;        // grip -> butt end
export const SPEAR_OFF = 0.55;         // left hand, along the shaft from the right
export function createSpear() {
  let g = instance('spear');
  if (!g) {
    g = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.02, SPEAR_TIP - SPEAR_BUTT - 0.3, 8), wood);
    shaft.position.y = (SPEAR_TIP - 0.3 + SPEAR_BUTT) / 2;
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.3, 4), steel); head.position.y = SPEAR_TIP - 0.15;
    g.add(shaft, head);
    g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    g.userData.steelMats = []; g.userData.allMats = [];
  }
  g.userData.tipLocal = new THREE.Vector3(0, SPEAR_TIP, 0);
  g.userData.buttLocal = new THREE.Vector3(0, SPEAR_BUTT, 0);
  return makeStainable(g, [new THREE.Vector3(0, 0, 0), g.userData.tipLocal.clone()], 0.14);
}

// War hammer (two-handed maul): right-hand grip at the origin, head along +Y, its two faces along ±X.
export const HAMMER_HEAD = 0.745;  // grip -> centre of the head
export const HAMMER_FACE = 0.33;   // centre of the head -> each striking face
export const HAMMER_OFF = -0.32;   // left hand, down the handle toward the pommel
export function createHammer() {
  let g = instance('hammer');
  if (!g) {
    g = new THREE.Group();
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.022, 1.2, 8), wood);
    handle.position.y = 0.2;
    const head = new THREE.Mesh(new THREE.BoxGeometry(HAMMER_FACE * 2, 0.17, 0.15), steel);
    head.position.y = HAMMER_HEAD;
    g.add(handle, head);
    g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    g.userData.steelMats = []; g.userData.allMats = [];
  }
  g.userData.headLocal = new THREE.Vector3(0, HAMMER_HEAD, 0);
  return makeStainable(g, [new THREE.Vector3(-HAMMER_FACE, HAMMER_HEAD, 0), new THREE.Vector3(HAMMER_FACE, HAMMER_HEAD, 0)], 0.28);
}

// Longsword, built along +Y with the grip centre at the origin. Blade ~0.9m, total ~1.15m.
function createProceduralSword() {
  const g = new THREE.Group();
  // Blade: diamond cross-section, tapering to a point.
  const len = 0.92, w = 0.05, t = 0.009;
  const shape = [];
  const segs = 8;
  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const taper = u < 0.85 ? 1 - u * 0.35 : (1 - 0.85 * 0.35) * (1 - (u - 0.85) / 0.15);
    shape.push({ y: 0.12 + u * len, hw: (w / 2) * taper, ht: t * Math.max(taper, 0.2) });
  }
  const pos = [], idx = [];
  for (const s of shape) pos.push(-s.hw, s.y, 0, 0, s.y, s.ht, s.hw, s.y, 0, 0, s.y, -s.ht);
  for (let i = 0; i < segs; i++) {
    const a = i * 4, b = a + 4;
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k);
    }
  }
  const bladeGeo = new THREE.BufferGeometry();
  bladeGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  bladeGeo.setIndex(idx);
  bladeGeo.computeVertexNormals();
  // each sword gets its own blade material so it can glint on its own (riposte cue)
  const blade = new THREE.Mesh(bladeGeo, steel.clone());
  blade.material.emissive = new THREE.Color(0xfff2d6);
  blade.material.emissiveIntensity = 0;
  g.userData.blade = blade;
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.025, 0.035), darkSteel); guard.position.y = 0.11;
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.2, 10), leather); grip.position.y = 0.0;
  const pommel = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 10), darkSteel); pommel.position.y = -0.115; pommel.scale.set(1, 0.8, 0.7);
  g.add(blade, guard, grip, pommel);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  g.userData.tipLocal = new THREE.Vector3(0, 0.12 + len, 0);
  g.userData.steelMats = [blade.material];
  return g;
}

// Riposte cue: a quick bright sheen on the blade. k 0..1.
export function setSwordGlint(sword, k) {
  const mats = sword?.userData.steelMats;
  if (mats) for (const m of mats) m.emissiveIntensity = k * 0.6;
}

// Bow: grip at the origin, limbs along +-Y, string on the +Z side (toward the archer when held). The model's own
// string is hidden and replaced with a line whose middle (the nock) can be pulled back.
export function createBow() {
  const g = instance('bow');
  if (!g) return createProceduralBow();
  g.traverse((o) => { if (o.isMesh && /white/i.test(o.material.name)) o.visible = false; });
  const s = FIT.bow.scale, tipY = 0.925 * s, tipZ = 0.369 * s;
  const top = new THREE.Vector3(0, tipY, tipZ), bottom = new THREE.Vector3(0, -tipY, tipZ);
  const restNock = new THREE.Vector3(0, 0, tipZ);
  const stringGeo = new THREE.BufferGeometry().setFromPoints([top, restNock.clone(), bottom]);
  g.add(new THREE.Line(stringGeo, new THREE.LineBasicMaterial({ color: 0xddd6c4 })));
  return {
    group: g,
    gripLocal: new THREE.Vector3(0, 0, 0),
    restNock,
    setNock(local) {
      const n = local ?? restNock;
      const a = stringGeo.attributes.position;
      a.setXYZ(1, n.x, n.y, n.z);
      a.needsUpdate = true;
    },
  };
}

// Recurve-ish longbow built along +Y with grip at origin, limbs bending toward -Z (away from the archer when held).
function createProceduralBow() {
  const g = new THREE.Group();
  const half = 0.7;
  const pts = [];
  for (let i = 0; i <= 24; i++) {
    const u = (i / 24) * 2 - 1; // -1..1
    const y = u * half;
    const z = -0.16 * (1 - u * u) + 0.03 * Math.pow(Math.abs(u), 6); // bowed limbs with slight recurve at the tips
    pts.push(new THREE.Vector3(0, y, z));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const limbGeo = new THREE.TubeGeometry(curve, 48, 0.014, 8, false);
  // thicker near the grip
  const p = limbGeo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const thick = 1 + 0.9 * Math.exp(-(y * y) / 0.02);
    const c = curve.getPointAt(Math.min(1, Math.max(0, (y + half) / (2 * half))));
    p.setX(i, c.x + (p.getX(i) - c.x) * thick);
    p.setZ(i, c.z + (p.getZ(i) - c.z) * thick);
  }
  limbGeo.computeVertexNormals();
  const limbs = new THREE.Mesh(limbGeo, wood);
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.14, 10), leather); grip.position.z = -0.16;
  g.add(limbs, grip);
  const top = pts[pts.length - 1].clone(), bottom = pts[0].clone();
  const stringGeo = new THREE.BufferGeometry().setFromPoints([top, new THREE.Vector3(0, 0, top.z), bottom]);
  const string = new THREE.Line(stringGeo, new THREE.LineBasicMaterial({ color: 0xddd6c4 }));
  g.add(string);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  const restNock = new THREE.Vector3(0, 0, top.z);
  return {
    group: g,
    gripLocal: new THREE.Vector3(0, 0, -0.16),
    restNock,
    // Pull the string's nock point to a local-space position (or rest).
    setNock(local) {
      const n = local ?? restNock;
      const a = stringGeo.attributes.position;
      a.setXYZ(1, n.x, n.y, n.z);
      a.needsUpdate = true;
    },
  };
}

export function createArrowMesh() {
  const g = new THREE.Group();
  const len = 0.78;
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, len, 6), wood);
  shaft.rotation.x = Math.PI / 2; shaft.position.z = -len / 2;
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.011, 0.06, 4), darkSteel);
  head.rotation.x = Math.PI / 2; head.position.z = 0.03; // tip at +Z
  g.add(shaft, head);
  for (let i = 0; i < 3; i++) {
    const f = new THREE.Mesh(new THREE.PlaneGeometry(0.02, 0.09), fletch);
    f.position.set(0, 0, -len + 0.07);
    f.rotation.set(Math.PI / 2, 0, 0);
    const holder = new THREE.Group(); holder.rotation.z = (i / 3) * Math.PI * 2; holder.add(f);
    f.position.x = 0.012;
    g.add(holder);
  }
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return g; // origin at the arrowhead base, tip pointing +Z, tail at -Z
}

// Simulates fired arrows: gravity, drag, sticking into terrain and objects.
export class ArrowSystem {
  constructor(scene, world) {
    this.scene = scene;
    this.world = world;
    this.arrows = [];
    this.raycaster = new THREE.Raycaster();
    this.max = 60;
  }

  // owner: null for the player's arrows, or the enemy that shot it (it can't hit itself; it can hit the player).
  fire(origin, velocity, { power = 1, owner = null } = {}) {
    const mesh = createArrowMesh();
    mesh.position.copy(origin);
    mesh.lookAt(origin.clone().add(velocity));
    this.scene.add(mesh);
    this.arrows.push({ mesh, vel: velocity.clone(), stuck: false, age: 0, power, owner, origin: origin.clone() });
    if (this.arrows.length > this.max) {
      const old = this.arrows.shift();
      old.mesh.removeFromParent();
    }
  }

  update(dt) {
    if (this.arrows.some((a) => a.inBody)) this.arrows = this.arrows.filter((a) => !a.inBody);
    const g = 9.81, drag = 0.004;
    const prev = new THREE.Vector3(), step = new THREE.Vector3(), dir = new THREE.Vector3();
    for (const a of this.arrows) {
      if (a.stuck) continue;
      a.age += dt;
      prev.copy(a.mesh.position);
      const speed = a.vel.length();
      a.vel.addScaledVector(a.vel, -drag * speed * dt);
      a.vel.y -= g * dt;
      step.copy(a.vel).multiplyScalar(dt);
      const dist = step.length();
      dir.copy(step).normalize();

      // the player (enemy arrows only)
      const end = prev.clone().add(step);
      // an enemy arrow passing close to the listener whizzes by
      if (a.owner && !a.whizzed && this.audio?.at && this.listener) {
        const L = this.listener, t = THREE.MathUtils.clamp(L.clone().sub(prev).dot(step) / Math.max(1e-6, dist * dist), 0, 1);
        const c = prev.clone().addScaledVector(step, t), d = c.distanceTo(L);
        if (d < 4 && t > 0 && t < 1) { a.whizzed = true; this.audio.at(c).arrowWhiz(speed, 1 - d / 4); }
      }
      const pl = this.player;
      if (a.owner && !a.harmless && pl?.body?.ready && pl.state !== 'dead' && !pl.ghost && this.enemies?.playerHostileTo?.(a.owner) !== false) {
        const ph = pl.body.segmentHit(prev, end, 0.01);
        if (ph) {
          const res = pl.receiveAttack({
            type: 'arrow', power: Math.min(1, speed / 70), from: a.origin, hit: ph, dir: dir.clone(), attacker: a.owner, arrowMesh: a.mesh,
          });
          if (res === 'blocked') {
            // knocked out of the air
            a.vel.reflect(dir).multiplyScalar(0.18).add(new THREE.Vector3((Math.random() - 0.5) * 2, 2, (Math.random() - 0.5) * 2));
            a.harmless = true;
            this.onImpact?.('stone', ph.point, { power: 0.5 });
          } else if (res === 'hit') {
            a.stuck = true; a.inBody = true;
            continue;
          }
          // dodged (rolling): it flies on through
        }
      }

      // enemies (body capsules) — the enemy embeds the arrow in the hit bone
      if (this.enemies && !a.harmless) {
        const eh = this.enemies.segmentHit(prev, end, 0, a.owner);
        if (eh) {
          a.stuck = true;
          a.mesh.position.copy(eh.point);
          a.mesh.lookAt(eh.point.clone().add(dir));
          const res = this.enemies.applyHit(eh, { type: 'arrow', dir: dir.clone(), power: Math.min(1, speed / 70), arrowMesh: a.mesh, attacker: a.owner });
          this.onImpact?.('flesh', eh.point, { ...res, part: eh.part, power: a.power, alive: eh.enemy.alive });
          a.inBody = true; // the body owns it now: never recycled by the arrow cap
          continue;
        }
      }

      // object hits
      this.raycaster.set(prev, dir);
      this.raycaster.far = dist + 0.05;
      const hit = this.raycaster.intersectObjects(this.world.arrowTargets, false)[0];
      if (hit) {
        this.stick(a, hit.point.clone().addScaledVector(dir, 0.08), dir, hit.object);
        // push dummies
        const d = this.world.dummies.find((dm) => dm.hitMeshes.includes(hit.object));
        if (d) d.hit(dir.clone().setY(0).normalize(), 0.5);
        this.onImpact?.(hit.object.userData.surface ?? 'wood', hit.point, { power: a.power });
        continue;
      }
      a.mesh.position.add(step);
      a.mesh.lookAt(a.mesh.position.clone().add(a.vel));

      // terrain hit (analytic heightfield)
      const ground = this.world.heightAt(a.mesh.position.x, a.mesh.position.z);
      if (a.mesh.position.y <= ground) {
        // binary search the crossing point
        let lo = 0, hi = 1;
        const tmp = new THREE.Vector3();
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          tmp.copy(prev).addScaledVector(step, mid);
          if (tmp.y > this.world.heightAt(tmp.x, tmp.z)) lo = mid; else hi = mid;
        }
        tmp.copy(prev).addScaledVector(step, hi).addScaledVector(dir, 0.12);
        this.stick(a, tmp, dir, null);
        this.onImpact?.('ground', tmp, { power: a.power });
      }
      if (a.age > 12) this.stick(a, a.mesh.position, dir, null);
    }
  }

  stick(a, point, dir, object) {
    a.stuck = true;
    a.mesh.position.copy(point);
    a.mesh.lookAt(point.clone().add(dir));
    // Parent to moving objects (dummies) so the arrow wobbles with them.
    if (object && !object.isInstancedMesh) object.attach(a.mesh);
  }
}

// ---------- x-ray marker for a weapon you've lost ----------
// A thrown / dropped / stuck weapon of yours shows a soft gold silhouette and a small glow that draw over
// everything (walls, trees, bodies), so you always know where it is.
let glowTex = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,236,190,1)');
  grad.addColorStop(0.25, 'rgba(255,200,110,0.65)');
  grad.addColorStop(1, 'rgba(255,170,60,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}

function buildXray(obj, mid) {
  const x = new THREE.Group();
  x.name = 'xray';
  const mat = new THREE.MeshBasicMaterial({ color: 0xffc766, transparent: true, opacity: 0.4, depthTest: false, depthWrite: false, fog: false });
  for (const child of obj.children) {
    const cc = child.clone(true);
    cc.traverse((o) => {
      if (!o.isMesh) return;
      o.material = mat;
      o.castShadow = o.receiveShadow = false;
      o.renderOrder = 998;
    });
    x.add(cc);
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: 0xffffff, transparent: true, depthTest: false, depthWrite: false, fog: false, sizeAttenuation: false }));
  sprite.position.copy(mid);
  sprite.scale.setScalar(0.035);
  sprite.renderOrder = 999;
  x.add(sprite);
  x.userData = { mat, sprite };
  obj.add(x);
  obj.userData.xray = x;
  return x;
}

// on: show the marker; t: a running time for the pulse.
export function setWeaponXray(obj, on, t = 0) {
  let x = obj.userData.xray;
  if (!x) {
    if (!on) return;
    const mid = (obj.userData.tipLocal ?? obj.userData.headLocal ?? new THREE.Vector3(0, 0.8, 0)).clone().multiplyScalar(0.55);
    x = buildXray(obj, mid);
  }
  x.visible = on;
  if (!on) return;
  const p = 0.5 + 0.5 * Math.sin(t * 3.2);
  x.userData.mat.opacity = 0.28 + 0.22 * p;
  x.userData.sprite.material.opacity = 0.55 + 0.45 * p;
  x.userData.sprite.scale.setScalar(0.038 + 0.016 * p);
}
