// Dev-only test harness (loaded by main.js under `vite` dev, never in a build). From the browser console:
//   sim.start()                     run without pointer lock, enemies don't attack until told to
//   sim.clear()                     remove every enemy (bodies, pieces of bodies stay)
//   sim.spawn(n, { ahead, side, ai, weapon }) n enemies in front of the player; returns them
//   sim.ai(e, mode)                 'idle' (stand there) | 'dodge' (only defends) | 'normal'
//   sim.lay(e) / sim.kill(e)        knock down / kill on the spot
//   sim.bludgeon(e, zone, force)    a hammer blow to that zone (force 2.2 = thrown hammer)
//   sim.view('side' | 'behind' | 'top' | null, dist)   debug camera framing the player
//   sim.press(key, ms) / sim.lmb(ms) / sim.rmb()       hold inputs
//   sim.throwAt(e)                  a spear/hammer enemy throws at you now (then goes to fetch it); sim.thrown()
//   sim.wound(zone) / sim.kneel()   get hurt / start seeing to your wounds (E); sim.explode() blows you apart
//   sim.leaveSword(e, from)         run e through with your sword (from 'front' | 'back') and let go of it
//   sim.spearIn(e)                  throw your spear into e (it lodges, they go down with it in them)
//   sim.wait(ms), sim.status()
//
// Graphics testing (looking for what renders wrong, not for what plays wrong):
//   sim.watch(on = true)            a per-frame glitch monitor over every fighter (you, enemies, players online):
//                                   floating / flying ragdolls, the mesh off its ragdoll, stretched or NaN bones,
//                                   hidden or see-through body parts, living fighters bent over. sim.report() sums up,
//                                   sim.glitches holds every event ({ t, who, kind, info }).
//   sim.war(red = 6, blue = 6, skill = 'weak' | 'strong')   a faction war, you watching (the quickest crowd test)
//   sim.stage()                     a line-up in one frame: standing, knocked down, dead, launched, kneeling
//   sim.look(e, dist, side)         debug camera on a fighter (or a point); sim.look(null) = game camera
//   sim.slow(k)                     time scale (0.1 = slow motion, 1 = normal)
//   sim.clean()                     a clean yard: no enemies, no blood, no pieces of anyone lying about
//   sim.stress(s = 30)              waves of deaths by every means for s seconds, watched; returns the report
import * as THREE from 'three';
import { createSword } from './weapons.js';


// ---- graphics monitor ----
const BODY_BONES = ['Body', 'Hips', 'Abdomen', 'Torso', 'Chest', 'Neck', 'Head', 'ShoulderL', 'ShoulderR', 'UpperArmL', 'UpperArmR',
  'LowerArmL', 'LowerArmR', 'WristL', 'WristR', 'UpperLegL', 'UpperLegR', 'LowerLegL', 'LowerLegR', 'FootL', 'FootR'];
const _p = new THREE.Vector3(), _q = new THREE.Vector3(), _r = new THREE.Vector3();

function fighters(game) {
  const out = [];
  const P = game.player;
  if (P.model && !P.ghost) out.push({ who: 'you', f: P, model: P.model, alive: P.state !== 'dead', rag: P.rag, gone: P.gibbed || !P.model.visible });
  for (const e of game.enemies._enemies) {
    if (!e.model || e.disposed) continue;
    out.push({ who: 'e' + (e.simId ??= (fighters.n = (fighters.n ?? 0) + 1)), f: e, model: e.model, alive: e.alive, rag: e.rag, gone: e.gibbed || e.fading || !e.root.visible });
  }
  for (const [id, r] of game.mp?.avatars ?? []) if (r.model) out.push({ who: 'net:' + String(id).slice(0, 4), f: r, model: r.model, alive: r.alive !== false, rag: null, gone: r.gibbed || !r.root?.visible });
  return out;
}

function boneMap(F) {
  if (F.f._simBones) return F.f._simBones;
  const b = {};
  F.model.traverse((o) => { if (o.isBone && !b[o.name]) b[o.name] = o; });
  return (F.f._simBones = b);
}

// Bone-to-parent lengths of a fighter standing up (they never change: only rotations should). The feet hang off the
// Root in this rig (the leg IK / ragdoll place them): they're measured from the knee instead.
const LINK = { FootL: 'LowerLegL', FootR: 'LowerLegR' };
const linkOf = (bones, n) => (LINK[n] ? bones[LINK[n]] : bones[n].parent);
function boneLengths(bones) {
  const L = {};
  for (const n of BODY_BONES) {
    const b = bones[n], a = b && linkOf(bones, n);
    if (!b || !a?.isBone || !a.parent?.isBone) continue;
    L[n] = _p.setFromMatrixPosition(b.matrixWorld).distanceTo(_q.setFromMatrixPosition(a.matrixWorld));
  }
  return L;
}

