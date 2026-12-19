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
import * as THREE from 'three';
import { createSword } from './weapons.js';

export function installSim(game) {
  const { player, enemies, input, cam } = game;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const fwd = () => player.forwardVec();
  const right = () => player.rightVec();
  const idle = function () { this.moveVel.set(0, 0, 0); this.root.rotation.y = this.facing; };

  const sim = {
    start() {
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
