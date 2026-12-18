// Blood on the screen instead of a health bar: soft red zones creep in from the edges as you lose blood, swell
// briefly when you're hit, throb with the heartbeat when it gets bad, and the picture drains of colour near death.
// With a blade still in you the edges come alive: waves roll along them and surge inward with every heartbeat,
// each pull on the blade FLARES them (ripples wash in toward the centre), and once it's out they settle and drain away.
// The centre of the screen stays clear, and the layer sits under the HUD (crosshair, hints, weapon slots).

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const LAYERS = 16;     // stacked translucent bands: a soft falloff that follows the ragged inner edge
const SAMPLES = 56;    // points along each edge
const MAX_RIPPLES = 10;

export class ScreenBlood {
  constructor(gameCanvas) {
    this.gameCanvas = gameCanvas;
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'screenblood';
    Object.assign(this.canvas.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '2' });
    document.body.appendChild(this.canvas);
    this.g = this.canvas.getContext('2d');
    // each edge gets its own ragged, slowly shifting outline
    this.edges = [0, 1, 2, 3].map(() => Array.from({ length: 6 }, () => Math.random() * Math.PI * 2));
    this.level = 0;       // how far the red has crept in (eases toward the blood lost)
    this.flash = 0;       // swell on a fresh hit
    this.time = 0;
    this.drawn = -1;
    this.lastSat = -1;
    // blade-in-you waves
    this.lodged = 0;      // 0..1, eased: a blade is stuck in you
    this.surge = 0;       // a pull's flare (decays)
    this.wave = 0;        // how violently the edges roll (eases toward the lodged / surge level)
    this.wavePhase = 0;   // travelling-wave phase (speeds up while flaring)
    this.beatT = 0;
    this.beat = 0;        // heartbeat surge 0..1
    this.ripples = [];    // { age, str, speed, edgeMask } bands washing in from the edges
    this.clearT = 0;      // > 0: the blade just came out; the red drains off fast
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    // half resolution: it's all soft shapes
    this.canvas.width = Math.ceil(innerWidth / 2);
    this.canvas.height = Math.ceil(innerHeight / 2);
    this.drawn = -1;
  }

  hit(amount) { this.flash = Math.min(1, this.flash + 0.35 + amount * 2); }
  clear() { this.level = 0; this.flash = 0; this.surge = 0; this.wave = 0; this.lodged = 0; this.ripples.length = 0; this.clearT = 0; this.drawn = -1; }

  _ripple(str, speed = 1, delay = 0) {
    if (this.ripples.length >= MAX_RIPPLES) this.ripples.shift();
    this.ripples.push({ age: -delay, str, speed });
  }

  // A pull on the blade stuck in you (n: which pull, 1..3). The edges flare and waves wash in.
  flare(n = 1) {
    const k = 0.6 + 0.25 * n;
    this.surge = Math.min(1.6, this.surge + k);
    this.flash = Math.min(1, this.flash + 0.5);
    this._ripple(0.9 * k, 1.1);
    this._ripple(0.7 * k, 0.85, 0.12);
    this._ripple(0.5 * k, 0.7, 0.26);
    this.beatT = 0.05; // the heart slams
  }

  // The blade is out: one last surge, then it all settles and clears.
  release() {
    this.surge = Math.min(1.8, this.surge + 1.1);
    this._ripple(1.3, 1.3);
    this._ripple(0.9, 0.9, 0.15);
    this.clearT = 3.5;
  }

  // frac: blood remaining 0..1; dead: true while dead; lodged: a blade is stuck in you.
  update(dt, frac, dead = false, lodged = false) {
    this.time += dt;
    let target = dead ? 1 : smooth(0.1, 1, 1 - Math.min(1, Math.max(0, frac)));
    // relief once the blade is out: the red drains back off the screen (the blood-loss level creeps back after)
    if (this.clearT > 0) { this.clearT = Math.max(0, this.clearT - dt); target *= 1 - 0.65 * smooth(0, 1.2, this.clearT); }
    const rate = target > this.level ? 1.2 : this.clearT > 0 ? 2.2 : 0.35;
    this.level += (target - this.level) * Math.min(1, dt * rate);
    this.flash = Math.max(0, this.flash - dt * 1.4);
    this.lodged += ((lodged && !dead ? 1 : 0) - this.lodged) * Math.min(1, dt * (lodged ? 3 : this.clearT > 0 ? 1.6 : 0.8));
    this.surge = Math.max(0, this.surge - dt * (this.clearT > 0 ? 0.9 : 1.3));
    const waveTarget = Math.min(1.6, this.lodged * 0.55 + this.surge);
    this.wave += (waveTarget - this.wave) * Math.min(1, dt * (waveTarget > this.wave ? 10 : 2));
    this.wavePhase += dt * (1.2 + 5 * this.wave);

    // heartbeat: a hard double-thump while the blade is in you, quicker as it flares
    const low = smooth(0.5, 0.05, frac);
    this.beatT -= dt;
    if (this.beatT <= 0 && (this.lodged > 0.05 || low > 0) && !dead) {
      this.beatT = 60 / (70 + 60 * this.lodged + 50 * low + 40 * Math.min(1, this.surge));
      this.beat = 1;
      if (this.lodged > 0.2) this._ripple(0.25 + 0.3 * this.lodged + 0.3 * Math.min(1, this.surge), 0.8);
    }
    this.beat = Math.max(0, this.beat - dt * 5);
    for (const r of this.ripples) r.age += dt * r.speed;
    this.ripples = this.ripples.filter((r) => r.age < 1.4);

    const lowBeat = low > 0 && !dead ? Math.pow(Math.max(0, Math.sin(this.time * (4.5 + 4 * low))), 8) * 0.12 * low : 0;
    const beatAmt = this.beat * this.beat * (0.1 * this.lodged + 0.08 * Math.min(1, this.surge));
    const amount = Math.min(1.5, this.level + this.flash * 0.3 + lowBeat + this.lodged * 0.28 + this.surge * 0.38 + beatAmt);
    if (amount > 0.004 || this.ripples.length || this.drawn !== 0) this._draw(amount);

    // the world loses its colour as you bleed out (and flickers darker on each pull)
    const pain = Math.min(1, this.surge * 0.6);
    const sat = dead ? 0.3 : (1 - 0.6 * low) * (1 - 0.35 * pain);
    const bri = dead ? 0.7 : (1 - 0.15 * low) * (1 - 0.18 * pain);
    if (Math.abs(sat - this.lastSat) > 0.01) {
      this.lastSat = sat;
      this.gameCanvas.style.filter = sat > 0.99 ? '' : `saturate(${sat.toFixed(2)}) brightness(${bri.toFixed(2)})`;
    }
  }

  _draw(amount) {
    const g = this.g, W = this.canvas.width, H = this.canvas.height;
    g.clearRect(0, 0, W, H);
    this.drawn = amount > 0.004 || this.ripples.length ? 1 : 0;
    if (!this.drawn) return;
    const reach = Math.min(W, H) * 0.4 * Math.min(1.25, amount); // at worst the bands cover ~50% in from each edge
    const t = this.time, wv = this.wave, ph = this.wavePhase;
    const wet = Math.min(1, this.lodged * 0.6 + this.surge * 0.5);
    for (let e = 0; e < 4; e++) {
      const p = this.edges[e];
      const horizontal = e < 2; // 0 top, 1 bottom, 2 left, 3 right
      const len = horizontal ? W : H;
      const dir = e % 2 ? -1 : 1;
      // the ragged outline, plus big waves rolling along the edge while the blade is in you
      const shape = (s) => {
        let n = 0.55 + 0.2 * Math.sin(s * 6.3 + p[0] + t * 0.25) + 0.15 * Math.sin(s * 13.7 + p[1] - t * 0.4)
          + 0.08 * Math.sin(s * 31 + p[2] + t * 0.7) + 0.05 * Math.sin(s * 57 + p[3]);
        if (wv > 0.001) {
          n += wv * (0.22 * Math.sin(s * 9 - ph * 2.1 * dir + p[4]) + 0.14 * Math.sin(s * 17 + ph * 3.3 * dir + p[5])
            + 0.08 * Math.sin(s * 37 - ph * 5.1));
          n *= 1 + 0.25 * wv * this.beat;
        }
        const corner = 1 + 0.5 * Math.pow(Math.abs(s - 0.5) * 2, 3); // deeper toward the corners
        return Math.max(0, n) * corner * (horizontal ? 0.8 : 1);
      };
      const pt = (s, d) => {
        const a = s * len;
        if (e === 0) return [a, d];
        if (e === 1) return [a, H - d];
        if (e === 2) return [d, a];
        return [W - d, a];
      };
      const band = (depthFn, style) => {
        g.fillStyle = style;
        g.beginPath();
        let [x, y] = pt(0, 0);
        g.moveTo(x, y);
        for (let i = 0; i <= SAMPLES; i++) {
          const s = i / SAMPLES;
          [x, y] = pt(s, depthFn(s));
          g.lineTo(x, y);
        }
        [x, y] = pt(1, 0);
        g.lineTo(x, y);
        g.closePath();
        g.fill();
      };
      const shapes = new Float32Array(SAMPLES + 1);
      for (let i = 0; i <= SAMPLES; i++) shapes[i] = shape(i / SAMPLES);
      const at = (s) => shapes[Math.round(s * SAMPLES)];
      if (amount > 0.004) {
        for (let k = LAYERS; k >= 1; k--) {
          const f = k / LAYERS; // outer layers reach furthest and are faintest
          const r = Math.round(48 + 42 * f + 60 * wet * (1 - f)), b = Math.round(3 + 3 * f);
          const a = (0.035 + 0.05 * (1 - f)) * Math.min(1, amount * 1.6) * (1 + 0.35 * wet);
          band((s) => reach * at(s) * f, `rgba(${r},0,${b},${a})`);
        }
      }
      // ripples: bands of red washing in from the edge and fading as they go
      const base = Math.min(W, H) * 0.42;
      for (const rp of this.ripples) {
        if (rp.age <= 0) continue;
        const life = 1 - rp.age / 1.4;
        const d = base * (0.15 + 0.9 * Math.sqrt(rp.age)) * Math.min(1.2, rp.str);
        const alpha = 0.16 * rp.str * life * life;
        for (let k = 3; k >= 1; k--) {
          const f = 0.7 + 0.1 * k;
          band((s) => d * at(s) * f, `rgba(${Math.round(110 + 40 * life)},0,4,${alpha * (0.5 + 0.2 * (3 - k))})`);
        }
      }
    }
  }
}
