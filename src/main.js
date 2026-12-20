import * as THREE from 'three';
import { Input } from './input.js';
import { createWorld } from './world.js';
import { Player, MAX_BLOOD } from './player.js';
import { ThirdPersonCamera } from './camera.js';
import { ArrowSystem, loadWeaponModels } from './weapons.js';
import { createAudio } from './audio.js';
import { EnemyManager, MAX_PARTY, PARTY_SIZES, FACTIONS } from './enemy.js';
import { ScreenBlood } from './screen-blood.js';
import { Sparks } from './sparks.js';
import { Multiplayer, TOUGHNESS, DUEL_REGEN } from './multiplayer.js';

const BASE = import.meta.env.BASE_URL;
// The public build (GitHub Pages) is join-only: a black screen and a code box. No solo play, no hosting: someone
// running the full game (localhost) has to host a room before anyone can get in.
const JOIN_ONLY = import.meta.env.VITE_JOIN_ONLY === '1';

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
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.05, 6000);
const input = new Input(renderer.domElement);
const world = createWorld(scene, renderer);
await world.ready; // the courtyard's models (before the gore system picks up the floors blood paints onto)
const player = new Player(scene);
const cam = new ThirdPersonCamera(camera);
const arrows = new ArrowSystem(scene, world);
const sparks = new Sparks(scene);

await loadWeaponModels();
const audio = createAudio();
const enemies = new EnemyManager(scene, world, audio);
const PARTY_KEY = 'combat.partySize';
enemies.partySize = Math.min(MAX_PARTY, Math.max(1, parseInt(localStorage.getItem(PARTY_KEY), 10) || 1));
enemies.player = player;
// saved menu choices: normal fight, or a faction war (join a side or watch)
const saved = (k, d) => localStorage.getItem('combat.' + k) ?? d;
enemies.mode = saved('mode', 'fight') === 'war' ? 'war' : 'fight';
enemies.playerSide = ['red', 'blue', 'spectate'].includes(saved('side', 'spectate')) ? saved('side', 'spectate') : 'spectate';
for (const f of ['red', 'blue']) enemies.factionSize[f] = THREE.MathUtils.clamp(parseInt(saved(f, '6'), 10) || 6, 1, MAX_PARTY);
// how smart they are: each war side, and the enemies in a normal fight (same weapons, damage and health either way)
for (const k of ['red', 'blue', 'fight']) enemies.skill[k] = saved('skill.' + k, 'weak') === 'strong' ? 'strong' : 'weak';
if (JOIN_ONLY) { enemies.puppet = true; enemies.mode = 'fight'; } // nothing of your own: only the host's game
await enemies.init();
arrows.enemies = enemies;
arrows.player = player;
arrows.audio = audio;
arrows.listener = camera.position;
enemies.arrows = arrows;
const mp = new Multiplayer({ scene, player, enemies, arrows, audio });

// ---------- HUD ----------
const overlay = document.getElementById('overlay');
const crosshair = document.getElementById('crosshair');
const screenBlood = new ScreenBlood(renderer.domElement);
const vignette = document.getElementById('vignette');
const hint = document.getElementById('hint');
const tally = document.getElementById('tally');
const banner = document.getElementById('banner'), bannerBig = banner.querySelector('.big'), bannerSmall = banner.querySelector('.small');
player.canRespawn = () => (mp.active ? mp.rules.respawn : enemies.mode !== 'war'); // a faction war is fought to the end (online: the host says)
let deaths = 0;
const slots = { sword: document.getElementById('slot-1'), bow: document.getElementById('slot-2'), spear: document.getElementById('slot-3'), hammer: document.getElementById('slot-4') };
overlay.addEventListener('click', (e) => { if (!e.target.closest('[data-ui]')) input.lock(); });

// Escape menu: online (host / join), the mode (fight them / faction war / duel), how many, the host's rules, and
// (in a war) whose side you're on — or watch. Online, the HOST decides the game; everyone picks their own side.
const partyEl = document.getElementById('party');
partyEl.innerHTML = `
  <div class="row"><div class="plabel">ONLINE</div>
    <div class="opts" id="netOpts">
      <button id="netHost">HOST</button><input id="netCode" maxlength="5" placeholder="CODE" spellcheck="false"><button id="netJoin">JOIN</button>
      <button id="netCopy">COPY INVITE LINK</button><button id="netLeave">LEAVE</button>
    </div></div>
  <div class="row" id="nameRow"><div class="plabel">NAME</div><input id="nameIn" maxlength="16" spellcheck="false"></div>
  <div class="pnote" id="netNote"></div>
  <div class="row" id="modeRow"><div class="plabel">MODE</div>
    <div class="opts" id="modeOpts"><button data-mode="fight">FIGHT THEM</button><button data-mode="war">FACTION WAR</button><button data-mode="pvp">DUEL</button></div></div>
  <div class="row" id="fightOpts"><div class="plabel">ENEMIES</div><div class="opts" id="partyOpts"></div></div>
  <div class="row" id="fightSkill"><div class="plabel"></div><div class="opts skillOpts" data-skill="fight"><button data-sk="weak">WEAK AI</button><button data-sk="strong">STRONG AI</button></div></div>
  <div id="warOpts">
    <div class="warStatus" id="warStatus"></div>
    <div class="armies">
      ${['red', 'blue'].map((f) => `
      <div class="army" style="--fc:${FACTIONS[f].css}">
        <div class="ahead">${f.toUpperCase()}<span class="acount" id="${f}Count"></span></div>
        <div class="alabel">SOLDIERS</div><div class="opts" id="${f}Opts"></div>
        <div class="alabel">AI</div>
        <div class="opts skillOpts" data-skill="${f}"><button data-sk="weak">WEAK</button><button data-sk="strong">STRONG</button></div>
        <div class="alabel">PLAYERS</div><div class="roster" id="${f}Roster"></div>
        <button class="joinSide" data-side="${f}">JOIN ${f.toUpperCase()}</button>
      </div>`).join('<div class="vs">VS</div>')}
    </div>
    <div class="watchRow"><button data-side="spectate">WATCH THE BATTLE</button><span class="roster" id="watchRoster"></span></div>
    <button id="launchWar">LAUNCH FACTION WAR</button>
  </div>
  <div class="row" id="rulesRow"><div class="plabel">RULES</div>
    <div class="opts" id="ruleOpts"><button data-rule="friendlyFire"></button><button data-rule="respawn"></button></div></div>
  <div id="toughBlock">
    <div class="tTitle">TOUGHNESS <span>how much a hit hurts · FRAGILE takes more, VERY TOUGH about 5x less</span></div>
    <div class="row"><div class="plabel">PLAYERS</div><div class="opts toughOpts" data-tough="players"></div></div>
    <div class="row"><div class="plabel" id="aiToughLabel">ENEMIES</div><div class="opts toughOpts" data-tough="ai"></div></div>
    <div id="toughEach"></div>
    <div class="pnote" id="toughNote"></div>
  </div>
  <div class="pnote"></div>`;
