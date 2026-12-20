// Player: model, layered animation, locomotion, dodge roll, procedural sword moves (3 slashes, stab, block),
// bow draw & fire, blood (health). Emits gameplay events through onEvent(name, data) for audio/FX.
import * as THREE from 'three';
import { bloodBurst } from './enemy.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createSword, createBow, createArrowMesh, setSwordGlint, SOCKETS, createSpear, SPEAR_TIP, createHammer, HAMMER_HEAD, HAMMER_FACE, setWeaponXray } from './weapons.js';
import { HAMMER_GUARD, SWING, DIVE, DIVE_HOLD, DIVE_HIT, DIVE_RADIUS, HURL, HURL_RELEASE, PICKUP, PICKUP_GRAB, hammerRecover, LooseHammer } from './hammer.js';
import { SPEAR_GUARD, POKE, SPEAR_DIVE, SPEAR_DIVE_HOLD, SPEAR_DIVE_HIT, THROW, THROW_RELEASE, spearRecover, LooseSpear, spearQuat } from './spear.js';
import { worldPos, worldQuat, rotateBoneWorld, twoBoneIK, armLength, curlFingers, segmentDistance, gripHandle, fistCenter, LEG_HINGE, legIK, limitTurn, spreadTwist, seatFeet } from './ik.js';
import { createBandage } from './bandage.js';
import { GUARD, SLASHES, AIR_CUT, STAB, STAB_CHAMBER, BLOCK, samplePose, keysFrom, clonePose, lerpPose } from './moves.js';
import { PlayerBody, PLAYER_HIT } from './player-body.js';
import { Ragdoll } from './ragdoll.js';
import { CorpseFade } from './gibs.js';

const UP = new THREE.Vector3(0, 1, 0);
const _wallRay = new THREE.Raycaster();
const PLAYER_RADIUS = 0.35;
const TARGET_HEIGHT = 1.78; // metres

// Speeds (m/s). Default movement is a jog, Shift sprints, aiming the bow slows to a walk.
const JOG_SPEED = 4.0;
const SPRINT_SPEED = 6.6;
const AIM_WALK_SPEED = 1.7;
const GUARD_WALK_SPEED = 1.5;
const LOCK_WALK_SPEED = 2.5;    // locked on (Q): circling the target, facing it (Shift breaks into a free run)
const LOCK_FACE_STATES = new Set(['slash', 'stab', 'stabCharge', 'block', 'spearPoke', 'spearThrow', 'hammerSwing', 'hammerThrow', 'hammerDive', 'spearDive']);   // while charging a stab / blocking
const WALK_ANIM_SPEED = 1.35;   // speed the Walk clip looks right at, timeScale 1
const RUN_ANIM_SPEED = 4.6;     // speed the Run clip looks right at, timeScale 1

// Dodge roll
const ROLL_DURATION = 0.9;
const ROLL_PEAK_SPEED = 7.6;
const ROLL_IFRAMES = [0.06, 0.55];  // normalised window where incoming hits miss
const ROLL_EXIT = 0.72;             // from here the roll can flow into movement / attacks / another roll
const ROLL_STEER_RATE = 3.5;        // rad/s the roll can be redirected during its first half

// Sword
const STAB_HOLD_TIME = 0.2;     // hold LMB this long and the slash turns into a stab
const STAB_MAX_CHARGE = 0.9;
const BLOCK_WINDOW = 0.42;      // seconds the block is active after a tap
const BLOCK_COOLDOWN = 1.1;     // seconds before you can block again (reset by a successful block)
const SWORD_REACH_PAD = 0.04;
const PERFECT_BLOCK = [0.03, 0.15]; // blade landing this early in the tap = perfect block (deflect)
const RIPOSTE_WINDOW = 0.7;     // after a perfect block: seconds to start a faster cut
const RIPOSTE_SPEED = 1.3;      // that cut plays this much faster

const FULL_DRAW_TIME = 0.9;
const WEAPON_KEYS = [['Digit1', 'sword'], ['Digit2', 'bow'], ['Digit3', 'spear'], ['Digit4', 'hammer']];
const WEAPON_BUFFER = 0.8;      // a weapon key pressed while you're busy is remembered this long
const SWAP_FADE = 0.14;         // idle / carry crossfade on a weapon change (was the default 0.25)

// Spear
const SPEAR_STATES = new Set(['spearPoke', 'spearThrow', 'spearStuck', 'spearPull', 'spearDive']);
const SPEAR_THROW_SPEED = 44;
const HAMMER_STATES = new Set(['hammerSwing', 'hammerThrow', 'hammerPick', 'hammerDive']);
const HAMMER_THROW_SPEED = 21;
const HAMMER_REACH = 1.5;
const THROW_AIM = 0.36;         // spear / hammer throws: holding LMB freezes the wind-up here (aim), release lets fly
const SPEAR_REACH = 1.6;        // how close (to the shaft) you must be to take it back

// Impaling stabs
const IMPALE_PARTS = new Set(['torso', 'abdomen', 'neck', 'head']);
const IMPALE_DEPTH = 0.5;        // grip sits this far in front of the entry point (blade length 1.04 -> point comes out the back)
// Pulling a blade out: one click. Brace (and strain), rip it back along the blade, clear, recover.
// Out of a wall (with or without a body nailed on it) it's a longer, harder single wrench.
const PULL_BODY = { dur: 0.6, brace: 0.16, rel: 0.42, end: 0.62 };
const PULL_WALL = { dur: 1.05, brace: 0.42, rel: 0.6, end: 0.74 };
const RETRIEVE_RANGE = 1.6;
const KICK_DURATION = 0.72;    // right click while impaling: let go and boot them off the blade
const KICK_CONTACT = 0.38;     // fraction of the kick when the foot lands
// A thrust into a tree / rock / wall sticks: one hard wrench works it free (PULL_WALL).
const WALL_PEN = { wood: 0.2, stone: 0.13 }; // how far the point bites in
// Run someone through with a wall behind them: right click drives them back onto it and nails them there.
const WALL_PIN_RANGE = 1.7;    // from the entry wound, along the blade: how far back the wall may be
const PIN_BODY_BACK = 0.24;    // entry wound to their back
const PIN_EXTRA = 0.1;         // the blade is driven this much deeper into them
const PIN_DRIVE_TIME = 0.34;
// Booted off an enemy's blade: flat on your back, then up again (move / jump gets you up sooner).
const DOWN_MIN = 1.0, DOWN_MAX = 2.6;
// On the ground: C rolls you away (the clearest way out, away from them) and you come up running.
const ESCAPE_FROM = 0.3;       // the roll is picked up this far in (you're already on the ground)
const ESCAPE_AFTER = 0.45;     // seconds on the ground before you can roll away
const ESCAPE_RUN = 0.8;        // seconds of running out of it, even with no key held
export const MAX_BLOOD = 100;

// An enemy's sword left in you (they kicked you off it, or died holding it): R pulls it out, a bit more each press.
const BLADE_PULLS = 1;         // one effortful wrench gets it out
const BLADE_PULL_CD = 0.55;
const BLADE_PULL_TIME = 0.85;
const LODGED_SPEED = 3.0;      // you can still run with it in you (weak, no weapon)...
const LODGED_SPRINT = 4.3;     // ...just not well
const LODGED_BLEED = 1.6;      // blood per second while it's in
const PICKUP_RANGE = 1.8;

// Taking damage
const BLEED_FLOOR = 1;           // bleeding stops taking blood here (only a hit can kill)
const WEAK_BELOW = 0.35;         // below this fraction of blood you slow down...
const WEAK_SPEED = 0.72;         // ...to this at the floor
const REGEN_DELAY = 7;           // seconds without being hurt before blood starts coming back
const REGEN_RATE = 0.55;         // blood per second (slow: ~3 minutes from nearly dead)
const PATCHED_REGEN = 4;         // x regen once every wound is bandaged (until you're hurt again)
const PATCHED_DELAY = 1.5;       // ...and it starts this soon after
const KNEEL_DROP = 0.42;         // how far the hips come down on one knee
const WRAP_TIME = 0.8;           // seconds of healing glow before each part's bandage appears
const PLUCK_TIME = 0.4;          // pulling one arrow out
const SKEWER_PARTS = new Set(['torso', 'abdomen']);
// Weapons thrown at you by enemies (spear.js / hammer.js loose weapons with an owner).
const THROWN_SPEAR_DMG = 1.3;    // x the stab table: a javelin's full weight behind the point
const THROWN_SPEAR_LODGE = 0.5;  // chance a body hit (torso / belly) goes through and stays in you (R / E pulls it)
const THROWN_SPEAR_DEPTH = 0.55; // point this far past the entry wound (out of your back)
const THROWN_HAMMER_DMG = 1.7;   // x the blunt table: a heck of a lot (never gibs)
const THROWN_HAMMER_FORCE = 2.2; // wound force (bigger bruise / crushed skull, player-body.js)
const THROWN_HAMMER_GUARD = 12;  // extra damage when your guard is smashed by one
const SKEWER_BLEED = 3;          // blood per second while the blade is in you
const STAGGER_TIME = 0.5;

// Jump
const JUMP_SPEED = 4.9;
const GRAVITY = 15;
const AIR_ACCEL = 2.2;
const AIR_COOLDOWN = 1.0;   // after an air attack (sword cut, spear dive, hammer slam) before the next one
const LAND_DIP = 0.3;       // s: knees giving on landing
const rand = (a, b) => a + Math.random() * (b - a);
// riposte glint: a sharp flash, then a soft shimmer while the window lasts
const glint = (t) => (t <= 0 ? 0 : 1.4 * Math.exp(-t * 9) + 0.18 + 0.1 * Math.sin(t * 28));

const angleDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const smooth = THREE.MathUtils.smoothstep;

export { SOCKETS };

// One animation layer drives a subset of bones (e.g. upper body) with cross-fading.
class Layer {
  constructor(mixer, clips, root) {
    this.actions = {};
    for (const [name, clip] of Object.entries(clips)) this.actions[name] = mixer.clipAction(clip, root);
    this.current = null;
    this.currentName = null;
  }
  play(name, { fade = 0.2, once = false, timeScale = 1, syncTo = null, restart = false } = {}) {
    const next = this.actions[name];
    if (!next) return null;
    if (this.current === next && !restart) { next.timeScale = timeScale; return next; }
    const prev = this.current;
    next.reset();
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = once;
    next.timeScale = timeScale;
    if (syncTo) next.time = (syncTo.time / syncTo.getClip().duration) * next.getClip().duration;
    next.setEffectiveWeight(1).play();
    if (prev && prev !== next) next.crossFadeFrom(prev, fade, false);
    else if (prev === next) next.fadeIn(Math.min(fade, 0.08));
    this.current = next;
    this.currentName = name;
    return next;
  }
}

export class Player {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.position = this.root.position;
    this.facing = Math.PI;
    this.vel = new THREE.Vector3();
    this.state = 'move';          // move | roll | slash | stabCharge | stab | block | stagger | dead
    this.stateTime = 0;
    this.weapon = 'sword';
    this.blood = MAX_BLOOD;
    // toughness: x damage / bleeding from every blow (multiplayer.js applyToughness); 1 = normal
    this.damageScale = 1;
    this.bleedScale = 1;
    this.regenScale = 1;

    // bow
    this.aiming = false;
    this.draw = 0;
    this.bowCooldown = 0;
    this.releaseTime = 0;
    this.aimW = 0;

    // sword
    this.combo = 0;               // index of the next slash direction
    this.comboResetTimer = 0;
    this.queued = null;           // 'slash' | 'roll' | 'block' buffered input
    this.lmbHeld = 0;
    this.blockCooldown = 0;
    this.blockSucceeded = false;
    this.riposteT = 0;            // > 0: a perfect block just opened a riposte window
    this.riposting = false;       // the current cut is a riposte (faster)
    this.staggerCanBlock = false; // knocked wide by a perfect block, but you can still get a guard up
    this.procW = 0;               // weight of the procedural sword pose
    this.procPose = clonePose(GUARD);
    this.melee = null;            // { keys, duration, hitType, active, lunge, power, hit:Set }
    this.stabCharge = 0;
    this.prevTip = null;
    this.edgeDir = new THREE.Vector3(1, 0, 0);

    this.rollDir = new THREE.Vector3();
    this.rollEntrySpeed = 0;
    this.onWeaponChange = null;
    this.pendingWeapon = null;    // weapon key pressed while busy: switched to as soon as you're free
    this.pendingWeaponT = 0;
    this.onEvent = null;          // (name, data) => void
    this.sockets = SOCKETS;       // exposed for live tuning
    this.footPhase = 0;

    this.body = null;             // PlayerBody: hit capsules, wounds, bleeding
    this.bleedRate = 0;
    this.sinceHurt = 99;
    this.skewer = null;           // { enemy, dir } while run through on an enemy's blade
    this.staggerTime = STAGGER_TIME;
    this.vy = 0;
    this.airborne = false;

