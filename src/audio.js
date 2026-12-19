/*
 * audio.js - procedural sound effects for the combat game.
 *
 * Every sound is synthesized at runtime with the Web Audio API (noise buffers,
 * oscillators, biquad filters, envelopes, a generated convolution reverb). No
 * audio files are loaded.
 *
 * Usage:
 *   import { createAudio } from './audio.js';
 *   const audio = createAudio();
 *   // on the first user gesture (click / pointer lock):
 *   audio.unlock(); audio.startAmbience();
 *
 * API (every method is safe to call before unlock(): it does nothing, and it never throws):
 *   unlock()                      create/resume the AudioContext (idempotent)
 *   setMasterVolume(v)            0..1
 *   footstep(intensity)           0..1 (0.3 walk, 0.6 jog, 1 sprint)
 *   roll()                        dodge roll: cloth, thuds, gear clatter (~0.6 s)
 *   swordSwing(power)             0..1 whoosh
 *   stabCharge()                  grip/leather creak when a thrust starts charging
 *   stabThrust(power)             0..1 short piercing thrust whoosh
 *   swordHit(kind, power)         kind: 'straw' | 'wood' | 'flesh' | 'stone'
 *   bowDrawStart() / bowDrawStop()  draw creak + string tension loop (restartable; Stop is safe without Start)
 *   bowRelease(power)             0..1 string twang + whoosh (also stops any draw loop)
 *   arrowImpact(kind, distance)   kind: 'straw' | 'wood' | 'stone' | 'ground' | 'flesh'; distance in metres
 *   weaponSwap(weapon)            'sword' | 'bow'
 *   hurt(amount)                  0..1 player damage thud + grunt
 *   setLowBlood(level)            0..1, call every frame: heartbeat + slight muffling at low health
 *   startAmbience()               wind + distant birds/insects (idempotent; if called before
 *                                 unlock it starts as soon as unlock() runs)
 *
 *   Gore / enemy (localized wounds):
 *   fleshSlash(power)             0..1 blade tearing through cloth + flesh, wet slice + body thud
 *   fleshStab(power)              0..1 deep wet puncture, suction on withdrawal (~0.4 s later), low thump
 *   arrowFlesh(power, distance)   0..1, metres: wet arrow thwack, distance-attenuated + low-passed
 *   boneHit(power)                0..1 crack/crunch layer; play it together with a flesh sound
 *   bloodSpurt(intensity)         0..1 short pressurized spray + splatter
 *   bloodDrip()                   single tiny drip, very quiet, cheap (2 nodes)
 *   enemyPain(intensity)          0..1 male grunt/cry from glottal pulse + formants, varied
 *   enemyDeath()                  ~1.2-1.7 s dying groan with throat gurgle
 *   bodyFall()                    body collapsing onto dirt with gear rattle (~0.8 s)
 *   kickImpact(power)             0..1 boot driven into a body: deep thump, cloth slap, gear jolt
 *   blockClang(power)             0..1 steel-on-steel parry clang + scrape
 *
 *   Spatial: audio.at(worldPos, { voice }) returns the same API with the next call placed in the world
 *   (HRTF panning, distance roll-off, air absorption, speed-of-sound delay, more reverb further away).
 *   Calls without at() are the player's own sounds (close, centred).
 *   setListener(pos, forward, up)  every frame, from the camera
 *   makeVoice()                    a per-person voice (pitch, vocal-tract size, breathiness, roughness)
 *   enemyStep(intensity)           an enemy footstep (use with at())
 *   arrowWhiz(speed, closeness)    an arrow passing the listener (use with at())
 *   bloodSplat(size)               blood hitting a body / the ground
 *
 * Graph: voices -> world bus (low-health low-pass) -> master gain -> glue compressor -> limiter -> destination,
 * plus a shared reverb send (generated outdoor impulse, frequency-dependent decay) that returns into the world bus.
 * Loud hits briefly duck the ambience.
 *
 * Voice budget: every placed sound builds its own little graph, and a big battle asks for 50+ a second (footsteps,
 * blood, swings...). That much overloads the audio thread and the output drops out. So placed sounds are culled by
 * how much they matter (TIER): minor ones only nearby, each kind capped per second, and the less important ones
 * skipped while many are already playing. HRTF panning (costly) only for close sounds; equal-power further out.
 */

const clamp01 = (v) => {
  v = +v;
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
};
const rand = (a, b) => a + Math.random() * (b - a);
const vary = (v, amt) => v * (1 + (Math.random() * 2 - 1) * amt);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
const EPS = 0.0001;

// Voice profiles: pitch multiplier, vocal-tract scale (formant shift), breathiness, roughness.
const PLAYER_VOICE = { f0: 1, tract: 1, breath: 1, rough: 0.8 };
export function makeVoice() {
  return { f0: rand(0.82, 1.22), tract: rand(0.92, 1.08), breath: rand(0.75, 1.3), rough: rand(0.5, 1.4) };
}