const partyNote = partyEl.querySelector('.pnote:not(#netNote):not(#toughNote)');
const netNote = partyEl.querySelector('#netNote');
const netEl = Object.fromEntries(['netHost', 'netCode', 'netJoin', 'netCopy', 'netLeave', 'nameIn'].map((id) => [id, partyEl.querySelector('#' + id)]));
netEl.nameIn.value = mp.name;
netEl.nameIn.addEventListener('change', () => { mp.setName(netEl.nameIn.value); netEl.nameIn.value = mp.name; });
netEl.netHost.addEventListener('click', (e) => {
  e.stopPropagation(); mp.setName(netEl.nameIn.value);
  mp.host({ mode: enemies.mode, respawn: enemies.mode !== 'war', lobby: warSetup ? 'war' : null }); // the game you're in carries on, now with company
  renderParty();
});
const joinTyped = () => { const c = netEl.netCode.value.trim(); if (c.length >= 4) { mp.setName(netEl.nameIn.value); mp.join(c); renderParty(); } };
netEl.netJoin.addEventListener('click', (e) => { e.stopPropagation(); joinTyped(); });
netEl.netCode.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinTyped(); });
netEl.netLeave.addEventListener('click', (e) => { e.stopPropagation(); mp.leave(); });
netEl.netCopy.addEventListener('click', (e) => {
  e.stopPropagation();
  navigator.clipboard?.writeText(mp.shareLink()).then(() => { netEl.netCopy.textContent = 'COPIED'; setTimeout(() => { netEl.netCopy.textContent = 'COPY INVITE LINK'; }, 1500); });
});
// ---------- the join gate (join-only build) ----------
const gateEl = { code: document.getElementById('gateCode'), name: document.getElementById('gateName'), join: document.getElementById('gateJoin'), note: document.getElementById('gateNote') };
const gated = () => JOIN_ONLY && !(mp.active && mp.joinedGame); // in only once the host's game has reached us
function updateGate() {
  if (!JOIN_ONLY) return;
  const on = gated();
  document.body.classList.toggle('gated', on);
  if (on && document.pointerLockElement) document.exitPointerLock();
  const st = mp.net.status;
  gateEl.note.textContent = st === 'connecting' ? `joining ${mp.net.code}…`
    : st === 'online' ? 'waiting for the host…'
    : st === 'error' ? mp.net.error
    : '';
}
const gateJoin = () => {
  const c = gateEl.code.value.trim();
  if (c.length < 4) { gateEl.note.textContent = 'enter the code from the host'; return; }
  mp.setName(gateEl.name.value); gateEl.name.value = mp.name;
  mp.join(c);
  updateGate();
};
if (JOIN_ONLY) {
  gateEl.join.addEventListener('click', gateJoin);
  for (const el of [gateEl.code, gateEl.name]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') gateJoin(); });
}
const savedMode = () => (saved('mode', 'fight') === 'war' ? 'war' : 'fight');
const canSetUp = () => !mp.isClient; // solo, or the host
// Into / out of a room. Leaving (or losing the host) puts you back in your own game.
let wasOnline = false;
mp.onChange = () => {
  if (mp.active !== wasOnline) {
    wasOnline = mp.active;
    if (!mp.active) {
      if (JOIN_ONLY) { enemies.mode = 'fight'; applyMode(); } // the host is gone: clear the field, back to the gate
      else if (enemies.puppet || enemies.mode === 'pvp') { enemies.puppet = false; enemies.mode = savedMode(); applyMode(); }
    } else if (mp.isClient) enemies.puppet = true; // the host's meta sets the mode and starts us off
  }
  renderParty();
  updateGate();
};
// The host's rules arrived (clients). reset: the host started over (or we just joined).
mp.onRules = (rules, reset) => {
  enemies.puppet = true;
  const changed = enemies.mode !== rules.mode;
  enemies.mode = rules.mode;
  if (reset || changed) applyMode();
  renderParty();
  updateGate();
};
// The host changed the game: start everyone over.
function hostRestart() { applyMode(); mp.publishRules(true); }
const chips = (el, value, onPick) => {
  for (const n of PARTY_SIZES) {
    const b = document.createElement('button');
    b.textContent = n; b.dataset.n = n;
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!canSetUp()) return; onPick(n); mp.publishRules(); renderParty(); });
    el.appendChild(b);
  }
};
chips(partyEl.querySelector('#partyOpts'), () => enemies.partySize, (n) => { enemies.setPartySize(n); localStorage.setItem(PARTY_KEY, String(enemies.partySize)); });
for (const f of ['red', 'blue']) chips(partyEl.querySelector(`#${f}Opts`), null, (n) => { enemies.setFactionSize(f, n); localStorage.setItem('combat.' + f, String(n)); });
partyEl.querySelectorAll('.skillOpts [data-sk]').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!canSetUp()) return;
  const key = b.parentElement.dataset.skill;
  enemies.setSkill(key, b.dataset.sk);
  localStorage.setItem('combat.skill.' + key, enemies.skill[key]);
  renderParty();
}));
// Picking FACTION WAR only opens the war setup (the current game carries on): sides, armies, then LAUNCH starts it.
let warSetup = false;
const setWarSetup = (on) => {
  warSetup = on;
  if (mp.active && mp.isHost && mp.rules.lobby !== (on ? 'war' : null)) { mp.rules.lobby = on ? 'war' : null; mp.publishRules(); } // so joiners pick sides too
};
partyEl.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  const mode = b.dataset.mode;
  if (!canSetUp() || (mode === 'pvp' && !mp.active)) return;
  if (mode === 'war') { if (enemies.mode !== 'war') setWarSetup(true); renderParty(); return; }
  if (enemies.mode === mode && !warSetup) return;
  setWarSetup(false);
  if (enemies.mode === mode) { renderParty(); return; } // just closing the war setup
  enemies.mode = mode;
  if (mode !== 'pvp') localStorage.setItem('combat.mode', mode);
  if (mp.active) { mp.rules.mode = mode; mp.rules.respawn = mode !== 'war'; } // a war is fought to the end (unless the host says)
  hostRestart(); renderParty();
}));
partyEl.querySelectorAll('[data-side]').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  if (enemies.playerSide === b.dataset.side) return;
  enemies.playerSide = b.dataset.side; localStorage.setItem('combat.side', enemies.playerSide);
  if (enemies.mode === 'war') placeLocal(); // mid-battle: just you change sides (fresh, at your side's end), the battle goes on
  renderParty();
}));
// LAUNCH: a new battle with the armies and sides as set (host or alone), straight into it.
partyEl.querySelector('#launchWar').addEventListener('click', (e) => {
  e.stopPropagation();
  if (!canSetUp()) return;
  warSetup = false;
  enemies.mode = 'war'; localStorage.setItem('combat.mode', 'war');
  if (mp.active) Object.assign(mp.rules, { mode: 'war', respawn: false, lobby: null }); // fought to the end (the host can turn respawns back on)
  bannerBig.textContent = '';
  hostRestart(); renderParty();
  input.lock();
});
const TOUGH_ORDER = Object.keys(TOUGHNESS);
partyEl.querySelectorAll('[data-rule]').forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  const R = mp.rules, k = b.dataset.rule;
  if (!mp.isHost || !mp.active) return;
  R[k] = !R[k];
  mp.publishRules(); renderParty();
}));
// Toughness: everyone's (PLAYERS), the AI's, and online each player's own (the host sets them all; alone, yours).
// Picking PLAYERS sets everyone (clears the one-offs); a player's own row then sets just them.
const toughChips = (el, attrs) => {
  el.innerHTML = TOUGH_ORDER.map((t) => `<button data-tval="${t}" ${attrs}>${t}</button>`).join('');
};
partyEl.querySelectorAll('.toughOpts').forEach((el) => toughChips(el, `data-tfor="${el.dataset.tough}"`));
const canTune = () => mp.isHost || (!mp.active && mp.net.status !== 'connecting');
partyEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tval]');
  if (!b) return;
  e.stopPropagation();
  if (!canTune()) return;
  const t = b.dataset.tval, who = b.dataset.tfor, R = mp.rules;
  if (!mp.active) { if (who === 'ai') mp.setSoloAiToughness(t); else mp.setSoloToughness(t); }
  else if (who === 'players') { R.toughness = t; R.tough = {}; }
  else if (who === 'ai') R.aiToughness = t;
  else { R.tough = { ...R.tough }; if (t === R.toughness) delete R.tough[who]; else R.tough[who] = t; } // one player
  mp.applyToughness(); mp.publishRules(); renderParty();
});
function renderTough() {
  const $ = (q) => partyEl.querySelector(q), R = mp.rules, online = mp.active, tune = canTune();
  const players = online ? R.toughness : mp.soloToughness;
  for (const b of partyEl.querySelectorAll('[data-tfor="players"]')) b.classList.toggle('on', b.dataset.tval === players);
  for (const b of partyEl.querySelectorAll('[data-tfor="ai"]')) b.classList.toggle('on', b.dataset.tval === mp.aiToughness);
  for (const el of partyEl.querySelectorAll('.toughOpts')) el.classList.toggle('locked', !tune);
  $('#aiToughLabel').textContent = enemies.mode === 'war' || warSetup ? 'AI' : 'ENEMIES';
  // online, the host gets a row per person
  const people = online && mp.isHost ? [{ id: mp.net.id, name: mp.name + ' (YOU)' }, ...[...mp.avatars.entries()].map(([id, r]) => ({ id, name: r.name || 'FIGHTER' }))] : [];
  const key = people.map((p) => p.id + p.name + mp.toughnessOf(p.id)).join('|') + players;
  const each = $('#toughEach');
  if (each.dataset.key !== key) {
    each.dataset.key = key;
    each.innerHTML = people.length > 1 ? people.map((p) => `
      <div class="row each"><div class="plabel pname" title="${p.name}">${p.name.replace(/[<>&"]/g, '')}</div>
        <div class="opts">${TOUGH_ORDER.map((t) => `<button data-tval="${t}" data-tfor="${p.id}" class="${mp.toughnessOf(p.id) === t ? 'on' : ''}${R.tough?.[p.id] ? ' own' : ''}">${t}</button>`).join('')}</div></div>`).join('') : '';
  }
  $('#toughNote').textContent = online && !mp.isHost ? `set by the host · you: ${mp.toughness} · ${enemies.mode === 'war' ? 'AI' : 'enemies'}: ${mp.aiToughness}`
    : people.length > 1 ? 'each player below: their own toughness (PLAYERS above sets everyone)' : '';
}
function renderParty() {
  const war = enemies.mode === 'war', pvp = enemies.mode === 'pvp';
  const st = mp.net.status, inRoom = st === 'online' || st === 'connecting', host = mp.isHost && st === 'online', client = mp.isClient;
  const show = (el, on) => { el.style.display = on ? '' : 'none'; };
  const $ = (q) => partyEl.querySelector(q);
  show(netEl.netHost, !inRoom && !JOIN_ONLY); show(netEl.netCode, !inRoom && !JOIN_ONLY); show(netEl.netJoin, !inRoom && !JOIN_ONLY);
  show(netEl.netCopy, st === 'online'); show(netEl.netLeave, inRoom);
  netEl.netLeave.textContent = st === 'connecting' ? 'CANCEL' : 'LEAVE';
  const R = mp.rules;
  const ruleText = `${R.friendlyFire ? 'friendly fire on' : 'no friendly fire'} · ${R.respawn ? 'respawns' : 'no respawns'} · your toughness ${mp.toughness.toLowerCase()}`;
  netNote.textContent = st === 'connecting' ? (mp.net.isHost ? 'opening a room…' : `joining ${mp.net.code}…`)
    : st === 'error' ? `couldn't connect: ${mp.net.error}`
    : st === 'online' ? `ROOM ${mp.net.code} · ${mp.playerCount === 1 ? 'just you so far: send the invite link' : `${mp.playerCount} fighters`}`
      + (client ? ` · the host runs the game: ${{ fight: 'CO-OP VS AI', war: 'FACTION WAR', pvp: 'DUEL' }[enemies.mode]} · ${ruleText}` : '')
    : 'HOST your current game (anyone can join it), or JOIN with a code';
  // only the host (or you, alone) sets the game up; everyone picks their own side in a war
  const locked = client || st === 'connecting';
  for (const el of partyEl.querySelectorAll('#modeOpts, #partyOpts, #redOpts, #blueOpts, .skillOpts')) el.classList.toggle('locked', locked);
  show($('#modeRow'), !locked);
  show($('[data-mode="pvp"]'), mp.active);
  $('[data-mode="fight"]').textContent = mp.active ? 'CO-OP' : 'FIGHT THEM';
  show($('#rulesRow'), host);
  show($('[data-rule="friendlyFire"]'), host); show($('[data-rule="respawn"]'), host);
  if (host) {
    $('[data-rule="friendlyFire"]').textContent = `FRIENDLY FIRE: ${R.friendlyFire ? 'ON' : 'OFF'}`;
    $('[data-rule="respawn"]').textContent = `RESPAWNS: ${R.respawn ? 'ON' : 'OFF'}`;
  }
  show($('#ruleOpts').parentElement, host); // friendly fire and respawns are online rules
  renderTough();
  const setup = !war && (client ? R.lobby === 'war' : warSetup); // setting a war up, not fought yet
  partyEl.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('on', b.dataset.mode === (warSetup ? 'war' : enemies.mode)));
  partyEl.querySelectorAll('[data-side]').forEach((b) => b.classList.toggle('on', b.dataset.side === enemies.playerSide));
  show($('#fightOpts'), !war && !setup && !pvp && st !== 'connecting');
  for (const el of partyEl.querySelectorAll('.skillOpts')) {
    if (el.dataset.skill === 'fight') show(el.parentElement, !war && !setup && !pvp && st !== 'connecting' && !client);
    for (const b of el.children) b.classList.toggle('on', b.dataset.sk === enemies.skill[el.dataset.skill]);
  }
  show($('#warOpts'), (war || setup) && st !== 'connecting');
  if (war || setup) renderWar(war, client);
  for (const b of partyEl.querySelectorAll('#partyOpts button')) b.classList.toggle('on', +b.dataset.n === enemies.partySize);
  for (const f of ['red', 'blue']) for (const b of partyEl.querySelectorAll(`#${f}Opts button`)) b.classList.toggle('on', +b.dataset.n === enemies.factionSize[f]);
  const alive = client ? mp.meta?.alive ?? 0 : enemies.aliveCount;
  const noBack = !player.canRespawn();
  partyNote.textContent = pvp ? 'everyone against everyone · no AI'
    : setup ? (client ? 'the host is setting up a faction war: pick your side' : 'pick sides and armies, then LAUNCH')
    : war
      ? (player.ghost ? `spectating: WASD fly · mouse look · Space up · C down · Shift faster${noBack ? ' · fought to the end, no respawns' : ''}`
        : `your side won't attack you (your blade still hurts them)${noBack ? ' · no respawns: fall and you watch' : ''}`)
    : alive > enemies.partySize ? `${alive} still standing · ${enemies.partySize} from the next wave`
    : enemies.partySize >= 4 ? 'a war party: a few fight you at once, the rest wait their turn' : '';
  overlay.querySelector('.go').textContent = player.ghost ? 'CLICK TO WATCH' : 'CLICK TO PLAY';
}