    this.impaledBy = null;        // an enemy's sword stuck in you: { mesh, socket, pulls, cd, slid, inside, tween }
    this.groundSwords = [];       // pulled-out enemy swords lying about (R picks one up)
  }

  initBody(gore, audio) {
    this.body = new PlayerBody(gore, audio);
    if (this.model) this.body.attach(this.model);
  }

  emit(name, data) { this.onEvent?.(name, data); }

  async load(url) {
    const gltf = await new GLTFLoader().loadAsync(url);
    const model = gltf.scene;
    model.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = true;
        o.frustumCulled = false; // skinned bounds are unreliable
        if (o.material) { o.material.roughness = Math.max(o.material.roughness ?? 0.8, 0.6); o.material.metalness = 0; }
      }
    });
    const backpack = model.getObjectByName('Backpack');
    if (backpack) backpack.visible = false;
    this.model = model;
    this.root.add(model);
    // falls: a ragdoll takes over from the clips (ragdoll.js). Made before any clip has posed the rig.
    this.rag = new Ragdoll(model, {
      root: this.root, groundAt: (x, z) => this.groundAt?.(x, z) ?? 0, colliders: () => this.worldColliders ?? [],
      turn: (d) => { this.facing += d; this.root.rotation.y = this.facing; },
      onLand: () => { if (this.state === 'dead' && !this.deadLanded) { this.deadLanded = true; this.emit('downLand'); } },
    });

    // Split every clip into upper-body (Torso and children) and lower-body tracks.
    const torso = model.getObjectByName('Torso');
    const upperBones = new Set();
    torso.traverse((o) => upperBones.add(o.name));
    const upperClips = {}, lowerClips = {};
    for (const clip of gltf.animations) {
      const name = clip.name.split('|').pop();
      const isUpper = (t) => upperBones.has(t.name.split('.')[0]);
      upperClips[name] = new THREE.AnimationClip(name + '_U', clip.duration, clip.tracks.filter(isUpper));
      lowerClips[name] = new THREE.AnimationClip(name + '_L', clip.duration, clip.tracks.filter((t) => !isUpper(t)));
    }
    this.clipNames = Object.keys(upperClips);
    // Bones posed procedurally. Some clips have no keys for them, so they are reset to their rest pose
    // every frame before the mixer runs (otherwise offsets accumulate).
    this.procBones = [];
    for (const n of ['Torso', 'Head', 'UpperArmL', 'LowerArmL', 'WristL', 'UpperArmR', 'LowerArmR', 'WristR']) {
      model.getObjectByName(n).traverse((o) => { if (!this.procBones.some((e) => e.bone === o)) this.procBones.push({ bone: o, rest: o.quaternion.clone() }); });
    }
    // the feet hang off the Root on this rig and the leg IK moves them; idle clips don't key them, so they're put
    // back to what the mixer last gave them before it runs (else an IK'd foot would stay where it was left)
    this.feetSaved = ['FootL', 'FootR'].map((n) => model.getObjectByName(n)).filter(Boolean).map((b) => [b, b.position.clone(), b.quaternion.clone()]);
    this.feetSeat = ['L', 'R'].map((s) => [model.getObjectByName('Foot' + s), model.getObjectByName(`LowerLeg${s}_end`)]).filter(([f, e]) => f && e);
    this.mixer = new THREE.AnimationMixer(model);
    this.upper = new Layer(this.mixer, upperClips, model);
    this.lower = new Layer(this.mixer, lowerClips, model);
    this.upper.play('Idle_Sword', { fade: 0 });
    this.lower.play('Idle_Sword', { fade: 0 });
    this.mixer.update(0);

    // Normalise to a real-world height.
    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model, true);
    const h = box.max.y - box.min.y;
    model.scale.multiplyScalar(TARGET_HEIGHT / h);
    model.updateMatrixWorld(true);
    box.setFromObject(model, true);
    model.position.y -= box.min.y;
    this.modelBase = { pos: model.position.clone(), quat: model.quaternion.clone() };

    this.bones = {};
    for (const s of Object.values(SOCKETS)) this.bones[s.bone] = model.getObjectByName(s.bone);
    const bone = (n) => model.getObjectByName(n);
    this.ik = {
      torso: bone('Torso'), chest: bone('Chest'), head: bone('Head'),
      upperL: bone('UpperArmL'), lowerL: bone('LowerArmL'), wristL: bone('WristL'),
      upperR: bone('UpperArmR'), lowerR: bone('LowerArmR'), wristR: bone('WristR'),
    };

    this.sword = createSword();
    this.spear = createSpear();
    this.scene.add(this.spear);
    this.spearOut = null;          // LooseSpear once it has left your hands
    this.hammer = createHammer();
    this.scene.add(this.hammer);
    this.hammerOut = null;         // LooseHammer once thrown
    this.bow = createBow();
    this.nockedArrow = createArrowMesh();
    this.nockedArrow.visible = false;
    this.scene.add(this.sword, this.bow.group, this.nockedArrow);
  }

  // ---------- helpers ----------
  forwardVec(out = new THREE.Vector3()) { return out.set(Math.sin(this.facing), 0, Math.cos(this.facing)); }
  rightVec(out = new THREE.Vector3()) { return out.set(-Math.cos(this.facing), 0, Math.sin(this.facing)); }
  actionDuration(name) { return this.upper.actions[name].getClip().duration; }
  get isMeleeState() {
    return this.state === 'slash' || this.state === 'stab' || this.state === 'stabCharge' || this.state === 'block'
      || this.state === 'impaled' || this.state === 'pullOut' || this.state === 'recover' || SPEAR_STATES.has(this.state) || HAMMER_STATES.has(this.state);
  }
  get spearAway() { return !!this.spearOut && !this.spearOut.held; }
  // The sword is out of the player's hands: lodged in a body, or lying on the ground.
  get swordAway() { return !!((this.lodged && !this.lodged.held) || this.swordLoose || this.swordGone); }
  get invulnerable() {
    if (this.state !== 'roll') return false;
    const u = this.stateTime / ROLL_DURATION;
    return u >= ROLL_IFRAMES[0] && u <= ROLL_IFRAMES[1] + (this.escape ? 0.12 : 0);
  }
  get blocking() { return this.state === 'block' && this.stateTime >= 0.03 && this.stateTime <= BLOCK_WINDOW; }

  // a spear / hammer held wound back to throw: the camera tightens like the bow's
  get throwAiming() { return (this.state === 'spearThrow' || this.state === 'hammerThrow') && !!this.melee?.aimed && !this.melee.thrown; }

  setState(s) { this.state = s; this.stateTime = 0; this.rmbQ = false; }

  moveInput(input, cam) {
    const f = cam.flatForward(), r = cam.flatRight();
    const v = new THREE.Vector3();
    if (input.down('KeyW')) v.add(f);
    if (input.down('KeyS')) v.sub(f);
    if (input.down('KeyD')) v.add(r);
    if (input.down('KeyA')) v.sub(r);
    return v.lengthSq() > 0 ? v.normalize() : v;
  }

  equip(weapon) {
    if (weapon === this.weapon || this.state !== 'move' || this.impaledBy) return;
    this.weapon = weapon;
    this.aiming = false;
    this.draw = 0;
    this.emit('bowDrawStop');
    this.emit('swap', { weapon });
    this.onWeaponChange?.(weapon);
    this.nextFade = SWAP_FADE;
  }

  // 1-4 pressed: switch now if you can, else remember it for a moment and switch as soon as you're free.
  requestWeapon(weapon) {
    if (this.state === 'dead') return;
    if (weapon === this.weapon) { this.pendingWeapon = null; return; } // already in hand (and drop an earlier request)
    this.pendingWeapon = weapon;
    this.pendingWeaponT = WEAPON_BUFFER;
    if (this.queued && this.queued !== 'roll') this.queued = null; // a follow-up attack queued for the old weapon
  }

  // Can the weapon in hand be swapped right now? 'now': yes; 'cancel': yes, by dropping what you're doing; false: not yet
  weaponSwitchMode() {
    if (this.impaledBy || this.bandage) return false;
    const m = this.melee;
    switch (this.state) {
      case 'move': return 'now';
      case 'recover': case 'stabCharge': return 'cancel';
      case 'block': return this.stateTime > BLOCK_WINDOW ? 'cancel' : false; // not while the guard is live
      case 'slash': case 'stab': case 'spearPoke': case 'hammerSwing': // the tail end, once the hit window is over
        return m?.active && this.stateTime / m.duration >= m.active[1] ? 'cancel' : false;
      case 'spearThrow': case 'hammerThrow': return m?.hold ? 'cancel' : false; // wound back, not yet let go
      default: return false; // rolling, hit, down, run through, weapon stuck in something...
    }
  }

  applyPendingWeapon() {
    const w = this.pendingWeapon;
    if (!w) return;
    if (w === this.weapon || this.state === 'dead') { this.pendingWeapon = null; return; }
    const mode = this.weaponSwitchMode();
    if (!mode) return;
    this.pendingWeapon = null;
    if (mode === 'cancel') { this.melee = null; this.queued = null; this.setState('move'); }
    this.equip(w);
  }

  // The nearest of your lost weapons you could take back right now.
  get pickupTarget() {
    const c = [];
    if (this.retrievable) c.push(['sword', this.swordGripWorld().setY(this.position.y).distanceTo(this.position)]);
    const fs = this.floorSword;
    if (fs) c.push(['floorSword', fs.d]);
    if (this.spearRetrievable) c.push(['spear', this.spearOut.distanceTo(this.position)]);
    if (this.hammerRetrievable) c.push(['hammer', this.hammerOut.distanceTo(this.position)]);
    if (!c.length) return null;
    // the one already in hand first, then the closest
    return c.sort((a, b) => (a[0] === this.weapon ? -1 : b[0] === this.weapon ? 1 : a[1] - b[1]))[0][0];
  }

  // F: take back a lost weapon whatever you're holding (it's in your hands afterwards).
  // A sword lying on the ground (one of the fallen's, or one let drop) in reach, while yours isn't in your hands.
  get floorSword() {
    const E = this.enemies;
    if (!this.swordAway || this.state !== 'move' || this.impaledBy || this.ghost || !E?.looseSwords) return null;
    let best = null, bd = RETRIEVE_RANGE;
    for (const it of E.looseSwords(false)) {
      const d = Math.hypot(it.pos.x - this.position.x, it.pos.z - this.position.z);
      if (d < bd) { bd = d; best = { it, d }; }
    }
    return best;
  }

  // F on a sword lying there: it's yours now. Your own is left to the world: in someone's body it's theirs (they may
  // pull it out and keep it), on the ground or in a wall it lies there a while and is gone.
  takeFloorSword(fs) {
    const E = this.enemies, mesh = fs && E?.takeLooseSword(fs.it);
    if (!mesh) return;
    const old = this.sword;
    setWeaponXray(old, false);
    setSwordGlint(old, 0);
    if (this.swordGone) { old.removeFromParent(); }
    else if (this.lodged) {
      const L = this.lodged;
      this.lodged = null;
      if (!L.wall && L.enemy && !L.enemy.gone) E.leaveInBody(L.enemy, old, L.socket);
      else { L.socket.removeFromParent(); E.discardWeapon(old, { wall: true, wait: 40 }); }
    } else if (this.swordLoose) {
      this.swordLoose = null;
      E.dropSword(old);
    }
    this.sword = mesh;
    mesh.visible = true;
    if (!mesh.parent) this.scene.add(mesh);
    this.swordGone = false;
    this.emit('swap', { weapon: 'sword' });
  }

  // An enemy has kept your sword (pulled it out of themselves / a teammate, or picked it up off the ground). Returns
  // the mesh, now theirs. You're left with nothing in that hand until you pick a sword up (or respawn).
  swordTaken() {
    const old = this.sword;
    if (this.lodged) { this.lodged.socket.removeFromParent(); this.lodged = null; }
    this.swordLoose = null;
    setWeaponXray(old, false);
    setSwordGlint(old, 0);
    const s = createSword();
    s.visible = false;
    this.scene.add(s);
    this.sword = s;
    this.swordGone = true;
    this.emit('swordTaken');
    return old;
  }

  pickUp(w) {
    this.pendingWeapon = null;
    if (w === 'floorSword') {
      if (this.weapon !== 'sword') this.equip('sword');
      if (this.weapon === 'sword') this.takeFloorSword(this.floorSword);
      return;
    }
    if (w !== this.weapon) this.equip(w);
    if (this.weapon !== w) return;
    if (w === 'sword') this.retrieveSword();
    else if (w === 'spear') this.startSpearPull();
    else this.startHammerPick();
  }

  // ---------- state entries ----------
  startRoll(dir, input) {
    const wasAiming = this.aiming;
    this.escape = false;
    this.setState('roll');
    this.aiming = false;
    this.draw = 0;
    if (wasAiming) this.emit('bowDrawStop');
    this.queued = null;
    this.melee = null;
    this.rollDir.copy(dir.lengthSq() > 0 ? dir : this.forwardVec());
    if (this.airborne) this.vy = Math.min(this.vy, 0);
    // carry existing momentum into the roll so it starts without a hitch
    this.rollEntrySpeed = Math.max(0, this.vel.dot(this.rollDir));
    const ts = this.actionDuration('Roll') / ROLL_DURATION;
    this.upper.play('Roll', { fade: 0.12, once: true, timeScale: ts, restart: true });
    this.lower.play('Roll', { fade: 0.12, once: true, timeScale: ts, restart: true });
    this.emit('roll');
  }

  // C on the ground: roll out of it the clearest way (away from whoever's on you, not into a tree or a wall; the
  // way you're pushing if that's good too) and come up running.
  startEscapeRoll(move, ctx, world) {
    const dir = this.escapeDir(move, ctx, world);
    const yaw = Math.atan2(dir.x, dir.z);
    this.facing = yaw; this.targetFacing = yaw;
    this.root.rotation.y = yaw;
    this.down = null;
    this.setState('roll');
    this.escape = true;
    this.queued = null; this.melee = null;
    this.rollDir.copy(dir);
    this.rollEntrySpeed = 2.5;
    this.stateTime = ROLL_DURATION * ESCAPE_FROM; // already down there: picked up from the tumble
    const ts = this.actionDuration('Roll') / ROLL_DURATION;
    for (const L of [this.upper, this.lower]) {
      const a = L.play('Roll', { fade: 0.08, once: true, timeScale: ts, restart: true });
      if (a) a.time = a.getClip().duration * ESCAPE_FROM;
    }
    if (this.rag?.active) this.rag.beginRecover(0.22, { turn: false }); // from how you lie into the roll
    if (this.impaledBy) { this.blood = Math.max(BLEED_FLOOR, this.blood - 4); this.sinceHurt = 0; } // rolling on a blade through you
    this.emit('roll');
  }

  escapeDir(move, ctx, world) {
    const foes = [];
    const E = ctx?.enemies;
    for (const e of E?.enemies ?? []) {
      if (!e.alive || e.gone || e.down || (E.playerHostileTo && !E.playerHostileTo(e))) continue;
      if (e.position.distanceTo(this.position) < 12) foes.push(e.position);
    }
    const d = new THREE.Vector3(), p = new THREE.Vector3();
    let best = this.forwardVec().negate(), bestS = -Infinity;
    for (let i = 0; i < 24; i++) {
      const yaw = (i / 24) * Math.PI * 2;
      d.set(Math.sin(yaw), 0, Math.cos(yaw));
      let s = 0;
      // a tree, rock or the wall in the way: a short roll into it is no escape
      for (let t = 0.5; t <= 3.5; t += 0.5) {
        p.copy(this.position).addScaledVector(d, t);
        let blocked = !!world?.outside?.(p);
        if (!blocked) for (const c of world?.colliders ?? []) if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < (c.r + 0.4) ** 2) { blocked = true; break; }
        if (blocked) { s -= 7 * (1 - t / 4.5); break; }
      }
      // away from them: the nearer they are the more they count; don't roll past anyone
      p.copy(this.position).addScaledVector(d, 3);
      for (const f of foes) {
        const dx = f.x - this.position.x, dz = f.z - this.position.z, r = Math.max(0.3, Math.hypot(dx, dz));
        const w = 1 / Math.max(1, r * 0.45);
        s -= ((dx * d.x + dz * d.z) / r) * 3 * w;
        s += Math.min(Math.hypot(f.x - p.x, f.z - p.z), 5) * 0.5 * w;
      }
      if (move.lengthSq() > 0) s += 1.6 * d.dot(move);
      s += Math.random() * 0.05;
      if (s > bestS) { bestS = s; best = d.clone(); }
    }
    return best;
  }

  startMelee(move, keys, state, extra = {}) {
    this.setState(state);
    this.melee = { move, keys, duration: move.duration, active: move.active, lunge: move.lunge, hit: new Set(), swingEmitted: false, ...extra };
    this.prevTip = null;
  }

  startSlash(dir) {
    const move = SLASHES[this.combo % SLASHES.length];
    this.combo = (this.combo + 1) % SLASHES.length;
    this.comboResetTimer = 1.0;
    if (dir.lengthSq() > 0) this.targetFacing = Math.atan2(dir.x, dir.z);
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    const speed = this.riposteT > 0 ? RIPOSTE_SPEED : 1;
    this.riposting = speed > 1;
    this.riposteT = 0;
    this.startMelee(move, keysFrom(start, move), 'slash', { hitType: 'slash', power: move.name === 'overhead' ? 1 : 0.75, fresh: true, duration: move.duration / speed, riposte: this.riposting });
    const ts = this.actionDuration('Sword_Slash') / (move.duration / speed);
    this.lower.play('Sword_Slash', { fade: 0.12, once: true, timeScale: ts, restart: true });
    this.upper.play('Idle_Sword', { fade: 0.15 });
  }

  startStabCharge() {
    // morph from wherever the sword is into the chamber and hold there
    const hold = { duration: 0.22, keys: [{ t: 0, ...clonePose(this.procPose) }, { t: 1, ...clonePose(STAB_CHAMBER) }] };
    this.startMelee(hold, hold.keys, 'stabCharge', { hitType: null });
    this.stabCharge = 0;
    this.emit('stabCharge');
    this.lower.play('Idle_Sword', { fade: 0.2 });
  }

  startStab() {
    const power = 0.45 + 0.55 * Math.min(1, this.stabCharge / STAB_MAX_CHARGE);
    this.startMelee(STAB, keysFrom(this.procPose, STAB), 'stab', { hitType: 'stab', power });
    this.emit('stabThrust', { power });
  }

  startBlock() {
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    const raise = 0.1 / (BLOCK_WINDOW + 0.25), hold = BLOCK_WINDOW / (BLOCK_WINDOW + 0.25);
    const move = {
      duration: BLOCK_WINDOW + 0.25,
      keys: [{ t: 0, ...clonePose(start) }, { t: raise, ...clonePose(BLOCK) }, { t: hold, ...clonePose(BLOCK) }, { t: 1, ...clonePose(GUARD) }],
    };
    this.startMelee(move, move.keys, 'block', { hitType: null });
    this.blockCooldown = BLOCK_COOLDOWN;
    this.blockSucceeded = false;
    this.emit('blockRaise');
  }

  // ---------- incoming damage ----------
  // attack: { type: 'slash'|'stab', power, from: Vector3, hit (body capsule hit), dir, edge, attacker, damage? }
  // returns 'dodged' | 'blocked' | 'hit' | 'skewered' | 'ignored'
  receiveAttack({ type = 'slash', power = 0.8, damage = null, from = null, hit = null, dir = null, edge = null, attacker = null, arrowMesh = null,
    skewer = type === 'stab', blockable = type !== 'stab', knockDown = false, force = 1 } = {}) {
    if (this.state === 'dead') return 'ignored';
    if (this.invulnerable) return 'dodged';
    const toAttacker = from ? from.clone().sub(this.position).setY(0).normalize() : this.forwardVec();
    if (this.blocking && blockable && type === 'blunt' && toAttacker.dot(this.forwardVec()) > 0.1) {
      // a sword held up against a maul: it holds, just, but the guard is smashed aside and you reel back
      this.emit('blocked', { type, incoming: true, perfect: false, point: this.bladeContactPoint(from) });
      this.blood = Math.max(0, this.blood - 4 * this.damageScale);
      if (this.blood <= 0) { this.die(); return 'hit'; }
      this.stagger(toAttacker, 2.6, 0.6);
      return 'guardBroken';
    }
    if (this.blocking && blockable && toAttacker.dot(this.forwardVec()) > 0.1) {
      const perfect = this.stateTime <= PERFECT_BLOCK[1] && type !== 'arrow';
      this.blockSucceeded = true;
      this.blockCooldown = 0;            // a clean block lets you block again immediately
      this.vel.addScaledVector(toAttacker, perfect ? -0.8 : -1.6);
      if (perfect) this.riposteT = RIPOSTE_WINDOW;
      this.emit('blocked', { type, incoming: true, perfect, point: this.bladeContactPoint(from) });
      return perfect ? 'perfect' : 'blocked';
    }
    if (!hit && this.body?.ready) hit = this.body.fakeHit(from ?? this.position.clone().add(this.forwardVec()), type === 'stab' ? 'belly' : 'chest');
    const [base, bleed] = (PLAYER_HIT[type] ?? PLAYER_HIT.slash)[hit?.zone] ?? [18, 0.6];
    const ps = 0.6 + 0.4 * power;
    let dmg = (damage ?? base * ps * rand(0.9, 1.1)) * this.damageScale;
    const hitDir = (dir ? dir.clone() : toAttacker.clone().negate()).normalize();
    const info = hit && this.body?.ready ? this.body.wound({ type, hit, dir: hitDir, edge, power, bleed: bleed * ps * this.bleedScale, force }) : null;
    if (info?.reopened) { // struck in the same place again: the old wound tears open
      dmg *= 1.45;
      info.wound.bleed0 *= 1.6;
      bloodBurst(this.body.gore, info.surf.point, hitDir.clone().negate().addScaledVector(info.surf.normal, 1.2).normalize(), 0.4 + 0.2 * power);
    }
    if (arrowMesh && info) this.body.embedArrow(arrowMesh, info.surf, hitDir, hit.bone);
    this.blood = Math.max(0, this.blood - dmg);
    this.sinceHurt = 0;
    this.patchedUp = false; // a fresh wound: back to slow healing until it's seen to
    this.emit('hurt', { amount: dmg / MAX_BLOOD, type, zone: hit?.zone ?? null, dir: hitDir });
    if (this.blood <= 0) { if (info) { bloodBurst(this.body.gore, info.surf.point, hitDir, 0.8 + 0.4 * power); this.burstDone = true; } this.die(); return 'hit'; }
    if (this.state === 'skewered' || this.state === 'down') return 'hit'; // already pinned / on the ground: just more damage

    // a committed thrust to the body runs you through
    if (type === 'stab' && skewer && attacker && hit && SKEWER_PARTS.has(hit.part) && power >= 0.5 && !this.airborne && !this.impaledBy) {
      this.dropEverything();
      this.skewer = { enemy: attacker, dir: hitDir.clone() };
      this.body?.skewer(hit, hitDir, info);
      this.setState('skewered');
      this.vel.set(0, 0, 0);
      const a = this.upper.play('HitRecieve_2', { fade: 0.08, once: true, timeScale: 0.45, restart: true });
      this.lower.play('HitRecieve_2', { fade: 0.08, once: true, timeScale: 0.45, restart: true });
      if (a) a.clampWhenFinished = true;
      this.emit('skewered');
      return 'skewered';
    }

    // arrows to the limbs don't stop you; anything else staggers
    if (type === 'arrow' && (hit?.part === 'arm' || hit?.part === 'hand' || hit?.part === 'leg' || hit?.part === 'foot')) return 'hit';
    // a hammer blow takes you off your feet
    if (type === 'blunt' && knockDown && !this.airborne) { this.knockDown(toAttacker.clone().negate(), { hammer: true }); this.emit('hammered', { dir: hitDir }); return 'hit'; }
    this.stagger(toAttacker, type === 'arrow' ? 1.2 : 2.2, type === 'arrow' ? 0.3 : STAGGER_TIME);
    return 'hit';
  }

  // Online: the other player's screen showed your guard catching their cut (multiplayer.js).
  remoteBlocked(perfect, from) {
    if (this.state === 'dead') return;
    const toAttacker = from.clone().sub(this.position).setY(0).normalize();
    this.blockSucceeded = true;
    this.blockCooldown = 0;
    this.vel.addScaledVector(toAttacker, perfect ? -0.8 : -1.6);
    if (perfect) this.riposteT = RIPOSTE_WINDOW;
    this.emit('blocked', { type: 'slash', incoming: true, perfect, point: this.bladeContactPoint(from) });
  }

  // Your cut was blocked: the blade rebounds and you're open for a moment.
  // perfect: they deflected it cleanly, you're knocked wide (but can still get a guard up in time);
  // otherwise both blades bounce and you're straight back to neutral.
  recoilFromBlock(enemy, perfect = false) {
    this.emit('blocked', { type: 'slash', byEnemy: true, perfect, point: this.bladeContactPoint(enemy?.position) });
    const away = enemy ? this.position.clone().sub(enemy.position).setY(0).normalize() : this.forwardVec().negate();
    if (perfect) { this.stagger(away.negate(), 1.8, 0.5); this.staggerCanBlock = true; }
    else this.stagger(away.negate(), 0.8, 0.2);
  }

  // Roughly where two blades meet: a third of the way down your blade, toward the other fighter.
  bladeContactPoint(other) {
    if (this.weapon === 'spear' && !this.spearOut) {
      return this.spear.localToWorld(new THREE.Vector3(0, SPEAR_TIP * 0.8, 0));
    }
    const grip = this.sword.position, tip = this.sword.localToWorld(this.sword.userData.tipLocal.clone());
    const p = grip.clone().lerp(tip, 0.65);
    if (!this.sword.visible || p.distanceTo(this.position) > 2.5) {
      p.copy(this.position).addScaledVector(this.forwardVec(), 0.55); p.y += 1.45;
    }
    return p;
  }

  // Drop whatever you were doing (hit or run through).
  dropEverything() {
    if (this.bandage) this.abortBandage();
    if (this.state === 'kick' && this.kick && !this.kick.hit) this.kick.enemy.letGo?.(); // knocked out of the kick before it landed
    this.kick = null;
    if (this.lodged?.held && (this.state === 'impaled' || this.state === 'pullOut')) this.letGoOfSword();
    this.drive = null;
    if (this.aiming) this.emit('bowDrawStop');
    this.aiming = false; this.draw = 0; this.melee = null; this.queued = null;
    // hands off the spear if it's stuck somewhere (a pull in progress just stops)
    if (this.spearOut?.held) {
      const S = this.spearOut;
      S.held = false; S.slide = 0;
      if (S.mode === 'body' && S.host && !S.host.enemy.gone) S.host.enemy.letGo?.();
    }
    this.spull = null;
  }

  stagger(toAttacker, push, time) {
    this.dropEverything();
    this.setState('stagger');
    this.staggerCanBlock = false;
    this.riposteT = 0;
    this.staggerTime = time;
    if (toAttacker) this.vel.addScaledVector(toAttacker, -push);
    const clip = Math.random() < 0.5 ? 'HitRecieve' : 'HitRecieve_2';
    this.upper.play(clip, { fade: 0.06, once: true, restart: true });
    this.lower.play(clip, { fade: 0.06, once: true, restart: true });
  }

  // The enemy wrenched the blade back out.
  ripFree(enemy) {
    if (this.skewer?.enemy !== enemy) return;
    if (this.skewer.pinned) { // torn off the wall: that's the end
      const fwd = enemy.position.clone().sub(this.position).setY(0).normalize();
      this.skewer = null;
      this.body?.endSkewer(1);
      this.emit('ripFree');
      this.die(fwd);
      return;
    }
    this.skewer = null;
    this.body?.endSkewer(1);
    this.blood = Math.max(0, this.blood - 9);
    this.sinceHurt = 0;
    this.emit('ripFree');
    if (this.blood <= 0) { this.die(); return; }
    // the blade comes out and you go over backwards: on the ground until you get up (Space) or roll away (C)
    this.knockDown(this.position.clone().sub(enemy.position).setY(0), { stay: true });
  }

  // Booted off the enemy's blade: it comes out as you're shoved away, and you go down.
  kickedOff(enemy, dir) {
    if (this.skewer?.enemy !== enemy) return;
    this.skewer = null;
    if (!this.lodgeEnemySword(enemy)) this.body?.endSkewer(1); // the boot shoves you off, but the blade stays in you
    this.blood = Math.max(0, this.blood - 6);
    this.sinceHurt = 0;
    this.emit('kicked');
    if (this.blood <= 0) { this.die(); return; }
    this.knockDown(dir, { stay: true });
  }

  // hammer: flattened by a hammer — you stay down until you move (or press Space) to get up.
  // stay: you lie there until you get up (Space / move) or roll away (C).
  knockDown(dir, { hammer = false, stay = false } = {}) {
    this.dropEverything();
    this.setState('down');
    this.down = { phase: 'fall', lie: DOWN_MIN + Math.random() * (DOWN_MAX - DOWN_MIN), landed: false, stayDown: hammer || stay };
    this.vel.set(0, 0, 0);
    this.vy = 0;
    this.upper.play('Death', { fade: 0.1, once: true, timeScale: 1.3, restart: true });
    this.lower.play('Death', { fade: 0.1, once: true, timeScale: 1.3, restart: true });
    const d = dir ? dir.clone().setY(0) : null;
    if (d && d.lengthSq() > 1e-8) d.normalize();
    if (!this.startRag(d, { alive: true, drive: 11, hold: 0.2, fade: 0.4, push: hammer ? 3.2 : 2.2, vel: d ? d.clone().multiplyScalar(hammer ? 2.2 : 1.6) : null })
      && d) this.vel.addScaledVector(d, 3.4);
  }

  // Hand the body to the ragdoll (see Enemy._startRag). o: { drive, hold, fade, push, vel, alive }
  startRag(dir, o = {}) {
    const R = this.rag;
    if (!R || this.gibbed) return false;
    let push = null;
    if (dir) {
      push = new THREE.Vector3(dir.x, 0, dir.z);
      if (push.lengthSq() < 1e-8) push = null; else push.normalize().multiplyScalar(o.push ?? 1);
    }
    if (R.active && !R.recover) { // already down: a shove
      R.alive = !!o.alive;
      if (push) R.addVelocity(push, 0.6);
      return true;
    }
    const v = new THREE.Vector3(this.vel.x, 0, this.vel.z);
    if (o.vel) v.add(o.vel);
    this.vel.set(0, 0, 0);
    return R.start({ vel: v, push, drive: o.drive ?? 0, driveHold: o.hold ?? 0, driveFade: o.fade ?? 0.35, alive: !!o.alive });
  }

  // Run through and driven back onto a wall: nailed there.
  pinnedToWall(point, surface) {
    if (!this.skewer) return;
    this.skewer.drive = false;
    this.skewer.pinned = true;
    this.blood = Math.max(0, this.blood - 8);
    this.sinceHurt = 0;
    this.emit('nailed', { point, surface });
    if (this.blood <= 0) this.die();
  }

  // The enemy wrenches at the blade nailing you to the wall.
  wrenched(point, surface) {
    if (!this.skewer?.pinned) return;
    this.blood = Math.max(0, this.blood - 4);
    this.sinceHurt = 0;
    this.emit('wrenched', { point, surface });
    if (this.blood <= 0) this.die();
  }

  // The enemy holding you on its blade is gone (killed, interrupted).
  releaseSkewer(enemy) {
    if (!this.skewer || (enemy && this.skewer.enemy !== enemy)) return;
    const e = this.skewer.enemy;
    this.skewer = null;
    if (this.state === 'dead' || !this.lodgeEnemySword(e)) this.body?.endSkewer(0.5); // they let go of it: it's still in you
    if (this.state === 'skewered') this.stagger(null, 0, 0.35);
  }

  // toppleDir: pitched forward off a wall instead of the usual fall
  die(toppleDir = null) {
    if (this.state === 'dead') return;
    const pinned = !!this.skewer?.pinned;
    if (this.skewer) { this.skewer = null; this.body?.endSkewer(0.6); }
    this.dropEverything();
    this.setState('dead');
    this.down = null;
    this.blood = 0;
    // death: blood bursts out of you (unless the killing blow already did it)
    const chest = this.body?.bones?.Chest;
    if (!this.burstDone && chest && this.body.gore) bloodBurst(this.body.gore, new THREE.Vector3().setFromMatrixPosition(chest.matrixWorld), (toppleDir ?? this.forwardVec()).clone().setY(0.3).normalize(), 0.9);
    this.burstDone = false;
    this.deadLanded = false;
    if (toppleDir || pinned) {
      // nailed to a wall: no room to fall back, so the body pitches forward off the blade, limp
      this.vel.set(0, 0, 0);
      this.startRag(toppleDir ?? this.forwardVec(), { push: 2.4 });
    } else {
      const lying = this.rag?.active && !this.rag.recover;
      if (!lying) {
        this.upper.play('Death', { fade: 0.15, once: true, restart: true });
        this.lower.play('Death', { fade: 0.15, once: true, restart: true });
      }
      this.startRag(null, lying ? {} : { drive: 13, hold: 0.12, fade: 0.4 });
    }
    this.emit('death');
  }

  updateTopple(dt) {
    const tp = this.topple;
    if (tp.done) return;
    tp.w += 11 * Math.sin(Math.max(tp.a, 0.06)) * dt;
    tp.a += tp.w * dt;
    if (tp.a >= 1.42) {
      tp.a = 1.42;
      if (!tp.landed) { tp.landed = true; this.emit('downLand'); }
      if (tp.w > 1.2) tp.w *= -0.3; else { tp.w = 0; tp.done = true; }
    }
    this.model.quaternion.copy(tp.base).premultiply(new THREE.Quaternion().setFromAxisAngle(tp.axis, tp.a));
  }

  // fresh: a new game / mode (you start with a full kit). Otherwise (coming back after dying) a spear or hammer
  // you'd lost stays where it is (in a wall, through someone, on the ground) and you have to go and get it.
  respawn({ fresh = false } = {}) {
    if (this.hammerOut && fresh) {
      setWeaponXray(this.hammer, false);
      this.hammerOut = null;
      this.hammer = createHammer();
      this.scene.add(this.hammer);
    }
    if (this.spearOut) {
      if (fresh) {
        setWeaponXray(this.spear, false);
        this.spearOut.abandon();
        this.spearOut = null;
        this.spear = createSpear();
        this.scene.add(this.spear);
      } else this.spearOut.held = false; // you had hold of it when you went down: let go
    }
    this.spull = null;
    if (this.topple) { this.model.quaternion.copy(this.topple.base); this.topple = null; }
    this.rag?.stop();
    if (this.gibbed) { this.gibbed = false; this.halved = false; this.model.visible = true; } // blown apart / cut in two last time: whole again
    if (this.corpse) { this.corpse.reset(); this.corpse = null; this.model.visible = true; } // sunk away last time: back (model offset: clearSwordsOnRespawn)
    this.down = null;
    this.bandage = null; this.patchedUp = false; this.kneelW = 0;
    this.swordGone = false; // one of theirs has yours: you come back with a sword in hand
    this.blood = MAX_BLOOD;
    this.clearSwordsOnRespawn();
    this.body?.clear();
    this.skewer = null;
    this.sinceHurt = 99;
    this.vy = 0; this.airborne = false;
    this.position.set(0, this.groundAt?.(0, 0) ?? this.position.y, 0);
    this.vel.set(0, 0, 0);
    this.setState('move');
    this.emit('respawn');
  }

  // ---------- main update ----------
  update(dt, input, cam, world, ctx) {
    this.lastDt = dt;
    if (!this.mixer) return;
    if (ctx?.enemies) this.enemies = ctx.enemies;
    this.groundAt = world.heightAt;
    this.stateTime += dt;
    this.bowCooldown = Math.max(0, this.bowCooldown - dt);
    this.releaseTime = Math.max(0, this.releaseTime - dt);
    this.blockCooldown = Math.max(0, this.blockCooldown - dt);
    // the air-attack cooldown only runs once that attack is over and you're back on your feet
    if (!this.airborne && this.state !== 'hammerDive' && this.state !== 'spearDive' && !this.melee?.air) this.airCD = Math.max(0, (this.airCD ?? 0) - dt);
    this.riposteT = Math.max(0, this.riposteT - dt);
    if (this.state !== 'slash') this.riposting = false;
    this.glintT = (this.riposteT > 0 || this.riposting) ? (this.glintT ?? 0) + dt : 0;
    setSwordGlint(this.sword, glint(this.glintT));
    this.comboResetTimer -= dt;
    if (this.comboResetTimer <= 0 && this.state !== 'slash') this.combo = 0;
    this.lmbHeld = input.lmb ? this.lmbHeld + dt : 0;
    this.escapeRun = Math.max(0, (this.escapeRun ?? 0) - dt);

    // bleeding out of open wounds; slow recovery once you've been left alone for a while
    if (this.body?.ready) {
      this.bleedRate = this.body.update(dt, this.state === 'dead', this.position);
      if (this.state !== 'dead') {
        this.sinceHurt += dt;
        // bleeding alone never kills you: it bottoms out at BLEED_FLOOR (weak and slow, and the next hit finishes you)
        const before = this.blood;
        this.blood -= (this.bleedRate + (this.state === 'skewered' ? SKEWER_BLEED : 0) + (this.impaledBy ? LODGED_BLEED : 0)) * dt;
        if (this.blood < BLEED_FLOOR) this.blood = Math.min(before, BLEED_FLOOR);
        const patched = this.patchedUp && this.sinceHurt > PATCHED_DELAY;
        if (patched && this.blood < MAX_BLOOD && this.body?.ready && Math.random() < dt * 3) this.body.healFx.drift(this.position.clone().add(new THREE.Vector3(0, 1.0, 0)));
        if ((patched || this.sinceHurt > REGEN_DELAY) && this.bleedRate < 0.12) this.blood = Math.min(MAX_BLOOD, this.blood + REGEN_RATE * this.regenScale * (patched ? PATCHED_REGEN : 1) * dt);
      }
    }

    // 1-4: weapons. Buffered, so a press mid-swing / mid-roll isn't lost
    if (this.pendingWeapon && (this.pendingWeaponT -= dt) <= 0) this.pendingWeapon = null;
    for (const [code, w] of WEAPON_KEYS) if (input.wasPressed(code)) this.requestWeapon(w);
    this.applyPendingWeapon();

    // R: wrench an enemy's blade out of you
    this.updateBladeInYou(dt);
    if (input.wasPressed('KeyR') && this.state !== 'dead') {
      const ib = this.impaledBy;
      if (ib) { if (ib.cd <= 0 && !ib.tween && (this.state === 'move' || this.state === 'stagger' || this.state === 'down')) this.pullBlade(); }
    }

    const move = this.moveInput(input, cam);
    const hasMove = move.lengthSq() > 0;
    const sprint = input.down('ShiftLeft') || input.down('ShiftRight');
    const desired = new THREE.Vector3();
    let accel = 9;
    const sword = this.weapon === 'sword';

    switch (this.state) {
      case 'move': {
        if (input.wasPressed('KeyE') && !this.airborne && this.canBandage) { this.startBandage(); break; }
        if (this.impaledBy) {
          // a blade through you: hands on the hilt, no weapon, but you can still run for it (badly)
          if (hasMove) desired.copy(move).multiplyScalar(sprint ? LODGED_SPRINT : LODGED_SPEED);
          else if (this.escapeRun > 0) desired.copy(this.rollDir).multiplyScalar(LODGED_SPRINT * Math.min(1, this.escapeRun / 0.3));
          accel = this.airborne ? AIR_ACCEL : 6;
          break;
        }
        if (input.wasPressed('KeyC') && !this.airborne) { this.startRoll(move, input); break; }
        if (input.wasPressed('Space') && !this.airborne && !this.aiming) {
          this.vy = JUMP_SPEED; this.airborne = true;
          this.legLead = -(this.legLead ?? 1);
          this.emit('jump');
        }
        if (input.wasPressed('KeyF') && this.pickupTarget && !this.airborne) { this.pickUp(this.pickupTarget); break; }
        // in the air, LMB is the weapon's air attack (once per AIR_COOLDOWN; nothing while it's cooling)
        const airAtk = this.airborne && input.lmbPressed && this.weapon !== 'bow';
        if (airAtk && this.airCD > 0) { /* still recovering from the last one */ }
        else if (this.weapon === 'hammer') {
          if (this.hammerOut) {
            if (input.lmbPressed && this.hammerRetrievable) { this.startHammerPick(); break; }
          } else {
            if (input.lmbPressed && !this.airborne) { this.startHammerSwing(move); break; }
            if (airAtk) { this.startHammerDive(); break; } // jump slam
          }
        } else if (this.weapon === 'spear') {
          if (this.spearOut) {
            if (input.lmbPressed && this.spearRetrievable) { this.startSpearPull(); break; }
          } else {
            if (airAtk) { this.startSpearDive(move); break; } // the plunging dive
            if (input.lmbPressed) { this.startPoke(move); break; }
          }
        } else if (sword && this.swordAway) {
          if (input.lmbPressed && this.retrievable) { this.retrieveSword(); break; }
          if (input.lmbPressed && this.floorSword) { this.takeFloorSword(this.floorSword); break; }
        } else {
          if (sword && input.rmbPressed && this.blockCooldown <= 0) { this.startBlock(); break; }
          if (sword && airAtk) { this.startAirCut(move); break; } // the leaping overhead
          if (sword && input.lmbPressed) { this.startSlash(move); break; }
        }
        if (this.weapon === 'bow') this.updateBow(dt, input, ctx);
        const speed = this.aiming ? AIM_WALK_SPEED : sprint ? SPRINT_SPEED : this.lockYaw != null ? LOCK_WALK_SPEED : JOG_SPEED;
        this.lockStrafe = this.lockYaw != null && !sprint && !this.airborne;
        if (hasMove) desired.copy(move).multiplyScalar(speed);
        else if (this.escapeRun > 0) desired.copy(this.rollDir).multiplyScalar(SPRINT_SPEED * Math.min(1, this.escapeRun / 0.3)); // up and running out of the roll
        accel = this.airborne ? AIR_ACCEL : this.aiming ? 8 : 9;
        break;
      }
      case 'bandage': {
        accel = 20;
        this.updateBandage(dt, input, hasMove);
        break;
      }
      case 'roll': {
        const u = this.stateTime / ROLL_DURATION;
        // limited steering in the first half keeps the roll mobile
        if (u < 0.55 && hasMove) {
          const cur = Math.atan2(this.rollDir.x, this.rollDir.z), target = Math.atan2(move.x, move.z);
          const delta = THREE.MathUtils.clamp(angleDelta(cur, target), -ROLL_STEER_RATE * dt, ROLL_STEER_RATE * dt);
          this.rollDir.applyAxisAngle(UP, delta);
        }
        // speed: ease from entry momentum to a peak, then hand off to the exit speed (smooth in and out)
        const exitSpeed = hasMove ? (sprint ? SPRINT_SPEED : JOG_SPEED) : this.escape ? (this.impaledBy ? LODGED_SPRINT : SPRINT_SPEED) : 0.6;
        const ramp = THREE.MathUtils.lerp(this.rollEntrySpeed, ROLL_PEAK_SPEED, smooth(u, 0, 0.14));
        const speed = THREE.MathUtils.lerp(ramp, exitSpeed, smooth(u, 0.38, 1.0));
        const dir = this.rollDir.clone();
        if (u > ROLL_EXIT * 0.8 && hasMove) dir.lerp(move, smooth(u, ROLL_EXIT * 0.8, 1)).normalize(); // bend toward the stick on the way out
        this.vel.copy(dir).multiplyScalar(speed);
        if (u > 0.4 && !this.impaledBy) {
          if (input.wasPressed('KeyC')) this.queued = 'roll';
          else if (sword && input.lmbPressed) this.queued = 'slash';
          else if (sword && input.rmbPressed) this.queued = 'block';
          else if (this.weapon === 'spear' && !this.spearOut && input.lmbPressed) this.queued = 'poke';
          else if (this.weapon === 'hammer' && !this.hammerOut && input.lmbPressed) this.queued = 'swing';
        }
        if (u >= ROLL_EXIT && (this.queued || hasMove)) { this.exitRoll(move, input); break; }
        if (u >= 1) this.exitRoll(move, input);
        break;
      }
      case 'slash': {
        const m = this.melee, u = this.stateTime / m.duration;
        if (u < 0.3 && hasMove) this.targetFacing = Math.atan2(move.x, move.z);
        // holding the button during the wind-up turns the slash into a stab
        if (m.fresh && !m.air && input.lmb && this.lmbHeld >= STAB_HOLD_TIME && u < 0.4) { this.startStabCharge(); break; }
        if (!input.lmb) m.fresh = false;
        const [l0, l1, lv] = m.lunge;
        if (u > l0 && u < l1) desired.addScaledVector(this.forwardVec(), lv * Math.sin(((u - l0) / (l1 - l0)) * Math.PI));
        accel = 14;
        if (u > 0.3) {
          if (input.lmbPressed) this.queued = 'slash';
          if (input.wasPressed('KeyC')) this.queued = 'roll';
          if (input.rmbPressed) this.queued = 'block';
        }
        if (u >= m.active[0] && !m.swingEmitted) { m.swingEmitted = true; this.emit('swing', { power: m.power, name: m.move.name }); }
        if (u >= 0.62 && this.queued) { this.consumeQueued(move); break; }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'stabCharge': {
        this.stabCharge += dt;
        this.targetFacing = cam.yaw; // aim the thrust where you look
        if (hasMove) desired.copy(move).multiplyScalar(GUARD_WALK_SPEED);
        if (input.wasPressed('KeyC')) { this.startRoll(move, input); break; }
        if (!input.lmb || this.stabCharge > STAB_MAX_CHARGE + 0.8) this.startStab();
        break;
      }
      case 'stab': {
        const m = this.melee, u = this.stateTime / m.duration;
        if (u > 0.02 && u < 0.3) desired.copy(this.forwardVec()).multiplyScalar((2.5 + 4 * m.power) * Math.sin(((u - 0.02) / 0.28) * Math.PI));
        accel = 16;
        if (u > 0.5) {
          if (input.lmbPressed) this.queued = 'slash';
          if (input.wasPressed('KeyC')) this.queued = 'roll';
          if (input.rmbPressed) this.queued = 'block';
        }
        if (u >= 0.7 && this.queued) { this.consumeQueued(move); break; }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'block': {
        if (hasMove) desired.copy(move).multiplyScalar(GUARD_WALK_SPEED);
        if (input.wasPressed('KeyC')) { this.startRoll(move, input); break; }
        // after a successful block you may immediately block again
        if (input.rmbPressed && this.blockCooldown <= 0) { this.startBlock(); break; }
        if ((this.stateTime > BLOCK_WINDOW || this.riposteT > 0) && input.lmbPressed) { this.startSlash(move); break; }
        if (this.stateTime >= this.melee.duration) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'impaled': {
        accel = 14;
        this.followGrip(desired);
        if (this.lodgedGone()) { this.dropLooseSword(); this.setState('move'); break; }
        if (this.drive) { this.updateDrive(dt); break; }
        const L = this.lodged;
        if (input.rmbPressed) this.rmbQ = true; // a press during the impact hitstop still counts
        const rmb = this.stateTime > 0.2 && this.rmbQ;
        if (rmb) this.rmbQ = false;
        if (L.wall) {
          // stuck fast in the wall (maybe through someone): one hard wrench pulls it free, or let go of it
          if (this.stateTime > 0.15 && input.lmbPressed) {
            L.enemy?.tugged?.();
            this.emit('tug', { n: 3, surface: L.surface, point: this.socketWorldPose().pos });
            this.startPullOut();
            break;
          }
          if (rmb) this.letGoOfSword();
          break;
        }
        // a wall close behind them: you drive them straight back onto it and nail them there
        if (!this.autoPinTried && this.stateTime > 0.1) {
          this.autoPinTried = true;
          const wall = this.wallBehind(world);
          if (wall) { this.startDrive(wall); break; }
        }
        if (this.stateTime > 0.15 && input.lmbPressed) { this.startPullOut(); break; }
        // you're planted while your blade is in someone (no walking, rolling or jumping). Right click: let go and boot them off it
        if (rmb) this.startKick();
        break;
      }
      case 'kick': {
        accel = 14;
        const u = this.stateTime / KICK_DURATION;
        const k = this.kick;
        if (this.lodged && this.lodgedGone()) this.dropLooseSword();
        if (k && !k.hit && u >= KICK_CONTACT) {
          k.hit = true;
          const dir = k.enemy.position.clone().sub(this.position).setY(0);
          if (dir.lengthSq() < 1e-6) dir.copy(this.forwardVec());
          dir.normalize();
          if (!k.enemy.gone) k.enemy.kickedDown?.(dir);
          this.emit('kickHit');
        }
        // recoil off the shove
        if (u > KICK_CONTACT && u < 0.75) desired.copy(this.forwardVec()).multiplyScalar(-0.9);
        if (u >= 1) { this.kick = null; this.nextFade = 0.25; this.setState('move'); }
        break;
      }
      case 'pullOut': {
        accel = 14;
        if (this.lodged && !this.pull.free) { // (a body on the ground can get up as you take hold: re-decided as it goes)
          const g = this.swordGripWorld(), h = g.y - (this.groundAt?.(g.x, g.z) ?? this.position.y);
          this.pull.low = this.pull.low ? h < 0.9 : h < 0.75;
          this.pull.near = Math.hypot(g.x - this.position.x, g.z - this.position.z) < 0.9;
        }
        if (this.pull.reach != null) {
          // stepping in and getting both hands on the hilt before the pull starts (it used to start at once, from
          // up to 1.6 m off: the sword came out with the hand still reaching for it, out of thin air)
          this.pull.reach += dt;
          this.stateTime = 0;
          if (this.lodged) {
            this.followGrip(desired, this.pull.low ? -0.1 : 0.05, 4);
            if (this.lodgedGone()) { this.dropLooseSword(); this.setState('move'); break; }
          }
          if ((this.pull.reach > 0.15 && (this.gripGap ?? 1) < 0.01 && (!this.pull.low || this.kneelW > 0.8)) || this.pull.reach > (this.pull.low ? 1.4 : 0.75)) this.pull.reach = null;
          break;
        }
        const P = this.pull.t, u = this.stateTime / P.dur;
        if (this.lodged) {
          this.followGrip(desired, this.pull.low ? -0.1 : 0.05);
          if (this.lodgedGone()) { this.dropLooseSword(); this.setState('move'); break; }
          if (u >= P.rel) this.finishPull();
        }
        if (u >= P.end) this.startRecover();
        break;
      }
      case 'spearPoke': {
        const m = this.melee, u = this.stateTime / m.duration;
        if (u < 0.25 && hasMove) this.targetFacing = Math.atan2(move.x, move.z);
        // holding the button through the poke draws it back to throw (aim while held, release to throw)
        if (m.fresh && input.lmb && this.lmbHeld >= STAB_HOLD_TIME && u < 0.45 && !this.airborne) { this.startSpearThrow(true); break; }
        if (!input.lmb) m.fresh = false;
        const [l0, l1, lv] = m.lunge;
        if (u > l0 && u < l1) desired.addScaledVector(this.forwardVec(), lv * Math.sin(((u - l0) / (l1 - l0)) * Math.PI));
        accel = 14;
        if (u > 0.35) {
          if (input.lmbPressed) this.queued = 'poke';
          if (input.wasPressed('KeyC')) this.queued = 'roll';
        }
        if (u >= m.active[0] && !m.swingEmitted) { m.swingEmitted = true; this.emit('stabThrust', { power: 0.45 }); }
        if (u >= 0.66 && this.queued) { this.consumeQueued(move); break; }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'hammerSwing': {
        const m = this.melee, u = this.stateTime / m.duration;
        if (u < 0.3 && hasMove) this.targetFacing = Math.atan2(move.x, move.z);
        // keep holding through the wind-up: it's drawn back to throw instead (aim while held, release to throw)
        if (m.fresh && input.lmb && this.lmbHeld >= STAB_HOLD_TIME && u < 0.3 && !this.airborne) { this.startHammerThrow(true); break; }
        if (!input.lmb) m.fresh = false;
        const [l0, l1, lv] = m.lunge;
        if (u > l0 && u < l1) desired.addScaledVector(this.forwardVec(), lv * Math.sin(((u - l0) / (l1 - l0)) * Math.PI));
        else if (hasMove && u < 0.4) desired.copy(move).multiplyScalar(GUARD_WALK_SPEED * 0.6);
        accel = 10;
        if (u >= m.active[0] - 0.04 && !m.swingEmitted) { m.swingEmitted = true; this.emit('hammerWhoosh', { power: 1 }); }
        if (u > 0.75) {
          if (input.lmbPressed) this.queued = 'swing';
          if (input.wasPressed('KeyC')) this.queued = 'roll';
        }
        if (u >= 0.82 && this.queued) { this.consumeQueued(move); break; }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'spearDive': {
        const m = this.melee;
        const hold = SPEAR_DIVE_HOLD * m.duration;
        if (this.airborne) {
          // point down, driving yourself down at where you're looking on it
          this.stateTime = Math.min(this.stateTime, hold);
          if (this.stateTime >= hold * 0.6) this.vy = Math.min(this.vy, -7.5);
          desired.copy(m.drive);
          accel = 8;
          break;
        }
        if (!m.landed) { // down: on into the dirt (whoever is lying there gets it through them)
          m.landed = true;
          this.stateTime = Math.max(this.stateTime, hold);
          m.power = 1.3;
          this.emit('stabThrust', { power: 1 });
        }
        const u = this.stateTime / m.duration;
        if (u >= SPEAR_DIVE_HIT && !m.dug) {
          m.dug = true;
          const tip = this.spear.position.clone().addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(this.spear.quaternion), SPEAR_TIP);
          this.emit('spearGround', { point: tip.setY(world.heightAt(tip.x, tip.z)) });
        }
        accel = 16;
        if (u > 0.7 && input.wasPressed('KeyC')) { this.melee = null; this.startRoll(move, input); break; }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'hammerDive': {
        const m = this.melee;
        if (this.airborne) {
          // up overhead and held there on the way down; it hits whoever is under you as you fall
          this.stateTime = Math.min(this.stateTime, DIVE_HOLD * m.duration);
          this.vy = Math.min(this.vy, this.stateTime >= DIVE_HOLD * m.duration * 0.6 ? -6 : this.vy); // the weight drags you down
          desired.copy(this.vel).setY(0);
          accel = 0.5;
          break;
        }
        const u = this.stateTime / m.duration;
        if (!m.swingEmitted) { m.swingEmitted = true; this.emit('hammerWhoosh', { power: 1 }); }
        if (u >= DIVE_HIT && !m.impacted) { m.impacted = true; this.hammerImpact(ctx); }
        accel = 14;
        if (u > 0.8 && input.wasPressed('KeyC')) { this.melee = null; this.startRoll(move, input); break; }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'hammerThrow': {
        const m = this.melee;
        if (m.hold) { // wound back and aiming: stay there until LMB comes up (C rolls out of it, RMB puts it down)
          if (input.wasPressed('KeyC')) { this.startRoll(move, input); break; }
          if (input.rmbPressed) { this.melee = null; this.setState('move'); break; }
          this.stateTime = Math.min(this.stateTime, THROW_AIM * m.duration);
          if (!input.lmb) m.hold = false;
        }
        const u = this.stateTime / m.duration;
        this.targetFacing = cam.yaw;
        this.aimPoint = ctx.aimPoint;
        if (hasMove && u < HURL_RELEASE) desired.copy(move).multiplyScalar(GUARD_WALK_SPEED * 0.6);
        if (u > 0.4 && u < 0.62) desired.addScaledVector(this.forwardVec(), 1.6); // step into it
        accel = 12;
        if (!m.thrown && u >= HURL_RELEASE) { m.thrown = true; this.releaseHammer(world, ctx); }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'hammerPick': {
        const m = this.melee, u = this.stateTime / m.duration;
        accel = 14;
        if (!m.grabbed && u >= PICKUP_GRAB) {
          m.grabbed = true;
          if (this.hammerOut) { this.hammerOut = null; this.emit('hammerPickUp'); }
        }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'spearThrow': {
        const m = this.melee;
        if (m.hold) { // wound back and aiming: stay there until LMB comes up (C rolls out of it, RMB puts it down)
          if (input.wasPressed('KeyC')) { this.startRoll(move, input); break; }
          if (input.rmbPressed) { this.melee = null; this.setState('move'); break; }
          this.stateTime = Math.min(this.stateTime, THROW_AIM * m.duration);
          if (!input.lmb) m.hold = false;
        }
        const u = this.stateTime / m.duration;
        this.targetFacing = cam.yaw;
        this.aimPoint = ctx.aimPoint;
        if (hasMove && u < THROW_RELEASE) desired.copy(move).multiplyScalar(GUARD_WALK_SPEED);
        if (u > 0.4 && u < 0.62) desired.addScaledVector(this.forwardVec(), 1.4); // step into it
        accel = 12;
        if (!m.thrown && u >= THROW_RELEASE) { m.thrown = true; this.releaseSpear(world, ctx); }
        if (u >= 1) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'spearStuck': {
        // the point is buried in a wall: one hard pull gets it out, or let go of it
        accel = 14;
        this.followSpear(desired);
        if (input.rmbPressed) this.rmbQ = true;
        if (this.stateTime > 0.15 && input.lmbPressed) { this.startSpearPull(); break; }
        if (this.stateTime > 0.2 && this.rmbQ) {
          this.rmbQ = false;
          if (this.spearOut) this.spearOut.held = false;
          this.setState('move');
          this.emit('letGo');
        }
        break;
      }
      case 'spearPull': {
        accel = 14;
        this.updateSpearPull(dt, desired);
        break;
      }
      case 'recover': {
        if (input.wasPressed('KeyC')) { this.startRoll(move, input); break; }
        if (this.stateTime > this.melee.duration * 0.5 && input.lmbPressed) { if (this.weapon === 'spear') this.startPoke(move); else if (this.weapon === 'hammer') this.startHammerSwing(move); else this.startSlash(move); break; }
        if (this.stateTime >= this.melee.duration) { this.melee = null; this.setState('move'); }
        break;
      }
      case 'stagger': {
        accel = 6;
        // knocked wide by a perfect block: you can still get your guard up against the riposte
        if (this.staggerCanBlock && sword && this.stateTime > 0.15 && input.rmbPressed && this.blockCooldown <= 0) { this.startBlock(); break; }
        if (this.stateTime > this.staggerTime) this.setState('move');
        break;
      }
      case 'skewered': {
        accel = 30;
        const e = this.skewer?.enemy;
        if (!e || !e.alive || !e.attack?.hold) { this.releaseSkewer(e); break; }
        // driven back onto a wall / nailed to it: the enemy moves you
        if (this.skewer.drive || this.skewer.pinned) { this.vel.set(0, 0, 0); this.facing += angleDelta(this.facing, Math.atan2(e.position.x - this.position.x, e.position.z - this.position.z)) * Math.min(1, dt * 8); break; }
        // held on the blade: dragged onto it as they drive it home
        const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(e.sword.quaternion).setY(0);
        if (blade.lengthSq() > 1e-4) {
          blade.normalize();
          const target = e.sword.position.clone().addScaledVector(blade, 0.62);
          const k = 1 - Math.exp(-dt * 10);
          this.position.x += (target.x - this.position.x) * k;
          this.position.z += (target.z - this.position.z) * k;
        }
        this.facing += angleDelta(this.facing, Math.atan2(e.position.x - this.position.x, e.position.z - this.position.z)) * Math.min(1, dt * 8);
        // run through: you can't move until they rip the blade out (or they're killed / knocked off it)
        break;
      }
      case 'down': {
        accel = 3;
        const dn = this.down;
        if (dn.phase === 'fall') {
          if (!dn.landed && this.stateTime > 0.55) { dn.landed = true; this.emit('downLand'); }
          if (input.wasPressed('KeyC') && this.stateTime > ESCAPE_AFTER) { this.startEscapeRoll(move, ctx, world); break; }
          const wantUp = hasMove || input.wasPressed('Space');
          // flattened by a hammer: you lie there until you try to get up
          if ((this.stateTime > dn.lie && !dn.stayDown) || (wantUp && this.stateTime > DOWN_MIN)) {
            // get up: the fall played back
            const speed = 1.15;
            for (const L of [this.upper, this.lower]) {
              const a = L.play('Death', { fade: 0.12, once: true, timeScale: -speed, restart: true });
              if (a) a.time = a.getClip().duration * 0.9;
            }
            dn.phase = 'rise'; dn.riseT = 0; dn.riseDur = this.actionDuration('Death') * 0.9 / speed;
            if (this.rag?.active) this.rag.beginRecover(Math.min(0.55, dn.riseDur * 0.4)); // from how you lie into the clip
          }
        } else if ((dn.riseT += dt) >= dn.riseDur) {
          this.down = null;
          this.nextFade = 0.3;
          this.setState('move');
        }
        break;
      }
      case 'dead': {
        accel = 5;
        if (this.topple) this.updateTopple(dt);
        this.updateCorpse(dt);
        if (this.stateTime > 4 && this.canRespawn?.() !== false) this.respawn(); // a faction war is fought to the end: no coming back
        break;
      }
    }
    this.applyPendingWeapon(); // whatever you were busy with may have just ended

    const weak = THREE.MathUtils.clamp((WEAK_BELOW - this.blood / MAX_BLOOD) / (WEAK_BELOW - BLEED_FLOOR / MAX_BLOOD), 0, 1);
    if (weak > 0) desired.multiplyScalar(1 - (1 - WEAK_SPEED) * weak);
    if (this.state !== 'roll') this.vel.lerp(desired, 1 - Math.exp(-accel * dt));
    this.spearOut?.update(dt);
    this.hammerOut?.update(dt);
    // thrown out of the courtyard: it comes back to your hand (no fetching it from beyond the walls)
    if (this.spearOut && !this.spearOut.held && !this.spull && world.outside?.(this.spearOut.pose().grip)) {
      const S = this.spearOut;
      if (S.victims?.length || S.socket) S.releaseAll(S.pose().dir.clone().negate());
      S.gone = true;
      setWeaponXray(this.spear, false);
      this.spearOut = null;
      this.emit('weaponBack');
    }
    if (this.hammerOut && world.outside?.(this.hammerOut.grip(new THREE.Vector3()))) {
      this.hammerOut.gone = true;
      setWeaponXray(this.hammer, false);
      this.hammerOut = null;
      this.emit('weaponBack');
    }
    const H = this.hammerOut;
    // reachable whatever's in your hand (F takes it; LMB too with that weapon out)
    this.hammerRetrievable = !!H && H.mode === 'ground' && this.state === 'move' && !this.impaledBy
      && H.distanceTo(this.position) < HAMMER_REACH;
    this.hammerAwayText = !H ? '' : H.mode === 'flight' ? '' : 'YOUR HAMMER IS ON THE GROUND';
    const S = this.spearOut;
    this.spearRetrievable = !!S && !S.held && !S.abandoned && S.mode !== 'flight' && this.state === 'move' && !this.impaledBy
      && S.distanceTo(this.position) < SPEAR_REACH && S.pose().grip.y - this.position.y < 2.1;
    this.spearAwayText = !S ? '' : S.mode === 'flight' ? '' : S.mode === 'body' ? 'YOUR SPEAR IS STUCK IN THEM'
      : S.mode === 'ground' ? (S.lying ? 'YOUR SPEAR IS ON THE GROUND' : 'YOUR SPEAR IS IN THE GROUND') : 'YOUR SPEAR IS STUCK IN THE WALL';
    this.retrievable = this.swordAway && !this.swordGone && this.state === 'move' && !this.impaledBy && this.swordGripWorld().distanceTo(this.position.clone().setY(this.swordGripWorld().y)) < RETRIEVE_RANGE;

    this.updateFacing(dt, hasMove, cam);
    this.root.rotation.y = this.facing;

    // Integrate + collide
    {
      const ragged = this.rag?.active && !this.rag.recover; // lying limp: the ragdoll moves you (and handles trees/rocks)
      if (ragged) this.vel.set(0, 0, 0);
      this.worldColliders = world.colliders;
      this.position.addScaledVector(this.vel, dt);
      const colliders = (this.skewer?.drive || this.skewer?.pinned || this.topple || ragged) ? [] : (ctx.colliders ?? world.colliders); // nailed to a wall: you're in it
      const kneelBy = this.state === 'pullOut' ? this.lodged?.enemy : null; // pulling your sword out of them: right up beside them
      for (const c of colliders) {
        if (kneelBy && c.owner === kneelBy) continue;
        const dx = this.position.x - c.x, dz = this.position.z - c.z;
        const min = c.r + PLAYER_RADIUS;
        const d2 = dx * dx + dz * dz;
        if (d2 < min * min && d2 > 1e-8) {
          const d = Math.sqrt(d2), push = (min - d) / d;
          this.position.x += dx * push; this.position.z += dz * push;
        }
      }
      world.confine?.(this.position); // the courtyard walls
      const ground = world.heightAt(this.position.x, this.position.z);
      if (this.airborne) {
        this.vy -= GRAVITY * dt;
        this.position.y += this.vy * dt;
        if (this.position.y <= ground && this.vy < 0) {
          this.emit('land', { speed: -this.vy });
          this.landT = LAND_DIP; this.landAmt = THREE.MathUtils.clamp(-this.vy / 8, 0.35, 1);
          this.position.y = ground; this.vy = 0; this.airborne = false;
        }
      } else this.position.y += (ground - this.position.y) * Math.min(1, dt * 20);
    }

    this.updateAnimation();
    this.updateFootsteps();
    this.rag?.preMixer();
    for (const { bone, rest } of this.procBones) bone.quaternion.copy(rest);
    const ragOn = !!this.rag?.active;
    if (!ragOn) for (const [bone, p, q] of this.feetSaved) { bone.position.copy(p); bone.quaternion.copy(q); }
    this.mixer.update(dt);
    for (const [bone, p, q] of this.feetSaved) { p.copy(bone.position); q.copy(bone.quaternion); } // (ragdolled too: see Enemy.update)
    this.root.updateMatrixWorld(true);
    if (!ragOn) seatFeet(this.feetSeat);
    // the body first (down on a knee, the landing dip), then the arms onto it: hands placed on something in the world
    // stay on it (the kneel used to lower the body after them and drag them off)
    this.applyKneelPose(dt);
    this.applyJumpPose(dt);
    this.applyAimPose(dt, ctx);
    this.applyMeleePose(dt);
    this.applyClutchPose(dt);
    this.rag?.update(dt);
    this.updateAttachments(ctx);
    this.updateGroundSwords(dt);
    this.checkMeleeHits(world, ctx);
    this.body?.updateCapsules();
  }

  exitRoll(move, input) {
    const q = this.queued;
    this.queued = null;
    if (this.escape) { this.escape = false; this.escapeRun = ESCAPE_RUN; } // up off the ground: running
    this.setState('move');
    this.nextFade = 0.3;
    if (q === 'roll') this.startRoll(move, input);
    else if (q === 'slash') this.startSlash(move);
    else if (q === 'block' && this.blockCooldown <= 0) this.startBlock();
    else if (q === 'poke') this.startPoke(move);
    else if (q === 'swing') this.startHammerSwing(move);
  }

  consumeQueued(move) {
    const q = this.queued;
    this.queued = null;
    if (q === 'slash') this.startSlash(move);
    else if (q === 'poke') this.startPoke(move);
    else if (q === 'swing' && !this.hammerOut) this.startHammerSwing(move);
    else if (q === 'roll') this.startRoll(move);
    else if (q === 'block' && this.blockCooldown <= 0) this.startBlock();
    else { this.melee = null; this.setState('move'); }
  }

  updateFacing(dt, hasMove, cam) {
    // locked on (Q): attacks go at the target, whichever way you were moving
    if (this.lockYaw != null && LOCK_FACE_STATES.has(this.state)) this.targetFacing = this.lockYaw;
    if (this.state === 'move') {
      if (this.aiming) {
        this.facing += angleDelta(this.facing, cam.yaw) * Math.min(1, dt * 16);
      } else if (this.lockYaw != null && this.lockStrafe) {
        this.facing += angleDelta(this.facing, this.lockYaw) * Math.min(1, dt * 12);
      } else if (this.vel.lengthSq() > 0.2 && hasMove) {
        const target = Math.atan2(this.vel.x, this.vel.z);
        const turnRate = this.vel.length() > JOG_SPEED + 0.5 ? 7 : 12;
        this.facing += angleDelta(this.facing, target) * Math.min(1, dt * turnRate);
      }
    } else if (this.state === 'roll') {
      const target = Math.atan2(this.rollDir.x, this.rollDir.z);
      this.facing += angleDelta(this.facing, target) * Math.min(1, dt * 22); // quick but not a snap
    } else if ((this.state === 'spearStuck' || this.state === 'spearPull') && this.spullFacing !== undefined) {
      this.facing += angleDelta(this.facing, this.spullFacing) * Math.min(1, dt * 10);
    } else if ((this.state === 'impaled' || this.state === 'pullOut') && this.lodged) {
      const g = this.swordGripWorld();
      this.facing += angleDelta(this.facing, Math.atan2(g.x - this.position.x, g.z - this.position.z)) * Math.min(1, dt * 10);
    } else if (this.isMeleeState && this.targetFacing !== undefined) {
      this.facing += angleDelta(this.facing, this.targetFacing) * Math.min(1, dt * 10);
    }
  }

  updateBow(dt, input, ctx) {
    this.aimPoint = ctx.aimPoint;
    if (input.lmb && this.bowCooldown <= 0) {
      if (!this.aiming) this.emit('bowDrawStart');
      this.aiming = true;
      this.draw = Math.min(1, this.draw + dt / FULL_DRAW_TIME);
    } else if (this.aiming && !input.lmb) {
      this.emit('bowDrawStop');
      if (this.draw > 0.2) this.fireArrow(ctx);
      this.aiming = false;
      this.draw = 0;
      this.bowCooldown = 0.45;
    }
  }

  updateAnimation() {
    const speed = Math.hypot(this.vel.x, this.vel.z);
    const fade = this.nextFade ?? 0.25;
    this.nextFade = null;
    const locomotion = () => {
      const idle = this.weapon === 'sword' && !this.swordAway ? 'Idle_Sword' : 'Idle';
      let name = idle, ts = 1;
      if (this.airborne) return ['Run', 0.15];
      if (speed > 0.3) {
        if (this.aiming || speed < 2.6 || (this.lockStrafe && speed < 3)) {
          name = 'Walk';
          ts = speed / WALK_ANIM_SPEED;
          if (this.vel.dot(this.forwardVec()) < -0.3 * speed) ts = -ts; // backpedal
        } else {
          name = 'Run';
          ts = THREE.MathUtils.clamp(speed / RUN_ANIM_SPEED, 0.7, 1.5);
        }
      }
      return [name, ts];
    };
    if (this.state === 'move') {
      const [name, ts] = locomotion();
      this.lower.play(name, { fade, timeScale: ts });
      // The upper body keeps the locomotion clip; bow and sword poses are layered on top procedurally.
      this.upper.play(name, { fade, timeScale: ts, syncTo: this.upper.currentName === name ? null : this.lower.current });
    } else if (this.state === 'stabCharge' || this.state === 'block' || this.state === 'stab'
      || this.state === 'impaled' || this.state === 'pullOut' || this.state === 'recover' || SPEAR_STATES.has(this.state) || HAMMER_STATES.has(this.state)) {
      const [name, ts] = locomotion();
      if (this.lower.currentName !== 'Sword_Slash' || this.state !== 'slash') this.lower.play(name, { fade: 0.2, timeScale: ts });
      this.upper.play('Idle_Sword', { fade: 0.2 });
    }
  }

  updateFootsteps() {
    const a = this.lower.current;
    const name = this.lower.currentName;
    if (!a || (name !== 'Walk' && name !== 'Run')) { this.footPhase = -1; return; }
    const phase = (a.time / a.getClip().duration) % 1;
    if (this.footPhase >= 0) {
      for (const contact of [0.02, 0.52]) {
        const crossed = a.timeScale >= 0
          ? (this.footPhase < contact && phase >= contact) || (this.footPhase > phase && phase >= contact)
          : (this.footPhase > contact && phase <= contact);
        if (crossed) {
          const speed = Math.hypot(this.vel.x, this.vel.z);
          this.emit('footstep', { intensity: THREE.MathUtils.clamp(speed / SPRINT_SPEED, 0.25, 1) });
        }
      }
    }
    this.footPhase = phase;
  }

  // ---------- procedural poses ----------
  // Converts a torso-frame point/direction (x right, y up, z forward) to world space.
  frameToWorld(v, twist, isDir, out = new THREE.Vector3()) {
    out.set(-v[0], v[1], v[2]).applyAxisAngle(UP, this.facing + twist);
    return isDir ? out : out.add(this.position);
  }

  applyMeleePose(dt) {
    this.handGrip = null;
    const spearHeld = this.state === 'spearStuck' || this.state === 'spearPull';
    const active = (this.weapon === 'sword' || this.weapon === 'spear' || this.weapon === 'hammer') && this.isMeleeState && (this.melee || this.state === 'impaled' || this.state === 'pullOut' || spearHeld);
    this.heldSword = (this.state === 'impaled' || this.state === 'pullOut') ? this.currentHeldSword() : null;
    this.procW += ((active ? 1 : 0) - this.procW) * (1 - Math.exp(-dt * (active ? 20 : 9)));
    if (active && this.melee) {
      const u = this.state === 'stabCharge' ? Math.min(1, this.stateTime / this.melee.duration) : this.stateTime / this.melee.duration;
      samplePose(this.melee.keys, u, this.procPose);
      if (this.state === 'stabCharge') {
        // tremble slightly as the thrust is held back
        const k = Math.min(1, this.stabCharge / STAB_MAX_CHARGE) * 0.004;
        this.procPose.hand[0] += (Math.random() - 0.5) * k; this.procPose.hand[1] += (Math.random() - 0.5) * k;
      }
    }
    const w = this.procW;
    if (w < 0.001) { this.meleeFrame = null; return; }
    if ((this.state === 'impaled' || this.state === 'pullOut') && this.heldSword) { this.applyHeldSwordPose(w); return; }
    if (spearHeld) { if (this.spearHandsPose()) this.applySpearHeldPose(w); else this.meleeFrame = null; return; }
    const p = this.procPose, b = this.ik;

    // Torso twist + lean, then everything in the torso frame rotates with it.
    const twist = p.twist * w;
    const right = this.rightVec();
    rotateBoneWorld(b.torso, new THREE.Quaternion().setFromAxisAngle(right, -p.lean * 0.6 * w).multiply(new THREE.Quaternion().setFromAxisAngle(UP, twist)));
    rotateBoneWorld(b.head, new THREE.Quaternion().setFromAxisAngle(UP, -twist * 0.6)); // eyes stay on the target

    const pivot = this.position.clone().addScaledVector(UP, 1.0);
    const leanQ = new THREE.Quaternion().setFromAxisAngle(right, -p.lean * 0.6 * w);
    const hand = this.frameToWorld(p.hand, twist, false).sub(pivot).applyQuaternion(leanQ).add(pivot);
    const blade = this.frameToWorld(p.blade, twist, true).applyQuaternion(leanQ).normalize();

    const fwd = this.forwardVec();
    const poleR = right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.upperR, b.lowerR, b.wristR, hand, poleR, w);

    // Left hand: on the pommel (two-handed) or bracing the blade when blocking — fade it if out of reach.
    const leftTarget = hand.clone().addScaledVector(blade, p.off);
    const reachL = armLength(b.upperL, b.lowerL, b.wristL);
    const distL = worldPos(b.upperL).distanceTo(leftTarget);
    const wl = w * (1 - smooth(distL, reachL * 0.98, reachL * 1.25));
    const poleL = right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.upperL, b.lowerL, b.wristL, leftTarget, poleL, wl);

    curlFingers(b.wristR, 1.3 * w);
    curlFingers(b.wristL, 1.2 * wl);
    this.meleeFrame = { blade, w };
    this.handGrip = { left: p.off, leftW: wl, right: 0 };
  }

  // ---------- an enemy's sword left in you ----------
  lodgeEnemySword(enemy) {
    const fx = this.body?.skewerFx;
    if (this.impaledBy || !fx || !enemy?.sword || enemy.swordless || !fx.entryA.parent) return false;
    const mesh = createSword();
    enemy.sword.updateMatrixWorld(true);
    enemy.sword.matrixWorld.decompose(mesh.position, mesh.quaternion, new THREE.Vector3());
    this.scene.add(mesh);
    const socket = new THREE.Object3D();
    socket.position.copy(mesh.position); socket.quaternion.copy(mesh.quaternion);
    this.scene.add(socket);
    socket.updateMatrixWorld(true);
    fx.entryA.parent.attach(socket);
    // how much steel is inside you: from the entry wound on to the point
    const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(mesh.quaternion);
    const entry = new THREE.Vector3().setFromMatrixPosition(fx.entryA.matrixWorld);
    const toEntry = entry.sub(mesh.position).dot(blade);
    const inside = THREE.MathUtils.clamp(1.04 - toEntry, 0.3, 1.0);
    this.impaledBy = { mesh, socket, pulls: 0, cd: 0.4, slid: 0, inside, tween: null, twist: 0 };
    enemy.loseSword?.();
    this.emit('bladeLodged');
    return true;
  }

  // ---------- weapons thrown at you (enemy spears / hammers) ----------
  // { kind: 'spear' | 'hammer', hit (body capsule hit), dir, from (where it was thrown from), attacker, mesh }
  // returns 'dodged' | 'blocked' | 'guardBroken' | 'hit' | 'lodged' | 'ignored'
  hitByThrown({ kind, hit = null, dir, from, attacker = null, mesh = null }) {
    if (this.state === 'dead' || this.ghost) return 'ignored';
    if (this.invulnerable) return 'dodged';
    const toAttacker = from.clone().sub(this.position).setY(0).normalize();
    const facing = toAttacker.dot(this.forwardVec()) > 0.1;
    if (kind === 'spear') {
      if (this.blocking && facing) { // knocked aside by the blade
        this.blockSucceeded = true;
        this.blockCooldown = 0;
        this.vel.addScaledVector(toAttacker, -1.4);
        this.emit('blocked', { type: 'stab', incoming: true, perfect: false, point: this.bladeContactPoint(from) });
        return 'blocked';
      }
      if (!hit && this.body?.ready) hit = this.body.fakeHit(from, 'belly');
      const lodge = !!hit && !!mesh && SKEWER_PARTS.has(hit.part) && !this.impaledBy && !this.airborne && this.state !== 'skewered'
        && Math.random() < THROWN_SPEAR_LODGE;
      const base = (PLAYER_HIT.stab[hit?.zone] ?? [26])[0];
      const res = this.receiveAttack({ type: 'stab', power: 1, damage: base * THROWN_SPEAR_DMG * rand(0.9, 1.1), from, hit, dir, attacker, skewer: false, blockable: false });
      if (res !== 'hit' || this.state === 'dead') return res;
      if (lodge && this.lodgeThrownSpear(mesh, hit, dir)) return 'lodged';
      return 'hit';
    }
    // a hammer: a sword held up against it is smashed aside; otherwise a crushing blow that flattens you
    if (!hit && this.body?.ready) hit = this.body.fakeHit(from, 'chest');
    if (this.blocking && facing) {
      const res = this.receiveAttack({ type: 'blunt', power: 1, from, hit, dir, attacker, blockable: true });
      if (res === 'guardBroken') {
        this.blood = Math.max(0, this.blood - THROWN_HAMMER_GUARD * this.damageScale);
        if (this.blood <= 0) this.die();
      }
      return res;
    }
    const base = (PLAYER_HIT.blunt[hit?.zone] ?? [26])[0];
    const res = this.receiveAttack({ type: 'blunt', power: 1, damage: base * THROWN_HAMMER_DMG * rand(0.92, 1.08), from, hit, dir, attacker, blockable: false, force: THROWN_HAMMER_FORCE });
    if (res === 'hit' && this.state !== 'dead' && this.state !== 'down' && this.state !== 'skewered' && !this.airborne) {
      this.knockDown(dir.clone().setY(0), { hammer: true });
      this.emit('hammered', { dir: dir.clone() });
    }
    return res;
  }

  // A thrown spear through your body: it stays in, shaft sticking out in front, point out of your back, until you
  // wrench it out (R, or E: seeing to your wounds starts with it). Same as an enemy's sword left in you.
  lodgeThrownSpear(mesh, hit, dir) {
    const B = this.body;
    if (this.impaledBy || !B?.ready || !hit) return false;
    const d = dir.clone().normalize();
    const w = B.wounds[B.wounds.length - 1];
    const entry = w?.anchor?.parent ? w.anchor.getWorldPosition(new THREE.Vector3()) : hit.point.clone();
    if (!B.skewerFx) B.skewer(hit, d, { wound: w, surf: { point: entry.clone(), normal: hit.normal?.clone() ?? d.clone().negate() }, snap: B._snapshot() });
    const fx = B.skewerFx;
    if (!fx?.entryA.parent) return false;
    mesh.removeFromParent();
    this.scene.add(mesh);
    mesh.position.copy(entry).addScaledVector(d, THROWN_SPEAR_DEPTH - SPEAR_TIP);
    mesh.quaternion.copy(spearQuat(d));
    mesh.updateMatrixWorld(true);
    const socket = new THREE.Object3D();
    socket.position.copy(mesh.position); socket.quaternion.copy(mesh.quaternion);
    this.scene.add(socket);
    socket.updateMatrixWorld(true);
    fx.entryA.parent.attach(socket);
    this.impaledBy = { mesh, socket, pulls: 0, cd: 0.4, slid: 0, inside: THROWN_SPEAR_DEPTH, tween: null, twist: 0, thrown: true };
    this.emit('bladeLodged');
    return true;
  }

  // Dead and not coming back yet (a war fought to the end, an online server without respawns): the body lies there
  // a while, then sinks into the ground and fades out (gibs.js CorpseFade), so nothing is left lying about. Called
  // from update() while dead, and from main.js while you watch as a spectator (update() doesn't run then).
  updateCorpse(dt) {
    if (this.state !== 'dead' || this.gibbed || !this.model) return;
    const c = (this.corpse ??= new CorpseFade());
    if (c.done) return;
    const before = c.depth;
    c.step(dt, this.root);
    const dy = c.depth - before;
    const R = this.rag;
    if (R?.active && !R.recover) {
      // the ragdoll places the bones in the world: it's the ragdoll that goes down (kept still while it does)
      R.asleep = true;
      for (const v of R.p) v.y -= dy;
      for (const v of R.o) v.y -= dy;
      if (this.ghost) R._write(); // (otherwise rag.update writes it this frame)
    } else if (this.modelBase) this.model.position.y = this.modelBase.pos.y - c.depth / (this.root.scale.y || 1); // (no ragdoll: the model goes down; applyKneelPose keeps it there)
    if (this.impaledBy && this.ghost) this.impaledBy.mesh.position.y -= dy; // a blade through you goes down with you
    if (c.done) {
      this.model.visible = false;
      if (this.impaledBy) this.impaledBy.mesh.visible = false;
    }
  }

  // Smashed flat while on your knees or on the ground: blown apart like they are (gibs.js). The body is gone until
  // you respawn (the pieces lie there a while, then sink away: gibs.js).
  explode(dir = new THREE.Vector3(0, -1, 0), power = 1, gibs = this.gibs) {
    if (this.gibbed || !this.model) return;
    const host = this.gibHost();
    const at = gibs?.explode(host, dir, power) ?? this.position.clone().setY(this.position.y + 0.9);
    this.afterGibbed(dir, at, gibs);
  }

  // Cut in half at the waist (two blades torn out through you, or a two-sword scissor cut when you're weak): dead,
  // the halves fall apart and pump blood (gibs.js halve). across: the cut's sideways direction. o: { from, y }
  halve(across, gibs = this.gibs, { from = null, y = null } = {}) {
    if (this.gibbed || !this.model || !gibs?.halve) return;
    this.rag?.stop();
    const fall = from ? this.position.clone().sub(from).setY(0) : null; // the top half goes over away from them
    const host = this.gibHost();
    const at = gibs.halve(host, { y, across, fall: fall && fall.lengthSq() > 1e-6 ? fall.normalize() : null });
    this.halved = true;
    this.afterGibbed(across.clone().setY(-0.3), at, gibs);
    this.emit('halved', { point: at });
  }

  gibHost() {
    const host = {
      root: this.root, position: this.position,
      bones: { Abdomen: this.model.getObjectByName('Abdomen'), Hips: this.model.getObjectByName('Hips'), Chest: this.model.getObjectByName('Chest') },
      skinned: [],
    };
    this.model.traverse((o) => { if (o.isSkinnedMesh && o.visible) host.skinned.push(o); });
    this.root.updateMatrixWorld(true);
    return host;
  }

  afterGibbed(dir, at, gibs) {
    // whatever was in your hands (or lying beside you) flies too; a spear through you comes out with the pieces
    const g = gibs;
    const fling = (obj) => {
      if (!g || !obj) return;
      const v = new THREE.Vector3(rand(-1, 1), 0, rand(-1, 1)).normalize().multiplyScalar(rand(2, 4)).setY(rand(3, 5));
      g.add(obj, v, { radius: 0.1, spin: rand(6, 12), contact: 0.03, flat: true });
    };
    const held = this.weapon === 'sword' ? (this.swordAway ? null : this.sword) : this.weapon === 'spear' ? (this.spearOut ? null : this.spear)
      : this.weapon === 'hammer' ? (this.hammerOut ? null : this.hammer) : this.bow.group;
    if (held && !this.impaledBy) {
      held.updateMatrixWorld(true);
      const c = held.clone();
      held.matrixWorld.decompose(c.position, c.quaternion, c.scale);
      this.scene.add(c);
      fling(c);
    }
    if (this.impaledBy) {
      const ib = this.impaledBy;
      this.impaledBy = null;
      ib.socket.removeFromParent();
      fling(ib.mesh);
    }
    // dead: the same bookkeeping as die()
    if (this.state !== 'dead') {
      if (this.skewer) { this.skewer = null; this.body?.endSkewer(0.6); }
      this.dropEverything();
      this.setState('dead');
      this.down = null;
      this.blood = 0;
      this.burstDone = false;
      this.deadLanded = true;
      this.emit('hurt', { amount: 1, type: 'blunt', zone: 'chest', dir: dir.clone() });
      this.emit('death');
    }
    this.rag?.stop();
    this.gibbed = true;
    this.model.visible = false;
    this.vel.set(0, 0, 0);
    this.emit('gib', { point: at });
  }

  // Grip / blade of the sword in you, as it's worked out.
  bladeInYouPose() {
    const ib = this.impaledBy;
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), sc = new THREE.Vector3();
    ib.socket.updateWorldMatrix(true, false);
    ib.socket.matrixWorld.decompose(pos, quat, sc);
    const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    if (ib.twist) quat.premultiply(new THREE.Quaternion().setFromAxisAngle(blade, ib.twist));
    return { grip: pos.addScaledVector(blade, -ib.slid), quat, blade };
  }

  updateBladeInYou(dt) {
    const ib = this.impaledBy;
    if (!ib) return;
    ib.cd -= dt;
    const tw = ib.tween;
    if (!tw) { ib.twist *= Math.exp(-dt * 8); return; }
    tw.t += dt;
    const k = Math.min(1, tw.t / BLADE_PULL_TIME);
    // brace and strain (it barely moves, grinding), then one hard rip all the way out
    const strain = smooth(k, 0, 0.45);
    const yank = k < 0.45 ? 0.07 * strain : 0.07 + 0.93 * smooth(k, 0.45, 0.78);
    ib.slid = tw.from + (tw.to - tw.from) * yank;
    ib.twist = k < 0.45 ? 0.12 * strain * Math.sin(tw.t * 40) : 0.25 * Math.sin((k - 0.45) * Math.PI * 4) * (1 - k);
    if (k >= 1) {
      ib.tween = null;
      if (ib.pulls >= BLADE_PULLS) this.finishBladePull();
    }
  }

  pullBlade() {
    const ib = this.impaledBy;
    ib.pulls++;
    ib.cd = BLADE_PULL_CD;
    const to = ib.pulls >= BLADE_PULLS ? ib.inside + 0.15 : ib.inside * (0.22 + 0.13 * ib.pulls) * ib.pulls / 2;
    ib.tween = { from: ib.slid, to, t: 0 };
    const dmg = 9;
    this.blood = Math.max(BLEED_FLOOR, this.blood - dmg); // tearing it out yourself hurts, but won't kill you
    this.sinceHurt = 0;
    // it tears on the way out: blood out of both holes
    const fx = this.body?.skewerFx;
    if (fx) {
      const g = this.body.gore;
      const en = new THREE.Vector3().setFromMatrixPosition(fx.entryA.matrixWorld);
      const ex = new THREE.Vector3().setFromMatrixPosition(fx.exitA.matrixWorld);
      const back = fx.dir.clone().negate();
      g.spray(en, back.clone().addScaledVector(UP, 0.25).normalize(), { count: 64, speed: 3.7, spread: 0.3, size: 0.011 });
      g.spray(ex, fx.dir, { count: 30, speed: 1.6, spread: 0.35, size: 0.01 });
      g.puff(en, back, { count: 5, size: 0.14, speed: 1.6, alpha: 0.38 });
    }
    this.emit('bladePull', { n: 3, amount: dmg / MAX_BLOOD });
  }

  // Out. The holes gush, and the sword is flung down beside you.
  finishBladePull() {
    const ib = this.impaledBy;
    if (!ib) return;
    const { grip, quat, blade } = this.bladeInYouPose();
    this.impaledBy = null;
    ib.socket.removeFromParent();
    this.body?.endSkewer(1.3);
    ib.mesh.position.copy(grip); ib.mesh.quaternion.copy(quat);
    const side = this.rightVec().multiplyScalar(Math.random() < 0.5 ? 1 : -1);
    const out = blade.clone().negate().setY(0);
    if (out.lengthSq() < 1e-4) out.copy(this.forwardVec());
    out.normalize();
    this.groundSwords.push({
      mesh: ib.mesh, landed: false,
      vel: out.multiplyScalar(1.6).addScaledVector(side, 1.1).addScaledVector(UP, 2.2),
      axis: new THREE.Vector3(Math.random() - 0.5, 0.2, Math.random() - 0.5).normalize(), spin: 9 + Math.random() * 5,
    });
    this.emit('bladeOut');
  }

  // Hands clutching the hilt sticking out of you (and pulling on it).
  applyClutchPose(dt) {
    const ib = this.impaledBy;
    const want = ib && (this.state === 'move' || this.state === 'stagger' || this.state === 'bandage') ? 1 : 0;
    this.clutchW += (want - this.clutchW) * (1 - Math.exp(-dt * 10));
    if (this.clutchW < 0.01 || !ib) return;
    const b = this.ik, right = this.rightVec(), fwd = this.forwardVec();
    const { grip, blade } = this.bladeInYouPose();
    const reach = armLength(b.upperR, b.lowerR, b.wristR);
    // grab the hilt if it's in reach, otherwise wrap a fist round the steel as far out as the arm goes
    const hold = (shoulder, back) => {
      const sh = worldPos(shoulder);
      for (let t = -0.08; t < 1.0; t += 0.04) {
        const p = grip.clone().addScaledVector(blade, t + back);
        if (p.distanceTo(sh) < reach * 0.96) return p;
      }
      return grip.clone().addScaledVector(blade, 0.9);
    };
    const tR = hold(b.upperR, 0), tL = hold(b.upperL, 0.1);
    const wR = this.clutchW, wL = this.clutchW;
    twoBoneIK(b.upperR, b.lowerR, b.wristR, tR, right.clone().multiplyScalar(0.8).addScaledVector(UP, -0.7).addScaledVector(fwd, -0.3), wR);
    twoBoneIK(b.upperL, b.lowerL, b.wristL, tL, right.clone().multiplyScalar(-0.8).addScaledVector(UP, -0.7).addScaledVector(fwd, -0.3), wL);
    curlFingers(b.wristR, 1.3 * wR);
    curlFingers(b.wristL, 1.3 * wL);
  }

  updateGroundSwords(dt) {
    for (const gs of this.groundSwords) {
      const m = gs.mesh;
      if (gs.landed) { m.quaternion.slerp(gs.restQ, Math.min(1, dt * 12)); m.updateMatrixWorld(true); continue; }
      gs.vel.y -= 9.81 * dt;
      m.position.addScaledVector(gs.vel, dt);
      m.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(gs.axis, gs.spin * dt));
      const g = this.groundAt?.(m.position.x, m.position.z) ?? 0;
      if (m.position.y < g + 0.03 && gs.vel.y < 0) {
        m.position.y = g + 0.03;
        gs.landed = true;
        gs.restQ = new THREE.Quaternion().setFromAxisAngle(UP, Math.random() * Math.PI * 2).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
        this.emit('swordLand', { point: m.position.clone() });
      }
      m.updateMatrixWorld(true);
    }
    if (this.impaledBy) {
      const { grip, quat } = this.bladeInYouPose();
      const m = this.impaledBy.mesh;
      m.position.copy(grip); m.quaternion.copy(quat); m.updateMatrixWorld(true);
    }
  }

  clearSwordsOnRespawn() {
    if (this.impaledBy) { this.impaledBy.socket.removeFromParent(); this.impaledBy.mesh.removeFromParent(); this.impaledBy = null; }
    for (const gs of this.groundSwords) gs.mesh.removeFromParent();
    this.groundSwords = [];
    if (this.modelBase && this.model) { this.model.position.copy(this.modelBase.pos); this.model.quaternion.copy(this.modelBase.quat); }
    this.clutchW = 0;
  }

  // Procedural archery stance: twist the torso side-on, turn the head to the target,
  // and use two-bone IK to put the bow hand out front and the draw hand on the string.
  applyAimPose(dt, ctx) {
    const want = this.weapon === 'bow' && (this.aiming || this.releaseTime > 0) ? 1 : 0;
    this.aimW += (want - this.aimW) * (1 - Math.exp(-dt * (want ? 9 : this.weapon === 'bow' ? 7 : 13))); // swapped away: arms drop the draw faster
    if (this.aimW < 0.001) return;
    const w = this.aimW;
    const b = this.ik;
    const right = this.rightVec();
    const chest = worldPos(b.chest);
    // fading out: the aim stays where it was relative to the body (turning round to run after a shot used to swing
    // the fading pose round to a target now behind you: the bow went through the body)
    let aimDir;
    if (want) { aimDir = ctx.aimPoint.clone().sub(chest).normalize(); this.aimLocal = aimDir.clone().applyAxisAngle(UP, -this.facing); }
    else aimDir = (this.aimLocal ?? this.forwardVec()).clone().applyAxisAngle(UP, this.facing);
    const pitch = Math.asin(THREE.MathUtils.clamp(aimDir.y, -1, 1));

    const twist = -1.05;
    const twistQ = new THREE.Quaternion().setFromAxisAngle(UP, twist * w);
    const pitchQ = new THREE.Quaternion().setFromAxisAngle(right, pitch * 0.85 * w);
    rotateBoneWorld(b.torso, pitchQ.multiply(twistQ));
    rotateBoneWorld(b.head, new THREE.Quaternion().setFromAxisAngle(UP, -twist * 0.85 * w));

    const head = worldPos(b.head);
    const anchor = head.clone().addScaledVector(UP, 0.02).addScaledVector(aimDir, 0.07).addScaledVector(right, 0.02);
    // (fading out after a shot or a let-down: the draw hand stays where it was while the pose fades, instead of
    // snapping from the face back out to the bow the frame the follow-through ends)
    const drawEase = this.aiming ? (this.lastDrawEase = 1 - Math.pow(1 - this.draw, 2)) : this.releaseTime > 0 ? (this.lastDrawEase = 1.08) : (this.lastDrawEase ?? 0);
    const shoulderL = worldPos(b.upperL);
    const armLen = armLength(b.upperL, b.lowerL, b.wristL);
    const rel = anchor.clone().sub(shoulderL);
    const bb = aimDir.dot(rel), cc = rel.lengthSq() - (armLen * 0.97) ** 2;
    const drawLen = Math.max(0.25, -bb + Math.sqrt(Math.max(0, bb * bb - cc)));
    const bowHand = anchor.clone().addScaledVector(aimDir, drawLen);
    const drawHand = bowHand.clone().addScaledVector(aimDir, -(0.1 + (drawLen - 0.1) * drawEase));
    drawHand.addScaledVector(right, 0.03 * drawEase);

    // Elbows: the bow arm's points out left and down, the draw arm's out right, a little back and up. Sideways is
    // taken square to the aim, not the body: the body can lag the aim by a lot (it turns to face it as the draw
    // starts) and the body's right then ran along the arm. (The draw pole also used to point straight back down the
    // arrow: nearly parallel to the arm, so its sideways part crossed zero and the elbow flipped: the arm spun.)
    const side = new THREE.Vector3().crossVectors(aimDir, UP);
    if (side.lengthSq() < 1e-4) side.copy(right); else side.normalize();
    const poleL = side.clone().negate().addScaledVector(UP, -0.6);
    const poleR = side.clone().addScaledVector(UP, 0.3).addScaledVector(aimDir, -0.35);
    twoBoneIK(b.upperL, b.lowerL, b.wristL, bowHand, poleL, w);
    twoBoneIK(b.upperR, b.lowerR, b.wristR, drawHand, poleR, w);
    curlFingers(b.wristL, 1.3 * w);
    curlFingers(b.wristR, 0.9 * w);
    this.aimFrame = { aimDir, bowHand, drawHand, w };
  }

  socketMatrix(socket, out = new THREE.Matrix4()) {
    const bone = this.bones[socket.bone];
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    bone.matrixWorld.decompose(p, q, s);
    const offset = socket.pos.clone().applyQuaternion(q); // metres in bone axes (ignores the armature's 100x scale)
    const rq = q.clone().multiply(new THREE.Quaternion().setFromEuler(socket.rot));
    return out.compose(p.add(offset), rq, new THREE.Vector3(1, 1, 1));
  }

  placeAt(obj, socket) {
    this.socketMatrix(socket).decompose(obj.position, obj.quaternion, obj.scale);
    obj.updateMatrixWorld(true);
  }

  updateAttachments(ctx) {
    const swordActive = this.weapon === 'sword';
    const bowActive = this.weapon === 'bow';
    const inHand = swordActive && !this.impaledBy; // hands busy with the blade in you: yours goes over your back
    this.placeAt(this.sword, inHand ? SOCKETS.swordHand : SOCKETS.swordBack);
    this.placeAt(this.bow.group, bowActive ? SOCKETS.bowHand : SOCKETS.bowBack);
    if (bowActive) this.settleBow(); else this.bowRel = null;
    this.placeSpear();
    this.placeHammer();
    // only the weapon in hand is shown (nothing slung on the back); one that's out in the world stays visible
    this.sword.visible = (inHand || this.swordAway) && !this.swordGone;
    this.bow.group.visible = bowActive;
    this.spear.visible = (this.weapon === 'spear' && !this.impaledBy) || !!this.spearOut;
    this.hammer.visible = (this.weapon === 'hammer' && !this.impaledBy) || !!this.hammerOut;
    // a lost weapon glows through everything so you can find it
    const t = performance.now() / 1000;
    setWeaponXray(this.sword, this.swordAway && !this.swordGone, t);
    setWeaponXray(this.spear, !!this.spearOut && !this.spearOut.held && this.spearOut.mode !== 'flight', t);
    setWeaponXray(this.hammer, !!this.hammerOut && this.hammerOut.mode !== 'flight', t);
    if (this.gibbed) { // blown apart: nothing left to hold anything (what was in hand flew off as a piece)
      if (!this.swordAway) this.sword.visible = false;
      if (!this.spearOut) this.spear.visible = false;
      if (!this.hammerOut) this.hammer.visible = false;
      this.bow.group.visible = false;
    }

    if (this.swordAway && !this.swordGone) {
      // lodged in a body (follows its bone) or lying on the ground
      let pose = this.lodged ? this.socketWorldPose() : this.swordLoose;
      const F = !this.lodged && pose.fall;
      if (F) { // pulled out and let go: it falls (and turns flat) on the way down
        const k = Math.min(1, (performance.now() - F.t0) / 380);
        pose = { pos: F.pos.clone().lerp(pose.pos, k * k), quat: F.quat.clone().slerp(pose.quat, Math.min(1, k * 1.3)) };
        if (k >= 1) this.swordLoose.fall = null;
      }
      this.sword.position.copy(pose.pos);
      this.sword.quaternion.copy(pose.quat);
      this.sword.updateMatrixWorld(true);
    } else if (inHand && this.meleeFrame?.exact) {
      this.sword.position.copy(this.meleeFrame.grip);
      this.sword.quaternion.copy(this.meleeFrame.quat);
      this.sword.updateMatrixWorld(true);
      this.prevTip = null;
    } else if (inHand && this.meleeFrame) {
      // Procedural sword: grip in the right hand, blade along the pose's blade direction, edge leading the cut.
      const { blade, w } = this.meleeFrame;
      const wrist = worldPos(this.ik.wristR);
      const forearm = wrist.clone().sub(worldPos(this.ik.lowerR)).normalize();
      const grip = wrist.addScaledVector(forearm, 0.05);
      const tip = grip.clone().addScaledVector(blade, 1.04);
      const thrust = this.state === 'stab' || this.state === 'stabCharge' || this.state === 'block';
      if (thrust) { const sd = this.rightVec(); this.edgeDir.lerp(sd.dot(this.edgeDir) < 0 ? sd.negate() : sd, 0.35).normalize(); } // no cut to lead: keep the flat level
      else if (this.prevTip) {
        const v = tip.clone().sub(this.prevTip);
        v.addScaledVector(blade, -v.dot(blade));
        if (v.lengthSq() > 2.5e-4) { v.normalize(); if (v.dot(this.edgeDir) < 0) v.negate(); this.edgeDir.lerp(v, 0.22).normalize(); } // two edges: lead with the nearer one
      }
      this.prevTip = tip;
      const y = blade.clone();
      const x = this.edgeDir.clone().addScaledVector(y, -this.edgeDir.dot(y));
      if (x.lengthSq() < 1e-6) x.copy(this.rightVec()).addScaledVector(y, -this.rightVec().dot(y));
      x.normalize();
      const z = new THREE.Vector3().crossVectors(x, y);
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
      this.sword.position.lerp(grip, w);
      this.sword.quaternion.slerp(q, w);
      this.sword.updateMatrixWorld(true);
    } else {
      this.prevTip = null;
    }

    this.seatHands();

    if (bowActive && this.aimW > 0.001) {
      // the fist always closes fully round the grip (limbs up and down through it) and the bow sits in it. (The grip
      // used to be blended in by the aim weight: a slerp of the whole hand that could go half a turn the wrong way
      // mid-blend, and a jump from the carry grip to a loose wrist the frame aiming began.)
      const bowUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.bow.group.quaternion);
      const grip = gripHandle(this.ik.wristL, bowUp) ?? fistCenter(this.ik.wristL);
      this.bow.group.position.copy(grip.sub(this.bow.gripLocal.clone().applyQuaternion(this.bow.group.quaternion)));
      this.bow.group.updateMatrixWorld(true);
    }
    // The arms move between the clip and the IK as the draw blends in and out, and moving and turning as well that
    // could still jump: with the bow in hand the arm bones may only turn so fast (a few frames' catch-up at worst,
    // never a spin).
    if (bowActive) {
      const b = this.ik;
      this.armStore ??= { L: [], R: [] };
      const step = 22 * (this.lastDt ?? 0.016);
      limitTurn([b.upperR, b.lowerR, b.wristR], this.root, step, this.armStore.R);
      limitTurn([b.upperL, b.lowerL, b.wristL], this.root, step, this.armStore.L);
      this.bow.group.position.copy(fistCenter(b.wristL).sub(this.bow.gripLocal.clone().applyQuaternion(this.bow.group.quaternion))); // the bow stays in the fist
      this.bow.group.updateMatrixWorld(true);
    } else this.armStore = null;

    // a hand turned far round on its wrist: the forearm takes most of the turn (else the wrist knots, e.g. the left
    // hand on the pommel through a forehand cut)
    this.wristRest ??= new Map(this.procBones.map((e) => [e.bone, e.rest]));
    spreadTwist(this.ik.lowerR, this.ik.wristR, this.wristRest.get(this.ik.wristR));
    spreadTwist(this.ik.lowerL, this.ik.wristL, this.wristRest.get(this.ik.wristL));

    if (bowActive && this.aiming) {
      const hand = worldPos(this.ik.wristR);
      const local = this.bow.group.worldToLocal(hand);
      const rest = this.bow.restNock;
      const pulled = new THREE.Vector3(0, THREE.MathUtils.clamp(local.y, -0.04, 0.04), THREE.MathUtils.clamp(local.z, rest.z, rest.z + 0.72));
      this.bow.setNock(pulled);
      const nockWorld = this.bow.group.localToWorld(pulled.clone());
      const dir = ctx.aimPoint.clone().sub(nockWorld).normalize();
      this.nockedArrow.visible = true;
      this.nockedArrow.position.copy(nockWorld).addScaledVector(dir, 0.78);
      this.nockedArrow.lookAt(this.nockedArrow.position.clone().add(dir));
    } else {
      this.bow.setNock(null);
      this.nockedArrow.visible = false;
    }
  }

  // The bow's orientation in hand: as carried (its socket on the hand), turning to upright in front of you as the draw
  // blends in; and it may only turn so fast relative to the body (the blend between two far-apart orientations
  // could otherwise take the long way round in one frame).
  settleBow() {
    const g = this.bow.group;
    if (this.aimW > 0.001 && this.aimFrame) {
      const z = this.aimFrame.aimDir.clone().negate();
      const y = UP.clone().addScaledVector(z, -UP.dot(z)).normalize().applyAxisAngle(z, -0.12);
      const x = new THREE.Vector3().crossVectors(y, z);
      g.quaternion.slerp(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)), this.aimW);
    }
    const rq = this.root.quaternion, rel = rq.clone().invert().multiply(g.quaternion);
    const prev = this.bowRel, step = 22 * (this.lastDt ?? 0.016);
    if (prev) { const a = prev.angleTo(rel); if (a > step) rel.copy(prev.clone().slerp(rel, step / a)); }
    this.bowRel = rel.clone();
    g.quaternion.copy(rq).multiply(rel);
    g.updateMatrixWorld(true);
  }

  // Blade-vs-target tests during a move's active window, using the real sword position.
  checkMeleeHits(world, ctx) {
    const m = this.melee;
    if (this.weapon === 'spear') { this.checkSpearHits(world, ctx); return; }
    if (this.weapon === 'hammer') { this.checkHammerHits(world, ctx); return; }
    if (!m || !m.hitType || this.weapon !== 'sword') return;
    const u = this.stateTime / m.duration;
    const blades = [{ mesh: this.sword, active: m.active, hit: m.hit, last: 'lastBlade', edge: this.edgeDir }];
    for (const bl of blades) {
      if (u < bl.active[0] || u > bl.active[1]) { this[bl.last] = null; continue; }
      if (this.bladeHits(bl, m, world, ctx)) return; // stopped dead (blocked, run through, stuck)
    }
  }

  // One blade's sweep this frame. Returns true if it ended the move.
  bladeHits(bl, m, world, ctx) {
    const sword = bl.mesh;
    const last = this[bl.last];
    const grip = sword.position.clone();
    const tip = sword.localToWorld(sword.userData.tipLocal.clone());
    const tipVel = last ? tip.clone().sub(last.tip) : this.forwardVec();
    const dir = tipVel.lengthSq() > 1e-8 ? tipVel.clone().normalize() : this.forwardVec();
    const segments = [[grip, tip]];
    if (last) segments.push([last.tip, tip]); // swept tip so fast swings can't tunnel

    // Enemies
    const enemies = ctx.enemies;
    if (enemies) {
      for (const [a, b] of segments) {
        const hit = enemies.segmentHit(a, b, SWORD_REACH_PAD);
        if (hit && !bl.hit.has(hit.enemy)) {
          bl.hit.add(hit.enemy);
          // they caught it on their blade
          const blockRes = m.hitType === 'slash' ? hit.enemy.tryBlock?.(this.position) : false;
          if (blockRes) { this.recoilFromBlock(hit.enemy, blockRes === 'perfect'); return true; }
          // a committed stab to the body runs them through (before damage, so a kill leaves them hanging on the blade)
          let bodyHit = hit;
          if (m.hitType === 'stab' && !IMPALE_PARTS.has(hit.part)) {
            // the point goes through the guarding arm and on into whatever is behind it
            // (probe ahead along the thrust: the tip hasn't reached the body yet on this frame)
            const thrust = tip.clone().sub(grip).normalize().lerp(this.forwardVec(), 0.5).normalize();
            let from = hit.point.clone();
            for (let i = 0; i < 4; i++) {
              from.addScaledVector(thrust, 0.07);
              const behind = enemies.segmentHit(from, from.clone().addScaledVector(thrust, 0.55), 0);
              if (!behind || behind.enemy !== hit.enemy) break;
              if (IMPALE_PARTS.has(behind.part)) { bodyHit = behind; break; }
              from = behind.point.clone();
            }
            if (bodyHit === hit) {
              // committed thrust: the arm doesn't stop it, the point is driven on into the chest
              const bones = hit.enemy.bones ?? {};
              const core = bones.Chest ?? bones.Spine ?? bones.Torso;
              if (core) {
                const c = new THREE.Vector3().setFromMatrixPosition(core.matrixWorld);
                const d = c.clone().sub(hit.point).normalize();
                const s2 = enemies.segmentHit(hit.point.clone().addScaledVector(d, 0.04), c.clone().addScaledVector(d, 0.25), 0);
                if (s2 && s2.enemy === hit.enemy && IMPALE_PARTS.has(s2.part)) bodyHit = s2;
              }
            }
          }
          const e = hit.enemy;
          const impale = m.hitType === 'stab' && IMPALE_PARTS.has(bodyHit.part) && !e.remote && !e.impaled && e.alive && !e.lifted && !e.air && !e.nailed;
          // two points in the body: up off the ground on both of them
          if (impale) this.beginImpale(bodyHit, enemies);
          if (impale && bodyHit !== hit) {
            enemies.applyHit(bodyHit, { type: 'stab', dir: this.forwardVec(), power: m.power * 0.9 });
          }
          const res = enemies.applyHit(hit, {
            type: m.hitType, dir: m.hitType === 'stab' ? this.forwardVec().clone().lerp(dir, 0.3).normalize() : dir,
            power: m.power, edge: bl.edge.clone(),
          });
          this.emit('fleshHit', { type: m.hitType, power: m.power, part: hit.part, ...res });
          if (impale) return true;
        }
      }
    }

    // A thrust into a tree, rock or wall: the point bites in and sticks there.
    if (m.hitType === 'stab' && !this.lodged) {
      for (const [a, b] of segments) {
        const wall = this.wallRay(a, b, world);
        if (wall) { this.stickInWall(wall, grip, tip); return true; }
      }
    }

    // Training dummies (vertical capsule)
    for (const d of world.dummies) {
      if (bl.hit.has(d)) continue;
      const base = d.root.position;
      const a2 = new THREE.Vector3(base.x, base.y + 0.55, base.z), b2 = new THREE.Vector3(base.x, base.y + 1.95, base.z);
      for (const [a, b] of segments) {
        if (segmentDistance(a, b, a2, b2) < 0.3) {
          bl.hit.add(d);
          d.hit(dir.clone().setY(0).normalize(), m.hitType === 'stab' ? 1.5 : 1.1 * m.power);
          this.emit('dummyHit', { type: m.hitType, power: m.power });
          break;
        }
      }
    }
    this[bl.last] = { grip, tip };
    return false;
  }

  // ---------- impaling ----------
  beginImpale(hit, enemies) {
    const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(this.sword.quaternion);
    blade.lerp(this.forwardVec(), 0.5).setY(blade.y * 0.4).normalize(); // drive it through mostly level
    const grip = hit.point.clone().addScaledVector(blade, -IMPALE_DEPTH);
    const right = this.rightVec();
    const x = right.clone().addScaledVector(blade, -right.dot(blade)).normalize();
    const z = new THREE.Vector3().crossVectors(x, blade);
    const socket = new THREE.Object3D();
    socket.position.copy(grip);
    socket.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, blade, z));
    socket.updateMatrixWorld(true);
    hit.bone.attach(socket);
    enemies.impale(hit.enemy, { bone: hit.bone, entry: hit.point.clone(), dir: blade.clone() });
    this.enemies = enemies;
    this.lodged = { enemy: hit.enemy, socket, held: true };
    this.autoPinTried = false;
    this.melee = null;
    this.vel.set(0, 0, 0);
    this.setState('impaled');
    this.emit('impale', { part: hit.part });
  }

  socketWorldPose() {
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), sc = new THREE.Vector3();
    this.lodged.socket.matrixWorld.decompose(pos, quat, sc);
    return { pos, quat };
  }
  swordGripWorld() {
    if (this.lodged) return this.socketWorldPose().pos;
    if (this.swordLoose) return this.swordLoose.pos.clone();
    return this.sword.position.clone();
  }
  lodgedGone() {
    const L = this.lodged;
    if (!L) return true;
    if (L.wall) { // the sword is in the wall: a body pinned on it may come and go, the sword stays
      if (L.enemy?.gone) L.enemy = null;
      return !L.socket.parent;
    }
    return L.enemy.gone || !L.socket.parent;
  }

  // ---------- stuck in walls ----------
  // First solid obstacle (tree, rock, ruin) on the segment a -> b, or null.
  wallRay(a, b, world) {
    const dir = b.clone().sub(a);
    const far = dir.length();
    if (far < 1e-4 || !world?.arrowTargets) return null;
    dir.divideScalar(far);
    _wallRay.set(a, dir);
    _wallRay.near = 0; _wallRay.far = far;
    for (const h of _wallRay.intersectObjects(world.arrowTargets, false)) {
      const surface = h.object.userData.surface ?? 'stone';
      if (surface === 'straw') continue; // targets and dummies have their own reactions
      return { point: h.point.clone(), dist: h.distance, dir, surface };
    }
    return null;
  }

  stickInWall(wall, grip, tip) {
    const blade = tip.clone().sub(grip).normalize();
    const len = tip.distanceTo(grip);
    const pen = WALL_PEN[wall.surface] ?? 0.13;
    const socket = new THREE.Object3D();
    socket.position.copy(wall.point).addScaledVector(blade, pen - len);
    socket.quaternion.copy(this.sword.quaternion);
    this.scene.add(socket);
    socket.updateMatrixWorld(true);
    this.lodged = { enemy: null, wall: true, socket, held: true, tugs: 0, depth: pen, surface: wall.surface };
    this.melee = null;
    this.vel.set(0, 0, 0);
    this.setState('impaled');
    this.emit('wallStick', { point: wall.point.clone(), surface: wall.surface });
  }

  // Is there a wall behind the body on our blade, close enough to drive them onto?
  wallBehind(world) {
    if (!this.lodged || this.lodged.wall) return null;
    const { pos, quat } = this.socketWorldPose();
    const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    const entry = pos.addScaledVector(blade, IMPALE_DEPTH);
    const wall = this.wallRay(entry, entry.clone().addScaledVector(blade, WALL_PIN_RANGE), world);
    if (!wall) return null;
    // ignore one that's really in front of them (the ray starts just inside the body)
    return wall.dist > 0.05 ? wall : null;
  }

  startDrive(wall) {
    const e = this.lodged.enemy;
    const h = wall.dir.clone().setY(0);
    const hl = h.length();
    if (hl > 1e-4) h.divideScalar(hl);
    const back = Math.max(0, wall.dist - PIN_BODY_BACK) * hl;
    this.drive = { t: 0, enemy: e, from: e.position.clone(), to: e.position.clone().addScaledVector(h, back), slid: 0, wall };
    e.pinDriveStart?.();
    this.emit('driveStart');
  }

  updateDrive(dt) {
    const d = this.drive;
    d.t += dt;
    const k = smooth(d.t / PIN_DRIVE_TIME, 0, 1);
    // shove them back along the blade...
    d.enemy.position.x = d.from.x + (d.to.x - d.from.x) * k;
    d.enemy.position.z = d.from.z + (d.to.z - d.from.z) * k;
    // ...while the steel is rammed deeper into them
    const L = this.lodged, sock = L.socket;
    const slide = PIN_EXTRA * k;
    if (sock.parent) {
      const { pos, quat } = this.socketWorldPose();
      pos.addScaledVector(new THREE.Vector3(0, 1, 0).applyQuaternion(quat), slide - d.slid);
      sock.position.copy(sock.parent.worldToLocal(pos));
      sock.updateMatrixWorld(true);
    }
    d.slid = slide;
    if (d.t < PIN_DRIVE_TIME) return;
    // nailed to it: the sword is now fixed in the wall, through them
    this.scene.attach(sock);
    L.wall = true; L.tugs = 0; L.surface = d.wall.surface; L.depth = IMPALE_DEPTH + PIN_EXTRA;
    d.enemy.pin?.(d.wall.point);
    this.drive = null;
    this.emit('pinned', { point: d.wall.point.clone(), surface: d.wall.surface });
  }

  // Sword pose while the player holds it in a body (and while pulling it out).
  currentHeldSword() {
    const P = this.pull?.t ?? PULL_BODY;
    if (this.state === 'pullOut' && this.pull?.free) {
      const k = Math.min(1, (this.stateTime / P.dur - P.rel) / (P.end - P.rel));
      const grip = this.pull.grip.clone().addScaledVector(this.pull.blade, -this.pull.slide - 0.15 * k);
      return { grip, quat: this.pull.quat.clone(), blade: this.pull.blade.clone() };
    }
    if (!this.lodged) return null;
    const { pos, quat } = this.socketWorldPose();
    const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    let slide = 0;
    const L = this.lodged;
    if (this.state === 'pullOut') {
      // brace (out of a wall: strain against it, the hilt shuddering and creeping), twist, then rip it back out along the blade
      const u = this.stateTime / P.dur;
      let pre = -0.03 * smooth(u, 0, P.brace);
      if (L.wall) {
        const strain = smooth(u, 0.05, P.brace);
        pre = 0.045 * strain + 0.008 * strain * Math.sin(this.stateTime * 60) * (1 - smooth(u, P.brace * 0.9, P.brace));
        quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.07 * Math.sin(this.stateTime * 23) * strain * (u < P.brace ? 1 : 0)));
      }
      slide = u < P.brace ? pre : pre + ((L.depth ?? IMPALE_DEPTH) + 0.1) * smooth(u, P.brace, P.rel);
      quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.5 * smooth(u, 0.02, Math.min(0.18, P.brace))));
    }
    return { grip: pos.addScaledVector(blade, -slide), quat, blade, slide };
  }

  applyHeldSwordPose(w) {
    const b = this.ik, hs = this.heldSword;
    const right = this.rightVec(), fwd = this.forwardVec();
    const twist = 0.3 * w;
    let lean = this.pull?.low && !this.pull.free ? 1.15 : 0.2; // bent right over a body on the ground
    if (this.state === 'pullOut' && this.pull) {
      // throw your weight back into the pull
      const P = this.pull.t, u = this.stateTime / P.dur;
      lean -= (this.pull.wall ? 0.55 : 0.3) * smooth(u, 0, P.brace) * (1 - smooth(u, P.rel, P.end) * 0.6);
    }
    rotateBoneWorld(b.torso, new THREE.Quaternion().setFromAxisAngle(right, -lean * 0.6 * w).multiply(new THREE.Quaternion().setFromAxisAngle(UP, twist)));
    rotateBoneWorld(b.head, new THREE.Quaternion().setFromAxisAngle(UP, -twist * 0.6));
    const poleR = right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    const poleL = right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.upperR, b.lowerR, b.wristR, hs.grip, poleR, w);
    twoBoneIK(b.upperL, b.lowerL, b.wristL, hs.grip.clone().addScaledVector(hs.blade, -0.13), poleL, w);
    this.gripGap = Math.max(0, worldPos(b.upperR).distanceTo(hs.grip) - armLength(b.upperR, b.lowerR, b.wristR) * 0.97); // how far short of the hilt the right hand is
    curlFingers(b.wristR, 1.3 * w);
    curlFingers(b.wristL, 1.2 * w);
    this.meleeFrame = { blade: hs.blade, w, grip: hs.grip, quat: hs.quat, exact: true };
    this.handGrip = { left: -0.13, leftW: w, right: 0, rightW: w };
  }

  // stay at arm's length from the grip, facing it
  followGrip(desired, slack = 0, speed = 2.5) {
    const g = this.swordGripWorld();
    const to = new THREE.Vector3(g.x - this.position.x, 0, g.z - this.position.z);
    const d = to.length();
    const want = 0.46 + slack;
    if (d > 1e-4) desired.copy(to.multiplyScalar(1 / d)).multiplyScalar(THREE.MathUtils.clamp((d - want) * 6, -speed, speed));
  }

  startPullOut() {
    const wall = !!this.lodged?.wall;
    const g = this.swordGripWorld();
    const low = g.y - (this.groundAt?.(g.x, g.z) ?? this.position.y) < 0.8; // down in someone lying on the ground: kneel to it
    this.pull = { free: false, wall, low, reach: 0, t: wall ? PULL_WALL : PULL_BODY };
    this.setState('pullOut');
    this.emit('pullStart');
  }

  finishPull() {
    if (!this.lodged || this.pull?.free) return;
    const hs = this.currentHeldSword();
    this.pull = { ...this.pull, free: true, grip: hs.grip.clone().addScaledVector(hs.blade, hs.slide ?? 0), blade: hs.blade.clone(), quat: hs.quat.clone(), slide: hs.slide ?? 0 };
    const pullDir = hs.blade.clone().negate();
    if (this.lodged.wall) this.emit('wallFree', { surface: this.lodged.surface, point: hs.grip.clone().addScaledVector(hs.blade, this.sword.userData.tipLocal.y) });
    this.lodged.enemy?.release?.(pullDir);
    this.lodged.socket.removeFromParent();
    this.lodged = null;
    this.emit('pullOut');
  }

  // Convert the current world sword pose into the torso-frame pose so the next move blends from it.
  startRecover() {
    if (this.lodged) this.finishPull();
    const hs = this.heldSword ?? this.currentHeldSword();
    if (hs) {
      const toFrame = (v, isDir) => {
        const l = (isDir ? v.clone() : v.clone().sub(this.position)).applyAxisAngle(UP, -this.facing);
        return [-l.x, l.y, l.z];
      };
      this.procPose = { hand: toFrame(hs.grip, false), blade: toFrame(hs.blade, true), twist: 0.3, lean: 0.2, off: -0.13 };
    }
    this.pull = null;
    const move = { duration: 0.4, keys: [{ t: 0, ...clonePose(this.procPose) }, { t: 1, ...clonePose(GUARD) }] };
    this.startMelee(move, move.keys, 'recover', { hitType: null });
  }

  // Hands off the hilt, boot planted in their gut: they're shoved off (the sword stays in them) and go down.
  startKick() {
    if (!this.lodged) return;
    this.lodged.held = false; // the enemy stays pinned until the boot lands
    this.kick = { enemy: this.lodged.enemy, hit: false };
    this.melee = null;
    this.setState('kick');
    const ts = this.actionDuration('Kick_Right') / KICK_DURATION;
    this.upper.play('Kick_Right', { fade: 0.1, once: true, timeScale: ts, restart: true });
    this.lower.play('Kick_Right', { fade: 0.1, once: true, timeScale: ts, restart: true });
    this.emit('letGo');
  }

  // The one on your blade got off it themselves (enemy.js _updateOffBlade). dir: the way you're sent.
  //   rip: they pushed themselves back off the point; it's still in your hands
  //   kickKeep: booted off it and down you go; the sword stays in them
  //   kickOut: booted off it and down you go, the sword coming out with you
  offYourBlade(enemy, kind, dir) {
    const L = this.lodged;
    if (!L || L.enemy !== enemy || L.wall || this.state === 'dead') return;
    if (kind === 'kickKeep') {
      L.held = false;
      this.drive = null; this.melee = null;
      this.emit('letGo');
    } else {
      const hs = this.currentHeldSword();
      L.socket.removeFromParent();
      this.lodged = null;
      this.heldSword = hs;
      this.drive = null; this.melee = null;
      if (kind === 'rip') { this.emit('pullOut'); this.startRecover(); return; }
    }
    this.emit('kicked');
    this.blood = Math.max(BLEED_FLOOR, this.blood - 3);
    this.sinceHurt = 0;
    this.knockDown(dir);
  }

  letGoOfSword() {
    if (!this.lodged) return;
    this.lodged.held = false;
    this.lodged.enemy?.letGo?.();
    this.drive = null;
    this.melee = null;
    this.setState('move');
    this.emit('letGo');
  }

  retrieveSword() {
    if (this.lodged) {
      if (this.lodgedGone()) { this.dropLooseSword(); return; }
      this.lodged.held = true;
      this.lodged.enemy?.regrab?.();
      // take hold of it and wrench it out (one pull, a hard one if it's in a wall)
      this.melee = null; this.vel.set(0, 0, 0);
      if (this.lodged.wall) { this.lodged.enemy?.tugged?.(); this.emit('tug', { n: 3, surface: this.lodged.surface, point: this.socketWorldPose().pos }); }
      this.startPullOut();
    } else if (this.swordLoose) {
      this.swordLoose = null;
      this.emit('swap', { weapon: 'sword' });
    }
  }

  // The body holding the sword is gone: leave the sword lying on the ground there.
  dropLooseSword() {
    if (!this.lodged) return;
    const { pos } = this.socketWorldPose();
    const blade = new THREE.Vector3(0, 1, 0).applyQuaternion(this.socketWorldPose().quat).setY(0);
    if (blade.lengthSq() < 1e-4) blade.set(1, 0, 0);
    blade.normalize();
    const y = blade, z = new THREE.Vector3(0, 1, 0), x = new THREE.Vector3().crossVectors(y, z);
    this.lodged.socket.removeFromParent();
    this.lodged = null;
    this.swordLoose = { pos: new THREE.Vector3(pos.x, this.groundAt?.(pos.x, pos.z) ?? pos.y, pos.z).addScaledVector(UP, 0.03), quat: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)) };
  }

  // An enemy pulled the sword out of themselves (or a teammate did): it drops from their hand onto the ground there.
  swordPluckedOut() {
    const L = this.lodged;
    if (!L || L.wall || L.held) return false;
    L.socket.updateWorldMatrix(true, false);
    const { pos, quat } = this.socketWorldPose();
    this.dropLooseSword();
    this.swordLoose.fall = { pos, quat, t0: performance.now() };
    this.emit('swordPlucked', { point: pos.clone() });
    return true;
  }

  // ---------- the spear ----------
  spearSys(world, enemies) {
    return (this._spearSys ??= { scene: this.scene, world, enemies, emit: (n, d) => this.emit(n, d) });
  }

  startPoke(dir) {
    if (this.spearOut) return;
    if (dir.lengthSq() > 0) this.targetFacing = Math.atan2(dir.x, dir.z);
    const start = this.procW > 0.5 ? this.procPose : SPEAR_GUARD;
    this.startMelee(POKE, keysFrom(start, POKE), 'spearPoke', { hitType: 'poke', power: POKE.power, fresh: true });
    this.upper.play('Idle_Sword', { fade: 0.15 });
  }

  startSpearThrow(hold = false) {
    if (this.spearOut) return;
    const start = this.procW > 0.5 ? this.procPose : SPEAR_GUARD;
    this.startMelee(THROW, keysFrom(start, THROW), 'spearThrow', { hitType: null, thrown: false, hold, aimed: hold });
    this.emit('spearWindup');
  }

  // Let it fly at the crosshair (aimed a touch high to allow for the drop).
  releaseSpear(world, ctx) {
    const grip = this.spear.position.clone();
    const target = ctx.aimPoint.clone();
    const d = target.distanceTo(grip);
    target.y += 0.5 * 7 * (d / SPEAR_THROW_SPEED) ** 2;
    const dir = target.sub(grip).normalize();
    // never thrown backwards into yourself
    if (dir.dot(this.forwardVec()) < 0.2) dir.copy(this.forwardVec()).setY(dir.y).normalize();
    const S = new LooseSpear(this.spearSys(world, ctx.enemies), this.spear);
    S.throw(grip, dir.multiplyScalar(SPEAR_THROW_SPEED));
    this.spearOut = S;
    this.emit('spearThrow');
  }

  // Grab the shaft (stuck in a wall, the ground, or a body) and wrench it out: one pull.
  startSpearPull() {
    const S = this.spearOut;
    if (!S) return;
    S.held = true;
    const body = S.mode === 'body' || (S.mode === 'ground' && S.lying);
    if (S.mode === 'body' && S.host && !S.host.enemy.gone) S.host.enemy.regrab?.();
    for (const v of S.victims) if (S.mode === 'wall' && !v.enemy.gone) v.enemy.tugged?.();
    this.spull = { t: body ? PULL_BODY : PULL_WALL, depth: S.mode === 'body' ? 0.8 : S.lying ? 0.05 : 0.38, free: null };
    if (S.lying) this.spull.t = { dur: 0.45, brace: 0.05, rel: 0.2, end: 0.4 }; // just picking it up
    this.melee = null;
    this.vel.set(0, 0, 0);
    this.setState('spearPull');
    if (S.mode === 'wall' || (S.mode === 'ground' && !S.lying)) this.emit('tug', { n: 3, surface: S.surface ?? 'wood', point: S.pose().grip });
    this.emit('pullStart');
  }

  updateSpearPull(dt, desired) {
    const P = this.spull, S = this.spearOut;
    if (!P) { this.setState('move'); return; }
    const u = this.stateTime / P.t.dur;
    if (S && !P.free) {
      this.followSpear(desired);
      // strain against it, then rip it back along the shaft
      const strain = smooth(u, 0.03, P.t.brace);
      const pre = S.mode === 'body' ? -0.03 * strain : 0.04 * strain + 0.008 * strain * Math.sin(this.stateTime * 60) * (u < P.t.brace ? 1 : 0);
      S.slide = u < P.t.brace ? pre : pre + P.depth * smooth(u, P.t.brace, P.t.rel);
      if (u >= P.t.rel) {
        const pose = S.pose();
        const pullDir = pose.dir.clone().negate();
        if (S.mode === 'wall' || (S.mode === 'ground' && !S.lying)) this.emit('wallFree', { surface: S.surface ?? 'stone', point: pose.grip.clone().addScaledVector(pose.dir, SPEAR_TIP) });
        S.releaseAll(pullDir);
        this.spearOut = null;
        P.free = { grip: pose.grip.clone(), quat: pose.quat.clone(), dir: pose.dir.clone() };
        this.emit('pullOut');
      }
    }
    if (u >= P.t.end || (!S && !P.free)) this.startSpearRecover();
  }

  // From wherever the spear is in your hands back to the guard.
  startSpearRecover() {
    const h = this.spearHandsPose();
    if (h) {
      const toFrame = (v, isDir) => {
        const l = (isDir ? v.clone() : v.clone().sub(this.position)).applyAxisAngle(UP, -this.facing);
        return [-l.x, l.y, l.z];
      };
      this.procPose = { hand: toFrame(h.grip, false), blade: toFrame(h.dir, true), twist: 0, lean: 0.1, off: 0.45 };
    }
    this.spull = null;
    const m = spearRecover(this.procPose, 0.42);
    this.startMelee(m, m.keys, 'recover', { hitType: null });
  }

  // Where the hands go on a spear that's stuck somewhere (or just coming free): the shaft, part way up.
  spearHandsPose() {
    let grip, dir, quat;
    if (this.spull?.free) {
      const F = this.spull.free, P = this.spull.t;
      const k = smooth(this.stateTime / P.dur, P.rel, P.end);
      grip = F.grip.clone().addScaledVector(F.dir, -0.15 * k); dir = F.dir; quat = F.quat;
    } else if (this.spearOut) {
      ({ grip, dir, quat } = this.spearOut.pose());
    } else return null;
    return { grip, dir, quat, hand: grip.clone().addScaledVector(dir, 0.3) };
  }

  // Stand beside the shaft (it runs past your right hip), at arm's length from where you hold it.
  followSpear(desired) {
    const h = this.spearHandsPose();
    if (!h) return;
    const flat = h.dir.clone().setY(0);
    if (flat.lengthSq() < 0.02) flat.set(h.hand.x - this.position.x, 0, h.hand.z - this.position.z);
    if (flat.lengthSq() < 1e-6) flat.copy(this.forwardVec());
    flat.normalize();
    this.spullFacing = Math.atan2(flat.x, flat.z);
    const right = new THREE.Vector3(-flat.z, 0, flat.x);
    const target = h.hand.clone().addScaledVector(flat, -0.42).addScaledVector(right, -0.24);
    const to = new THREE.Vector3(target.x - this.position.x, 0, target.z - this.position.z);
    const d = to.length();
    if (d > 1e-4) desired.copy(to.multiplyScalar(1 / d)).multiplyScalar(THREE.MathUtils.clamp(d * 6, 0, 3));
  }

  applySpearHeldPose(w) {
    const b = this.ik, h = this.spearHandsPose();
    const right = this.rightVec(), fwd = this.forwardVec();
    let lean = 0.15;
    if (this.state === 'spearPull' && this.spull) {
      const P = this.spull.t, u = this.stateTime / P.dur;
      lean = 0.15 - 0.5 * smooth(u, 0, P.brace) * (1 - 0.6 * smooth(u, P.rel, P.end)); // weight thrown back into it
    }
    rotateBoneWorld(b.torso, new THREE.Quaternion().setFromAxisAngle(right, -lean * 0.6 * w));
    const poleR = right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    const poleL = right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2);
    twoBoneIK(b.upperR, b.lowerR, b.wristR, h.hand, poleR, w);
    twoBoneIK(b.upperL, b.lowerL, b.wristL, h.hand.clone().addScaledVector(h.dir, 0.42), poleL, w);
    curlFingers(b.wristR, 1.3 * w);
    curlFingers(b.wristL, 1.3 * w);
    this.meleeFrame = { blade: h.dir, w, grip: h.grip, quat: h.quat, exact: true };
    this.handGrip = { left: 0.72, leftW: w, right: 0.3, rightW: w };
  }

  placeSpear() {
    const sp = this.spear;
    if (this.spearOut && !this.spull?.free) return; // it's out in the world (the LooseSpear places it)
    const active = this.weapon === 'spear' && !this.impaledBy;
    this.placeAt(sp, active ? SOCKETS.spearHand : SOCKETS.spearBack);
    const mf = this.meleeFrame;
    if (active && !mf) this.carryPose(sp, 0.96, 0.22); // upright like a staff, point up
    if (!active || !mf) { this.prevSpearTip = null; return; }
    if (mf.exact) { sp.position.copy(mf.grip); sp.quaternion.copy(mf.quat); sp.updateMatrixWorld(true); return; }
    // both hands on the shaft: grip in the right fist, shaft along the pose
    const { blade, w } = mf;
    const wrist = worldPos(this.ik.wristR);
    const forearm = wrist.clone().sub(worldPos(this.ik.lowerR)).normalize();
    const grip = wrist.addScaledVector(forearm, 0.05);
    const x = this.rightVec().addScaledVector(blade, -this.rightVec().dot(blade));
    if (x.lengthSq() < 1e-6) x.set(1, 0, 0);
    x.normalize();
    const z = new THREE.Vector3().crossVectors(x, blade);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, blade, z));
    sp.position.lerp(grip, w);
    sp.quaternion.slerp(q, w);
    sp.updateMatrixWorld(true);
  }

  // Poke hits: only the head does damage. Pokes never run anyone through; one into a wall sticks there.
  checkSpearHits(world, ctx) {
    const m = this.melee;
    if (!m || m.hitType !== 'poke' || this.spearOut) { this.prevSpearTip = null; return; }
    const u = this.stateTime / m.duration;
    const wins = m.move.windows ?? [m.active];
    const wi = wins.findIndex(([a, b]) => u >= a && u <= b);
    if (wi < 0) { this.prevSpearTip = null; return; }
    if (m.win !== wi) { m.win = wi; m.hit = new Set(); this.prevSpearTip = null; }
    const sp = this.spear;
    const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(sp.quaternion);
    const tip = sp.position.clone().addScaledVector(dir, SPEAR_TIP);
    const neck = sp.position.clone().addScaledVector(dir, SPEAR_TIP - 0.5);
    const segs = [[neck, tip]];
    if (this.prevSpearTip) segs.push([this.prevSpearTip, tip]);
    this.prevSpearTip = tip.clone();
    const enemies = ctx.enemies;
    for (const [a, b] of segs) {
      const hit = enemies?.segmentHit(a, b, 0.03);
      if (hit && !m.hit.has(hit.enemy)) {
        m.hit.add(hit.enemy);
        const blockRes = hit.enemy.tryBlock?.(this.position);
        if (blockRes) { this.recoilFromBlock(hit.enemy, blockRes === 'perfect'); return; }
        const res = enemies.applyHit(hit, { type: 'stab', dir: dir.clone().lerp(this.forwardVec(), 0.3).normalize(), power: m.power });
        // a poke shoves them back a step
        if (!hit.enemy.impaled) hit.enemy.vel?.addScaledVector(this.forwardVec(), 0.9 + 0.8 * m.power);
        this.emit('fleshHit', { type: 'stab', power: m.power * 0.7, part: hit.part, ...res });
      }
    }
    for (const [a, b] of segs) {
      const wall = this.wallRay(a, b, world);
      if (wall) {
        const S = new LooseSpear(this.spearSys(world, enemies), this.spear);
        S.stick(wall.point, dir, wall.surface, 'wall');
        S.held = true;
        this.spearOut = S;
        this.melee = null;
        this.vel.set(0, 0, 0);
        this.setState('spearStuck');
        this.emit('wallStick', { point: wall.point.clone(), surface: wall.surface });
        return;
      }
    }
    for (const d of world.dummies) {
      if (m.hit.has(d)) continue;
      const base = d.root.position;
      const a2 = new THREE.Vector3(base.x, base.y + 0.55, base.z), b2 = new THREE.Vector3(base.x, base.y + 1.95, base.z);
      if (segmentDistance(neck, tip, a2, b2) < 0.3) {
        m.hit.add(d);
        d.hit(this.forwardVec(), 1.1);
        this.emit('dummyHit', { type: 'stab', power: m.power });
      }
    }
  }

  // ---------- the hammer ----------
  startHammerSwing(dir) {
    if (this.hammerOut) return;
    if (dir.lengthSq() > 0) this.targetFacing = Math.atan2(dir.x, dir.z);
    const start = this.procW > 0.5 ? this.procPose : HAMMER_GUARD;
    this.startMelee(SWING, keysFrom(start, SWING), 'hammerSwing', { hitType: 'blunt', power: SWING.power, fresh: true });
    this.prevHead = null;
    this.upper.play('Idle_Sword', { fade: 0.15 });
  }

  // Jump + LMB with the sword: a leaping overhead cut (moves.js AIR_CUT).
  startAirCut(dir) {
    if (dir.lengthSq() > 0) this.targetFacing = Math.atan2(dir.x, dir.z);
    const start = this.procW > 0.5 ? this.procPose : GUARD;
    this.startMelee(AIR_CUT, keysFrom(start, AIR_CUT), 'slash', { hitType: 'slash', power: AIR_CUT.power, fresh: false, air: true });
    this.airCD = AIR_COOLDOWN;
    this.vy = Math.max(this.vy, 1.2); // a little more hang to get it up and over
    this.upper.play('Idle_Sword', { fade: 0.15 });
  }

  // Jump + LMB with the spear: the plunging dive (spear.js SPEAR_DIVE).
  startSpearDive(dir) {
    if (this.spearOut) return;
    if (dir.lengthSq() > 0) this.targetFacing = Math.atan2(dir.x, dir.z);
    const start = this.procW > 0.5 ? this.procPose : SPEAR_GUARD;
    const f = this.targetFacing ?? this.facing;
    this.startMelee(SPEAR_DIVE, keysFrom(start, SPEAR_DIVE), 'spearDive', { hitType: 'poke', power: SPEAR_DIVE.power,
      drive: new THREE.Vector3(Math.sin(f), 0, Math.cos(f)).multiplyScalar(4.5) });
    this.airCD = AIR_COOLDOWN;
    this.vy = Math.min(this.vy, 1.5);
    this.upper.play('Idle_Sword', { fade: 0.15 });
    this.emit('spearWindup');
  }

  // Jump + LMB: the overhead plunge (hammer.js DIVE).
  startHammerDive() {
    if (this.hammerOut) return;
    this.airCD = AIR_COOLDOWN;
    const start = this.procW > 0.5 ? this.procPose : HAMMER_GUARD;
    this.startMelee(DIVE, keysFrom(start, DIVE), 'hammerDive', { hitType: 'blunt', power: DIVE.power });
    this.prevHead = null;
    this.vy = Math.min(this.vy, 1.5); // no more rising: the weight comes up over your head and you drop
    this.upper.play('Idle_Sword', { fade: 0.15 });
    this.emit('spearWindup');
  }

  // The jump slam lands: bodies on the ground around it burst apart, anyone standing is battered off their feet.
  hammerImpact(ctx) {
    const enemies = ctx.enemies;
    const head = this.hammer.localToWorld(new THREE.Vector3(0, HAMMER_HEAD, 0));
    const at = this.position.clone().addScaledVector(this.forwardVec(), 1.1);
    at.y = head.y;
    this.emit('groundPound', { point: head.clone() });
    if (!enemies) return;
    const m = this.melee;
    for (const e of [...enemies.enemies, ...(enemies.extraTargets ?? [])]) {
      if (e.gibbed || e.fading || e.disposed || e.shielded || m?.hit.has(e)) continue;
      const d = Math.hypot(e.position.x - at.x, e.position.z - at.z);
      if (d > DIVE_RADIUS) continue;
      const out = new THREE.Vector3(e.position.x - at.x, 0, e.position.z - at.z);
      if (out.lengthSq() < 1e-4) out.copy(this.forwardVec());
      out.normalize();
      const lying = !!e.down || !e.alive || !!e.rag?.active;
      if (lying) { e.explode(out.clone().setY(-0.5).normalize(), 1.2); continue; } // flat on the floor: burst apart
      // standing: the shock and the head knock them off their feet
      const top = e.position.clone(); top.y += 1.9;
      const hit = enemies.segmentHit(top, e.position.clone().setY(e.position.y + 0.9), 0.2);
      const k = 1 - d / DIVE_RADIUS;
      if (hit && hit.enemy === e) enemies.applyHit(hit, { type: 'blunt', dir: new THREE.Vector3(out.x * 0.4, -1, out.z * 0.4).normalize(), power: 0.55 + 0.45 * k });
      if (!e.gibbed && !e.impaled && e.alive) e.launch?.(out.multiplyScalar(3 + 3 * k).setY(2.5 + 2 * k));
      m?.hit.add(e);
    }
  }

  startHammerThrow(hold = false) {
    if (this.hammerOut) return;
    const start = this.procW > 0.5 ? this.procPose : HAMMER_GUARD;
    this.startMelee(HURL, keysFrom(start, HURL), 'hammerThrow', { hitType: null, thrown: false, hold, aimed: hold });
    this.emit('spearWindup');
  }

  startHammerPick() {
    const H = this.hammerOut;
    if (!H) return;
    const g = H.grip();
    this.targetFacing = Math.atan2(g.x - this.position.x, g.z - this.position.z);
    this.startMelee(PICKUP, PICKUP.keys, 'hammerPick', { hitType: null, grabbed: false });
    this.vel.set(0, 0, 0);
  }

  // Hurled at the crosshair, end over end.
  releaseHammer(world, ctx) {
    const grip = this.hammer.position.clone();
    const target = ctx.aimPoint.clone();
    const d = target.distanceTo(grip);
    target.y += 0.5 * 9.81 * (d / HAMMER_THROW_SPEED) ** 2;
    const dir = target.sub(grip).normalize();
    if (dir.dot(this.forwardVec()) < 0.2) dir.copy(this.forwardVec()).setY(dir.y).normalize();
    const H = new LooseHammer(this.spearSys(world, ctx.enemies), this.hammer);
    H.throw(grip, dir.multiplyScalar(HAMMER_THROW_SPEED), this.rightVec(), 13);
    this.hammerOut = H;
    this.emit('hammerThrow');
  }

  // Close the hands round whatever is held: the right fist wraps the grip (the weapon sits in the fist, not on
  // the wrist) and the left goes onto the shaft / pommel where the pose puts it.
  seatHands() {
    if (this.state === 'bandage' || (this.kneelW > 0.3 && this.state !== 'pullOut')) { this.layWeaponDown(); return; } // (kneeling to pull your sword out of someone on the ground: it's in your hands)
    const b = this.ik, hg = this.handGrip;
    let obj = null;
    if (this.weapon === 'sword' && !this.impaledBy && (!this.swordAway || this.heldSword)) obj = this.sword;
    else if (this.weapon === 'spear' && !this.impaledBy && (!this.spearOut || this.spull?.free || this.spearOut.held)) obj = this.spear;
    else if (this.weapon === 'hammer' && !this.impaledBy && !this.hammerOut) obj = this.hammer;
    else if (this.weapon === 'bow' && this.aimW < 0.001) {
      // bow carried in the left hand
      const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.bow.group.quaternion);
      const fc = gripHandle(b.wristL, up);
      if (fc) { this.bow.group.position.copy(fc.sub(this.bow.gripLocal.clone().applyQuaternion(this.bow.group.quaternion))); this.bow.group.updateMatrixWorld(true); }
      curlFingers(b.wristL, 1.2);
      return;
    }
    if (!obj) return;
    const dir = new THREE.Vector3(0, 1, 0).applyQuaternion(obj.quaternion);
    const exact = !!this.meleeFrame?.exact;
    const fwd = this.forwardVec(), right = this.rightVec();
    // a fist round a point on the handle: the wrist goes where the fist must be, then the hand turns onto the handle
    const seat = (upper, lower, wrist, point, pole, w) => {
      gripHandle(wrist, dir);
      const off = fistCenter(wrist).sub(worldPos(wrist));
      twoBoneIK(upper, lower, wrist, point.clone().sub(off), pole, w);
      gripHandle(wrist, dir);
    };
    if (exact) {
      const pt = obj.position.clone().addScaledVector(dir, hg?.right ?? 0);
      seat(b.upperR, b.lowerR, b.wristR, pt, right.clone().multiplyScalar(0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2), hg?.rightW ?? 1);
    } else {
      const fc = gripHandle(b.wristR, dir);
      obj.position.copy(fc);
      obj.updateMatrixWorld(true);
      curlFingers(b.wristR, 1.3 * (1 - this.procW));
    }
    if (hg && hg.leftW > 0.01 && Number.isFinite(hg.left) && Math.abs(hg.left) < 2) {
      const pt = obj.position.clone().addScaledVector(dir, hg.left);
      const reachL = armLength(b.upperL, b.lowerL, b.wristL);
      const k = hg.leftW * (1 - smooth(worldPos(b.upperL).distanceTo(pt), reachL * 0.98, reachL * 1.25));
      if (k > 0.01) seat(b.upperL, b.lowerL, b.wristL, pt, right.clone().multiplyScalar(-0.7).addScaledVector(UP, -0.8).addScaledVector(fwd, -0.2), k);
    }
  }

  // Idle carry: the weapon's +Y along (up, forward) in the body frame, its flat side square to you. The hand
  // closes round it in seatHands().
  carryPose(obj, up, fwd) {
    const y = this.forwardVec().multiplyScalar(fwd).addScaledVector(UP, up).addScaledVector(this.rightVec(), 0.08).normalize();
    const x = this.rightVec().addScaledVector(y, -this.rightVec().dot(y)).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    obj.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    obj.position.copy(worldPos(this.ik.wristR));
    obj.updateMatrixWorld(true);
  }

  placeHammer() {
    const hm = this.hammer;
    if (this.hammerOut) return; // out in the world
    const active = this.weapon === 'hammer' && !this.impaledBy;
    this.placeAt(hm, active ? SOCKETS.hammerHand : SOCKETS.hammerBack);
    const mf = this.meleeFrame;
    if (active && !mf) this.carryPose(hm, -0.78, 0.55); // hanging head-down at your side, a little forward
    if (!active || !mf) return;
    const { blade, w } = mf;
    const wrist = worldPos(this.ik.wristR);
    const forearm = wrist.clone().sub(worldPos(this.ik.lowerR)).normalize();
    const grip = wrist.addScaledVector(forearm, 0.05);
    // the faces lead the swing: +X of the head along the way it's moving (else across the body)
    let x = this.hammerEdge ?? this.rightVec().negate();
    x = x.clone().addScaledVector(blade, -x.dot(blade));
    if (x.lengthSq() < 1e-6) x = this.rightVec().addScaledVector(blade, -this.rightVec().dot(blade));
    x.normalize();
    const z = new THREE.Vector3().crossVectors(x, blade);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, blade, z));
    hm.position.lerp(grip, w);
    hm.quaternion.slerp(q, w);
    hm.updateMatrixWorld(true);
    const head = hm.localToWorld(new THREE.Vector3(0, HAMMER_HEAD, 0));
    if (this.prevHeadPos) {
      const v = head.clone().sub(this.prevHeadPos);
      v.addScaledVector(blade, -v.dot(blade));
      if (v.lengthSq() > 1e-5) this.hammerEdge = (this.hammerEdge ?? v.clone()).lerp(v.normalize(), 0.4).normalize();
    }
    this.prevHeadPos = head;
  }

  // The swing (and the slam on its way down): the head through whoever is in the way.
  checkHammerHits(world, ctx) {
    const m = this.melee;
    if (!m || m.hitType !== 'blunt' || this.hammerOut) { this.prevHead = null; return; }
    const u = this.stateTime / m.duration;
    if (u < m.active[0] || u > m.active[1]) { this.prevHead = null; return; }
    const hm = this.hammer;
    const head = hm.localToWorld(new THREE.Vector3(0, HAMMER_HEAD, 0));
    const neck = hm.localToWorld(new THREE.Vector3(0, HAMMER_HEAD - 0.35, 0));
    const segs = [[neck, head]];
    if (this.prevHead) segs.push([this.prevHead, head]);
    const moveDir = this.prevHead ? head.clone().sub(this.prevHead) : this.forwardVec();
    if (moveDir.lengthSq() < 1e-8) moveDir.copy(this.forwardVec());
    moveDir.normalize();
    this.prevHead = head.clone();
    const enemies = ctx.enemies;
    for (const [a, b] of segs) {
      const hit = enemies?.segmentHit(a, b, 0.14);
      if (!hit || m.hit.has(hit.enemy) || hit.enemy.gibbed) continue;
      m.hit.add(hit.enemy);
      const e = hit.enemy;
      const lying = !!e.down || !e.alive;
      // a sword held up against a maul: it's knocked aside, the blow still lands (a bit softer)
      const blocked = e.tryBlock?.(this.position);
      const power = blocked ? 0.6 : m.power;
      const res = enemies.applyHit(hit, { type: 'blunt', dir: moveDir.clone(), power });
      if (!e.gibbed && !e.impaled) {
        const flat = moveDir.clone().setY(0);
        if (flat.lengthSq() < 1e-4) flat.copy(this.forwardVec());
        flat.normalize().lerp(this.forwardVec(), 0.4).normalize();
        e.launch?.(flat.multiplyScalar(4.5).setY(3.2));
      }
      this.emit('hammerHit', { point: hit.point.clone(), blocked: !!blocked, ...res });
    }
    for (const d of world.dummies) {
      if (m.hit.has(d)) continue;
      const base = d.root.position;
      const a2 = new THREE.Vector3(base.x, base.y + 0.55, base.z), b2 = new THREE.Vector3(base.x, base.y + 1.95, base.z);
      if (segmentDistance(neck, head, a2, b2) < 0.35) {
        m.hit.add(d);
        d.hit(moveDir.clone().setY(0).normalize(), 1.6);
        this.emit('dummyHit', { type: 'slash', power: 1 });
      }
    }
  }

  // ---------- seeing to your wounds (E) ----------
  // Anything to treat: a blade or arrows still in you, or open wounds still bleeding.
  get canBandage() {
    const B = this.body;
    if (!B?.ready || this.state !== 'move') return false;
    return !!this.impaledBy || B.arrows.length > 0 || B.wounds.some((w) => !w.bandaged && w.rate > 0.01);
  }
  get bandageWanted() { // worth telling the player about
    const B = this.body;
    return this.canBandage && (!!this.impaledBy || B.arrows.length > 0 || (this.bleedRate ?? 0) > 0.12);
  }

  // Down on one knee: the blade (if any) comes out, then the arrows, then each bleeding part is bound up.
  startBandage() {
    const B = this.body;
    const groups = new Map();
    for (const w of B.wounds) {
      if (w.bandaged || !w.anchor?.parent || w.zone === 'exit' && !w.bone) continue;
      if (!groups.has(w.bone)) groups.set(w.bone, []);
      groups.get(w.bone).push(w);
    }
    const jobs = [];
    for (const [bone, ws] of groups) {
      const cap = B.caps.find((c) => c.boneA === bone);
      if (!cap) { for (const w of ws) w.bandaged = true; continue; }
      jobs.push({ bone, cap, wounds: ws, rate: ws.reduce((a, w) => a + w.rate + w.bleed0 * 0.05, 0) });
    }
    jobs.sort((a, b) => b.rate - a.rate);
    this.bandage = { phase: 'kneel', t: 0, jobs: jobs.slice(0, 7), ji: 0, bandage: null };
    if (this.aiming) this.emit('bowDrawStop');
    this.aiming = false; this.draw = 0; this.melee = null; this.queued = null;
    this.setState('bandage');
    this.vel.set(0, 0, 0);
    this.upper.play('Idle', { fade: 0.3 }); this.lower.play('Idle', { fade: 0.3 });
    this.emit('bandageStart');
  }

  updateBandage(dt, input, hasMove) {
    const Bd = this.bandage, B = this.body;
    if (!Bd) { this.setState('move'); return; }
    Bd.t += dt;
    // moving / rolling gets you back up (whatever's half done stays half done)
    if (Bd.phase !== 'rise' && this.stateTime > 0.35 && (hasMove || input.wasPressed('KeyC') || input.wasPressed('KeyE'))) { this.abortBandage(); return; }
    switch (Bd.phase) {
      case 'kneel':
        if (Bd.t > 0.5) { Bd.phase = 'blade'; Bd.t = 0; }
        break;
      case 'blade': {
        const ib = this.impaledBy;
        if (!ib) { Bd.phase = 'arrows'; Bd.t = 0; break; }
        if (ib.cd <= 0 && !ib.tween) this.pullBlade();
        break;
      }
      case 'arrows': {
        if (!B.arrows.length) { Bd.phase = 'wrap'; Bd.t = 0; break; }
        if (Bd.t > PLUCK_TIME) { Bd.t = 0; this.pluckArrow(); }
        else if (Math.random() < dt * 15) { const ar = B.arrows[B.arrows.length - 1]; B.healFx.swirl(ar.getWorldPosition(new THREE.Vector3()), UP, 0.04, 1); }
        break;
      }
      case 'wrap': {
        const job = Bd.jobs[Bd.ji];
        if (!job) { Bd.phase = 'rise'; Bd.t = 0; break; }
        const cap = job.cap;
        cap.pa.setFromMatrixPosition(cap.boneA.matrixWorld); cap.pb.setFromMatrixPosition(cap.boneB.matrixWorld);
        const c = cap.pa.clone().lerp(cap.pb, 0.5), ax = cap.pb.clone().sub(cap.pa).normalize();
        Bd.fxT = (Bd.fxT ?? 0) - dt;
        if (Bd.fxT <= 0) { Bd.fxT = 0.07; B.healFx.swirl(c, ax, cap.r + 0.04, 1); }
        if (Bd.t === dt) this.emit('bandageWrap');
        if (Bd.t >= WRAP_TIME) {
          // (bandage meshes are off for now, user's call: makeBandageFor(job) builds a tight wrap if they come back)
          for (const w of job.wounds) w.bandaged = true;
          B.healFx.burst(c, 10, 0.6);
          Bd.ji++; Bd.t = 0;
          this.emit('bandageTie');
        }
        break;
      }
      case 'rise':
        if (Bd.t > 0.5) {
          this.patchedUp = !B.wounds.some((w) => !w.bandaged) && !this.impaledBy && !B.arrows.length;
          this.bandage = null;
          this.setState('move');
          this.emit('bandageDone', { patched: this.patchedUp });
        }
        break;
    }
  }

  abortBandage() {
    const Bd = this.bandage;
    if (!Bd) return;
    this.bandage = null; // whatever's already on stays on; the part being seen to is left as it is
    if (this.state === 'bandage') this.setState('move');
  }

  // A strip wound tight round the part over all its wounds.
  makeBandageFor(job) {
    const B = this.body, { cap, wounds } = job;
    const caps = B.caps;
    B.updateCapsules();
    const axis = cap.pb.clone().sub(cap.pa);
    const len = axis.length();
    axis.normalize();
    let lo = Infinity, hi = -Infinity;
    const pts = [];
    for (const w of wounds) {
      const p = w.anchor.getWorldPosition(new THREE.Vector3());
      pts.push(p);
      const t = THREE.MathUtils.clamp(p.clone().sub(cap.pa).dot(axis), 0, len);
      lo = Math.min(lo, t); hi = Math.max(hi, t);
    }
    const pad = cap.part === 'head' ? 0.04 : 0.06;
    let a = Math.max(-0.02, lo - pad), b = Math.min(len + 0.02, hi + pad);
    const min = cap.part === 'head' ? 0.08 : 0.12;
    if (b - a < min) { const m = (a + b) / 2; a = m - min / 2; b = m + min / 2; }
    const soak = Math.min(1, 0.2 + job.rate * 0.35);
    const bd = createBandage(job.bone, B._snapshot(), caps, cap, a, b, pts, soak);
    if (!bd.tris) { bd.mesh.removeFromParent(); return null; }
    return bd;
  }

  pluckArrow() {
    const B = this.body, a = B.arrows.pop();
    if (!a) return;
    const p = a.getWorldPosition(new THREE.Vector3());
    const d = new THREE.Vector3(0, 0, 1).applyQuaternion(a.getWorldQuaternion(new THREE.Quaternion())).negate();
    a.removeFromParent();
    B.gore.spray(p, d.clone().addScaledVector(UP, 0.2).normalize(), { count: 18, speed: 1.4, spread: 0.3, size: 0.008 });
    B.healFx.burst(p, 6, 0.5);
    this.blood = Math.max(BLEED_FLOOR, this.blood - 2);
    this.emit('arrowPluck', { point: p });
  }

  // Kneeling on the right knee, left foot planted; hands working round the part being bound.
  // Also: run through and held on an enemy's blade, you go down on your knees (unless they're driving you onto a wall).
  applyKneelPose(dt) {
    const sk = this.state === 'skewered' && !this.skewer?.pinned && !this.skewer?.drive;
    const lowPull = this.state === 'pullOut' && this.pull?.low && !this.pull.free && this.pull.near; // your sword in someone lying down: down on a knee beside them
    const want = (this.state === 'bandage' && this.bandage?.phase !== 'rise') || sk || lowPull ? 1 : 0;
    this.kneelW = (this.kneelW ?? 0) + (want - (this.kneelW ?? 0)) * (1 - Math.exp(-dt * (want ? 6 : 5)));
    const k = this.kneelW;
    if (this.modelBase) this.model.position.y = this.modelBase.pos.y - (KNEEL_DROP * smooth(k, 0, 1) + (this.corpse?.depth ?? 0)) / (this.root.scale.y || 1); // (+ a body sinking away)
    if (k < 0.002) return;
    this.model.updateMatrixWorld(true);
    const m = this.model, bone = (n) => m.getObjectByName(n);
    const fwd = this.forwardVec(), right = this.rightVec(), g = this.position.y;
    // legs
    const legs = (side, foot, pole) => {
      const up = bone('UpperLeg' + side), lo = bone('LowerLeg' + side), ft = bone('Foot' + side);
      if (!up || !lo || !ft) return;
      legIK(up, lo, ft, foot, pole, k, LEG_HINGE[side]);
    };
    const hipR = worldPos(bone('UpperLegR')), hipL = worldPos(bone('UpperLegL'));
    legs('R', hipR.clone().addScaledVector(fwd, -0.5).addScaledVector(right, 0.04).setY(g + 0.1), fwd.clone().addScaledVector(UP, -0.4)); // knee down on the dirt
    legs('L', hipL.clone().addScaledVector(fwd, 0.38).addScaledVector(right, -0.06).setY(g + 0.09), fwd.clone().addScaledVector(UP, 0.6)); // foot planted, knee up
    // lean in over the work (or doubled over the steel in you)
    const b = this.ik;
    rotateBoneWorld(b.torso, new THREE.Quaternion().setFromAxisAngle(right, (sk ? -0.2 : -0.28) * k));
  }

  // No jump clip on the model: the legs are posed in the air by IK (tucked on the way up, one knee high and the
  // other trailing, reaching down for the ground on the way down), blended in and out so it runs seamlessly from
  // and back into the run / walk; on landing the knees give (a dip that springs back up).
  applyJumpPose(dt) {
    const air = this.airborne && !this.rag?.active && this.state !== 'dead';
    this.jumpW = (this.jumpW ?? 0) + ((air ? 1 : 0) - (this.jumpW ?? 0)) * (1 - Math.exp(-dt * (air ? 14 : 18)));
    this.landT = Math.max(0, (this.landT ?? 0) - dt);
    const dip = this.landT > 0 && !air ? 0.13 * (this.landAmt ?? 0.5) * Math.sin(Math.PI * (1 - this.landT / LAND_DIP)) : 0;
    const k = this.jumpW;
    if (k < 0.002 && dip <= 0) return;
    const m = this.model, bone = (n) => m.getObjectByName(n);
    this.model.updateMatrixWorld(true);
    const fwd = this.forwardVec(), right = this.rightVec();
    const L = { up: bone('UpperLegL'), lo: bone('LowerLegL'), ft: bone('FootL') }, R = { up: bone('UpperLegR'), lo: bone('LowerLegR'), ft: bone('FootR') };
    if (!L.up || !R.up) return;
    this.legLen ??= worldPos(R.up).distanceTo(worldPos(R.lo)) + worldPos(R.lo).distanceTo(worldPos(R.ft));
    const len = this.legLen;
    if (dip > 0) { // keep the feet where the clip put them and lower the body onto bent knees
      const fL = worldPos(L.ft), fR = worldPos(R.ft);
      this.model.position.y -= dip / (this.root.scale.y || 1);
      this.model.updateMatrixWorld(true);
      legIK(L.up, L.lo, L.ft, fL, fwd.clone().addScaledVector(UP, 0.3), 1, LEG_HINGE.L);
      legIK(R.up, R.lo, R.ft, fR, fwd.clone().addScaledVector(UP, 0.3), 1, LEG_HINGE.R);
      rotateBoneWorld(this.ik.torso, new THREE.Quaternion().setFromAxisAngle(right, -0.9 * dip));
      return;
    }
    // rising: tucked; falling: reaching down
    const s = smooth(THREE.MathUtils.clamp((this.vy + 2.5) / 6, 0, 1), 0, 1);
    const down = UP.clone().negate();
    const lead = (this.legLead ??= 1); // which knee comes up (alternates jump to jump)
    const foot = (hip, isLead) => {
      const tuck = isLead ? hip.clone().addScaledVector(fwd, 0.16 * len).addScaledVector(down, 0.55 * len)
        : hip.clone().addScaledVector(fwd, -0.32 * len).addScaledVector(down, 0.68 * len);
      const reach = hip.clone().addScaledVector(fwd, isLead ? 0.1 * len : -0.06 * len).addScaledVector(down, 0.9 * len);
      return reach.lerp(tuck, s);
    };
    const pole = fwd.clone().addScaledVector(UP, 0.2);
    legIK(R.up, R.lo, R.ft, foot(worldPos(R.up), lead > 0), pole, k, LEG_HINGE.R);
    legIK(L.up, L.lo, L.ft, foot(worldPos(L.up), lead < 0), pole, k, LEG_HINGE.L);
  }

  // Your weapon set down beside you while your hands are busy.
  layWeaponDown() {
    const w = this.weapon === 'sword' ? (this.swordAway ? null : this.sword) : this.weapon === 'spear' ? (this.spearOut ? null : this.spear)
      : this.weapon === 'hammer' ? (this.hammerOut ? null : this.hammer) : this.bow.group;
    if (!w) return;
    const fwd = this.forwardVec(), right = this.rightVec();
    const pos = this.position.clone().addScaledVector(right, 0.55).addScaledVector(fwd, 0.15);
    const y = fwd.clone(), z = UP.clone(), x = new THREE.Vector3().crossVectors(y, z);
    w.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    w.position.copy(pos).setY(this.groundAt?.(pos.x, pos.z) ?? this.position.y).addScaledVector(UP, 0.03).addScaledVector(fwd, -0.3);
    w.updateMatrixWorld(true);
  }

  fireArrow(ctx) {
    const origin = this.nockedArrow.visible
      ? this.nockedArrow.position.clone()
      : this.bow.group.localToWorld(this.bow.gripLocal.clone());
    const dir = ctx.aimPoint.clone().sub(origin).normalize();
    const power = Math.pow(this.draw, 1.4);
    const speed = 22 + 48 * power;
    ctx.arrows.fire(origin, dir.multiplyScalar(speed), { power });
    this.releaseTime = 0.3; // follow-through: hold the stance briefly
    this.emit('bowRelease', { power: this.draw });
  }
}