export function createAudio() {
  let ctx = null;
  let master = null; // GainNode (master volume)
  let world = null; // sum of sfx + ambience, passes the low-blood low-pass
  let bloodLP = null;
  let rvIn = null; // reverb send input
  let heartBus = null;
  let shaperCurve = null;
  let glottal = null; // PeriodicWave for voices
  let glottalPressed = null; // brighter source for strained voices
  const buf = {}; // white, pink, brown, pluck
  let masterVol = 0.8;

  let draw = null; // active bow draw loop
  let ambienceWanted = false;
  let amb = null;
  let chirpTimer = null;

  let src = null;      // world position (+ voice) of the sound being built, set through at()
  let wanted = false;  // unlocked once: keep the context running (the browser may suspend it, e.g. on a device change)
  let resumeT = 0;
  let pendingSrc = null;
  const lis = { x: 0, y: 0, z: 0 };
  let ambDuck = null;   // ambience gain, ducked under loud hits

  let bloodLevel = 0;
  let bloodApplied = -1;
  let nextBeat = 0;

  // ---------------------------------------------------------------- setup

  function makeNoise(kind, seconds) {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    if (kind === 'white') {
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    } else if (kind === 'pink') {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
    } else {
      let last = 0;
      for (let i = 0; i < n; i++) {
        const w = Math.random() * 2 - 1;
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      }
    }
    return b;
  }

  // Karplus-Strong plucked string, rendered once (bow string twang).
  function makePluck(freq, seconds) {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    const N = Math.max(2, Math.round(sr / freq));
    const ring = new Float32Array(N);
    for (let i = 0; i < N; i++) ring[i] = Math.random() * 2 - 1;
    let idx = 0;
    let peak = 0;
    for (let i = 0; i < n; i++) {
      const a = ring[idx];
      const nb = ring[(idx + 1) % N];
      ring[idx] = (a + nb) * 0.5 * 0.993;
      d[i] = a;
      if (Math.abs(a) > peak) peak = Math.abs(a);
      idx = (idx + 1) % N;
    }
    const fade = Math.floor(sr * 0.05);
    for (let i = 0; i < n; i++) {
      d[i] /= peak || 1;
      if (i > n - fade) d[i] *= (n - i) / fade;
    }
    return b;
  }

  // Sparse random impulses (tearing, crunching, dirt, splatter): far less synthetic than jittered noise gain.
  // density: impulses per second.
  function makeCrackle(seconds, density) {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const b = ctx.createBuffer(1, n, sr);
    const d = b.getChannelData(0);
    const p = density / sr;
    for (let i = 0; i < n; i++) {
      if (Math.random() < p) {
        const a = (Math.random() < 0.5 ? -1 : 1) * Math.pow(Math.random(), 2.2);
        const len = 2 + ((Math.random() * 10) | 0);
        for (let k = 0; k < len && i + k < n; k++) d[i + k] += a * (1 - k / len) * (k % 2 ? -0.6 : 1);
      }
    }
    return b;
  }

  // Outdoor clearing among trees: ground slap + scattered tree/rock reflections, then a diffuse tail whose highs
  // die faster than its lows (three bands with their own decay), decorrelated left/right.
  function makeImpulse(seconds) {
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * seconds);
    const b = ctx.createBuffer(2, n, sr);
    const bands = [
      { c: 0.04, t60: seconds * 0.95, g: 0.9 },  // lows: long
      { c: 0.25, t60: seconds * 0.6, g: 0.7 },   // mids
      { c: 0.8, t60: seconds * 0.28, g: 0.45 },  // highs: short (air + foliage absorb them)
    ];
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      const pre = Math.floor(sr * rand(0.008, 0.014));
      for (const band of bands) {
        let lp = 0, lp2 = 0;
        const k = -6.91 / (band.t60 * sr);
        for (let i = pre; i < n; i++) {
          const w = Math.random() * 2 - 1;
          lp += (w - lp) * band.c;
          lp2 += (lp - lp2) * band.c;
          const sig = band.c > 0.5 ? w - lp2 : band.c < 0.1 ? lp2 * 4 : lp - lp2 * 0.5;
          // soft onset: the diffuse field builds up over ~60 ms
          const build = Math.min(1, (i - pre) / (sr * 0.06));
          d[i] += sig * band.g * Math.exp(k * (i - pre)) * build;
        }
      }
      // ground reflection and a handful of discrete echoes off trunks and rocks
      d[Math.floor(sr * rand(0.004, 0.007))] += 0.7;
      for (let e = 0; e < 14; e++) {
        const at = Math.floor(sr * rand(0.02, 0.16));
        if (at < n) d[at] += rand(-0.45, 0.45) * Math.exp(-at / (sr * 0.12));
      }
    }
    let peak = 0;
    for (let ch = 0; ch < 2; ch++) for (const v of b.getChannelData(ch)) peak = Math.max(peak, Math.abs(v));
    for (let ch = 0; ch < 2; ch++) { const d = b.getChannelData(ch); for (let i = 0; i < n; i++) d[i] /= peak; }
    return b;
  }

  function makeShaperCurve() {
    const n = 1024;
    const c = new Float32Array(n);
    const k = 6;
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      c[i] = ((1 + k) * x) / (1 + k * Math.abs(x)) * 0.6;
    }
    return c;
  }

  function build() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();

    // glue compressor (slow-ish attack keeps transients punchy), then a brick-wall-ish limiter
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 8;
    comp.ratio.value = 3;
    comp.attack.value = 0.012;
    comp.release.value = 0.22;
    const makeup = ctx.createGain();
    makeup.gain.value = 1.5;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.08;

    master = ctx.createGain();
    master.gain.value = masterVol;
    master.connect(comp);
    comp.connect(makeup);
    makeup.connect(limiter);
    limiter.connect(ctx.destination);

    bloodLP = ctx.createBiquadFilter();
    bloodLP.type = 'lowpass';
    bloodLP.frequency.value = 20000;
    bloodLP.Q.value = 0.5;
    bloodLP.connect(master);

    world = ctx.createGain();
    world.gain.value = 0.9;
    world.connect(bloodLP);

    buf.white = makeNoise('white', 3);
    buf.pink = makeNoise('pink', 3);
    buf.brown = makeNoise('brown', 3);
    buf.pluck = makePluck(108, 0.8);
    buf.crackle = makeCrackle(3, 900);     // dense: tearing, crunch
    buf.sparse = makeCrackle(3, 140);      // sparse: dirt, splatter, gear
    shaperCurve = makeShaperCurve();
    // Glottal-like source: all harmonics, steep spectral tilt (softer than a raw sawtooth).
    const H = 48;
    const re = new Float32Array(H);
    const im = new Float32Array(H);
    for (let n = 1; n < H; n++) im[n] = 1 / Math.pow(n, 1.35);
    glottal = ctx.createPeriodicWave(re, im);
    const im2 = new Float32Array(H);
    for (let n = 1; n < H; n++) im2[n] = 1 / Math.pow(n, 1.0);
    glottalPressed = ctx.createPeriodicWave(re, im2);

    rvIn = ctx.createGain();
    const rvHP = ctx.createBiquadFilter();
    rvHP.type = 'highpass';
    rvHP.frequency.value = 220;
    const conv = ctx.createConvolver();
    conv.buffer = makeImpulse(2.1);
    const rvOut = ctx.createGain();
    rvOut.gain.value = 0.32;
    rvIn.connect(rvHP);
    rvHP.connect(conv);
    conv.connect(rvOut);
    rvOut.connect(world);
    if (ctx.listener.forwardX) {
      ctx.listener.forwardX.value = 0; ctx.listener.forwardY.value = 0; ctx.listener.forwardZ.value = -1;
    }

    heartBus = ctx.createBiquadFilter();
    heartBus.type = 'lowpass';
    heartBus.frequency.value = 160;
    heartBus.connect(master);
    return true;
  }

  // ---------------------------------------------------------------- primitives

  const ready = () => !!ctx && ctx.state === 'running';
  const now = () => ctx.currentTime + 0.005;

  function noiseSrc(type, t, dur, rate = 1) {
    const b = buf[type] || buf.white;
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(t, Math.random() * (b.duration - 0.05));
    if (dur != null) s.stop(t + dur + 0.05);
    return s;
  }

  function bq(type, f, q, t) {
    const b = ctx.createBiquadFilter();
    b.type = type;
    b.frequency.setValueAtTime(f, t);
    if (q != null) b.Q.setValueAtTime(q, t);
    return b;
  }

  function envGain(t, a, peak, d) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(Math.max(peak, EPS * 2), t + a);
    g.gain.exponentialRampToValueAtTime(EPS, t + a + d);
    return g;
  }

  function shaper() {
    const w = ctx.createWaveShaper();
    w.curve = shaperCurve;
    return w;
  }

  // Per-sound output bus: gain -> optional low-pass -> optional pan -> world + reverb send.
  // Inside at(): HRTF-panned at the source's world position instead, with distance cues.
  function vbus({ gain = 1, lp = 0, pan = 0, panTo = null, t = 0, dur = 0, wet = 0.12 } = {}) {
    const input = ctx.createGain();
    input.gain.value = gain;
    let node = input;
    if (lp > 0) {
      const f = bq('lowpass', lp, 0.7, t || ctx.currentTime);
      node.connect(f);
      node = f;
    }
    if (src) { spatialTail(node, wet); return input; }
    if (ctx.createStereoPanner && (pan || panTo != null)) {
      const p = ctx.createStereoPanner();
      p.pan.setValueAtTime(pan, t || ctx.currentTime);
      if (panTo != null) p.pan.linearRampToValueAtTime(panTo, (t || ctx.currentTime) + dur);
      node.connect(p);
      node = p;
    }
    node.connect(world);
    if (wet > 0) {
      const s = ctx.createGain();
      s.gain.value = wet;
      node.connect(s);
      s.connect(rvIn);
    }
    return input;
  }

  function srcDistance() {
    return src ? Math.hypot(src.x - lis.x, src.y - lis.y, src.z - lis.z) : 0;
  }
  // Direct path: speed-of-sound delay -> air absorption -> HRTF panner (inverse-distance roll-off).
  // Reverb send is taken before the roll-off, so far sounds are relatively wetter (a strong distance cue).
  function spatialTail(node, wet) {
    const t = ctx.currentTime;
    const dist = srcDistance();
    let head = node;
    if (dist > 3) {
      const dl = ctx.createDelay(1);
      dl.delayTime.value = Math.min(0.9, dist / 343);
      node.connect(dl);
      head = dl;
    }
    const air = bq('lowpass', Math.max(1200, 20000 * Math.exp(-dist / 45)), 0.5, t);
    head.connect(air);
    const pn = ctx.createPanner();
    pn.panningModel = dist < 10 ? 'HRTF' : 'equalpower'; // HRTF is the costly part: only where it's heard
    pn.distanceModel = 'inverse';
    pn.refDistance = 2.5;
    pn.rolloffFactor = 1.15;
    pn.maxDistance = 400;
    if (pn.positionX) { pn.positionX.value = src.x; pn.positionY.value = src.y; pn.positionZ.value = src.z; }
    else pn.setPosition(src.x, src.y, src.z);
    air.connect(pn);
    pn.connect(world);
    const s = ctx.createGain();
    s.gain.value = Math.min(0.9, wet * (1 + dist / 6) / (1 + dist / 25));
    air.connect(s);
    s.connect(rvIn);
  }

  // Loud events push the ambience down for a moment.
  function duck(amount) {
    if (!ambDuck) return;
    const t = ctx.currentTime, g = ambDuck.gain;
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(t); else { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); }
    g.linearRampToValueAtTime(Math.max(0.25, 1 - amount), t + 0.02);
    g.setTargetAtTime(1, t + 0.15, 0.6);
  }

  // Sparse impulse train (crackle buffer) through a filter: tearing, gristle, dirt, splatter.
  function crackle(dest, { t, dense = true, f = 2000, to = 0, q = 1.2, ftype = 'bandpass', dur = 0.1, peak = 0.5, rate = 1, a = 0.002 }) {
    const s = ctx.createBufferSource();
    s.buffer = dense ? buf.crackle : buf.sparse;
    s.loop = true;
    s.playbackRate.value = rate * vary(1, 0.08);
    s.start(t, Math.random() * (s.buffer.duration - dur - 0.1));
    s.stop(t + dur + 0.05);
    const b = bq(ftype, f, q, t);
    if (to) b.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setTargetAtTime(0, t + a, dur / 3);
    s.connect(b); b.connect(g); g.connect(dest);
  }

  // Modal resonator bank: a short excitation through very high-Q band-passes, one per vibration mode.
  // modes: [[freq, t60 seconds, gain]]. This rings like struck steel far more convincingly than sine partials:
  // the attack carries real noise, each mode decays on its own, and near-coincident modes beat.
  function ring(dest, t, modes, { exc = 0.0015, excType = 'white', bright = 1, peak = 1 } = {}) {
    const sr = ctx.sampleRate;
    const s = noiseSrc(excType, t, exc + 0.01);
    const eg = ctx.createGain();
    eg.gain.setValueAtTime(0, t);
    eg.gain.linearRampToValueAtTime(1, t + 0.0002);
    eg.gain.exponentialRampToValueAtTime(EPS, t + exc);
    s.connect(eg);
    for (const [f, t60, g] of modes) {
      if (f > sr * 0.45) continue;
      const q = Math.min(3000, (t60 * Math.PI * f) / 6.91);
      const b = bq('bandpass', f, q, t);
      const gg = ctx.createGain();
      // a narrow band passes only a sliver of a short excitation (~ 2*pi*f/(Q*sr) per coherent sample):
      // scale back up so each mode rings at roughly amplitude g
      gg.gain.value = (8 * peak * g * q * sr) / (2 * Math.PI * f * Math.sqrt(exc * sr)) * (f > 3000 ? bright : 1); // 8: measured, the decaying burst is shorter than exc
      eg.connect(b); b.connect(gg); gg.connect(dest);
    }
  }

  // Filtered noise burst. filters: [{type, f, q, to, dt}]
  function nz(dest, { t, type = 'white', rate = 1, filters = [], a = 0.002, peak = 0.5, d = 0.1, grit = false }) {
    const src = noiseSrc(type, t, a + d + 0.02, rate * vary(1, 0.04));
    let node = src;
    for (const fd of filters) {
      const f = bq(fd.type, fd.f, fd.q, t);
      if (fd.to) f.frequency.exponentialRampToValueAtTime(fd.to, t + (fd.dt != null ? fd.dt : a + d));
      node.connect(f);
      node = f;
    }
    if (grit) {
      const w = shaper();
      node.connect(w);
      node = w;
    }
    const g = envGain(t, a, peak, d);
    node.connect(g);
    g.connect(dest);
    return g;
  }

  // Oscillator with pitch glide and AD envelope.
  function tone(dest, { t, type = 'sine', f, to = 0, dt = 0.1, a = 0.003, peak = 0.5, d = 0.15 }) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + dt);
    const g = envGain(t, a, peak, d);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + a + d + 0.05);
    return o;
  }

  // Short excitation through parallel resonant band-passes (wood knocks).
  function modal(dest, t, freqs, q, peak, exc = 0.006) {
    const src = noiseSrc('white', t, exc + 0.01);
    const eg = envGain(t, 0.0005, 1, exc);
    src.connect(eg);
    freqs.forEach((f, i) => {
      const b = bq('bandpass', vary(f, 0.04), q, t);
      const g = ctx.createGain();
      g.gain.value = (peak * q * 0.25) / (1 + i * 0.8);
      eg.connect(b);
      b.connect(g);
      g.connect(dest);
    });
  }

  // Tiny crackly grains (straw, dirt, splatter).
  function grains(dest, t, count, span, fLo, fHi, peakLo, peakHi) {
    for (let k = 0; k < count; k++) {
      const off = Math.random() * span;
      nz(dest, {
        t: t + off,
        filters: [{ type: 'bandpass', f: rand(fLo, fHi), q: rand(1.2, 3) }],
        a: 0.0008,
        peak: rand(peakLo, peakHi) * (1 - (off / (span || 1)) * 0.5),
        d: rand(0.006, 0.022),
      });
    }
  }

  function thud(dest, t, peak, f = 85, d = 0.16) {
    tone(dest, { t, f: vary(f, 0.1), to: f * 0.45, dt: d * 0.8, a: 0.003, peak, d });
    nz(dest, { t, type: 'brown', filters: [{ type: 'lowpass', f: vary(260, 0.15), q: 0.8 }], a: 0.002, peak: peak * 1.1, d: d * 0.75 });
  }

  // Inharmonic metallic partials (clangs, rings).
  function metal(dest, t, f0, ratios, peak, decay) {
    ratios.forEach((r, i) => {
      const f = f0 * r * vary(1, 0.01);
      if (f > 16000) return;
      tone(dest, { t, f, a: 0.001, peak: peak / (1 + i * 0.45), d: decay / (1 + i * 0.6) });
    });
  }

  function fleshImpact(dest, t, p, big) {
    // weight: a body taking the blow (sub thump with a quick pitch drop)
    tone(dest, { t, f: vary(78, 0.1), to: 42, dt: 0.09, a: 0.002, peak: 0.75 + 0.25 * p, d: 0.2 + 0.08 * p });
    nz(dest, { t, type: 'brown', filters: [{ type: 'lowpass', f: vary(240, 0.15), q: 0.9 }], a: 0.002, peak: 0.9, d: 0.14 });
    // meat slap: fast, saturated mid burst
    nz(dest, { t, type: 'pink', filters: [{ type: 'bandpass', f: vary(950, 0.25), q: 0.9 }], a: 0.0008, peak: 0.55 + 0.3 * p, d: rand(0.04, 0.07), grit: true });
    // wet squish: impulse train through a resonant low-pass closing down
    crackle(dest, { t: t + 0.003, ftype: 'lowpass', f: vary(2800, 0.2), to: vary(380, 0.2), q: rand(5, 8), dur: rand(0.16, 0.24), peak: 0.5 + 0.25 * p });
    drops(dest, t + 0.03, big ? 4 + ((Math.random() * 3) | 0) : 2, 0.25);
    // spatter landing around
    crackle(dest, { t: t + 0.05, dense: false, ftype: 'highpass', f: 1400, q: 0.6, dur: big ? 0.35 : 0.2, peak: 0.25 });
  }

  // ---------------------------------------------------------------- sounds

  // A foot planting in grass over packed dirt: heel strike (felt thump + grit), the roll onto the toe,
  // grass brushing the boot, and on hard running a jingle of gear.
  function stepSound(v, t, i) {
    tone(v, { t, f: vary(75, 0.12), to: 45, dt: 0.04, a: 0.002, peak: 0.35 + 0.3 * i, d: 0.07 + 0.04 * i });
    crackle(v, { t, dense: false, f: rand(1300, 2400), q: 0.8, dur: 0.05 + 0.04 * i, peak: 0.35 + 0.3 * i, rate: 3 });
    nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: rand(500, 800), q: 0.9 }], a: 0.002, peak: 0.2 + 0.25 * i, d: 0.04 });
    const tt = t + rand(0.05, 0.09) * (1.1 - i * 0.5);
    crackle(v, { t: tt, dense: false, f: rand(1800, 3200), q: 0.9, dur: 0.04, peak: 0.18 + 0.2 * i, rate: 3 });
    nz(v, { t: t + 0.01, type: 'white', filters: [{ type: 'highpass', f: rand(3500, 5000), q: 0.6 }], a: 0.015, peak: 0.05 + 0.08 * i, d: 0.08 });
    if (i > 0.7 && Math.random() < 0.6) ring(v, t + rand(0.02, 0.05), [[rand(3200, 3800), 0.08, 0.05], [rand(5100, 5600), 0.06, 0.04]], { exc: 0.001 });
  }
  function footstep(intensity) {
    if (!ready()) return;
    const i = clamp01(intensity == null ? 0.5 : intensity);
    const t = now();
    const v = vbus({ gain: 0.28 + 0.5 * i, wet: 0.04, pan: rand(-0.12, 0.12), lp: 7000 + 9000 * i, t });
    stepSound(v, t, i);
  }

  function roll() {
    if (!ready()) return;
    const t = now();
    const v = vbus({ gain: 0.85, wet: 0.1, pan: rand(-0.15, 0.15), t });
    // cloth rustle with irregular amplitude
    const rs = noiseSrc('pink', t, 0.68, vary(1, 0.05));
    const rbp = bq('bandpass', rand(1900, 2600), 0.6, t);
    const rhp = bq('highpass', 600, 0.7, t);
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0, t);
    for (let k = 1; k <= 11; k++) {
      const shape = Math.sin((Math.PI * k) / 12);
      rg.gain.linearRampToValueAtTime(rand(0.06, 0.32) * shape, t + k * 0.052);
    }
    rg.gain.linearRampToValueAtTime(0, t + 0.66);
    rs.connect(rbp);
    rbp.connect(rhp);
    rhp.connect(rg);
    rg.connect(v);
    // dirt scrape
    nz(v, { t: t + 0.04, type: 'pink', filters: [{ type: 'bandpass', f: 450, to: rand(800, 1100), dt: 0.4, q: 0.8 }], a: 0.08, peak: 0.35, d: 0.38 });
    // body thuds: shoulder, hip, foot plant
    thud(v, t + 0.03, 0.75, 75, 0.17);
    thud(v, t + rand(0.22, 0.3), 0.55, 68, 0.15);
    const tf = t + rand(0.46, 0.54);
    thud(v, tf, 0.35, 85, 0.09);
    grains(v, tf, 4, 0.05, 1800, 5000, 0.05, 0.14);
    // gear clatter: metal buckles + wooden bow/quiver knocks
    const nTicks = 3 + ((Math.random() * 3) | 0);
    for (let k = 0; k < nTicks; k++) {
      const tk = t + rand(0.06, 0.5);
      const src = noiseSrc('white', tk, 0.01);
      const b = bq('bandpass', rand(2600, 6200), rand(12, 25), tk);
      const g = envGain(tk, 0.0005, rand(0.6, 1.4), rand(0.03, 0.07));
      src.connect(b);
      b.connect(g);
      g.connect(v);
    }
    modal(v, t + rand(0.1, 0.35), [rand(280, 360), 820, 1450], 14, 0.25);
  }

  function swordSwing(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.6 : power);
    const t = now();
    const dur = vary(0.36 - 0.12 * p, 0.08);
    const dir = Math.random() < 0.5 ? -1 : 1;
    const v = vbus({ gain: 0.32 + 0.5 * p, wet: 0.1, pan: -0.4 * dir, panTo: 0.4 * dir, t, dur });
    // blade speed over the swing: accelerates, peaks a little past the middle, brakes
    const N = 24, pkAt = rand(0.48, 0.62);
    const speed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = i / (N - 1);
      speed[i] = x < pkAt ? Math.pow(Math.sin((x / pkAt) * Math.PI / 2), 1.6) : Math.pow(Math.cos(((x - pkAt) / (1 - pkAt)) * Math.PI / 2), 1.2);
    }
    // three points along the blade (hilt, middle, tip): the tip moves fastest, so it is higher and louder.
    // Aerodynamic noise rises steeply with speed (~v^3 here), which gives the sharp "vwip" peak.
    [[0.45, 0.35], [0.75, 0.6], [1, 1]].forEach(([r, lvl], k) => {
      const s = noiseSrc(k === 0 ? 'pink' : 'white', t, dur + 0.05, vary(1, 0.06));
      const bp = bq('bandpass', 300, 1.1 + k * 0.5, t);
      const fc = new Float32Array(N), gc = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        fc[i] = 180 + (500 + 2200 * p) * r * speed[i];
        gc[i] = EPS + lvl * Math.pow(speed[i], 3);
      }
      bp.frequency.setValueCurveAtTime(fc, t, dur);
      const g = ctx.createGain();
      g.gain.setValueCurveAtTime(gc, t, dur);
      s.connect(bp); bp.connect(g); g.connect(v);
    });
    // Aeolian whistle off the thin edge (narrow, only on fast swings)
    if (p > 0.35) {
      const s = noiseSrc('white', t, dur + 0.05);
      const bp = bq('bandpass', 1000, 22, t);
      const fc = new Float32Array(N), gc = new Float32Array(N);
      for (let i = 0; i < N; i++) { fc[i] = 900 + 2600 * p * speed[i]; gc[i] = EPS + 0.5 * p * Math.pow(speed[i], 4); }
      bp.frequency.setValueCurveAtTime(fc, t, dur);
      const g = ctx.createGain();
      g.gain.setValueCurveAtTime(gc, t, dur);
      s.connect(bp); bp.connect(g); g.connect(v);
    }
    // arm/cloth: a little rustle as the body turns into it
    crackle(v, { t, f: rand(1800, 2600), q: 0.8, dur: dur * 0.6, peak: 0.06 + 0.06 * p });
  }

  function stabCharge() {
    if (!ready()) return;
    const t = now();
    const dur = rand(0.22, 0.32);
    const v = vbus({ gain: 0.45, wet: 0.05, pan: rand(-0.1, 0.1), t });
    // leather creak: slow pulse train through resonant band-passes
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(rand(18, 26), t);
    o.frequency.linearRampToValueAtTime(rand(38, 55), t + dur);
    const b1 = bq('bandpass', rand(900, 1300), rand(5, 8), t);
    const b2 = bq('bandpass', rand(2100, 2700), 9, t);
    const hp = bq('highpass', 400, 0.7, t);
    const g = envGain(t, dur * 0.35, 0.5, dur * 0.65);
    o.connect(hp);
    hp.connect(b1);
    hp.connect(b2);
    b1.connect(g);
    b2.connect(g);
    g.connect(v);
    o.start(t);
    o.stop(t + dur + 0.05);
    // grip rustle
    nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: rand(1500, 2200), q: 0.9 }], a: 0.03, peak: 0.12, d: dur * 0.8 });
  }

  function stabThrust(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.6 : power);
    const t = now();
    const dur = vary(0.2, 0.1) - 0.04 * p;
    const v = vbus({ gain: 0.3 + 0.5 * p, wet: 0.08, pan: rand(-0.1, 0.1), t });
    const N = 16, fc = new Float32Array(N), gc = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = i / (N - 1), sp = x < 0.3 ? Math.sin((x / 0.3) * Math.PI / 2) : Math.pow(1 - (x - 0.3) / 0.7, 1.5);
      fc[i] = 600 + (2600 + 2400 * p) * sp; gc[i] = EPS + Math.pow(sp, 3);
    }
    const s = noiseSrc('white', t, dur + 0.05, vary(1, 0.06));
    const bp = bq('bandpass', 800, 2.2, t);
    bp.frequency.setValueCurveAtTime(fc, t, dur);
    const g = ctx.createGain();
    g.gain.setValueCurveAtTime(gc, t, dur);
    s.connect(bp); bp.connect(g); g.connect(v);
    // body lunging in: cloth snap + a low push of air
    crackle(v, { t, f: rand(1500, 2200), q: 0.9, dur: 0.08, peak: 0.12 + 0.1 * p });
    nz(v, { t, type: 'pink', filters: [{ type: 'lowpass', f: 380, q: 1 }], a: 0.012, peak: 0.45, d: 0.11 });
  }

  function swordHit(kind, power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.7 : power);
    const t = now();
    const k = kind === 'straw' || kind === 'wood' || kind === 'stone' ? kind : 'flesh';
    const v = vbus({ gain: 0.5 + 0.5 * p, wet: k === 'stone' ? 0.3 : 0.14, pan: rand(-0.12, 0.12), t });
    // blade bite onset
    nz(v, { t, filters: [{ type: 'bandpass', f: rand(2800, 4200), q: 1.5 }], a: 0.001, peak: k === 'straw' ? 0.15 : 0.3, d: 0.035 });

    if (k === 'flesh') {
      fleshImpact(v, t, p, p > 0.45 || Math.random() < 0.3);
    } else if (k === 'straw') {
      thud(v, t, 0.8, 105, 0.14);
      grains(v, t, 10 + ((Math.random() * 7) | 0), 0.11, 1400, 5200, 0.08, 0.3);
      nz(v, { t: t + 0.01, type: 'pink', filters: [{ type: 'bandpass', f: rand(2200, 3000), q: 0.7 }], a: 0.01, peak: 0.16, d: rand(0.2, 0.3) });
    } else if (k === 'wood') {
      const f0 = rand(170, 235);
      modal(v, t, [f0, f0 * 2.56, f0 * 4.1, f0 * 6.9], rand(18, 28), 0.9);
      tone(v, { t, f: vary(190, 0.1), to: 110, dt: 0.06, a: 0.001, peak: 0.55, d: 0.09 });
      nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 400 }], a: 0.001, peak: 0.6, d: 0.06 });
      if (p > 0.6) grains(v, t + 0.01, 5, 0.08, 2500, 6000, 0.05, 0.15); // splinters
    } else {
      // stone: clang + scrape + chip
      nz(v, { t, filters: [{ type: 'highpass', f: 2800, q: 0.7 }], a: 0.0005, peak: 0.8, d: 0.02, grit: true });
      ring(v, t, bladeModes(rand(400, 560), rand(0.7, 1.1) * (0.6 + 0.4 * p), 0.1), { exc: 0.0015, bright: 0.7 });
      ring(v, t, [[rand(1700, 2300), 0.06, 0.4], [rand(3100, 3600), 0.04, 0.3]], { exc: 0.003 }); // the stone's dull knock
      nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 500 }], a: 0.001, peak: 0.5, d: 0.07 });
      // scrape with jittery amplitude
      const sd = rand(0.12, 0.28);
      const ss = noiseSrc('white', t + 0.01, sd);
      const sb = bq('bandpass', rand(3600, 5000), 4, t);
      sb.frequency.linearRampToValueAtTime(rand(2600, 3400), t + sd);
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(0, t);
      for (let s = 0.012; s < sd; s += 0.012) sg.gain.setValueAtTime(rand(0.05, 0.3) * (1 - s / sd), t + s);
      sg.gain.setValueAtTime(0, t + sd);
      ss.connect(sb);
      sb.connect(sg);
      sg.connect(v);
      grains(v, t + 0.02, 4, 0.2, 3000, 7000, 0.03, 0.1);
    }
  }

  function stopDraw(fade) {
    if (!draw || !ctx) return;
    const d = draw;
    draw = null;
    const t = ctx.currentTime;
    const gp = d.out.gain;
    if (gp.cancelAndHoldAtTime) gp.cancelAndHoldAtTime(t);
    else {
      gp.cancelScheduledValues(t);
      gp.setValueAtTime(gp.value, t);
    }
    gp.setTargetAtTime(0, t, fade / 3);
    for (const s of d.srcs) {
      try {
        s.stop(t + fade + 0.1);
      } catch (e) {
        /* already stopped */
      }
    }
  }

  function bowDrawStart() {
    if (!ready()) return;
    stopDraw(0.03);
    const t = now();
    const out = ctx.createGain();
    out.gain.setValueAtTime(EPS, t);
    out.gain.exponentialRampToValueAtTime(1, t + 0.08);
    out.connect(vbus({ gain: 0.6, wet: 0.08, pan: rand(-0.08, 0.08), t }));

    // wood creak: jittery low-rate pulse train through resonant band-passes
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(rand(8, 11), t);
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0, t);
    for (let s = 0.06; s < 2.6; s += 0.06) {
      const prog = Math.min(1, s / 1.3);
      o.frequency.linearRampToValueAtTime((9 + 18 * prog) * rand(0.75, 1.25), t + s);
      const shape = s < 1.4 ? 0.15 + 0.6 * prog : Math.max(0.06, 0.75 - (s - 1.4) * 0.6);
      cg.gain.linearRampToValueAtTime(shape * rand(0.4, 1), t + s);
    }
    const hp = bq('highpass', 300, 0.7, t);
    const b1 = bq('bandpass', rand(620, 880), 7, t);
    const b2 = bq('bandpass', rand(1600, 1900), 10, t);
    const b2g = ctx.createGain();
    b2g.gain.value = 0.4;
    o.connect(hp);
    hp.connect(b1);
    hp.connect(b2);
    b2.connect(b2g);
    b1.connect(cg);
    b2g.connect(cg);
    cg.connect(out);

    // rising string tension
    const ns = noiseSrc('white', t, null);
    const sb = bq('bandpass', 220, 25, t);
    sb.frequency.exponentialRampToValueAtTime(rand(850, 1000), t + 1.4);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0, t);
    sg.gain.linearRampToValueAtTime(0.25, t + 0.3);
    sg.gain.linearRampToValueAtTime(0.6, t + 1.4);
    sg.gain.linearRampToValueAtTime(0.3, t + 2.4);
    ns.connect(sb);
    sb.connect(sg);
    sg.connect(out);

    // felt low strain
    const lo = ctx.createOscillator();
    lo.type = 'triangle';
    lo.frequency.setValueAtTime(55, t);
    lo.frequency.linearRampToValueAtTime(82, t + 1.4);
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.linearRampToValueAtTime(0.05, t + 1.2);
    lo.connect(lg);
    lg.connect(out);

    o.start(t);
    lo.start(t);
    // grip rustle as the hand takes the string
    nz(out, { t, type: 'pink', filters: [{ type: 'bandpass', f: 1300, q: 0.8 }], a: 0.01, peak: 0.25, d: 0.14 });

    draw = { out, srcs: [o, lo, ns] };
  }

  function bowDrawStop() {
    stopDraw(0.08);
  }

  function bowRelease(power) {
    if (!ready()) return;
    stopDraw(0.02);
    const p = clamp01(power == null ? 0.8 : power);
    const t = now();
    const v = vbus({ gain: 0.45 + 0.5 * p, wet: 0.1, t });
    // plucked string (Karplus-Strong buffer)
    const s = ctx.createBufferSource();
    s.buffer = buf.pluck;
    s.playbackRate.value = rand(0.9, 1.08) * (0.9 + 0.25 * p);
    const lp = bq('lowpass', 4500, 2, t);
    lp.frequency.exponentialRampToValueAtTime(rand(600, 800), t + 0.12);
    const g = envGain(t, 0.001, 0.75, 0.28 + 0.12 * p);
    s.connect(lp);
    lp.connect(g);
    g.connect(v);
    s.start(t);
    s.stop(t + 0.5);
    // low thrum
    tone(v, { t, f: vary(98, 0.06), to: 68, dt: 0.12, a: 0.002, peak: 0.5, d: 0.2 });
    // string snap + limb thump
    nz(v, { t, filters: [{ type: 'highpass', f: 2500 }], a: 0.0005, peak: 0.45, d: 0.01 });
    nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 220 }], a: 0.001, peak: 0.4, d: 0.06 });
    // arrow whoosh leaving
    const wv = vbus({ gain: 0.2 + 0.4 * p, wet: 0.1, pan: 0, panTo: rand(-0.2, 0.2), t, dur: 0.18 });
    nz(wv, { t: t + 0.01, filters: [{ type: 'bandpass', f: 2000, to: 4500, dt: 0.05, q: 2 }], a: 0.02, peak: 0.6, d: 0.12 });
  }

  function arrowImpact(kind, distance) {
    if (!ready()) return;
    const k = ['straw', 'wood', 'stone', 'ground', 'flesh'].includes(kind) ? kind : 'ground';
    const { v, t } = distBus(distance, 0.85);

    if (k === 'flesh') {
      arrowFleshAt(v, t, 0.6);
    } else if (k === 'straw') {
      thud(v, t, 0.6, 120, 0.1);
      grains(v, t, 7, 0.07, 1500, 5000, 0.08, 0.25);
      quiver(v, t, 0.18);
    } else if (k === 'wood') {
      const f0 = rand(260, 340);
      modal(v, t, [f0, f0 * 2.4, f0 * 3.9, f0 * 6.2], 24, 0.9);
      nz(v, { t, filters: [{ type: 'highpass', f: 2500 }], a: 0.0005, peak: 0.45, d: 0.012 });
      quiver(v, t, 0.3);
    } else if (k === 'stone') {
      nz(v, { t, filters: [{ type: 'highpass', f: 3000 }], a: 0.0003, peak: 0.8, d: 0.015, grit: true });
      metal(v, t, rand(1900, 2800), [1, 1.71, 2.62, 3.9], 0.12, 0.16);
      nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 600 }], a: 0.001, peak: 0.3, d: 0.04 });
      // shaft clattering down
      for (let c = 0; c < 3; c++) {
        const tc = t + 0.08 + c * rand(0.06, 0.12);
        modal(v, tc, [rand(700, 900), rand(1900, 2300)], 16, 0.35 / (1 + c));
      }
    } else {
      thud(v, t, 0.6, 90, 0.1);
      nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: rand(800, 1300), q: 0.9 }], a: 0.002, peak: 0.35, d: 0.06 });
      grains(v, t + 0.005, 5, 0.12, 1500, 4500, 0.04, 0.12); // dirt spray
      quiver(v, t, 0.1);
    }
  }

  // Distance-attenuated voice bus: quieter, duller, more reverberant and delayed by the speed of sound.
  function distBus(distance, gain) {
    if (src) { const t = now(); return { v: vbus({ gain, wet: 0.12, t }), t }; }
    let dist = +distance;
    if (!Number.isFinite(dist) || dist < 0) dist = 0;
    const att = 1 / (1 + dist / 10);
    const lpF = Math.max(700, 16000 * Math.exp(-dist / 18));
    const t = now() + Math.min(dist / 343, 0.35);
    const v = vbus({ gain: gain * att, lp: lpF, wet: 0.1 + Math.min(0.35, dist * 0.01), pan: rand(-0.2, 0.2), t });
    return { v, t };
  }

  // Noise through a filter with a jittery (rough, torn) amplitude.
  function roughNoise(dest, { t, type = 'white', f, to = 0, q = 1, ftype = 'bandpass', dur, peak, step = 0.012, grit = false }) {
    const s = noiseSrc(type, t, dur);
    const b = bq(ftype, f, q, t);
    if (to) b.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    for (let x = step; x < dur; x += step) {
      g.gain.linearRampToValueAtTime(peak * rand(0.15, 1) * Math.pow(1 - x / dur, 0.7), t + x);
    }
    g.gain.linearRampToValueAtTime(0, t + dur);
    s.connect(b);
    let node = b;
    if (grit) {
      const w = shaper();
      b.connect(w);
      node = w;
    }
    node.connect(g);
    g.connect(dest);
  }

  // Wet resonant low-pass sweep (squelch). Sweeping up = suction.
  function squelch(dest, t, from, to, dur, peak, q = 8) {
    nz(dest, { t, filters: [{ type: 'lowpass', f: vary(from, 0.15), to: vary(to, 0.15), dt: dur * 0.9, q: vary(q, 0.2) }], a: 0.004, peak, d: dur });
  }

  // Liquid drops: each a tiny rising "plip" (the little air cavity a drop punches rings upward in pitch).
  function drops(dest, t, n, span) {
    for (let k = 0; k < n; k++) {
      const f = rand(380, 950);
      tone(dest, { t: t + Math.random() * span, f, to: f * rand(1.5, 2.3), dt: rand(0.012, 0.03), a: 0.001, peak: rand(0.04, 0.12), d: rand(0.02, 0.04) });
    }
  }

  function bubbles(dest, t, n, span, up = false) {
    for (let k = 0; k < n; k++) {
      const lo = rand(80, 180);
      const hi = rand(320, 800);
      tone(dest, {
        t: t + Math.random() * span,
        f: up ? lo : hi,
        to: up ? hi : lo,
        dt: rand(0.02, 0.05),
        a: 0.002,
        peak: rand(0.05, 0.16),
        d: rand(0.03, 0.06),
      });
    }
  }

  function arrowFleshAt(v, t, p) {
    // sharp head entering: tight click + saturated slap
    nz(v, { t, filters: [{ type: 'highpass', f: 2600, q: 0.7 }], a: 0.0004, peak: 0.6, d: 0.012, grit: true });
    nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: vary(1400, 0.2), q: 1.1 }], a: 0.001, peak: 0.5 + 0.3 * p, d: rand(0.04, 0.06), grit: true });
    thud(v, t, 0.55 + 0.35 * p, 90, 0.16);
    squelch(v, t + 0.006, 2200, 320, rand(0.12, 0.18), 0.22 + 0.15 * p);
    bubbles(v, t + 0.02, 1 + ((Math.random() * 2) | 0), 0.12);
    quiver(v, t, 0.07);
  }

  // Formant voice: glottal pulse + breath through vowel formants, with jitter, contour and optional fry/gurgle.
  const VOWELS = {
    a: [730, 1090, 2440],
    u: [640, 1190, 2390], // "uh"
    o: [570, 840, 2410],
    e: [530, 1840, 2480],
    oo: [380, 900, 2300],
  };
  // Formant voice: glottal pulses + breath through five vowel formants with realistic bandwidths, pitch jitter,
  // slow vibrato, and (when strained) a pressed glottal source, subharmonic roughness and saturation.
  // A per-person profile (src.voice, from makeVoice) keeps each fighter's voice his own.
  function voice(dest, t, { f0 = 115, dur = 0.4, contour = [[0, 0.9], [0.2, 1.12], [1, 0.72]], from = 'a', to = 'u', breath = 0.5, strain = 0, fry = 0, gurgle = 0, peak = 0.5 }) {
    const pv = src?.voice ?? PLAYER_VOICE;
    f0 *= pv.f0;
    breath = Math.min(0.9, breath * pv.breath);
    const rough = Math.min(1, strain * pv.rough);
    const end = t + dur;
    const o = ctx.createOscillator();
    o.setPeriodicWave(strain > 0.55 ? glottalPressed : glottal);
    // pitch contour + jitter + vibrato
    o.frequency.setValueAtTime(f0 * contour[0][1], t);
    let ci = 1;
    const vibR = rand(4.5, 6.5), vibD = 0.012 + 0.02 * strain;
    for (let x = 0.025; x < dur; x += 0.025) {
      while (ci < contour.length - 1 && contour[ci][0] * dur < x) ci++;
      const [x0, m0] = contour[ci - 1];
      const [x1, m1] = contour[ci];
      const fr = Math.min(1, Math.max(0, (x / dur - x0) / (x1 - x0 || 1)));
      let m = m0 + (m1 - m0) * fr;
      if (fry > 0 && x > dur * (1 - fry)) m *= 0.55; // drop into vocal fry
      m *= 1 + vibD * Math.sin(x * vibR * Math.PI * 2) * Math.min(1, x / 0.15);
      o.frequency.linearRampToValueAtTime(f0 * m * rand(0.975, 1.025), t + x);
    }
    // amplitude shimmer (and fry/gurgle flutter)
    const shim = ctx.createGain();
    shim.gain.setValueAtTime(1, t);
    const flutterFrom = fry > 0 ? dur * (1 - fry) : dur;
    for (let x = 0.02; x < dur; x += 0.02) {
      let a = rand(0.82, 1);
      if (x > flutterFrom) a *= Math.random() < 0.5 ? rand(0.1, 0.4) : 1;
      if (gurgle > 0 && x > dur * 0.3) a *= Math.random() < gurgle ? rand(0.05, 0.4) : 1;
      shim.gain.linearRampToValueAtTime(a, t + x);
    }
    const og = ctx.createGain();
    og.gain.value = 1 - breath * 0.55;
    o.connect(og);
    // roughness: amplitude modulation at half the pitch (period doubling, a harsh strained voice)
    if (rough > 0.15) {
      const am = ctx.createGain();
      am.gain.value = 1 - rough * 0.5;
      const sub = ctx.createOscillator();
      sub.frequency.value = f0 * 0.5 * rand(0.98, 1.02);
      const sg = ctx.createGain();
      sg.gain.value = rough * 0.5;
      sub.connect(sg); sg.connect(am.gain);
      og.connect(am); am.connect(shim);
      sub.start(t); sub.stop(end + 0.05);
    } else og.connect(shim);
    const br = noiseSrc('pink', t, dur + 0.05, vary(1, 0.05));
    const bg = ctx.createGain();
    bg.gain.value = breath * 1.5;
    br.connect(bg);
    bg.connect(shim);
    let head = shim;
    if (strain > 0) {
      const pre = ctx.createGain();
      pre.gain.value = 1 + strain * 3;
      const w = shaper();
      shim.connect(pre);
      pre.connect(w);
      head = w;
    }
    const sum = ctx.createGain();
    const A = VOWELS[from] || VOWELS.a;
    const B = VOWELS[to] || VOWELS.u;
    const fs = pv.tract * vary(1, 0.02);
    // F1..F3 move with the vowel; F4/F5 are fixed by the speaker's head size (they give a voice its "presence")
    const formants = [[A[0], B[0], 90, 1], [A[1], B[1], 110, 0.55], [A[2], B[2], 150, 0.28], [3300, 3300, 220, 0.12], [3900, 3900, 260, 0.07]];
    formants.forEach(([fa, fb, bw, gg]) => {
      const b = bq('bandpass', fa * fs, (fa * fs) / bw, t);
      b.frequency.linearRampToValueAtTime(fb * fs, end);
      const g = ctx.createGain();
      g.gain.value = gg * 2.6 * Math.sqrt((fa * fs) / bw) / 2.8;
      head.connect(b);
      b.connect(g);
      g.connect(sum);
    });
    const lp = bq('lowpass', 4800, 0.7, t);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(peak, t + Math.min(0.025, dur * 0.1));
    env.gain.linearRampToValueAtTime(peak * 0.8, t + dur * 0.6);
    env.gain.exponentialRampToValueAtTime(EPS, end);
    sum.connect(lp);
    lp.connect(env);
    env.connect(dest);
    o.start(t);
    o.stop(end + 0.05);
  }

  function fleshSlash(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.7 : power);
    const t = now();
    const dir = Math.random() < 0.5 ? -1 : 1;
    const v = vbus({ gain: 0.6 + 0.4 * p, wet: 0.1, pan: -0.15 * dir, panTo: 0.15 * dir, t, dur: 0.2 });
    duck(0.35 * p);
    // the edge biting in: short bright hiss
    nz(v, { t, filters: [{ type: 'bandpass', f: vary(4200, 0.15), to: vary(1800, 0.15), dt: 0.06, q: 2 }], a: 0.0008, peak: 0.3 + 0.2 * p, d: 0.06 });
    // cloth tearing: dense impulse train through the fabric band
    crackle(v, { t: t + 0.002, f: rand(1700, 2600), q: 1, dur: rand(0.07, 0.11), peak: 0.55, rate: 1.2 });
    // skin and muscle parting: gritty crackle sliding down through a resonant band
    crackle(v, { t: t + 0.008, f: rand(1500, 2000), to: rand(420, 600), q: 2.2, dur: 0.12 + 0.1 * p, peak: 0.6 + 0.3 * p });
    // gristle
    crackle(v, { t: t + 0.01, f: rand(700, 1100), q: 1.5, dur: 0.06 + 0.05 * p, peak: 0.45 * p, rate: 0.6 });
    fleshImpact(v, t, p, p > 0.4);
  }

  function fleshStab(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.7 : power);
    const t = now();
    const v = vbus({ gain: 0.6 + 0.4 * p, wet: 0.09, pan: rand(-0.1, 0.1), t });
    duck(0.4 * p);
    // the point punches through cloth and skin
    nz(v, { t, filters: [{ type: 'bandpass', f: rand(2500, 3500), q: 2 }], a: 0.0004, peak: 0.45, d: 0.015, grit: true });
    crackle(v, { t, f: rand(1600, 2200), q: 1.4, dur: 0.035, peak: 0.5 });
    nz(v, { t: t + 0.004, type: 'pink', filters: [{ type: 'bandpass', f: vary(600, 0.2), q: 1.2 }], a: 0.0015, peak: 0.8, d: 0.07, grit: true });
    tone(v, { t: t + 0.004, f: vary(70, 0.1), to: 38, dt: 0.12, a: 0.003, peak: 0.85 + 0.15 * p, d: 0.3 });
    // the blade driving in: deep wet squelch + tissue grinding along the steel
    crackle(v, { t: t + 0.01, ftype: 'lowpass', f: 1900, to: 200, q: 9, dur: 0.24 + 0.08 * p, peak: 0.7 + 0.2 * p });
    crackle(v, { t: t + 0.02, f: rand(500, 800), q: 2.5, dur: 0.14, peak: 0.55, rate: 0.7 });
    drops(v, t + 0.04, 3 + ((Math.random() * 3) | 0), 0.2);
    // withdrawal: suction (resonance opening upward) + sputter
    const tw = t + rand(0.28, 0.4);
    crackle(v, { t: tw, ftype: 'lowpass', f: 240, to: 1700, q: 10, dur: rand(0.16, 0.22), peak: 0.45 + 0.15 * p });
    drops(v, tw + 0.03, 2 + ((Math.random() * 2) | 0), 0.15);
  }

  function arrowFlesh(power, distance) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.7 : power);
    const { v, t } = distBus(distance, 0.6 + 0.4 * p);
    arrowFleshAt(v, t, p);
  }

  function boneHit(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.7 : power);
    const t = now();
    const v = vbus({ gain: 0.55 + 0.45 * p, wet: 0.09, pan: rand(-0.1, 0.1), t });
    duck(0.3 * p);
    // the crack: a hard transient, then bone's short, dull ring
    nz(v, { t, filters: [{ type: 'highpass', f: rand(1800, 2600), q: 0.8 }], a: 0.0002, peak: 0.9, d: 0.012, grit: true });
    ring(v, t, [[rand(380, 480), 0.07, 0.5], [rand(1000, 1200), 0.05, 0.4], [rand(1900, 2300), 0.035, 0.3], [rand(3100, 3500), 0.025, 0.2]], { exc: 0.002 });
    // splintering: dense crackle, gritty, through a low-mid band
    crackle(v, { t: t + 0.002, f: rand(1400, 2200), q: 0.9, dur: 0.05 + 0.05 * p, peak: 0.8, rate: 1.6 });
    crackle(v, { t: t + 0.006, ftype: 'lowpass', f: 900, q: 1.5, dur: 0.07 + 0.06 * p, peak: 0.9, rate: 0.8 });
    tone(v, { t, f: vary(150, 0.1), to: 60, dt: 0.06, a: 0.001, peak: 0.45, d: 0.09 });
  }

  function bloodSpurt(intensity) {
    if (!ready()) return;
    const i = clamp01(intensity == null ? 0.6 : intensity);
    const t = now();
    const dur = 0.2 + 0.35 * i * rand(0.8, 1.2);
    const v = vbus({ gain: 0.3 + 0.5 * i, wet: 0.07, pan: rand(-0.25, 0.25), t });
    // pressurised jet: hiss pulsing with the heartbeat's pressure, narrowing as it weakens
    const s = noiseSrc('white', t, dur);
    const b = bq('bandpass', rand(2800, 3800), 1.1, t);
    b.frequency.exponentialRampToValueAtTime(rand(1500, 2000), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    const pulse = rand(0.07, 0.11);
    for (let x = 0.01; x < dur; x += 0.01) {
      const ph = (x % pulse) / pulse;
      g.gain.linearRampToValueAtTime(rand(0.6, 1) * (1 - 0.7 * ph) * Math.pow(1 - x / dur, 0.6) * 0.35, t + x);
    }
    g.gain.linearRampToValueAtTime(0, t + dur);
    s.connect(b); b.connect(g); g.connect(v);
    // wet sputter at the wound, then the spray pattering down on cloth and dirt
    crackle(v, { t, ftype: 'lowpass', f: 1600, to: 500, q: 6, dur: dur * 0.8, peak: 0.25 + 0.15 * i });
    crackle(v, { t: t + 0.12, dense: false, f: rand(900, 1500), q: 0.7, dur: dur + 0.3, peak: 0.35 + 0.25 * i, rate: 2 });
    drops(v, t + 0.05, 1 + Math.round(2 * i), dur);
  }

  function bloodDrip() {
    if (!ready()) return;
    const t = now();
    // one oscillator: a drop's rising "plip" (the cavity it opens rings up in pitch)
    const dest = src ? vbus({ gain: 1, wet: 0.05, t }) : world;
    const o = ctx.createOscillator();
    const f = rand(500, 900);
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f * rand(1.6, 2.2), t + 0.02);
    const g = envGain(t, 0.001, rand(0.012, 0.03), rand(0.018, 0.03));
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + 0.06);
  }

  function enemyPain(intensity) {
    if (!ready()) return;
    const i = clamp01(intensity == null ? 0.6 : intensity);
    const t = now() + rand(0, 0.04);
    const v = vbus({ gain: 0.55 + 0.4 * i, wet: 0.14, pan: rand(-0.1, 0.1), t });
    const f0 = rand(100, 120) * (1 + 0.3 * i);
    const r = Math.random();
    if (i > 0.75 && r < 0.6) {
      // scream: pitch jumps up, open vowel, pressed and rough, breaks at the end
      voice(v, t, {
        f0: f0 * rand(1.7, 2.1),
        dur: rand(0.55, 0.9),
        contour: [[0, 0.8], [0.08, 1.1], [0.5, 1.0], [0.8, 0.92], [1, 0.6]],
        from: pick(['a', 'e']), to: pick(['a', 'u']),
        breath: rand(0.3, 0.45), strain: rand(0.75, 1), fry: 0.15, peak: 0.55,
      });
    } else if (i < 0.3 && r < 0.5) {
      // whimper/moan: soft, breathy, wavering
      voice(v, t, {
        f0: f0 * rand(1.05, 1.3), dur: rand(0.4, 0.7),
        contour: [[0, 0.95], [0.3, 1.08], [0.6, 0.98], [1, 0.8]],
        from: 'oo', to: 'u', breath: rand(0.6, 0.8), strain: 0.05, peak: 0.35,
      });
    } else if (r < 0.45) {
      // short clipped grunt(s) through the teeth
      const n = i > 0.5 && Math.random() < 0.5 ? 2 : 1;
      for (let k = 0; k < n; k++) {
        voice(v, t + k * rand(0.16, 0.24), {
          f0: f0 * rand(0.92, 1.05), dur: rand(0.12, 0.2),
          contour: [[0, 1.05], [0.3, 1.1], [1, 0.75]],
          from: pick(['u', 'a']), to: 'u', breath: rand(0.45, 0.65), strain: 0.3 + 0.5 * i, peak: 0.5,
        });
      }
    } else {
      // pained cry / groan
      voice(v, t, {
        f0, dur: rand(0.3, 0.45) + 0.45 * i,
        contour: [[0, 0.85], [rand(0.12, 0.25), rand(1.1, 1.3)], [0.6, 0.95], [1, rand(0.6, 0.75)]],
        from: pick(['a', 'e', 'a']), to: pick(['u', 'o', 'a']),
        breath: rand(0.35, 0.6), strain: 0.2 + 0.6 * i, fry: rand(0.15, 0.3), peak: 0.5,
      });
    }
    // ragged breath in afterwards
    gasp(v, t + rand(0.45, 0.7) + 0.4 * i, 0.06 + 0.06 * i);
  }

  function enemyDeath() {
    if (!ready()) return;
    const t = now();
    const v = vbus({ gain: 0.85, wet: 0.16, pan: rand(-0.1, 0.1), t });
    const f0 = rand(100, 120);
    const dur = rand(1.2, 1.8);
    voice(v, t, {
      f0: f0 * 1.15, dur,
      contour: [[0, 1.0], [0.12, 1.25], [0.45, 0.9], [1, 0.55]],
      from: pick(['a', 'u']), to: 'o',
      breath: 0.55, strain: 0.55, fry: 0.4, gurgle: 0.35, peak: 0.5,
    });
    // throat filling with blood: wet resonant crackle and bubbling through the second half
    const tg = t + dur * 0.35;
    crackle(v, { t: tg, ftype: 'lowpass', f: rand(450, 650), q: 9, dur: dur * 0.6, peak: 0.45, rate: 0.5 });
    bubbles(v, tg, 6 + ((Math.random() * 4) | 0), dur * 0.65);
    // two last breaths, the second one a rattle
    gasp(v, t + dur + 0.15, 0.07);
    const tr = t + dur + rand(0.7, 1.0);
    nz(v, { t: tr, type: 'pink', filters: [{ type: 'bandpass', f: rand(800, 1100), q: 1 }], a: 0.15, peak: 0.06, d: 0.7 });
    crackle(v, { t: tr + 0.05, ftype: 'lowpass', f: 350, q: 6, dur: 0.6, peak: 0.25, rate: 0.3 });
  }

  function kickImpact(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 1 : power);
    const t = now();
    const v = vbus({ gain: 0.6 + 0.3 * p, wet: 0.08, pan: rand(-0.1, 0.1), t });
    duck(0.3 + 0.2 * p);
    // the sole lands flat on the chest: a hollow, felt thump with the wind knocked out
    tone(v, { t, f: vary(78, 0.1), to: 40, dt: 0.1, a: 0.002, peak: 1.0, d: 0.26 });
    nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 300, q: 0.9 }], a: 0.001, peak: 0.95, d: 0.14 });
    // leather and cloth slap
    nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: rand(1200, 1700), q: 1.1 }], a: 0.0008, peak: 0.55 * p, d: 0.06, grit: true });
    crackle(v, { t: t + 0.01, f: rand(1800, 2600), q: 0.7, dur: 0.18, peak: 0.3, rate: 1.2 });
    // gear jolts on the body
    for (let k = 0; k < 2; k++) {
      const tc = t + rand(0.02, 0.12);
      ring(v, tc, [[rand(2600, 3400), 0.06, 0.1], [rand(4300, 5400), 0.04, 0.07]], { exc: 0.001, peak: 0.6 });
    }
  }

  function bodyFall() {
    if (!ready()) return;
    const t = now();
    const v = vbus({ gain: 0.7, wet: 0.12, pan: rand(-0.15, 0.15), t });
    // cloth and gear shift as the body goes limp
    crackle(v, { t, f: rand(1800, 2500), q: 0.7, dur: 0.3, peak: 0.2, rate: 0.7 });
    // knees, then the torso slams down, then an arm and the head settle
    const tk = t + rand(0.08, 0.14);
    thud(v, tk, 0.5, 80, 0.12);
    const tb = tk + rand(0.2, 0.32);
    setTimeout(() => duck(0.35), Math.max(0, (tb - ctx.currentTime) * 1000));
    tone(v, { t: tb, f: vary(62, 0.1), to: 32, dt: 0.15, a: 0.003, peak: 1.0, d: 0.42 });
    nz(v, { t: tb, type: 'brown', filters: [{ type: 'lowpass', f: 180, q: 1 }], a: 0.004, peak: 1.0, d: 0.3 });
    nz(v, { t: tb, type: 'pink', filters: [{ type: 'bandpass', f: rand(700, 1100), q: 0.8 }], a: 0.003, peak: 0.45, d: 0.12, grit: true });
    crackle(v, { t: tb, dense: false, f: 2200, q: 0.6, dur: 0.25, peak: 0.5, rate: 2.5 }); // dirt
    crackle(v, { t: tb + 0.03, f: 900, to: 1600, q: 0.8, dur: 0.35, peak: 0.2, rate: 0.5 });
    thud(v, tb + rand(0.15, 0.25), 0.35, 90, 0.1);
    // gear: buckles and the sword knocking about
    const n = 3 + ((Math.random() * 3) | 0);
    for (let k = 0; k < n; k++) {
      const tc = tb + rand(-0.02, 0.4);
      ring(v, tc, [[rand(2400, 3400), 0.07, 0.12], [rand(4200, 5600), 0.05, 0.08]], { exc: 0.001, peak: 1 - (tc - tb) });
    }
    ring(v, tb + rand(0.02, 0.08), bladeModes(rand(400, 520), 0.5, 0.05), { exc: 0.002, bright: 0.5 });
  }

  // Steel on steel: both blades ring with their own bending modes (free-free bar ratios), detuned pairs beat,
  // a bright sizzle of high modes dies at once, and the edges grind for a moment as they slide apart.
  function bladeModes(f0, decay, level) {
    const R = [1, 2.756, 5.404, 8.933, 13.34, 18.64];
    const T = [1.0, 0.8, 0.55, 0.38, 0.25, 0.16];
    const G = [0.55, 1, 0.8, 0.6, 0.4, 0.25];
    const m = [];
    R.forEach((r, i) => {
      const f = f0 * r * vary(1, 0.008);
      m.push([f, T[i] * decay, G[i] * level]);
      m.push([f * rand(1.002, 1.006), T[i] * decay * 0.9, G[i] * level * 0.5]); // slight asymmetry -> beating
    });
    return m;
  }
  function blockClang(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 0.7 : power);
    const t = now();
    const v = vbus({ gain: 0.5 + 0.4 * p, wet: 0.28, pan: rand(-0.15, 0.15), t });
    duck(0.45 * p);
    // contact: hard click + edge bite
    nz(v, { t, filters: [{ type: 'highpass', f: 3500, q: 0.7 }], a: 0.0002, peak: 0.9, d: 0.012, grit: true });
    crackle(v, { t, f: rand(2500, 3500), q: 1.2, dur: 0.03, peak: 0.7 });
    const decay = rand(1.1, 1.6) * (0.6 + 0.4 * p);
    ring(v, t, bladeModes(rand(380, 520), decay, 0.22), { exc: 0.0012, bright: 0.8 });
    ring(v, t + rand(0.0005, 0.003), bladeModes(rand(430, 600), decay * 0.85, 0.16), { exc: 0.001, bright: 0.8 });
    // high sizzle
    ring(v, t, [[rand(6200, 7200), 0.12, 0.05], [rand(8800, 9800), 0.08, 0.04], [rand(4600, 5200), 0.18, 0.05]], { exc: 0.0008 });
    // edges grinding apart
    crackle(v, { t: t + 0.012, f: rand(4500, 5500), to: rand(2400, 3000), q: 3, dur: rand(0.08, 0.16), peak: 0.35 + 0.2 * p, rate: 1.4 });
    // the hilt jars the hands
    nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 300 }], a: 0.001, peak: 0.45, d: 0.06 });
  }

  // A clean deflection: a bright, high, long-ringing clang on top of the normal block.
  // A clean deflection: the blades meet square and ring out long and pure, an octave of shimmer above.
  function perfectClang(power) {
    if (!ready()) return;
    const p = clamp01(power == null ? 1 : power);
    blockClang(p);
    const t = now();
    const v = vbus({ gain: 0.5 + 0.3 * p, wet: 0.45, pan: rand(-0.1, 0.1), t });
    duck(0.7);
    const f0 = rand(780, 920);
    ring(v, t, [
      [f0, 2.8, 0.09], [f0 * 1.004, 2.6, 0.07],
      [f0 * 2.756, 2.1, 0.08], [f0 * 2.762, 1.9, 0.06],
      [f0 * 5.404, 1.4, 0.05], [f0 * 8.933, 0.9, 0.035],
    ], { exc: 0.0009 });
    nz(v, { t, filters: [{ type: 'highpass', f: 6000, q: 0.7 }], a: 0.0002, peak: 0.6, d: 0.01 });
  }

  // Arrow shaft vibrating after it sticks.
  // Arrow shaft vibrating after it sticks.
  function quiver(dest, t, peak) {
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(rand(140, 190), t);
    o.frequency.linearRampToValueAtTime(rand(120, 140), t + 0.35);
    const am = ctx.createGain();
    am.gain.value = 0.5;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = rand(26, 40);
    const lg = ctx.createGain();
    lg.gain.value = 0.5;
    lfo.connect(lg);
    lg.connect(am.gain);
    const g = envGain(t, 0.004, peak, rand(0.28, 0.4));
    o.connect(am);
    am.connect(g);
    g.connect(dest);
    o.start(t);
    lfo.start(t);
    o.stop(t + 0.5);
    lfo.stop(t + 0.5);
  }

  // A short ragged inhale (or exhale): breath noise through a slowly moving throat resonance.
  function gasp(dest, t, peak) {
    const d = rand(0.25, 0.4);
    nz(dest, { t, type: 'pink', filters: [{ type: 'bandpass', f: rand(900, 1300), to: rand(1600, 2200), dt: d, q: 2 }], a: d * 0.4, peak, d: d * 0.6 });
    crackle(dest, { t: t + d * 0.3, f: 1500, q: 1.5, dur: d * 0.5, peak: peak * 0.6, rate: 0.4 });
  }

  // An enemy's footstep (place it with at()).
  function enemyStep(intensity) {
    if (!ready()) return;
    const i = clamp01(intensity == null ? 0.5 : intensity);
    const t = now();
    stepSound(vbus({ gain: 0.45 + 0.45 * i, wet: 0.06, t }), t, i);
  }

  // An arrow passing close by: a Doppler-falling whistle with fletching flutter (place it with at()).
  function arrowWhiz(speed, closeness) {
    if (!ready()) return;
    const c = clamp01(closeness == null ? 0.5 : closeness);
    const sp = Math.max(20, +speed || 50);
    const t = now();
    const v = vbus({ gain: 0.35 + 0.6 * c, wet: 0.05, t });
    const dur = 0.16 + 0.12 * (1 - c);
    const f = rand(1800, 2600) * (sp / 55);
    const dop = Math.min(0.25, sp / 343);
    const s = noiseSrc('white', t, dur + 0.05);
    const bp = bq('bandpass', f * (1 + dop), 6, t);
    bp.frequency.exponentialRampToValueAtTime(f * (1 - dop), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(EPS, t);
    g.gain.exponentialRampToValueAtTime(1, t + dur * 0.45);
    g.gain.exponentialRampToValueAtTime(EPS, t + dur);
    // fletching flutter
    const am = ctx.createGain();
    am.gain.value = 0.6;
    const lf = ctx.createOscillator();
    lf.frequency.value = rand(70, 110);
    const lg = ctx.createGain();
    lg.gain.value = 0.4;
    lf.connect(lg); lg.connect(am.gain);
    s.connect(bp); bp.connect(am); am.connect(g); g.connect(v);
    lf.start(t); lf.stop(t + dur + 0.05);
    nz(v, { t: t + dur * 0.3, type: 'pink', filters: [{ type: 'lowpass', f: 700 }], a: dur * 0.15, peak: 0.25 * c, d: dur * 0.5 });
  }

  // Blood spattering onto a body or the ground: a quick wet patter.
  function bloodSplat(size) {
    if (!ready()) return;
    const s = clamp01(size == null ? 0.5 : size);
    const t = now();
    const v = vbus({ gain: 0.25 + 0.4 * s, wet: 0.05, pan: rand(-0.2, 0.2), t });
    crackle(v, { t, dense: false, ftype: 'lowpass', f: rand(1400, 2200), q: 1.5, dur: 0.12 + 0.2 * s, peak: 0.6, rate: 2.2 });
    drops(v, t + 0.02, 1 + Math.round(2 * s), 0.12);
  }

  function weaponSwap(weapon) {
    if (!ready()) return;
    const t = now();
    const v = vbus({ gain: 0.55, wet: 0.1, pan: rand(-0.15, 0.15), t });
    if (weapon === 'bow') {
      const rs = noiseSrc('pink', t, 0.36);
      const rb = bq('bandpass', rand(1300, 1800), 0.8, t);
      const rg = ctx.createGain();
      rg.gain.setValueAtTime(0, t);
      for (let s = 0.03; s < 0.33; s += 0.03) rg.gain.linearRampToValueAtTime(rand(0.05, 0.3) * Math.sin((Math.PI * s) / 0.33), t + s);
      rg.gain.linearRampToValueAtTime(0, t + 0.35);
      rs.connect(rb);
      rb.connect(rg);
      rg.connect(v);
      modal(v, t + rand(0.04, 0.08), [rand(240, 320), 700, 1300], 16, 0.4);
      modal(v, t + rand(0.18, 0.26), [rand(260, 340), 760], 14, 0.25);
      // light brush of the string
      const s = ctx.createBufferSource();
      s.buffer = buf.pluck;
      s.playbackRate.value = rand(1.5, 2);
      const hp = bq('highpass', 400, 0.7, t);
      const g = envGain(t + 0.2, 0.002, 0.08, 0.2);
      s.connect(hp);
      hp.connect(g);
      g.connect(v);
      s.start(t + 0.2);
      s.stop(t + 0.5);
    } else {
      // unsheathe: metal slide + leather scabbard + ring + guard click
      const dur = rand(0.3, 0.42);
      nz(v, { t, filters: [{ type: 'bandpass', f: rand(2000, 2500), to: rand(4800, 5600), dt: dur, q: rand(8, 11) }], a: dur * 0.7, peak: 0.4, d: dur * 0.35 });
      nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: 1300, q: 0.8 }], a: 0.02, peak: 0.15, d: dur });
      const f = rand(1900, 2300);
      [1, 1.47, 2.09, 2.56, 3.3].forEach((r, i) => {
        const o = ctx.createOscillator();
        o.frequency.setValueAtTime(f * r * vary(1, 0.01), t);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(0.025 / (1 + i * 0.3), t + dur);
        g.gain.linearRampToValueAtTime(0.06 / (1 + i * 0.4), t + dur + 0.005);
        g.gain.exponentialRampToValueAtTime(EPS, t + dur + 0.5 / (1 + i * 0.4));
        o.connect(g);
        g.connect(v);
        o.start(t);
        o.stop(t + dur + 0.6);
      });
      nz(v, { t: t + dur, filters: [{ type: 'bandpass', f: 3500, q: 3 }], a: 0.0005, peak: 0.45, d: 0.015 });
      tone(v, { t: t + dur, f: rand(2500, 2800), a: 0.001, peak: 0.05, d: 0.06 });
    }
  }

  function hurt(amount) {
    if (!ready()) return;
    const a = clamp01(amount == null ? 0.5 : amount);
    const t = now();
    const v = vbus({ gain: 0.55 + 0.5 * a, wet: 0.06, t });
    duck(0.5 * a + 0.2);
    // the blow lands on you: a felt thump, chest-deep
    tone(v, { t, f: vary(70, 0.1), to: 36, dt: 0.12, a: 0.002, peak: 0.95, d: 0.28 });
    nz(v, { t, type: 'brown', filters: [{ type: 'lowpass', f: 220 }], a: 0.002, peak: 0.8, d: 0.12 });
    nz(v, { t, type: 'pink', filters: [{ type: 'bandpass', f: rand(800, 1100), q: 0.9 }], a: 0.001, peak: 0.25 + 0.3 * a, d: 0.05, grit: true });
    if (a > 0.5) crackle(v, { t: t + 0.004, ftype: 'lowpass', f: 2200, to: 350, q: 7, dur: 0.2, peak: 0.35 * a });
    // grunt, and a sharp breath in
    voice(v, t + rand(0.02, 0.05), {
      f0: rand(100, 120), dur: 0.15 + 0.2 * a,
      contour: [[0, 1.1], [0.15, 1.0], [1, 0.78]],
      from: pick(['u', 'a']), to: 'u', breath: rand(0.5, 0.7), strain: 0.35 * a + 0.1, peak: 0.42 + 0.25 * a,
    });
    if (a > 0.25) gasp(v, t + 0.35 + 0.2 * a, 0.05 + 0.05 * a);
  }

  function heartbeat(t, vol, period) {
    const gap = Math.min(0.3, period * 0.36);
    tone(heartBus, { t, f: vary(60, 0.05), to: 36, dt: 0.1, a: 0.008, peak: vol, d: 0.14 });
    nz(heartBus, { t, type: 'brown', filters: [{ type: 'lowpass', f: 140 }], a: 0.005, peak: vol * 0.6, d: 0.08 });
    tone(heartBus, { t: t + gap, f: vary(52, 0.05), to: 32, dt: 0.1, a: 0.01, peak: vol * 0.7, d: 0.16 });
  }

  function setLowBlood(level) {
    const L = clamp01(level);
    bloodLevel = L;
    if (!ctx) return;
    if (Math.abs(L - bloodApplied) > 0.02 || (L === 0 && bloodApplied !== 0)) {
      bloodApplied = L;
      const f = L > 0.4 ? 20000 * Math.pow(0.15, (L - 0.4) / 0.6) : 20000;
      bloodLP.frequency.setTargetAtTime(f, ctx.currentTime, 0.25);
    }
    if (L <= 0.01 || ctx.state !== 'running') {
      nextBeat = 0;
      return;
    }
    const tn = ctx.currentTime;
    if (nextBeat < tn) nextBeat = tn + 0.05;
    if (nextBeat - tn < 0.12) {
      const period = 60 / (62 + 78 * L);
      heartbeat(nextBeat, 0.15 + 0.75 * Math.pow(L, 1.3), period);
      nextBeat += period * rand(0.97, 1.03);
    }
  }

  // ---------------------------------------------------------------- ambience

  function lfo(freq, depth, target, t) {
    const o = ctx.createOscillator();
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = depth;
    o.connect(g);
    g.connect(target);
    o.start(t);
    return o;
  }

  function buildAmbience() {
    if (amb || !ctx) return;
    const t = ctx.currentTime;
    const bus = ctx.createGain();
    bus.gain.setValueAtTime(0, t);
    bus.gain.setTargetAtTime(1, t, 1.5);
    ambDuck = ctx.createGain();
    bus.connect(ambDuck);
    ambDuck.connect(world);

    // leaves rustling in the canopy: sparse crackle, high, swelling with the gusts
    const lv = ctx.createBufferSource();
    lv.buffer = buf.sparse; lv.loop = true; lv.playbackRate.value = 3.2; lv.start(t);
    const lhp = bq('highpass', 2800, 0.6, t);
    const lgn = ctx.createGain();
    lgn.gain.value = 0.035;
    lv.connect(lhp); lhp.connect(lgn); lgn.connect(bus);
    lfo(0.043, 0.03, lgn.gain, t);

    // low wind body
    const w1 = noiseSrc('white', t, null);
    const lp = bq('lowpass', 380, 0.9, t);
    const g1 = ctx.createGain();
    g1.gain.value = 0.07;
    w1.connect(lp);
    lp.connect(g1);
    g1.connect(bus);
    lfo(0.071, 170, lp.frequency, t);
    lfo(0.031, 0.035, g1.gain, t);

    // gusts / whistle through trees, slowly panning
    const w2 = noiseSrc('pink', t, null);
    const bp = bq('bandpass', 900, 2.5, t);
    const g2 = ctx.createGain();
    g2.gain.value = 0.02;
    w2.connect(bp);
    bp.connect(g2);
    let tail = g2;
    if (ctx.createStereoPanner) {
      const pn = ctx.createStereoPanner();
      g2.connect(pn);
      lfo(0.047, 0.5, pn.pan, t);
      tail = pn;
    }
    tail.connect(bus);
    lfo(0.043, 380, bp.frequency, t);
    lfo(0.023, 0.017, g2.gain, t);

    amb = { bus };
    scheduleChirp();
  }

  function scheduleChirp() {
    if (chirpTimer) clearTimeout(chirpTimer);
    chirpTimer = setTimeout(() => {
      chirpTimer = null;
      try {
        if (ready()) (Math.random() < 0.7 ? bird : insect)();
      } catch (e) {
        /* ignore */
      }
      scheduleChirp();
    }, rand(2500, 9000));
  }

  function bird() {
    const t = now();
    const v = vbus({ gain: rand(0.012, 0.03), lp: 6000, wet: 0.5, pan: rand(-0.7, 0.7), t });
    const n = 2 + ((Math.random() * 4) | 0);
    const base = rand(2600, 4200);
    const up = Math.random() < 0.5;
    for (let k = 0; k < n; k++) {
      const tk = t + k * rand(0.09, 0.15);
      const f = base * vary(1, 0.06);
      tone(v, { t: tk, f, to: f * (up ? rand(1.15, 1.45) : rand(0.65, 0.85)), dt: rand(0.04, 0.09), a: 0.008, peak: 1, d: rand(0.05, 0.09) });
    }
  }

  function insect() {
    const t = now();
    const v = vbus({ gain: rand(0.006, 0.012), lp: 7000, wet: 0.4, pan: rand(-0.8, 0.8), t });
    const o = ctx.createOscillator();
    o.frequency.value = rand(4200, 5200);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    let tc = t;
    const chirps = 3 + ((Math.random() * 4) | 0);
    for (let c = 0; c < chirps; c++) {
      for (let p = 0; p < 4; p++) {
        g.gain.setValueAtTime(1, tc);
        g.gain.setValueAtTime(0, tc + 0.009);
        tc += 0.016;
      }
      tc += rand(0.18, 0.3);
    }
    o.connect(g);
    g.connect(v);
    o.start(t);
    o.stop(tc + 0.05);
  }

  function startAmbience() {
    ambienceWanted = true;
    if (ctx) buildAmbience();
  }

  // ---------------------------------------------------------------- control

  function unlock() {
    wanted = true;
    if (!ctx) {
      if (!build()) return;
      if (ambienceWanted) buildAmbience();
    }
    if (ctx.state !== 'running' && ctx.resume) {
      const r = ctx.resume();
      if (r && r.catch) r.catch(() => {});
    }
  }

  function setListener(pos, fwd, up) {
    lis.x = pos.x; lis.y = pos.y; lis.z = pos.z;
    if (!ctx) return;
    if (wanted && ctx.state !== 'running' && performance.now() > resumeT) { // suspended / interrupted: bring it back
      resumeT = performance.now() + 1000;
      const r = ctx.resume?.();
      if (r && r.catch) r.catch(() => {});
    }
    const L = ctx.listener, t = ctx.currentTime;
    if (L.positionX) {
      L.positionX.setTargetAtTime(pos.x, t, 0.01); L.positionY.setTargetAtTime(pos.y, t, 0.01); L.positionZ.setTargetAtTime(pos.z, t, 0.01);
      L.forwardX.setTargetAtTime(fwd.x, t, 0.01); L.forwardY.setTargetAtTime(fwd.y, t, 0.01); L.forwardZ.setTargetAtTime(fwd.z, t, 0.01);
      L.upX.setTargetAtTime(up.x, t, 0.01); L.upY.setTargetAtTime(up.y, t, 0.01); L.upZ.setTargetAtTime(up.z, t, 0.01);
    } else {
      L.setPosition(pos.x, pos.y, pos.z);
      L.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
    }
  }

  function setMasterVolume(v) {
    masterVol = clamp01(v);
    if (master) master.gain.setTargetAtTime(masterVol, ctx.currentTime, 0.02);
  }

  // Wrap every public method so it can never throw into game code.
  const safe = (fn) => (...args) => {
    try {
      fn(...args);
    } catch (e) {
      /* audio must never break the game */
    }
  };

  // Voice budget (see the header). TIER: 0 = small detail, 1 = body / movement, 2 = blows landing (always wanted).
  const TIER = {
    enemyStep: 0, footstep: 0, bloodDrip: 0, weaponSwap: 0, roll: 0, stabCharge: 0, bloodSplat: 0,
    bloodSpurt: 1, swordSwing: 1, bowRelease: 1, arrowWhiz: 1, enemyPain: 1, bodyFall: 1, hurt: 1,
    swordHit: 2, blockClang: 2, perfectClang: 2, fleshSlash: 2, fleshStab: 2, arrowFlesh: 2, arrowImpact: 2,
    boneHit: 2, kickImpact: 2, stabThrust: 2, enemyDeath: 2,
  };
  const REACH = [20, 45, 80];          // metres: beyond this a sound of that tier isn't played
  const PER_SEC = [6, 7, 14];          // most of one kind started per second
  const LIFE = [0.45, 0.9, 1.2];       // roughly how long one plays (s), for counting what's sounding now
  const BUSY = [14, 24, 40];           // skip a tier once this many placed sounds are playing
  const playing = [];                  // end times of placed sounds now playing
  const kindT = {};                    // kind -> recent start times
  function admit(kind, p) {
    const tier = TIER[kind] ?? 1, t = ctx ? ctx.currentTime : 0;
    const d = Math.hypot(p.x - lis.x, p.y - lis.y, p.z - lis.z);
    if (d > REACH[tier]) return false;
    while (playing.length && playing[0] <= t) playing.shift();
    if (playing.length >= BUSY[tier] && !(tier === 2 && d < 8)) return false; // a blow right by you always lands
    const ks = (kindT[kind] ??= []);
    while (ks.length && ks[0] <= t - 1) ks.shift();
    if (ks.length >= PER_SEC[tier] && d > 6) return false;
    ks.push(t);
    const end = t + LIFE[tier];
    let i = playing.length; while (i > 0 && playing[i - 1] > end) i--;
    playing.splice(i, 0, end);
    return true;
  }
  // Positional variant of the API: audio.at(pos, { voice }).enemyPain(0.7). The next call is placed there.
  const positional = (fn, kind) => (...args) => {
    src = pendingSrc;
    pendingSrc = null;
    try { if (!src || admit(kind, src)) fn(...args); } catch (e) { /* audio must never break the game */ } finally { src = null; }
  };
  const raw = {
    footstep, roll, swordSwing, stabCharge, stabThrust, swordHit, bowRelease, arrowImpact, weaponSwap,
    fleshSlash, fleshStab, arrowFlesh, boneHit, bloodSpurt, bloodDrip, enemyPain, enemyDeath, bodyFall, kickImpact,
    blockClang, perfectClang, enemyStep, arrowWhiz, bloodSplat, hurt,
  };
  const spatial = {};
  for (const [k, fn] of Object.entries(raw)) spatial[k] = positional(fn, k);
  function at(pos, opts) {
    pendingSrc = pos ? { x: pos.x, y: pos.y, z: pos.z, voice: opts?.voice ?? null } : null;
    return spatial;
  }

  return {
    at,
    makeVoice,
    setListener: safe(setListener),
    enemyStep: safe(enemyStep),
    arrowWhiz: safe(arrowWhiz),
    bloodSplat: safe(bloodSplat),
    unlock: safe(unlock),
    setMasterVolume: safe(setMasterVolume),
    footstep: safe(footstep),
    roll: safe(roll),
    swordSwing: safe(swordSwing),
    stabCharge: safe(stabCharge),
    stabThrust: safe(stabThrust),
    swordHit: safe(swordHit),
    bowDrawStart: safe(bowDrawStart),
    bowDrawStop: safe(bowDrawStop),
    bowRelease: safe(bowRelease),
    arrowImpact: safe(arrowImpact),
    weaponSwap: safe(weaponSwap),
    hurt: safe(hurt),
    setLowBlood: safe(setLowBlood),
    startAmbience: safe(startAmbience),
    fleshSlash: safe(fleshSlash),
    fleshStab: safe(fleshStab),
    arrowFlesh: safe(arrowFlesh),
    boneHit: safe(boneHit),
    bloodSpurt: safe(bloodSpurt),
    bloodDrip: safe(bloodDrip),
    enemyPain: safe(enemyPain),
    enemyDeath: safe(enemyDeath),
    bodyFall: safe(bodyFall),
    kickImpact: safe(kickImpact),
    blockClang: safe(blockClang),
    perfectClang: safe(perfectClang),
  };
}