// The war setup: who's on each side (you, and everyone online), each army's size and brains, and the launch button.
function renderWar(war, client) {
  const $ = (q) => partyEl.querySelector(q);
  const people = [{ name: mp.active ? mp.name : 'YOU', side: enemies.playerSide, you: true }];
  if (mp.active) for (const r of mp.avatars.values()) people.push({ name: r.name || 'FIGHTER', side: r.side ?? 'spectate' });
  const list = (side) => people.filter((p) => (p.side ?? 'spectate') === side)
    .map((p) => `<span class="who${p.you ? ' you' : ''}">${p.name.replace(/[<>&]/g, '')}${p.you && mp.active ? ' (YOU)' : ''}</span>`).join('');
  for (const f of ['red', 'blue']) {
    const html = list(f) || '<span class="none">AI only</span>';
    if ($(`#${f}Roster`).innerHTML !== html) $(`#${f}Roster`).innerHTML = html;
    const standing = client ? mp.meta?.counts?.[f] : enemies.enemies.filter((e) => e.alive && e.faction === f).length;
    $(`#${f}Count`).textContent = war && standing != null ? ` · ${standing} STANDING` : '';
  }
  const watchers = list('spectate');
  if ($('#watchRoster').innerHTML !== watchers) $('#watchRoster').innerHTML = watchers;
  const R = enemies.result;
  $('#warStatus').textContent = !war ? 'NOT STARTED' : R ? (R.winner ? `${R.winner.toUpperCase()} WON` : 'NO ONE LEFT STANDING') : 'BATTLE IN PROGRESS';
  $('#warStatus').style.color = war && R?.winner ? FACTIONS[R.winner].css : '';
  const launch = $('#launchWar');
  launch.style.display = client ? 'none' : '';
  launch.textContent = !war ? 'LAUNCH FACTION WAR' : R ? 'LAUNCH A NEW BATTLE' : 'RESTART THE WAR';
  partyEl.querySelectorAll('.joinSide').forEach((b) => { b.textContent = b.dataset.side === enemies.playerSide ? 'YOUR SIDE' : `JOIN ${b.dataset.side.toUpperCase()}`; });
}