// What else has hold of a body (for the reports).
const FLAGS = ['alive', 'down', 'air', 'lifted', 'nailed', 'impaled', 'deathHeld', 'topple', 'fading', 'spawnIn', 'gibbed'];
function flagsOf(f) {
  const on = FLAGS.filter((k) => f[k]);
  if (f.ragLaunched !== undefined) on.push(`launched ${(f.time - f.ragLaunched).toFixed(1)}s ago`);
  for (const k of Object.keys(f)) if (/spear|pinned|carried|skewer|stuck/i.test(k) && f[k] && typeof f[k] === 'object') on.push(k);
  return on.join(',') || '-';
}

function makeMonitor(game) {
  const M = { on: false, t: 0, events: [], last: new Map(), counts: {}, frame: 0, hunchT: new Map() };
  const heightAt = (x, z) => game.world.heightAt(x, z);
  const note = (who, kind, info) => {
    const key = who + kind, t = M.t;
    M.counts[kind] = (M.counts[kind] ?? 0) + 1;
    if (t - (M.last.get(key) ?? -9) < 1.5) return; // one line per fighter + kind every 1.5 s
    M.last.set(key, t);
    const ev = { t: +t.toFixed(2), who, kind, info };
    M.events.push(ev);
    if (M.events.length > 400) M.events.shift();
    if (M.log) console.warn('[sim glitch]', who, kind, info);
  };
  M.check = (dt) => {
    M.t += dt;
    if ((M.frame++ & 1) === 1) return; // every other frame is plenty
    for (const F of fighters(game)) {
      if (F.gone) continue;
      const bones = boneMap(F), who = F.who;
      // NaN / infinite anything: the whole mesh vanishes (or streaks across the screen)
      let bad = null;
      for (const n of BODY_BONES) { const b = bones[n]; if (b && !Number.isFinite(b.matrixWorld.elements[12] + b.matrixWorld.elements[13] + b.matrixWorld.elements[14])) { bad = n; break; } }
      if (bad) { note(who, 'nan', bad); continue; }
      // bones that changed length: a part pulled off the body (a torso, a shoulder, a neck that "disappears")
      // (measured once they've been animated a while: on their first frame the rig is still in its bind pose)
      if (F.alive && !F.f._simLen && !F.f.down && !F.rag?.active && (F.f.time ?? F.f.stateTime ?? 1) > 0.5) F.f._simLen = boneLengths(bones);
      if (F.f._simLen) {
        const L = F.f._simLen;
        for (const n in L) {
          if (L[n] < 0.02) continue;
          const d = _p.setFromMatrixPosition(bones[n].matrixWorld).distanceTo(_q.setFromMatrixPosition(linkOf(bones, n).matrixWorld));
          const k = d / L[n];
          if (k > (LINK[n] ? 1.12 : 1.35) || k < (LINK[n] ? 0.8 : 0.65)) { note(who, 'stretch', `${n} x${k.toFixed(2)}`); break; }
        }
      }
      // hidden / see-through body parts on someone who isn't fading
      if (F.alive && !F.f.spawnIn) { // (a new wave fades in on purpose)
        let hidden = null;
        F.model.traverse((o) => {
          if (hidden || !o.isSkinnedMesh) return;
          if (!o.visible) hidden = o.name + ' hidden';
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) if (m && (m.opacity < 0.99 || m.visible === false)) hidden = `${o.name} opacity ${m.opacity.toFixed(2)}`;
        });
        if (hidden && !F.model.visible) hidden = 'model hidden';
        if (hidden) note(who, 'hidden', hidden);
      }
      // the lowest body bone and the ground
      let low = Infinity, lowN = '', hx = 0, hz = 0;
      for (const n of BODY_BONES) {
        const b = bones[n]; if (!b) continue;
        _p.setFromMatrixPosition(b.matrixWorld);
        const h = _p.y - heightAt(_p.x, _p.z);
        if (h < low) { low = h; lowN = n; hx = _p.x; hz = _p.z; }
      }
      const R = F.rag;
      const deadFor = F.f.deathT ?? F.f.stateTime ?? 0;
      if (!F.alive && deadFor > 2.5 && !F.f.nailed && !F.f.deathHeld && !F.f.lifted && !F.f.impaled) {
        if (low > 0.25) note(who, 'float', `${lowN} ${low.toFixed(2)} m up ${R?.active ? (R.asleep ? 'rag asleep' : 'rag') : 'no rag'} (${flagsOf(F.f)})`);
        if (low < -0.35) note(who, 'sunk', `${lowN} ${low.toFixed(2)} m`);
      }
      if (R?.active && !R.recover) {
        // the drawn body where the simulated one is
        _p.setFromMatrixPosition(bones.Hips.matrixWorld);
        const off = _p.distanceTo(R.pelvis);
        if (off > 0.15) note(who, 'mesh≠rag', `hips ${off.toFixed(2)} m from the ragdoll (root ${F.f.position.distanceTo(R.pelvis).toFixed(2)} m; ${flagsOf(F.f)}; model y ${F.model.position.y.toFixed(2)})`);
        let vmax = 0;
        for (let i = 0; i < R.p.length; i++) vmax = Math.max(vmax, R.p[i].distanceTo(R.o[i]) * 120);
        const launched = F.f.ragLaunched !== undefined && F.f.time - F.f.ragLaunched < 3;
        if (vmax > (launched ? 30 : 12)) note(who, 'fly', `${vmax.toFixed(1)} m/s${launched ? ' (launched)' : ''}`);
        const ph = R.pelvis.y - heightAt(R.pelvis.x, R.pelvis.z);
        if (ph > (launched ? 6 : 1.6) && !F.alive && deadFor > 1.5) note(who, 'high', `pelvis ${ph.toFixed(2)} m up (${flagsOf(F.f)})`);
        if (R.asleep) {
          let lowP = Infinity;
          for (const v of R.p) lowP = Math.min(lowP, v.y - heightAt(v.x, v.z));
          if (lowP > 0.15) note(who, 'float', `ragdoll asleep ${lowP.toFixed(2)} m up`);
        }
      }
      // living and on their feet, but bent over (not attacking / kneeling / down / rolling / weak)
      if (F.alive && !R?.active) {
        const f = F.f;
        const busy = f.down || f.roll || f.attack || f.kneelW > 0.05 || f.weakness > 0.35 || f.impaled || f.offBlade || f.air || f.jump
          || f.state && !['move', 'idle'].includes(f.state);
        if (!busy) {
          _p.setFromMatrixPosition(bones.Hips.matrixWorld); _q.setFromMatrixPosition(bones.Neck.matrixWorld);
          _r.subVectors(_q, _p);
          const ang = Math.acos(THREE.MathUtils.clamp(_r.y / _r.length(), -1, 1)) * 57.3;
          const ht = ang > 28 ? (M.hunchT.get(f) ?? 0) + dt * 2 : 0;
          M.hunchT.set(f, ht);
          if (ht > 0.6) note(who, 'hunch', `spine ${ang.toFixed(0)}° off upright`);
        } else M.hunchT.set(f, 0);
      }
    }
  };
  return M;
}