// Spectating: the player is taken off the field and the camera flies free.
const spec = { pos: new THREE.Vector3(), yaw: 0, pitch: -0.4 };
function setGhost(on) {
  player.ghost = on;
  player.root.visible = !on;
  for (const w of [player.sword, player.bow?.group, player.spear, player.hammer]) if (w) w.visible = !on && w.visible;
  document.body.classList.toggle('spectating', on);
  if (on) {
    screenBlood.clear();
    const A = enemies.arena;
    spec.pos.set(A.x, world.heightAt(A.x, A.z + 18) + 9, A.z + 18);
    spec.yaw = Math.PI; spec.pitch = -0.42;
  }
}
// Put the player back in: as a spectator (war, watching), or fresh on the field where the mode wants them.
function placeLocal() {
  const ghost = enemies.mode === 'war' && enemies.playerSide === 'spectate';
  setGhost(ghost);
  player.regenScale = enemies.mode === 'pvp' ? DUEL_REGEN : 1;
  if (ghost) return;
  player.respawn({ fresh: true }); // a fresh start: full kit. Online, the 'respawn' event puts you at mp.spawnPoint
  if (!mp.active) {
    if (enemies.mode === 'war') { // start with your side
      const a = enemies.warAngle + (enemies.playerSide === 'red' ? 0 : Math.PI), A = enemies.arena;
      player.position.set(A.x + Math.sin(a) * 9, 0, A.z + Math.cos(a) * 9);
    } else player.position.set(0, 0, 0);
    player.position.y = world.heightAt(player.position.x, player.position.z);
  }
}
// Start over in the chosen mode (every mode change; a side change too when you're alone).
function applyMode() {
  placeLocal();
  enemies.reset(); // off the host this only clears the field: the host's enemies are copies
  enemies.graceT = 2;
}
function updateSpectator(dt) {
  spec.yaw -= input.mouseDX * cam.sensitivity;
  spec.pitch = THREE.MathUtils.clamp(spec.pitch - input.mouseDY * cam.sensitivity, -1.45, 1.2);
  const cp = Math.cos(spec.pitch);
  const f = new THREE.Vector3(Math.sin(spec.yaw) * cp, Math.sin(spec.pitch), Math.cos(spec.yaw) * cp);
  const r = new THREE.Vector3(-Math.cos(spec.yaw), 0, Math.sin(spec.yaw));
  const v = new THREE.Vector3();
  if (input.down('KeyW')) v.add(f);
  if (input.down('KeyS')) v.sub(f);
  if (input.down('KeyD')) v.add(r);
  if (input.down('KeyA')) v.sub(r);
  if (input.down('Space')) v.y += 1;
  if (input.down('KeyC') || input.down('ControlLeft')) v.y -= 1;
  if (v.lengthSq() > 0) spec.pos.addScaledVector(v.normalize(), (input.down('ShiftLeft') || input.down('ShiftRight') ? 24 : 8) * dt);
  spec.pos.y = Math.max(spec.pos.y, world.heightAt(spec.pos.x, spec.pos.z) + 0.6);
  camera.position.copy(spec.pos);
  camera.lookAt(spec.pos.clone().add(f));
}
renderParty();
input.onLockChange = (locked) => {
  overlay.classList.toggle('hidden', locked);
  if (!locked) renderParty();
  if (locked) { audio?.unlock(); audio?.startAmbience(); }
};
input.onLockError = () => { overlay.querySelector('.go').textContent = 'CLICK AGAIN TO CAPTURE THE MOUSE'; };
player.onWeaponChange = (w) => {
  for (const [k, el] of Object.entries(slots)) el.classList.toggle('active', w === k);
};

let hurtFlash = 0;
function updateHud(dt) {
  if (player.ghost) {
    hint.classList.remove('on');
  }
  // no health bar: blood on the screen, a red flash on hits, colour draining as you bleed out
  const frac = Math.max(0, player.blood) / MAX_BLOOD;
  if (player.ghost) screenBlood.update(dt, 1, false, false); // watching: none of your own blood on the screen
  else screenBlood.update(dt, frac, player.state === 'dead', !!player.impaledBy);
  hurtFlash = Math.max(0, hurtFlash - dt * 2.5);
  const low = THREE.MathUtils.clamp((0.45 - frac) / 0.45, 0, 1);
  vignette.style.opacity = Math.min(1, hurtFlash).toFixed(3);
  audio?.setLowBlood(low);

  // Crosshair: dot always on; ticks only with the bow, spreading while drawing and closing at full draw.
  const bow = player.weapon === 'bow';
  const spearAim = (player.weapon === 'spear' && !player.spearOut) || (player.weapon === 'hammer' && !player.hammerOut);
  const throwing = player.state === 'spearThrow' || player.state === 'hammerThrow';
  const spread = player.aiming ? THREE.MathUtils.lerp(16, 3, player.draw) : player.throwAiming ? 3 : throwing ? 5 : 9;
  crosshair.style.setProperty('--spread', `${spread.toFixed(1)}px`);
  crosshair.style.setProperty('--op', bow ? (player.aiming ? '0.95' : '0.45') : spearAim ? (throwing ? '0.9' : '0.3') : '0');
  crosshair.classList.toggle('full', player.aiming && player.draw >= 1);

  let h = '';
  if (player.impaledBy && player.state !== 'dead' && player.state !== 'skewered' && player.state !== 'bandage') h = 'R — PULL THE BLADE OUT · E — SEE TO IT';
  else if (player.state === 'skewered') h = player.skewer?.pinned ? 'NAILED TO THE WALL' : '';
  else if (player.state === 'down') h = player.down?.phase === 'fall' && player.stateTime > 0.6 ? 'SPACE — GET UP · C — ROLL AWAY' : '';
  else if (player.state === 'impaled') {
    const L = player.lodged;
    if (player.drive) h = '';
    else if (L?.wall) h = 'LMB — PULL IT OUT · RMB — LET GO';
    else h = 'LMB — PULL OUT · RMB — KICK THEM OFF';
  }
  else if (player.state === 'spearStuck') h = 'LMB — PULL IT OUT · RMB — LET GO';
  else if (player.state === 'bandage') h = player.bandage?.phase === 'rise' ? '' : 'MOVE TO STOP';
  else if (player.state === 'move' && player.pickupTarget) {
    const w = player.pickupTarget;
    if (w === 'floorSword') h = `${player.weapon === 'sword' ? 'LMB / F' : 'F'} — TAKE THE SWORD`;
    else h = `${w === player.weapon ? 'LMB / F' : 'F'} — ${w === 'hammer' ? 'PICK UP YOUR HAMMER' : `TAKE YOUR ${w.toUpperCase()}`}`;
  }
  else if (player.weapon === 'sword' && player.swordGone) h = 'THEY HAVE YOUR SWORD — TAKE ONE FROM THE FALLEN';
  else if (player.weapon === 'sword' && player.swordAway) h = player.lodged?.wall && !player.lodged.enemy ? 'YOUR SWORD IS STUCK IN THE WALL' : player.lodged ? 'YOUR SWORD IS STUCK IN THEM' : 'YOUR SWORD IS ON THE GROUND';
  else if (player.weapon === 'spear' && player.spearAway) h = player.spearAwayText ?? '';
  else if (player.weapon === 'hammer' && player.hammerOut) h = player.hammerAwayText ?? '';
  if (!h && player.state === 'move' && player.bandageWanted) h = 'E — BANDAGE YOUR WOUNDS';
  if (hint.textContent !== h) hint.textContent = h;
  let t;
  // online: the room, everyone's kills / deaths (coloured by side in a war) and the kill feed
  const board = () => `ROOM ${mp.net.code}  ·  ` + mp.scoreboard().map((r) => `<span class="${r.you ? 'you' : ''}"${r.side && FACTIONS[r.side] ? ` style="color:${FACTIONS[r.side].css}"` : ''}>${r.name} ${r.kills}/${r.deaths}</span>`).join('  ·  ');
  const feed = () => mp.feed.map((f) => `<div class="feed">${f.text}</div>`).join('');
  if (enemies.mode === 'war') {
    const n = (f) => (mp.isClient ? mp.meta?.counts?.[f] ?? 0 : enemies.enemies.filter((e) => e.alive && e.faction === f).length);
    const side = (f) => `<span style="color:${FACTIONS[f].css}">${f.toUpperCase()} ${n(f)}</span>`
      + (enemies.armies[f] ? `<span class="army"> ${enemies.armies[f].label}</span>` : '');
    t = `${side('red')}  ·  ${side('blue')}  ·  FALLEN ${enemies.lost.red} / ${enemies.lost.blue}`;
    if (mp.active) t += `<div class="feed">${board()}</div>` + feed();
  } else if (mp.active) {
    t = (enemies.mode === 'fight' ? `WAVE ${enemies.wave}  ·  ` : '') + board() + feed();
  } else t = `WAVE ${enemies.wave}  ·  KILLS ${enemies.kills}  ·  DEATHS ${deaths}`;
  if (tally.dataset.t !== t) { tally.dataset.t = t; tally.innerHTML = t; }

  // Faction war: fought to the end. Fall and you watch the rest; when one side is gone, it's over.
  if (enemies.mode === 'war') {
    if (!player.ghost && player.state === 'dead' && player.stateTime > 4 && !player.canRespawn()) { setGhost(true); player.root.visible = true; }
    const R = enemies.result;
    banner.classList.toggle('on', !!R && enemies.time - R.t > 1.2);
    if (R) {
      const big = R.winner ? `${R.winner.toUpperCase()} WINS` : 'NO ONE LEFT STANDING';
      if (bannerBig.textContent !== big) {
        bannerBig.textContent = big;
        bannerBig.style.color = R.winner ? FACTIONS[R.winner].css : '';
        const yours = R.winner && enemies.playerSide === R.winner ? 'YOUR SIDE HOLDS THE FIELD · ' : R.winner && enemies.playerSide !== 'spectate' ? 'YOUR SIDE IS BROKEN · ' : '';
        bannerSmall.textContent = `${yours}${R.left} LEFT STANDING · ${mp.isClient ? 'WAITING FOR THE HOST' : 'ENTER — NEW BATTLE'}`;
      }
      if (input.wasPressed('Enter') && !mp.isClient) { bannerBig.textContent = ''; hostRestart(); }
    }
  } else banner.classList.remove('on');
  hint.classList.toggle('on', !!h);
}

// ---------- feedback: sounds, hitstop, camera shake ----------
let hitstop = 0, shake = 0;