export function installSim(game) {
  const { player, enemies, input, cam } = game;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fwd = () => player.forwardVec();
  const right = () => player.rightVec();
  const idle = function () { this.moveVel.set(0, 0, 0); this.root.rotation.y = this.facing; };

  const mon = makeMonitor(game);
  const upd = enemies.update.bind(enemies);
  enemies.update = (dt, focus) => { upd(dt, focus); if (mon.on) mon.check(dt); };
  const sim = {
    start() {
      if (enemies.mode === 'war' || player.ghost) game.startFight?.();
      game.runUnlocked = true;
      document.getElementById('overlay')?.classList.add('hidden');
      enemies.graceT = 1e9; // no one attacks until sim.ai(e, 'normal') / sim.fight()
      enemies.wavesOff = true; enemies.waveQueue.length = 0; // sim.waves(true) to bring waves back
      return 'sim on';
    },
    fight() { enemies.graceT = 0; return 'fight'; },
    waves(on = true) { enemies.wavesOff = !on; enemies.nextWaveT = -1; return on ? 'waves on' : 'waves off'; },
    party(n) { enemies.partySize = n; return n; },
    clear() {
      for (const e of [...enemies._enemies]) { e.alive = false; e.dispose(); }
      enemies._enemies.length = 0;
      enemies.respawnT = -1;
      return 'cleared';
    },
    spawn(n = 1, { ahead = 3, side = 0, spacing = 1.4, ai = 'idle', weapon, face = true } = {}) {
      const out = [];
      for (let i = 0; i < n; i++) {
        const p = player.position.clone().addScaledVector(fwd(), ahead).addScaledVector(right(), side + (i - (n - 1) / 2) * spacing);
        const e = enemies.spawn(p);
        e.position.copy(p); e.position.y = game.world.heightAt(p.x, p.z);
        if (face) e.facing = Math.atan2(player.position.x - p.x, player.position.z - p.z);
        if (weapon === 'bow') { e.weapon = 'bow'; e.swap = null; }
        else if (weapon) { e.setMelee(weapon); e.weapon = 'sword'; e.swap = null; } // 'sword' | 'spear' | 'hammer'
        sim.ai(e, ai);
        out.push(e);
      }
      enemies.respawnT = -1;
      return out;
    },
    ai(e, mode) {
      if (mode === 'idle') e._behaviour = function (dt) { if (this.down) { this._updateDown(dt); return; } idle.call(this); };
      else if (mode === 'dodge') {
        e._behaviour = function (dt, pp) {
          if (this.down) { this._updateDown(dt); return; }
          if (this.roll) { const d = new THREE.Vector3(); this._updateRoll(dt, d); return; }
          this.defenseCD = Math.max(0, (this.defenseCD ?? 0) - dt);
          const dirP = new THREE.Vector3(pp.x - this.position.x, 0, pp.z - this.position.z);
          const dist = Math.max(1e-4, dirP.length()); dirP.divideScalar(dist);
          this._defend(dt, player, dist, dirP);
          if (!this.roll) idle.call(this);
        };
      } else delete e._behaviour;
      return mode;
    },
    lay(e) { e.kickedDown?.(fwd()); return e; },
    kill(e) { e.die('trauma', fwd()); return e; },
    // A hammer blow to one zone of e from the player's side (force 2.2 = a thrown hammer). Returns receiveHit's result.
    bludgeon(e, zone = 'chest', force = 1, power = 1) {
      const c = e.caps.find((k) => k.zone === zone) ?? e.caps[0];
      const mid = c.pa.clone().lerp(c.pb, 0.5);
      const a = player.position.clone().setY(mid.y);
      if (a.distanceToSquared(mid) < 1e-4) a.x += 1;
      const hit = e.segmentHit(a, mid, 0.05);
      if (!hit) return null;
      hit.enemy = e;
      return enemies.applyHit(hit, { type: 'blunt', dir: mid.clone().sub(a).normalize(), power, force });
    },
    view(kind = 'side', dist = 4) {
      if (!kind) { game.debugCamera = null; return 'game camera'; }
      const c = game.debugCamera ?? new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.05, 500);
      const p = player.position, f = fwd(), r = right();
      if (kind === 'side') c.position.copy(p).addScaledVector(r, -dist).addScaledVector(f, dist * 0.35).setY(p.y + 1.6);
      else if (kind === 'behind') c.position.copy(p).addScaledVector(f, -dist).addScaledVector(r, 0.8).setY(p.y + 2);
      else if (kind === 'top') c.position.copy(p).addScaledVector(f, dist * 0.4).setY(p.y + dist * 2);
      c.lookAt(p.x + f.x * dist * 0.4, p.y + 1, p.z + f.z * dist * 0.4);
      game.debugCamera = c;
      return kind;
    },
    async press(code, ms = 100) { input.keys?.add?.(code); input.pressed?.add?.(code); await sleep(ms); input.keys?.delete?.(code); },
    async lmb(ms = 60) { input.lmb = true; input.lmbPressed = true; await sleep(ms); input.lmb = false; },
    rmb() { input.rmbPressed = true; },
    face(e) { const y = Math.atan2(e.position.x - player.position.x, e.position.z - player.position.z); player.facing = y; player.targetFacing = y; cam.yaw = y; return y; },
    // enemy throws / healing punishment
    throwAt(e) { // that spear / hammer enemy winds up and throws at you now (AI goes 'normal' so it runs + fetches)
      delete e._behaviour; e.foe = player;
      if (e.weapon !== 'sword' || (e.meleeKind !== 'spear' && e.meleeKind !== 'hammer')) return 'needs weapon spear|hammer';
      e._startThrow(); return 'throwing';
    },
    wound(zone = 'belly') { player.receiveAttack({ type: 'slash', power: 0.4, hit: player.body.fakeHit(player.position.clone().add(fwd()), zone) }); return player.state; },
    kneel() { if (!player.canBandage) sim.wound(); player.setState('move'); player.startBandage(); return player.state; }, // E: see to your wounds
    explode() { player.explode(fwd().setY(-0.6), 1, enemies.gibs); return player.state; },
    thrown() { return (enemies.thrown ?? []).map((t) => `${t.kind}:${t.obj.mode}${t.obj.gone ? ' gone' : ''}`); },
    // run e through with your sword and keep hold of it; force: what they do if you just stand there
    // ('rip' | 'kickKeep' | 'kickOut'), wait: how long you can stand there first
    impale(e, force = null, wait = 1) {
      const r = sim.leaveSword(e, 'front', true);
      if (r !== 'in them' || !e.impaled) return r;
      e.impaled.force = force; e.impaled.dawdleMax = wait;
      return 'held on your blade';
    },
    leaveSword(e, from = 'front', keep = false) {
      if (player.lodged || player.swordAway) return 'sword already out';
      player.setWeapon?.('sword');
      const c = e.caps.find((k) => k.zone === 'chest') ?? e.caps[0];
      const mid = c.pa.clone().lerp(c.pb, 0.5);
      const ef = new THREE.Vector3(Math.sin(e.facing), 0, Math.cos(e.facing)).multiplyScalar(from === 'back' ? -1 : 1);
      const a = mid.clone().addScaledVector(ef, 0.8);
      const hit = e.segmentHit(a, mid, 0.03);
      if (!hit) return 'no hit';
      hit.enemy = e;
      // stand where the thrust came from, facing it
      player.position.set(a.x, player.position.y, a.z).addScaledVector(ef, 0.3);
      player.facing = Math.atan2(-ef.x, -ef.z); player.targetFacing = player.facing;
      player.root.rotation.y = player.facing; player.root.updateMatrixWorld(true);
      player.beginImpale(hit, enemies);
      if (keep) return 'in them';
      player.letGoOfSword();
      player.position.addScaledVector(ef, 1.6); // and step back
      return 'left in them';
    },
    spearIn(e) {
      if (player.spearOut) return 'spear already out';
      const c = e.caps.find((k) => k.zone === 'chest') ?? e.caps[0];
      const mid = c.pa.clone().lerp(c.pb, 0.5);
      const from = player.position.clone().setY(mid.y);
      const dir = mid.clone().sub(from).normalize();
      player.spear.visible = true;
      player.releaseSpear(game.world, { aimPoint: mid.clone().addScaledVector(dir, 0.5), enemies });
      player.spearOut.throw(mid.clone().addScaledVector(dir, -1.6), dir.multiplyScalar(30));
      return 'thrown';
    },
    // e (a sword fighter, AI 'normal') runs you through now: then holds you on it and decides (kick / rip / pin...).
    // decide: force what they do with you ('kick' | 'rip' | 'tear' (two swords: halves you)).
    runThrough(e, decide = null) {
      const p = player;
      e.position.copy(p.position).addScaledVector(fwd(), 1.15); e.position.y = game.world.heightAt(e.position.x, e.position.z);
      e.facing = Math.atan2(p.position.x - e.position.x, p.position.z - e.position.z);
      e.foe = p; e.root.rotation.y = e.facing; e.root.updateMatrixWorld(true);
      e.nextMove = 'stab'; e._startAttack(1.15);
      const a = e.attack;
      a.t = a.active[0] * a.duration + 0.01; a.u = a.t / a.duration; a.swung = true;
      const hit = p.body.fakeHit(p.position.clone().add(new THREE.Vector3(0, 1.0, 0)).addScaledVector(fwd(), 0.5), 'belly');
      const res = p.receiveAttack({ type: 'stab', power: 1, from: e.position.clone(), hit, dir: fwd().negate(), attacker: e, skewer: true, blockable: false });
      if (res === 'skewered') { a.hold = true; a.holdT = 0; a.done = true; if (decide) { a.decided = true; a.force = decide; } }
      return res;
    },
    // give e a second sword (two-sword fighting)
    dual(e) { const m = createSword(); game.scene.add(m); e.takeSword(m); return !!e.sword2; },
    halve() { player.halve(right(), enemies.gibs, { from: player.position.clone().addScaledVector(fwd(), 1) }); return player.state; },
    floor() { return enemies.looseSwords(true).map((it) => `${it.floor ? 'floor' : it.drop ? 'corpse' : 'yours'} ${it.pos.distanceTo(player.position).toFixed(1)}m`); },
    stuck() { return enemies._enemies.map((e) => `${e.impaled ? 'IMP' : '-'} ${e.ai.pluck ? e.ai.pluck.kind + (e.ai.pluck.started ? '*' : '') : ''} ${e.attack?.kind ?? ''}`); },

    // ---- graphics testing ----
    watch(on = true, { log = false } = {}) {
      mon.on = on; mon.log = log;
      if (on) { mon.events.length = 0; mon.counts = {}; mon.last.clear(); mon.t = 0; }
      return on ? 'watching' : 'off';
    },
    get glitches() { return mon.events; },
    report() {
      const by = {};
      for (const e of mon.events) (by[e.kind] ??= []).push(`${e.t}s ${e.who}: ${e.info}`);
      return { seconds: +mon.t.toFixed(1), frames: mon.counts, examples: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.slice(0, 6)])) };
    },
    slow(k = 0.25) { game.timeScale = k; return k; },
    clean() {
      sim.clear();
      enemies.gore?.clearGround?.();
      const G = enemies.gibs;
      if (G) { for (const p of [...G.pieces]) G._remove(p); G.pieces.length = 0; }
      return 'clean';
    },
    war(red = 6, blue = 6, skill = 'weak') {
      game.startWar?.({ red, blue, skill });
      game.runUnlocked = true;
      document.getElementById('overlay')?.classList.add('hidden');
      return `war ${red} v ${blue}`;
    },
    // A debug camera on a fighter (or a point), from its side at dist; null = the game camera.
    look(target, dist = 3.5, side = 0.6) {
      if (!target) { game.debugCamera = null; return 'game camera'; }
      const p = target.isVector3 ? target : (target.rag?.active ? target.rag.pelvis : target.position);
      const c = game.debugCamera ?? new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.05, 500);
      c.aspect = innerWidth / innerHeight; c.updateProjectionMatrix();
      const yaw = (target.facing ?? 0) + side * Math.PI;
      c.position.set(p.x + Math.sin(yaw) * dist, p.y + dist * 0.45 + 0.4, p.z + Math.cos(yaw) * dist);
      c.lookAt(p.x, p.y + 0.4, p.z);
      game.debugCamera = c;
      return 'looking';
    },
    // Everyone in every state side by side, in front of you: for screenshots of what each one looks like.
    async stage() {
      sim.start(); sim.clear();
      const [stand, down, dead, launched, kneel, dual] = sim.spawn(6, { ahead: 4.5, spacing: 1.6 });
      sim.dual(dual);
      sim.lay(down); sim.kill(dead);
      launched.launch?.(fwd().multiplyScalar(3).setY(5));
      kneel.kneelW = 1; // (an idle AI leaves it there)
      sim.view('behind', 5);
      await sleep(2500);
      return { stand, down, dead, launched, kneel, dual };
    },
    // Fighters die every way there is, over and over, while the monitor watches. Returns the report.
    async stress(seconds = 30) {
      sim.start(); sim.clear(); sim.watch(true);
      const ways = [
        (e) => sim.kill(e),
        (e) => sim.bludgeon(e, 'chest', 2.2),
        (e) => sim.bludgeon(e, 'skull', 1),
        (e) => { sim.lay(e); setTimeout(() => e.alive && sim.kill(e), 600); },
        (e) => e.launch?.(new THREE.Vector3(Math.random() * 4 - 2, 6, Math.random() * 4 - 2)),
        (e) => { e.launch?.(new THREE.Vector3(0, 4, 0)); setTimeout(() => e.alive && sim.kill(e), 300); },
        (e) => sim.lay(e), // down and back up
        (e) => sim.spearIn(e),
      ];
      const end = performance.now() + seconds * 1000;
      let i = 0;
      while (performance.now() < end) {
        if (enemies._enemies.length > 10) sim.clear();
        const [e] = sim.spawn(1, { ahead: 3 + Math.random() * 4, side: Math.random() * 6 - 3, ai: Math.random() < 0.5 ? 'normal' : 'idle' });
        try { ways[i++ % ways.length](e); } catch (err) { console.warn('[sim stress]', err); }
        await sleep(1200);
      }
      await sleep(3000);
      return sim.report();
    },
    wait: sleep,
    status() {
      return {
        player: `${player.state} t${player.stateTime.toFixed(2)} ${player.weapon}`,
        enemies: enemies._enemies.map((e) => `${e.alive ? 'A' : 'd'}${e.down ? 'D' : ''}${e.air ? '^' : ''}${e.gibbed ? 'G' : ''} t${e.trauma.toFixed(0)}`).join(' '),
      };
    },
  };
  window.sim = sim;
  return sim;
}