// ---------- lock-on (Q) ----------
// The camera keeps the target framed, you face it while you circle (Shift runs free) and your attacks go at it.
// Q again lets go; it drops by itself if they get too far away, and moves on to someone close if they die.
const LOCK_RANGE = 26, LOCK_KEEP = 34;
let lockOn = null;
const lockMark = document.getElementById('lockmark');
const _lockPt = new THREE.Vector3(), _lockNdc = new THREE.Vector3();
function lockable(e) {
  if (!e || e.disposed || e.fading || !e.alive) return false;
  if ('side' in e) { // someone else online (enemies on a client are puppets, judged like enemies below)
    if (!mp.active) return false;
    return enemies.mode === 'pvp' || !mp.allies(e);
  }
  return enemies.playerHostileTo(e);
}
function lockCandidates() {
  const list = enemies._enemies.slice();
  for (const r of enemies.extraTargets ?? []) if (!list.includes(r)) list.push(r);
  return list.filter(lockable);
}
function lockPoint(e, out = _lockPt) { return out.copy(e.position).setY(e.position.y + 1.2); }
// The best target: near the middle of the screen first, then the closest.
function pickLock(maxRange = LOCK_RANGE, maxAngle = 1.1, skip = null) {
  const f = cam.flatForward();
  let best = null, bestS = Infinity;
  for (const e of lockCandidates()) {
    if (e === skip) continue;
    const dx = e.position.x - player.position.x, dz = e.position.z - player.position.z;
    const d = Math.hypot(dx, dz);
    if (d > maxRange) continue;
    const ang = d < 0.01 ? 0 : Math.acos(THREE.MathUtils.clamp((dx * f.x + dz * f.z) / d, -1, 1));
    if (ang > maxAngle && d > 5) continue;
    const score = ang * 9 + d * 0.35;
    if (score < bestS) { bestS = score; best = e; }
  }
  return best;
}
function updateLock(ctl) {
  const can = !player.ghost && player.state !== 'dead';
  if (can && ctl.wasPressed('KeyQ')) {
    lockOn = lockOn ? null : (pickLock() ?? pickLock(12, Math.PI)); // nobody ahead: whoever's closest around you
  }
  if (lockOn && !can) lockOn = null;
  if (lockOn && !lockable(lockOn)) lockOn = can ? pickLock(12, 1.4, lockOn) : null; // they're down for good: the next one close by
  if (lockOn && Math.hypot(lockOn.position.x - player.position.x, lockOn.position.z - player.position.z) > LOCK_KEEP) lockOn = null;
  cam.lockAt = lockOn ? lockPoint(lockOn) : null;
  player.lockYaw = lockOn ? Math.atan2(lockOn.position.x - player.position.x, lockOn.position.z - player.position.z) : null;
}
function drawLockMark() {
  if (!lockOn) { if (lockMark.style.display !== 'none') lockMark.style.display = 'none'; return; }
  _lockNdc.copy(lockPoint(lockOn)).project(camera);
  if (_lockNdc.z > 1) { lockMark.style.display = 'none'; return; }
  lockMark.style.display = 'block';
  lockMark.style.transform = `translate(${(_lockNdc.x * 0.5 + 0.5) * innerWidth}px, ${(-_lockNdc.y * 0.5 + 0.5) * innerHeight}px)`;
}
player.onEvent = (name, d = {}) => {
  mp.playerEvent(name, d); // others hear your swings, rolls, the bow
  switch (name) {
    case 'footstep': audio?.footstep(d.intensity); break;
    case 'roll': audio?.roll(); break;
    case 'swing': audio?.swordSwing(d.power); break;
    case 'stabCharge': audio?.stabCharge(); break;
    case 'stabThrust': audio?.stabThrust(d.power); break;
    case 'dummyHit': audio?.swordHit('straw', d.power); hitstop = Math.max(hitstop, 0.04); shake = Math.max(shake, 0.15); break;
    case 'fleshHit': // the enemy module plays the gore sounds itself
      if (d.severity <= 0.12) break; // corpse
      hitstop = Math.max(hitstop, 0.05 + 0.07 * (d.severity ?? 0.5));
      shake = Math.max(shake, 0.25 + 0.5 * (d.severity ?? 0.5));
      break;
    case 'blocked':
      {
        const a = d.point && audio?.at ? audio.at(d.point) : audio;
        if (d.perfect) a?.perfectClang(1); else a?.blockClang(1);
      }
      if (d.point) sparks.burst(d.point, d.perfect ? 1 : 0.15);
      hitstop = 0.06; shake = d.perfect ? 0.5 : 0.4;
      break;
    case 'hurt':
      audio?.hurt(d.amount);
      if (d.type === 'slash') audio?.fleshSlash?.(0.7); else audio?.fleshStab?.(0.7);
      hurtFlash = Math.min(1, 0.45 + d.amount * 2); shake = Math.max(shake, 0.6);
      hitstop = Math.max(hitstop, 0.05 + d.amount * 0.2);
      screenBlood.hit(d.amount);
      break;
    case 'skewered': hitstop = Math.max(hitstop, 0.18); shake = Math.max(shake, 0.9); audio?.boneHit?.(0.6); screenBlood.hit(0.5); break;
    case 'ripFree': hitstop = Math.max(hitstop, 0.08); shake = Math.max(shake, 0.7); audio?.hurt(0.3); screenBlood.hit(0.35); break;
    case 'death': audio?.hurt(1); hurtFlash = 1; screenBlood.hit(0.6); deaths++; mp.onLocalDeath(); break;
    case 'respawn':
      enemies.graceT = 3; screenBlood.clear();
      if (mp.active) player.position.copy(mp.spawnPoint(world.heightAt));
      break; // blood on the ground, on things and the bodies all stay
    case 'jump': audio?.footstep(0.6); break;
    case 'land': audio?.footstep(Math.min(1, 0.4 + d.speed * 0.1)); shake = Math.max(shake, Math.min(0.3, d.speed * 0.04)); break;
    case 'swap': audio?.weaponSwap(d.weapon); break;
    case 'impale': hitstop = Math.max(hitstop, 0.16); shake = Math.max(shake, 0.8); break; // the enemy plays the gore
    case 'pullStart': audio?.stabCharge(); break;
    case 'pullOut': hitstop = Math.max(hitstop, 0.07); shake = Math.max(shake, 0.55); audio?.fleshStab?.(0.5); break;
    case 'letGo': break;
    case 'wallStick': // the point bites into the wood / stone and stops dead
      audio?.at(d.point).swordHit(d.surface, 1);
      if (d.surface === 'stone') sparks.burst(d.point, 0.35);
      hitstop = Math.max(hitstop, 0.1); shake = Math.max(shake, 0.55);
      break;
    case 'tug': audio?.at(d.point).swordHit(d.surface, 0.3 + 0.1 * d.n); shake = Math.max(shake, 0.2); break;
    case 'wallFree':
      audio?.at(d.point).swordHit(d.surface, 0.5);
      if (d.surface === 'stone') sparks.burst(d.point, 0.15);
      shake = Math.max(shake, 0.35);
      break;
    case 'driveStart': audio?.stabThrust(0.9); break;
    case 'pinned':
      audio?.at(d.point).swordHit(d.surface, 1);
      if (d.surface === 'stone') sparks.burst(d.point, 0.4);
      hitstop = Math.max(hitstop, 0.18); shake = Math.max(shake, 0.9);
      break;
    case 'kicked': // booted off an enemy's blade
      audio?.kickImpact?.(1); audio?.hurt(0.5);
      hitstop = Math.max(hitstop, 0.08); shake = Math.max(shake, 0.8); hurtFlash = Math.max(hurtFlash, 0.5); screenBlood.hit(0.35);
      break;
    case 'downLand': audio?.bodyFall?.(); shake = Math.max(shake, 0.45); break;
    case 'nailed':
      audio?.at(d.point).swordHit(d.surface, 1); audio?.boneHit?.(0.7); audio?.hurt(0.8);
      if (d.surface === 'stone') sparks.burst(d.point, 0.4);
      hitstop = Math.max(hitstop, 0.2); shake = Math.max(shake, 1); hurtFlash = 1; screenBlood.hit(0.6);
      break;
    case 'wrenched':
      audio?.at(d.point).swordHit(d.surface, 0.4); audio?.hurt(0.45);
      shake = Math.max(shake, 0.5); hurtFlash = Math.max(hurtFlash, 0.5); screenBlood.hit(0.3);
      break;
    case 'kickHit': hitstop = Math.max(hitstop, 0.08); shake = Math.max(shake, 0.6); break; // the enemy plays the impact
    // an enemy's sword left in you, worked out three pulls at a time
    case 'bladeLodged': screenBlood.hit(0.3); shake = Math.max(shake, 0.5); break;
    case 'bladePull':
      screenBlood.flare(d.n);
      audio?.fleshStab?.(0.5 + 0.15 * d.n); audio?.hurt(0.25 + d.amount * 2); audio?.bloodSpurt?.(0.4 + 0.2 * d.n);
      hurtFlash = Math.max(hurtFlash, 0.5 + 0.15 * d.n); shake = Math.max(shake, 0.45 + 0.2 * d.n);
      hitstop = Math.max(hitstop, 0.04 + 0.03 * d.n);
      break;
    case 'bladeOut':
      screenBlood.release();
      audio?.fleshSlash?.(0.9); audio?.bloodSpurt?.(1); audio?.hurt(0.45);
      hurtFlash = Math.max(hurtFlash, 0.85); shake = Math.max(shake, 0.95); hitstop = Math.max(hitstop, 0.12);
      break;
    case 'swordLand': audio?.at(d.point).swordHit('stone', 0.3); break;
    // two swords
    case 'dualLift': hitstop = Math.max(hitstop, 0.2); shake = Math.max(shake, 1); audio?.boneHit?.(0.8); break;
    case 'heave': audio?.stabThrust(0.7); shake = Math.max(shake, 0.3); break;
    case 'throwRelease': audio?.swordSwing(1); shake = Math.max(shake, 0.45); break;
    case 'leap': audio?.roll(); audio?.footstep(1); break;
    case 'bodyLand': shake = Math.max(shake, Math.min(0.8, 0.25 + d.impact * 0.06)); hitstop = Math.max(hitstop, 0.04); break;
    case 'groundPound':
      audio?.kickImpact?.(1); audio?.boneHit?.(1); audio?.bodyFall?.();
      hitstop = Math.max(hitstop, 0.26); shake = Math.max(shake, 1.5);
      break;
    case 'spearGround': audio?.at?.(d.point)?.swordHit?.('wood', 0.6); audio?.bodyFall?.(); shake = Math.max(shake, 0.45); hitstop = Math.max(hitstop, 0.05); break;
    case 'groundTug': audio?.boneHit?.(0.25 + 0.1 * d.n); shake = Math.max(shake, 0.25 + 0.1 * d.n); break;
    case 'groundFree': audio?.swordSwing(0.7); audio?.fleshSlash?.(0.6); shake = Math.max(shake, 0.5); hitstop = Math.max(hitstop, 0.06); break;
    // the spear
    case 'spearWindup': audio?.stabCharge(); break;
    case 'spearThrow': audio?.swordSwing(1); shake = Math.max(shake, 0.3); break;
    case 'spearWall':
      audio?.at(d.point).swordHit(d.surface === 'wood' ? 'wood' : 'stone', 1);
      audio?.at(d.point).arrowImpact?.(d.surface === 'wood' ? 'wood' : 'stone', d.point.distanceTo(camera.position));
      if (d.surface === 'stone') sparks.burst(d.point, 0.4);
      break;
    case 'spearGround': audio?.at(d.point).arrowImpact?.('ground', d.point.distanceTo(camera.position)); break;
    case 'spearSkewer': hitstop = Math.max(hitstop, 0.08 + 0.03 * d.n); shake = Math.max(shake, 0.6 + 0.15 * d.n); audio?.at(d.point).boneHit?.(0.8); break;
    case 'spearGraze': hitstop = Math.max(hitstop, 0.04); shake = Math.max(shake, 0.3); break;
    case 'spearPinned':
      audio?.at(d.point).swordHit(d.surface === 'wood' ? 'wood' : 'stone', 1); audio?.at(d.point).boneHit?.(1);
      if (d.surface === 'stone') sparks.burst(d.point, 0.5);
      hitstop = Math.max(hitstop, 0.16); shake = Math.max(shake, 1);
      break;
    // the hammer
    case 'hammerWhoosh': audio?.swordSwing(d.power); audio?.roll?.(); break;
    case 'hammerHit':
      hitstop = Math.max(hitstop, d.thrown ? (d.killed ? 0.24 : 0.18) : d.killed ? 0.16 : 0.12);
      shake = Math.max(shake, d.thrown ? 1.25 : 0.9);
      if (d.thrown) { audio?.at(d.point).boneHit?.(1); audio?.at(d.point).kickImpact?.(1); } // the crunch carries
      if (d.blocked) audio?.at(d.point).blockClang?.(1);
      break;
    case 'hammerThrow': audio?.swordSwing(1); shake = Math.max(shake, 0.35); break;
    case 'hammerWall':
      audio?.at(d.point).swordHit(d.surface === 'wood' ? 'wood' : 'stone', 1);
      if (d.surface === 'stone') sparks.burst(d.point, 0.6);
      shake = Math.max(shake, 0.3);
      break;
    case 'hammerGround': audio?.at(d.point).kickImpact?.(d.hard ? 0.7 : 0.35); break;
    case 'hammerPickUp': case 'weaponBack': audio?.weaponSwap?.('sword'); break;
    case 'hammered': hitstop = Math.max(hitstop, 0.14); shake = Math.max(shake, 1.2); hurtFlash = Math.max(hurtFlash, 0.7); screenBlood.hit(0.4); break;
    case 'bandageStart': audio?.roll?.(); break;
    case 'bandageWrap': audio?.weaponSwap?.('bow'); break;
    case 'bandageTie': audio?.weaponSwap?.('sword'); break;
    case 'arrowPluck': audio?.fleshStab?.(0.3); audio?.hurt?.(0.15); screenBlood.hit(0.15); break;
    case 'gib': hitstop = Math.max(hitstop, 0.14); shake = Math.max(shake, 1.3); break;
    case 'bowDrawStart': audio?.bowDrawStart(); break;
    case 'bowDrawStop': audio?.bowDrawStop(); break;
    case 'bowRelease': audio?.bowRelease(d.power); break;
  }
};
enemies.onClash = (point, perfect) => {
  sparks.burst(point, perfect ? 1 : 0.2);
  const a = audio?.at ? audio.at(point) : audio;
  if (perfect) a?.perfectClang?.(0.8); else a?.blockClang?.(0.8);
};
arrows.onImpact = (kind, point) => {
  if (kind === 'flesh') { hitstop = Math.max(hitstop, 0.03); return; } // enemy module plays flesh sounds
  audio?.at(point).arrowImpact(kind, point.distanceTo(camera.position));
};

// Where the centre of the screen is pointing (for arrows).
const raycaster = new THREE.Raycaster();
const ctx = { aimPoint: new THREE.Vector3(), arrows, enemies, colliders: world.colliders };
function updateAimPoint() {
  const origin = camera.position;
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  let best = 250;
  raycaster.set(origin, dir);
  raycaster.far = best;
  const hit = raycaster.intersectObjects(world.arrowTargets, false)[0];
  if (hit) best = hit.distance;
  if (enemies) {
    const eh = enemies.segmentHit(origin, origin.clone().addScaledVector(dir, best), 0);
    if (eh) best = eh.t * best;
  }
  const p = new THREE.Vector3();
  for (let t = 0.5; t < best; t += 0.5) {
    p.copy(origin).addScaledVector(dir, t);
    if (p.y < world.heightAt(p.x, p.z)) { best = t; break; }
  }
  ctx.aimPoint.copy(origin).addScaledVector(dir, best);
}

await player.load(BASE + 'models/player.glb');
await mp.init(BASE + 'models/player.glb');
player.initBody(enemies.gore, audio);
player.position.set(0, world.heightAt(0, 0), 0);
document.getElementById('loading').remove();
if (enemies.mode === 'war') applyMode();
renderParty();
// an invite link: ?room=CODE joins straight away
const inviteCode = new URLSearchParams(location.search).get('room');
if (JOIN_ONLY) {
  gateEl.code.value = inviteCode?.toUpperCase() ?? '';
  gateEl.name.value = mp.name;
  updateGate();
  if (!inviteCode) gateEl.code.focus();
}
if (inviteCode) { netEl.netCode.value = inviteCode.toUpperCase(); mp.join(inviteCode); }

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const clock = new THREE.Clock();
const IDLE_INPUT = { down: () => false, wasPressed: () => false, mouseDX: 0, mouseDY: 0, lmb: false, lmbPressed: false, lmbReleased: false, rmbPressed: false, locked: false };
const _fwd = new THREE.Vector3(), _up = new THREE.Vector3();
let time = 0, menuRefreshT = 0;
function frame() {
  requestAnimationFrame(frame); // scheduled first: one bad frame logs an error instead of freezing the game
  const realDt = Math.min(clock.getDelta(), 1 / 20);
  // the escape menu pauses the fight
  mp.update(realDt); // the network (and everyone else) doesn't stop for your menu
  if (gated()) { input.endFrame(); return; } // join-only, not in a host's game: nothing to show
  // Online the fight doesn't pause: with the menu open your fighter just stands there (no input reaches it).
  const online = mp.active, menuOpen = !input.locked && !window.game?.runUnlocked;
  const ctl = menuOpen ? IDLE_INPUT : input;
  if (menuOpen && (menuRefreshT -= realDt) <= 0) { menuRefreshT = 0.5; renderParty(); } // others change sides, soldiers fall
  if (menuOpen && !online) {
    if (!player.ghost) cam.update(realDt, input, player.position, player.aiming || player.throwAiming, world.heightAt); // keep the menu backdrop framed on the player
    camera.updateMatrixWorld();
    renderer.render(scene, window.game?.debugCamera ?? camera);
    input.endFrame();
    return;
  }
  // Hitstop: the world freezes for a few frames on solid hits; the camera keeps responding.
  const dt = (hitstop > 0 ? realDt * 0.05 : realDt) * (window.game?.timeScale ?? 1); // (timeScale: a dev knob, for looking at things in slow motion)
  hitstop = Math.max(0, hitstop - realDt);
  time += dt;

  updateLock(ctl);
  if (player.ghost) updateSpectator(realDt);
  else cam.update(realDt, ctl, player.position, player.aiming || player.throwAiming, world.heightAt);
  if (shake > 0.001) {
    camera.position.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(shake * 0.06));
    shake *= Math.exp(-realDt * 14);
  }
  camera.updateMatrixWorld();
  camera.getWorldDirection(_fwd);
  audio?.setListener(camera.position, _fwd, _up.set(0, 1, 0).applyQuaternion(camera.quaternion));
  if (!player.ghost && (player.weapon === 'bow' || player.weapon === 'spear' || player.weapon === 'hammer')) updateAimPoint();
  ctx.colliders = world.colliders.concat(enemies.colliders, mp.colliders([]));
  if (!player.ghost) player.update(dt, ctl, cam, world, ctx);
  else player.updateCorpse(dt); // watching after you fell: your body still sinks away in time
  const focus = player.ghost ? spec.pos : player.position;
  enemies?.update(dt, focus);
  arrows.update(dt);
  sparks.update(dt);
  world.update(dt, time, focus);
  updateHud(realDt);
  drawLockMark();
  renderer.render(scene, window.game?.debugCamera ?? camera);
  input.endFrame();
}
frame();

// Handy for debugging in the console. testHit simulates an incoming attack from in front. runUnlocked = true keeps the game running without pointer lock.
if (!JOIN_ONLY) window.game = {
  THREE, scene, camera, player, world, cam, arrows, renderer, input, audio, enemies, mp,
  testHit: (type = 'slash', damage = 20) => player.receiveAttack({ type, damage, from: player.position.clone().add(player.forwardVec().multiplyScalar(1.5)) }),
  // (sim.war: a faction war straight away, you watching; nothing saved to the menu's choices)
  startWar: ({ red = 6, blue = 6, skill = 'weak', side = 'spectate' } = {}) => {
    warSetup = false;
    enemies.mode = 'war'; enemies.playerSide = side;
    enemies.setFactionSize('red', red); enemies.setFactionSize('blue', blue);
    enemies.setSkill('red', skill); enemies.setSkill('blue', skill);
    applyMode();
  },
  startFight: () => { warSetup = false; enemies.mode = 'fight'; applyMode(); }, // (sim.start after a sim.war: you're back in your body)
};
if (import.meta.env.DEV) import('./sim.js').then((m) => m.installSim(window.game));
