// Gore: blood droplets, mist, ground splats, growing pools, and skinned-mesh wound decals.
// Everything is procedural (CanvasTextures drawn at startup); nothing is downloaded.
import * as THREE from 'three';

const rand = (a, b) => a + Math.random() * (b - a);
const UP = new THREE.Vector3(0, 1, 0);
const GRAVITY = 9.81;

// Global gore intensity. 1 = physically plausible; the game runs it exaggerated.
export const GORE = {
  sprayCount: 2.3,   // droplets per spray
  spraySpeed: 1.45,  // how far blood flies
  spraySize: 1.35,   // droplet size
  puffCount: 1.8,    // mist puffs
  puffSize: 1.45,
  puffAlpha: 1.35,
  splatSize: 1.7,    // ground splat size
};

// ---------------------------------------------------------------------------------------------
// Procedural textures
// ---------------------------------------------------------------------------------------------
function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function toTex(c, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}
function softBlob(g, x, y, r, rgb, a) {
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, `rgba(${rgb},${a})`);
  gr.addColorStop(0.6, `rgba(${rgb},${a * 0.55})`);
  gr.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = gr;
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
}
// Smooth 1D noise from random control points.
function noise1(n = 12) {
  const v = Array.from({ length: n + 1 }, () => Math.random());
  v[n] = v[0];
  return (t) => {
    const x = (((t % 1) + 1) % 1) * n, i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f);
    return v[i] * (1 - s) + v[i + 1] * s;
  };
}
function noisyCircle(g, cx, cy, r, jag, sx = 1, sy = 1) {
  const n = noise1(10), n2 = noise1(23);
  g.beginPath();
  for (let i = 0; i <= 64; i++) {
    const t = i / 64, a = t * Math.PI * 2;
    const rr = r * (1 + jag * (n(t) - 0.5) + jag * 0.5 * (n2(t) - 0.5));
    const x = cx + Math.cos(a) * rr * sx, y = cy + Math.sin(a) * rr * sy;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath();
}

// A gash along the canvas' vertical axis. Returns { map, bump }.
function slashTextures() {
  const W = 128, H = 256;
  const [c, g] = canvas(W, H), [cb, gb] = canvas(W, H);
  gb.fillStyle = '#808080'; gb.fillRect(0, 0, W, H);
  const phase = Math.random() * 6.28;
  const cxAt = (t) => W / 2 + 4 * Math.sin(t * 6 + phase) + 2 * Math.sin(t * 17 + phase * 2);
  const lens = (ctx, hw, jag, y0 = 16, y1 = H - 16) => {
    const nl = noise1(9), nr = noise1(9);
    ctx.beginPath();
    const N = 40;
    for (let i = 0; i <= N; i++) {
      const t = i / N, y = y0 + (y1 - y0) * t;
      const w = hw * Math.pow(Math.sin(Math.PI * t), 0.65) * (1 + jag * (nl(t) - 0.5));
      i ? ctx.lineTo(cxAt(t) - w, y) : ctx.moveTo(cxAt(t) - w, y);
    }
    for (let i = N; i >= 0; i--) {
      const t = i / N, y = y0 + (y1 - y0) * t;
      const w = hw * Math.pow(Math.sin(Math.PI * t), 0.65) * (1 + jag * (nr(t) - 0.5));
      ctx.lineTo(cxAt(t) + w, y);
    }
    ctx.closePath();
  };
  // smeared blood around the cut
  for (let i = 0; i < 90; i++) {
    const t = Math.random(), y = 14 + t * (H - 28);
    const spread = 34 * Math.sin(Math.PI * t) + 6;
    softBlob(g, cxAt(t) + (Math.random() - 0.5) * spread * 1.6, y, rand(5, 15), '105,6,10', rand(0.15, 0.35));
  }
  // layers: swollen bright rim -> raw flesh -> dark depth -> black core
  const layers = [
    [24, 0.45, 'rgba(160,20,24,0.97)', '#b8b8b8'],
    [17, 0.4, '#8a0c12', '#909090'],
    [11, 0.35, '#4a0408', '#404040'],
    [5.5, 0.3, '#160001', '#101010'],
    [2.2, 0.2, '#050000', '#000000'],
  ];
  for (const [hw, jag, col, bcol] of layers) {
    lens(g, hw, jag); g.fillStyle = col; g.fill();
    lens(gb, hw, jag); gb.fillStyle = bcol; gb.fill();
  }
  // exposed tissue flecks just inside the rim
  for (let i = 0; i < 28; i++) {
    const t = rand(0.15, 0.85), side = Math.random() < 0.5 ? -1 : 1;
    const w = 13 * Math.pow(Math.sin(Math.PI * t), 0.65);
    g.fillStyle = `rgba(${rand(190, 230) | 0},${rand(110, 150) | 0},${rand(100, 130) | 0},${rand(0.25, 0.5)})`;
    g.beginPath(); g.ellipse(cxAt(t) + side * w * rand(0.6, 1), 16 + t * (H - 32), rand(1, 2.2), rand(2, 5), 0, 0, Math.PI * 2); g.fill();
  }
  // wet highlights along the core
  for (let i = 0; i < 10; i++) {
    const t = rand(0.2, 0.8);
    g.fillStyle = 'rgba(255,170,160,0.25)';
    g.beginPath(); g.ellipse(cxAt(t) + rand(-6, 6), 16 + t * (H - 32), 1, rand(3, 7), 0, 0, Math.PI * 2); g.fill();
  }
  return { map: toTex(c), bump: toTex(cb, false) };
}

// Round or slit-shaped puncture centred in a square canvas.
function punctureTextures(slit) {
  const W = 128;
  const [c, g] = canvas(W, W), [cb, gb] = canvas(W, W);
  gb.fillStyle = '#808080'; gb.fillRect(0, 0, W, W);
  softBlob(g, 64, 64, 62, '70,14,28', 0.45); // bruising
  for (let i = 0; i < 40; i++) {
    const a = Math.random() * 6.28, d = Math.pow(Math.random(), 1.5) * 40;
    softBlob(g, 64 + Math.cos(a) * d, 64 + Math.sin(a) * d * (slit ? 1.4 : 1), rand(5, 13), '110,6,10', rand(0.2, 0.4));
  }
  const sy = slit ? 2.3 : 1;
  const layers = slit
    ? [[15, 0.35, 'rgba(165,22,26,0.97)', '#b8b8b8'], [10, 0.3, '#7a0a10', '#808080'], [6, 0.25, '#250103', '#303030'], [3, 0.2, '#040000', '#000000']]
    : [[25, 0.3, 'rgba(165,22,26,0.97)', '#b8b8b8'], [17, 0.25, '#7a0a10', '#808080'], [11, 0.2, '#250103', '#303030'], [6, 0.15, '#040000', '#000000']];
  for (const [r, jag, col, bcol] of layers) {
    noisyCircle(g, 64, 64, r, jag, 1, sy); g.fillStyle = col; g.fill();
    noisyCircle(gb, 64, 64, r, jag, 1, sy); gb.fillStyle = bcol; gb.fill();
  }
  g.fillStyle = 'rgba(255,170,160,0.3)';
  g.beginPath(); g.ellipse(58, 56, 2, slit ? 8 : 3, 0.3, 0, Math.PI * 2); g.fill();
  return { map: toTex(c), bump: toTex(cb, false) };
}

// --- bludgeon wounds (hammer, type 'blunt') ---------------------------------------------------
// Ragged star-shaped outline round (cx, cy): a crushed core with `arms` tears splitting out of it.
function starPath(g, cx, cy, core, arms, scale = 1, jag = 0.25) {
  const n = noise1(17);
  g.beginPath();
  for (let i = 0; i <= 96; i++) {
    const t = i / 96, a = t * Math.PI * 2;
    let r = core;
    for (const arm of arms) {
      let d = Math.abs(a - arm.a) % (Math.PI * 2);
      if (d > Math.PI) d = Math.PI * 2 - d;
      r += arm.len * Math.pow(Math.max(0, 1 - d / arm.w), 2.2);
    }
    r *= scale * (1 + jag * (n(t) - 0.5));
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.closePath();
}
function starArms(count, minLen, maxLen) {
  const arms = [];
  for (let i = 0; i < count; i++) arms.push({ a: (i / count + rand(-0.08, 0.08)) * Math.PI * 2, len: rand(minLen, maxLen), w: rand(0.18, 0.4) });
  return arms;
}

// A contusion: a big blotchy purple-red bruise, darker toward the middle, flecked with burst capillaries.
// The bump map is a dome (swelling). Square canvas, fades out well inside the edges.
function bruiseTextures() {
  const W = 256, C = 128;
  const [c, g] = canvas(W, W), [cb, gb] = canvas(W, W);
  const gauss = () => (Math.random() + Math.random() + Math.random()) / 3;
  for (let i = 0; i < 70; i++) {
    const a = Math.random() * 6.28, d = gauss() * 70, r = rand(26, 52);
    const col = ['78,18,64', '104,16,42', '48,20,72', '92,24,58'][(Math.random() * 4) | 0];
    softBlob(g, C + Math.cos(a) * d, C + Math.sin(a) * d, r, col, rand(0.1, 0.2));
  }
  for (let i = 0; i < 34; i++) { // the deep, nearly black-purple middle
    const a = Math.random() * 6.28, d = gauss() * 34;
    softBlob(g, C + Math.cos(a) * d, C + Math.sin(a) * d, rand(16, 34), Math.random() < 0.5 ? '52,6,28' : '70,8,22', rand(0.22, 0.38));
  }
  for (let i = 0; i < 150; i++) { // petechiae: pin-prick bleeds through the skin
    const a = Math.random() * 6.28, d = rand(24, 100);
    g.fillStyle = `rgba(${rand(95, 140) | 0},${rand(6, 16) | 0},${rand(24, 44) | 0},${rand(0.35, 0.75) * (1 - d / 120)})`;
    g.beginPath(); g.arc(C + Math.cos(a) * d, C + Math.sin(a) * d, rand(0.7, 2.2), 0, Math.PI * 2); g.fill();
  }
  // swelling: a raised dome, lumpy
  gb.fillStyle = '#808080'; gb.fillRect(0, 0, W, W);
  const gr = gb.createRadialGradient(C, C, 0, C, C, 112);
  gr.addColorStop(0, '#c4c4c4'); gr.addColorStop(0.55, '#a8a8a8'); gr.addColorStop(1, '#808080');
  gb.fillStyle = gr; gb.beginPath(); gb.arc(C, C, 112, 0, Math.PI * 2); gb.fill();
  for (let i = 0; i < 12; i++) {
    const a = Math.random() * 6.28, d = rand(10, 60);
    softBlob(gb, C + Math.cos(a) * d, C + Math.sin(a) * d, rand(14, 30), '220,220,220', rand(0.15, 0.3));
  }
  return { map: toTex(c), bump: toTex(cb, false) };
}

// Burst skin over a crushed patch: a dark pulped centre, the skin split in an irregular star (not a clean slit),
// torn flaps at the edges, swollen lips round it (bump).
function burstTextures() {
  const W = 128, C = 64;
  const [c, g] = canvas(W, W), [cb, gb] = canvas(W, W);
  gb.fillStyle = '#808080'; gb.fillRect(0, 0, W, W);
  // crushed, blood-filled bed under the skin
  softBlob(g, C, C, 60, '58,6,26', 0.8);
  softBlob(g, C, C, 42, '36,2,12', 0.9);
  for (let i = 0; i < 40; i++) {
    const a = Math.random() * 6.28, d = Math.pow(Math.random(), 1.3) * 44;
    softBlob(g, C + Math.cos(a) * d, C + Math.sin(a) * d, rand(5, 13), Math.random() < 0.6 ? '110,6,12' : '64,10,40', rand(0.25, 0.5));
  }
  const arms = starArms((rand(4, 7.99)) | 0, 10, 30);
  // swollen lips round the split (bump), then the split itself sinking in
  gb.filter = 'blur(3px)';
  starPath(gb, C, C, 9, arms, 1.35, 0.2); gb.fillStyle = '#c8c8c8'; gb.fill();
  gb.filter = 'none';
  const layers = [
    [1.0, 'rgba(150,18,24,0.97)', '#a0a0a0'],
    [0.8, '#760912', '#707070'],
    [0.58, '#3a0207', '#383838'],
    [0.34, '#120001', '#101010'],
    [0.16, '#050000', '#000000'],
  ];
  for (const [s, col, bcol] of layers) {
    starPath(g, C, C, 9, arms, s, 0.3); g.fillStyle = col; g.fill();
    starPath(gb, C, C, 9, arms, s, 0.3); gb.fillStyle = bcol; gb.fill();
  }
  // torn skin flaps curling back along the edges of each split
  for (const arm of arms) {
    for (let k = 0; k < 3; k++) {
      const side = k % 2 ? 1 : -1, a = arm.a + side * arm.w * rand(0.15, 0.4), r = 9 + arm.len * rand(0.25, 0.7);
      g.fillStyle = `rgba(${rand(175, 210) | 0},${rand(105, 135) | 0},${rand(90, 115) | 0},${rand(0.45, 0.7)})`;
      g.beginPath(); g.ellipse(C + Math.cos(a) * r, C + Math.sin(a) * r, rand(1.5, 3), rand(3, 6), a, 0, Math.PI * 2); g.fill();
    }
  }
  // wet sheen on the pulp
  for (let i = 0; i < 6; i++) {
    g.fillStyle = 'rgba(255,170,160,0.22)';
    g.beginPath(); g.ellipse(C + rand(-10, 10), C + rand(-10, 10), rand(1, 2.5), rand(2, 4), Math.random() * 3, 0, Math.PI * 2); g.fill();
  }
  return { map: toTex(c), bump: toTex(cb, false) };
}

// A caved-in skull: a dented, pulped, bloody crater with skull fragments sticking up and the scalp split
// several ways. The bump map is a crater (sunken middle, raised rim).
function crushTextures() {
  const W = 256, C = 128;
  const [c, g] = canvas(W, W), [cb, gb] = canvas(W, W);
  gb.fillStyle = '#808080'; gb.fillRect(0, 0, W, W);
  softBlob(g, C, C, 124, '60,10,40', 0.55); // bruised scalp all round
  noisyCircle(g, C, C, 86, 0.4); g.fillStyle = 'rgba(92,8,22,0.95)'; g.fill();
  const arms = starArms((rand(5, 8.99)) | 0, 22, 44);
  starPath(g, C, C, 40, arms, 1, 0.35); g.fillStyle = '#5a040c'; g.fill();
  starPath(g, C, C, 40, arms, 0.72, 0.35); g.fillStyle = '#2c0105'; g.fill();
  noisyCircle(g, C, C, 30, 0.45); g.fillStyle = '#120001'; g.fill();
  for (let i = 0; i < 14; i++) { // pulp: dark clots and paler mashed matter
    const a = Math.random() * 6.28, d = rand(0, 44);
    softBlob(g, C + Math.cos(a) * d, C + Math.sin(a) * d, rand(4, 10), Math.random() < 0.7 ? '30,0,4' : '150,96,100', rand(0.5, 0.8));
  }
  // the crater: sunken middle, a ridge where the bone broke
  const gr = gb.createRadialGradient(C, C, 0, C, C, 100);
  gr.addColorStop(0, '#1a1a1a'); gr.addColorStop(0.5, '#4a4a4a'); gr.addColorStop(0.8, '#cfcfcf'); gr.addColorStop(1, '#808080');
  gb.fillStyle = gr; gb.beginPath(); gb.arc(C, C, 100, 0, Math.PI * 2); gb.fill();
  // skull fragments: off-white shards round the rim, tilted in
  for (let i = 0; i < 16; i++) {
    const a = Math.random() * 6.28, d = rand(14, 62), s = rand(4, 10);
    const x = C + Math.cos(a) * d, y = C + Math.sin(a) * d;
    const pts = Array.from({ length: (rand(3, 5.99)) | 0 }, (_, j, arr) => {
      const t = (j / 5) * Math.PI * 2 + rand(-0.4, 0.4), rr = s * rand(0.5, 1.1);
      return [x + Math.cos(t + a) * rr * 1.4, y + Math.sin(t + a) * rr * 0.7];
    });
    for (const [ctx, fill, stroke] of [[g, `rgba(${rand(205, 232) | 0},${rand(192, 215) | 0},${rand(165, 190) | 0},0.95)`, 'rgba(60,4,8,0.85)'], [gb, '#e0e0e0', null]]) {
      ctx.beginPath(); pts.forEach(([px, py], j) => (j ? ctx.lineTo(px, py) : ctx.moveTo(px, py))); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill();
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.2; ctx.stroke(); }
    }
  }
  // blood welling over it, wet
  for (let i = 0; i < 30; i++) {
    const a = Math.random() * 6.28, d = rand(20, 90);
    softBlob(g, C + Math.cos(a) * d, C + Math.sin(a) * d, rand(5, 14), '120,6,12', rand(0.2, 0.45));
  }
  for (let i = 0; i < 8; i++) {
    g.fillStyle = 'rgba(255,170,160,0.25)';
    g.beginPath(); g.ellipse(C + rand(-40, 40), C + rand(-40, 40), rand(1.5, 3), rand(3, 7), Math.random() * 3, 0, Math.PI * 2); g.fill();
  }
  return { map: toTex(c), bump: toTex(cb, false) };
}

// Spatter thrown out all round an impact (a bludgeon's ring of droplets, elongated radially, none in the middle).
function radialSplatterTexture() {
  const W = 128, C = 64;
  const [c, g] = canvas(W, W);
  softBlob(g, C, C, 24, '95,5,9', 0.45);
  for (let i = 0; i < 110; i++) {
    const a = Math.random() * 6.28, d = rand(14, 60) * (0.7 + 0.3 * Math.random());
    const r = Math.max(0.8, 5 * (1 - d / 66) * rand(0.4, 1.2));
    g.fillStyle = `rgba(${rand(80, 130) | 0},${rand(3, 10) | 0},${rand(6, 12) | 0},${rand(0.7, 0.95)})`;
    g.beginPath(); g.ellipse(C + Math.cos(a) * d, C + Math.sin(a) * d, r, r * rand(1.3, 2.8), a + Math.PI / 2, 0, Math.PI * 2); g.fill();
  }
  return toTex(c);
}

// Spatter of droplets thrown toward +v (canvas top).
function splatterTexture() {
  const W = 128;
  const [c, g] = canvas(W, W);
  softBlob(g, 64, 70, 26, '95,5,9', 0.55);
  for (let i = 0; i < 70; i++) {
    const a = -Math.PI / 2 + (Math.random() + Math.random() + Math.random() - 1.5) * 1.1;
    const d = rand(8, 60), r = Math.max(0.8, 6 * (1 - d / 64) * rand(0.4, 1.2));
    const x = 64 + Math.cos(a) * d, y = 70 + Math.sin(a) * d;
    g.fillStyle = `rgba(${rand(80, 130) | 0},${rand(3, 10) | 0},${rand(6, 12) | 0},${rand(0.7, 0.95)})`;
    g.beginPath(); g.ellipse(x, y, r, r * rand(1.2, 2.4), a + Math.PI / 2, 0, Math.PI * 2); g.fill();
  }
  return toTex(c);
}

// One droplet's impact stain on skin/cloth: a dense centre with a darker drying rim, flung satellites and a
// short tail toward the canvas top (the direction the drop was travelling along the surface).
function impactSplatTexture() {
  const W = 128;
  const [c, g] = canvas(W, W);
  const cx = 64, cy = 76;
  // main stain: ragged, with a darker rim where it dries first
  noisyCircle(g, cx, cy, 20, 0.35); g.fillStyle = 'rgba(70,2,6,0.95)'; g.fill();
  noisyCircle(g, cx, cy, 16, 0.3); g.fillStyle = 'rgba(118,6,12,0.95)'; g.fill();
  softBlob(g, cx - 3, cy - 4, 9, '150,18,22', 0.5);
  // tail: the drop smears forward as it lands at an angle
  for (let i = 0; i < 6; i++) {
    const t = i / 6;
    g.fillStyle = `rgba(${rand(80, 115) | 0},4,9,${0.9 - t * 0.3})`;
    g.beginPath(); g.ellipse(cx + rand(-2, 2), cy - 20 - t * 30, 7 * (1 - t * 0.7), 9, 0, 0, Math.PI * 2); g.fill();
  }
  // satellite droplets thrown ahead and around
  for (let i = 0; i < 26; i++) {
    const a = -Math.PI / 2 + (Math.random() + Math.random() - 1) * 1.4;
    const d = rand(24, 58), r = Math.max(0.8, 4.5 * (1 - d / 64) * rand(0.5, 1.2));
    const x = cx + Math.cos(a) * d * 0.8, y = cy + Math.sin(a) * d;
    g.fillStyle = `rgba(${rand(70, 120) | 0},${rand(2, 8) | 0},${rand(5, 10) | 0},${rand(0.75, 0.95)})`;
    g.beginPath(); g.ellipse(x, y, r, r * rand(1, 1.8), a + Math.PI / 2, 0, Math.PI * 2); g.fill();
  }
  // wet sheen
  g.fillStyle = 'rgba(255,160,150,0.22)';
  g.beginPath(); g.ellipse(cx - 6, cy - 6, 3, 5, 0.4, 0, Math.PI * 2); g.fill();
  return toTex(c);
}

// Vertical run of blood: starts at the top edge, ends in a bulb; bottom rows stay transparent.
function streakTexture() {
  const W = 64, H = 256;
  const [c, g] = canvas(W, H);
  const ph = Math.random() * 6;
  const draw = (x0, len, w0, w1, col) => {
    g.beginPath();
    const N = 30;
    for (let i = 0; i <= N; i++) {
      const y = (i / N) * len, w = w0 + (w1 - w0) * (i / N);
      const x = x0 + 2.5 * Math.sin(y * 0.045 + ph) + 1.2 * Math.sin(y * 0.13 + ph * 3);
      i ? g.lineTo(x - w, y) : g.moveTo(x - w, y);
    }
    for (let i = N; i >= 0; i--) {
      const y = (i / N) * len, w = w0 + (w1 - w0) * (i / N);
      const x = x0 + 2.5 * Math.sin(y * 0.045 + ph) + 1.2 * Math.sin(y * 0.13 + ph * 3);
      g.lineTo(x + w, y);
    }
    g.closePath(); g.fillStyle = col; g.fill();
    const xe = x0 + 2.5 * Math.sin(len * 0.045 + ph) + 1.2 * Math.sin(len * 0.13 + ph * 3);
    g.beginPath(); g.ellipse(xe, len, w1 * 1.6, w1 * 2.1, 0, 0, Math.PI * 2); g.fill();
  };
  draw(32, 224, 11, 4.2, '#6e060b');
  draw(31, 220, 5, 2, '#3c0205');
  draw(36, 120, 3, 1.6, '#7a080c'); // thin branch
  g.clearRect(0, H - 12, W, 12);
  return toTex(c);
}

function groundSplatTexture() {
  const W = 128;
  const [c, g] = canvas(W, W);
  const r = rand(22, 32);
  noisyCircle(g, 64, 64, r, 0.55);
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, r * 1.3);
  gr.addColorStop(0, '#2e0204'); gr.addColorStop(0.7, '#5a0408'); gr.addColorStop(1, '#6a060a');
  g.fillStyle = gr; g.fill();
  for (let i = 0; i < 16; i++) {
    const a = Math.random() * 6.28, d = rand(r * 1.1, 60), rr = rand(1.5, 5.5) * (1 - d / 80);
    g.fillStyle = '#5a0408';
    g.beginPath(); g.ellipse(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, rr, rr * rand(1, 2.2), a, 0, Math.PI * 2); g.fill();
  }
  return toTex(c);
}

// Density stamp for the ground blood field (see BloodField): one channel, stored as density / 2. A noisy body with a
// soft (logistic) edge — 0.5 right on its outline, a tail reaching past it so nearby stamps add up and bridge — plus
// a ring of sharper satellite droplets. pool: a bigger, rounder body with no satellites (a pool spreading).
function densityStamp(pool = false) {
  const W = pool ? 256 : 128, h = W / 2;
  const data = new Uint8Array(W * W);
  const R = pool ? W * rand(0.33, 0.36) : W * rand(0.16, 0.22);
  const waves = [];
  for (let k = 2; k <= (pool ? 6 : 9); k++) waves.push([k, Math.random() * 6.28, rand(0.02, pool ? 0.07 : 0.11) / Math.sqrt(k - 1)]);
  const soft = R * 0.3;           // how far past its outline a stamp still adds density: the reach for merging
  const sats = [];
  for (let i = 0; !pool && i < 14; i++) {
    const a = Math.random() * 6.28, d = rand(R * 1.15, h - 8), rr = rand(1.6, 4.5) * (1.15 - d / h);
    sats.push([h + Math.cos(a) * d, h + Math.sin(a) * d, rr, rand(1, 2.2), a]);
  }
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const dx = x + 0.5 - h, dy = y + 0.5 - h, r = Math.hypot(dx, dy), th = Math.atan2(dy, dx);
    let edge = R;
    for (const [k, ph, amp] of waves) edge += R * amp * Math.sin(k * th + ph);
    let d = 1 / (1 + Math.exp((r - edge) / soft));
    d += 0.35 * Math.max(0, 1 - r / edge);                     // a little thicker in the middle
    // a faint wide halo, well under the threshold alone: where many drops land close together the halos add up
    // and fill the gaps between them, so a dense spatter becomes one stain while a sparse one stays separate drops
    if (!pool) d += 0.4 * Math.exp(-((r / (R * 1.6)) ** 2));
    for (const [sx, sy, rr, st, a] of sats) {
      const ox = x + 0.5 - sx, oy = y + 0.5 - sy, c = Math.cos(a), s = Math.sin(a);
      const u = ox * c + oy * s, v = (-ox * s + oy * c) / st;
      d += 1.25 / (1 + Math.exp((Math.hypot(u, v) - rr) / 0.9));
    }
    d *= Math.min(1, (h - Math.max(Math.abs(dx), Math.abs(dy))) / 4); // nothing at the border
    data[y * W + x] = Math.min(255, Math.max(0, d * 127.5));
  }
  const t = new THREE.DataTexture(data, W, W, THREE.RedFormat, THREE.UnsignedByteType);
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------------------------------------
// Skinned-mesh snapshot: world-space vertex positions of the current pose (CPU skinning).
// Used once per hit for raycasting the real body surface and projecting wound decals.
// ---------------------------------------------------------------------------------------------
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _pre = new THREE.Matrix4();
export function snapshotSkinned(meshes) {
  const parts = [];
  for (const mesh of meshes) {
    const geo = mesh.geometry, pos = geo.attributes.position;
    const n = pos.count, out = new Float32Array(n * 3);
    if (mesh.isSkinnedMesh) {
      const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight, sk = mesh.skeleton;
      _pre.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
      const nb = sk.bones.length, mats = new Float32Array(nb * 16);
      for (let b = 0; b < nb; b++) {
        _m1.multiplyMatrices(sk.bones[b].matrixWorld, sk.boneInverses[b]);
        _m2.multiplyMatrices(_pre, _m1).multiply(mesh.bindMatrix);
        mats.set(_m2.elements, b * 16);
      }
      for (let i = 0; i < n; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        let ox = 0, oy = 0, oz = 0;
        for (let k = 0; k < 4; k++) {
          const w = k === 0 ? sw.getX(i) : k === 1 ? sw.getY(i) : k === 2 ? sw.getZ(i) : sw.getW(i);
          if (w === 0) continue;
          const b = (k === 0 ? si.getX(i) : k === 1 ? si.getY(i) : k === 2 ? si.getZ(i) : si.getW(i)) * 16;
          ox += w * (mats[b] * x + mats[b + 4] * y + mats[b + 8] * z + mats[b + 12]);
          oy += w * (mats[b + 1] * x + mats[b + 5] * y + mats[b + 9] * z + mats[b + 13]);
          oz += w * (mats[b + 2] * x + mats[b + 6] * y + mats[b + 10] * z + mats[b + 14]);
        }
        out[i * 3] = ox; out[i * 3 + 1] = oy; out[i * 3 + 2] = oz;
      }
    } else {
      const e = mesh.matrixWorld.elements;
      for (let i = 0; i < n; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        out[i * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
        out[i * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        out[i * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      }
    }
    let index = geo.index ? geo.index.array : null;
    if (!index) { index = new Uint32Array(n); for (let i = 0; i < n; i++) index[i] = i; }
    parts.push({ pos: out, index, count: n });
  }
  return parts;
}

// Nearest ray/triangle hit against a snapshot. Returns { point, normal, distance } or null.
export function raySnapshot(snap, origin, dir, maxDist) {
  const ox = origin.x, oy = origin.y, oz = origin.z, dx = dir.x, dy = dir.y, dz = dir.z;
  const mx = ox + dx * maxDist * 0.5, my = oy + dy * maxDist * 0.5, mz = oz + dz * maxDist * 0.5;
  const rr = (maxDist * 0.5 + 0.08) ** 2;
  let best = maxDist, bn = null;
  for (const part of snap) {
    const P = part.pos, I = part.index;
    for (let f = 0; f < I.length; f += 3) {
      const a = I[f] * 3, b = I[f + 1] * 3, c = I[f + 2] * 3;
      const ax = P[a], ay = P[a + 1], az = P[a + 2];
      if ((ax - mx) ** 2 + (ay - my) ** 2 + (az - mz) ** 2 > rr) continue;
      const e1x = P[b] - ax, e1y = P[b + 1] - ay, e1z = P[b + 2] - az;
      const e2x = P[c] - ax, e2y = P[c + 1] - ay, e2z = P[c + 2] - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-10) continue;
      const inv = 1 / det;
      const tx = ox - ax, ty = oy - ay, tz = oz - az;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (t > 0 && t < best) {
        best = t;
        bn = [e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x];
      }
    }
  }
  if (!bn) return null;
  const normal = new THREE.Vector3(bn[0], bn[1], bn[2]).normalize();
  if (normal.dot(dir) > 0) normal.negate();
  return { point: origin.clone().addScaledVector(dir, best), normal, distance: best };
}

// Project a decal box onto the snapshot surface. Returns a world-space BufferGeometry or null.
// normal: projection axis (out of the surface); yAxis: decal "up" (v = 1 side); sx, sy: size; depth: box depth.
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
export function projectDecal(snap, center, normal, yAxis, sx, sy, depth, lift = 0.003) {
  _z.copy(normal).normalize();
  _y.copy(yAxis).addScaledVector(_z, -yAxis.dot(_z));
  if (_y.lengthSq() < 1e-6) _y.set(0, 1, 0).addScaledVector(_z, -_z.y);
  if (_y.lengthSq() < 1e-6) _y.set(1, 0, 0);
  _y.normalize();
  _x.crossVectors(_y, _z);
  const hx = sx / 2, hy = sy / 2, hz = depth / 2;
  const reach = Math.sqrt(hx * hx + hy * hy + hz * hz) + 0.06, reach2 = reach * reach;
  const cx = center.x, cy = center.y, cz = center.z;
  const X = [_x.x, _x.y, _x.z], Y = [_y.x, _y.y, _y.z], Z = [_z.x, _z.y, _z.z];
  const pos = [], nor = [], uv = [];
  const clip = (poly, axis, s, h) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const da = h - s * a[axis], db = h - s * b[axis];
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
      }
    }
    return out;
  };
  for (const part of snap) {
    const P = part.pos, I = part.index;
    for (let f = 0; f < I.length; f += 3) {
      const ia = I[f] * 3, ib = I[f + 1] * 3, ic = I[f + 2] * 3;
      const near = (k) => (P[k] - cx) ** 2 + (P[k + 1] - cy) ** 2 + (P[k + 2] - cz) ** 2 < reach2;
      if (!near(ia) && !near(ib) && !near(ic)) continue;
      const e1x = P[ib] - P[ia], e1y = P[ib + 1] - P[ia + 1], e1z = P[ib + 2] - P[ia + 2];
      const e2x = P[ic] - P[ia], e2y = P[ic + 1] - P[ia + 1], e2z = P[ic + 2] - P[ia + 2];
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-12) continue;
      nx /= nl; ny /= nl; nz /= nl;
      if (nx * Z[0] + ny * Z[1] + nz * Z[2] < 0.15) continue;
      let poly = [ia, ib, ic].map((k) => {
        const dx = P[k] - cx, dy = P[k + 1] - cy, dz = P[k + 2] - cz;
        return [dx * X[0] + dy * X[1] + dz * X[2], dx * Y[0] + dy * Y[1] + dz * Y[2], dx * Z[0] + dy * Z[1] + dz * Z[2]];
      });
      poly = clip(poly, 0, 1, hx); if (poly.length < 3) continue;
      poly = clip(poly, 0, -1, hx); if (poly.length < 3) continue;
      poly = clip(poly, 1, 1, hy); if (poly.length < 3) continue;
      poly = clip(poly, 1, -1, hy); if (poly.length < 3) continue;
      poly = clip(poly, 2, 1, hz); if (poly.length < 3) continue;
      poly = clip(poly, 2, -1, hz); if (poly.length < 3) continue;
      const emit = (p) => {
        pos.push(cx + X[0] * p[0] + Y[0] * p[1] + Z[0] * p[2] + nx * lift,
          cy + X[1] * p[0] + Y[1] * p[1] + Z[1] * p[2] + ny * lift,
          cz + X[2] * p[0] + Y[2] * p[1] + Z[2] * p[2] + nz * lift);
        nor.push(nx, ny, nz);
        uv.push(p[0] / sx + 0.5, p[1] / sy + 0.5);
      };
      for (let i = 1; i < poly.length - 1; i++) { emit(poly[0]); emit(poly[i]); emit(poly[i + 1]); }
    }
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

// ---------------------------------------------------------------------------------------------
// Particle systems
// ---------------------------------------------------------------------------------------------
class Droplets {
  constructor(scene, max) {
    this.max = max;
    const geo = new THREE.SphereGeometry(1, 6, 4);
    const mat = new THREE.MeshStandardMaterial({ color: 0x6a0207, roughness: 0.15, metalness: 0, envMapIntensity: 1.4 });
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.name = 'bloodDroplets';
    scene.add(this.mesh);
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.s = new Float32Array(max);
    this.flag = new Uint8Array(max); // 1 = drip
    this.src = new Array(max).fill(null); // the receiver (body) it came off: it doesn't splash back onto that one
    this.n = 0;
    this.receivers = [];             // bodies blood can land on: { bounds, nearSurface(x,y,z), dropletHit(a,b), onDroplet(info, vel, size) }
    this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._vel = new THREE.Vector3();
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._sc = new THREE.Vector3();
    this._pos = new THREE.Vector3(); this._dir = new THREE.Vector3();
  }
  emit(x, y, z, vx, vy, vz, size, flag = 0) {
    let i = this.n;
    if (i >= this.max) i = (Math.random() * this.max) | 0; else this.n++;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.s[i] = size; this.flag[i] = flag;
    let src = null;
    for (const r of this.receivers) if (r.nearSurface(x, y, z)) { src = r; break; }
    this.src[i] = src;
  }
  _remove(i) {
    const { p, v, s } = this, k = i * 3, last = --this.n;
    if (i === last) { this.src[i] = null; return; }
    p[k] = p[last * 3]; p[k + 1] = p[last * 3 + 1]; p[k + 2] = p[last * 3 + 2];
    v[k] = v[last * 3]; v[k + 1] = v[last * 3 + 1]; v[k + 2] = v[last * 3 + 2];
    s[i] = s[last]; this.flag[i] = this.flag[last]; this.src[i] = this.src[last]; this.src[last] = null;
  }
  // Swept test of one droplet's step against the receivers (bodies). Returns true if it struck one.
  _hitReceiver(i, ox, oy, oz) {
    const { p, v } = this, k = i * 3;
    for (const r of this.receivers) {
      const b = r.bounds;
      if (!b || r === this.src[i]) continue;
      const dx = p[k] - b.center.x, dy = p[k + 1] - b.center.y, dz = p[k + 2] - b.center.z;
      const step = Math.hypot(p[k] - ox, p[k + 1] - oy, p[k + 2] - oz);
      if (dx * dx + dy * dy + dz * dz > (b.radius + step) ** 2) continue;
      const info = r.dropletHit(this._a.set(ox, oy, oz), this._b.set(p[k], p[k + 1], p[k + 2]));
      if (!info) continue;
      r.onDroplet(info, this._vel.set(v[k], v[k + 1], v[k + 2]), this.s[i]);
      return true;
    }
    return false;
  }
  update(dt, heightAt, onLand, onWorld) {
    const { p, v, s } = this;
    for (let i = 0; i < this.n; i++) {
      const k = i * 3;
      const sp = Math.hypot(v[k], v[k + 1], v[k + 2]);
      const drag = Math.max(0, 1 - (0.6 + 0.004 / s[i]) * 0.08 * sp * dt);
      v[k] *= drag; v[k + 1] = v[k + 1] * drag - GRAVITY * dt; v[k + 2] *= drag;
      const ox = p[k], oy = p[k + 1], oz = p[k + 2];
      p[k] += v[k] * dt; p[k + 1] += v[k + 1] * dt; p[k + 2] += v[k + 2] * dt;
      if (this.receivers.length && this._hitReceiver(i, ox, oy, oz)) { this._remove(i); i--; continue; }
      if (onWorld && onWorld(ox, oy, oz, p[k], p[k + 1], p[k + 2], s[i], sp)) { this._remove(i); i--; continue; }
      const gy = heightAt(p[k], p[k + 2]);
      if (p[k + 1] <= gy + 0.005) {
        onLand(p[k], gy, p[k + 2], s[i], sp, this.flag[i]);
        this._remove(i);
        i--;
      }
    }
    for (let i = 0; i < this.n; i++) {
      const k = i * 3;
      this._pos.set(p[k], p[k + 1], p[k + 2]);
      this._dir.set(v[k], v[k + 1], v[k + 2]);
      const sp = this._dir.length();
      if (sp > 1e-4) this._q.setFromUnitVectors(UP, this._dir.multiplyScalar(1 / sp)); else this._q.identity();
      this._sc.set(s[i], s[i] + Math.min(0.05, sp * 0.007), s[i]);
      this._m.compose(this._pos, this._q, this._sc);
      this.mesh.setMatrixAt(i, this._m);
    }
    this.mesh.count = this.n;
    if (this.warm && this.n === 0) {
      this.mesh.setMatrixAt(0, this._m.makeTranslation(0, -500, 0));
      this.mesh.count = 1;
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

class Mist {
  constructor(scene, max) {
    this.max = max;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3);
    this.size = new Float32Array(max);
    this.alpha = new Float32Array(max);
    this.seed = new Float32Array(max);
    this.geo.setAttribute('aSeed', new THREE.BufferAttribute(this.seed, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 }, uColor: { value: new THREE.Color(0.2, 0.012, 0.014) } },
      // Not a flat soft disc: each puff is broken up by its own noise into wisps and a speckle of fine droplets,
      // so it reads as a blood mist that thins out, not a floating circle.
      vertexShader: `attribute float aSize; attribute float aAlpha; attribute float aSeed; varying float vA; varying float vS; uniform float uScale;
        void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = aSize * uScale / max(0.1, -mv.z);
        gl_Position = projectionMatrix * mv; vA = aAlpha; vS = aSeed; }`,
      fragmentShader: `varying float vA; varying float vS; uniform vec3 uColor;
        float h(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y); }
        void main(){ vec2 uv = gl_PointCoord - 0.5; float d = length(uv) * 2.0;
          float fall = smoothstep(1.0, 0.0, d);
          vec2 q = uv * 5.0 + vS * 37.0;
          float n = vn(q) * 0.6 + vn(q * 2.7 + 5.3) * 0.4;
          float wisp = fall * fall * smoothstep(0.25, 0.75, n);
          float speck = step(0.8, vn(uv * 26.0 + vS * 53.0)) * smoothstep(1.0, 0.2, d) * 0.8;
          float a = max(wisp, speck) * vA;
          if (a < 0.004) discard;
          gl_FragColor = vec4(uColor * (1.0 + 0.9 * speck), a); }`,
      transparent: true, depthWrite: false,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
    this.parts = [];
  }
  emit(x, y, z, vx, vy, vz, size, life, alpha) {
    if (this.parts.length >= this.max) this.parts.shift();
    this.parts.push({ x, y, z, vx, vy, vz, s0: size, life, t: 0, a: alpha, seed: Math.random() });
  }
  update(dt) {
    this.mat.uniforms.uScale.value = innerHeight * 0.85;
    const ps = this.parts;
    for (let i = ps.length - 1; i >= 0; i--) {
      const q = ps[i];
      q.t += dt;
      if (q.t >= q.life) { ps.splice(i, 1); continue; }
      const damp = Math.exp(-3.5 * dt);
      q.vx *= damp; q.vy = q.vy * damp - 0.4 * dt; q.vz *= damp;
      q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
    }
    for (let i = 0; i < ps.length; i++) {
      const q = ps[i], k = q.t / q.life;
      this.pos[i * 3] = q.x; this.pos[i * 3 + 1] = q.y; this.pos[i * 3 + 2] = q.z;
      this.size[i] = q.s0 * (1 + k * 1.5);
      this.alpha[i] = q.a * Math.pow(1 - k, 2.2); // thins out fast
      this.seed[i] = q.seed;
    }
    this.geo.setDrawRange(0, ps.length);
    for (const n of ['position', 'aSize', 'aAlpha', 'aSeed']) this.geo.attributes[n].needsUpdate = true;
  }
}

// Flat ground decals, a few texture variants. Nothing is ever recycled: when a batch fills up another one is
// added, so every drop that hits the ground stays there until clear() (the player's death resets the field).
// Ground / wall blood decals. Two things keep the count (and the frame time) down over a long fight:
//  - clumping: a drop landing on or next to an existing splat merges into it (the splat grows, up to `maxSize`)
//    instead of adding another decal, so a soaked patch is a few big stains, not thousands of dots;
//  - fading: each splat stays fully visible for HOLD seconds after it was last added to, then fades out over FADE
//    seconds and its slot is freed.
const SPLAT_HOLD = 75, SPLAT_FADE = 45;
const MAX_POOLS = 40;
const CLUMP_CELL = 0.6;
function alphaMaterial(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float instAlpha;\nvarying float vInstAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInstAlpha = instAlpha;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vInstAlpha;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vInstAlpha;');
  };
  mat.customProgramCacheKey = () => 'bloodSplatAlpha';
  return mat;
}
class Splats {
  // bright: colour gain (upright surfaces mostly sit in shade or side light, where dark blood reads black)
  // maxSize: how big a clump may grow (0 = never merge, e.g. runs hanging down a wall)
  // makeMat: material per texture (default: lit decals); reach: how close (relative to the sizes) a drop must land
  // to join a splat. dirty: set whenever anything changed (the blood field re-renders then).
  constructor(scene, textures, perVariant, bright = 1, maxSize = 1.1, { makeMat = null, reach = 0.55 } = {}) {
    this.scene = scene;
    this.per = perVariant;
    this.bright = bright;
    this.maxSize = maxSize;
    this.reach = reach;
    this.dirty = true;
    this.materials = textures.map((tex) => makeMat ? makeMat(tex) : alphaMaterial(new THREE.MeshLambertMaterial({
      map: tex, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    })));
    this.geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.chunks = this.materials.map((mat, i) => [this._chunk(mat, i)]);
    this.grid = new Map();   // clump lookup: cell -> splat records
    this.count = 0;
    this._fadeT = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion(); this._q2 = new THREE.Quaternion();
    this._p = new THREE.Vector3(); this._s = new THREE.Vector3(); this._c = new THREE.Color();
  }
  _chunk(mat, i) {
    const geo = this.geo.clone();
    const alpha = new THREE.InstancedBufferAttribute(new Float32Array(this.per).fill(1), 1);
    alpha.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('instAlpha', alpha);
    const m = new THREE.InstancedMesh(geo, mat, this.per);
    m.frustumCulled = false; m.receiveShadow = true; m.renderOrder = 2;
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(this.per * 3), 3);
    m.name = 'bloodSplats' + i;
    // one hidden instance far underground so the shader compiles at startup, not on the first hit
    m.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, -500, 0));
    m.count = 1;
    m.userData.next = 0;
    m.userData.recs = [];
    this.scene.add(m);
    return m;
  }
  get total() { return this.count; }
  _key(x, y, z) {
    const c = CLUMP_CELL;
    return (Math.floor(x / c) + 4096) * 67108864 + (Math.floor(y / c) + 512) * 8192 + (Math.floor(z / c) + 4096);
  }
  _bucket(r, on) {
    const k = this._key(r.x, r.y, r.z);
    if (on) { let b = this.grid.get(k); if (!b) this.grid.set(k, b = []); b.push(r); r.key = k; }
    else { const b = this.grid.get(r.key); if (b) { const i = b.indexOf(r); if (i >= 0) b.splice(i, 1); if (!b.length) this.grid.delete(r.key); } }
  }
  // the nearest splat (same surface facing) close enough for a new one of `size` at (x, y, z) to run into it
  _near(x, y, z, normal, size) {
    const c = CLUMP_CELL;
    let best = null, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const b = this.grid.get(this._key(x + dx * c, y + dy * c, z + dz * c));
      if (!b) continue;
      for (const r of b) {
        const d = (r.x - x) ** 2 + (r.y - y) ** 2 + (r.z - z) ** 2;
        const reach = (r.size + size) * this.reach;
        if (d < reach * reach && d < bd && r.nx * normal.x + r.ny * normal.y + r.nz * normal.z > 0.8) { best = r; bd = d; }
      }
    }
    return best;
  }
  _write(r) {
    this.dirty = true;
    this._p.set(r.x, r.y, r.z);
    this._s.set(r.size * r.sx, 1, r.size * r.sz);
    this._m.compose(this._p, r.q, this._s);
    r.m.setMatrixAt(r.i, this._m);
    r.m.instanceMatrix.needsUpdate = true;
  }
  // A decal lying on a surface. down: the texture's top edge sits at (x, y, z) and it hangs down the surface
  // (a run of blood, len long), instead of a randomly turned splat centred there.
  add(x, y, z, normal, size, down = false, len = size) {
    if (!down && this.maxSize > 0) {
      const r = this._near(x, y, z, normal, size);
      if (r) {
        // run into it: the stain grows by (some of) the new one's area, its middle drifts toward it
        r.age = 0;
        if (r.size < this.maxSize) {
          const ns = Math.min(this.maxSize, Math.sqrt(r.size * r.size + 0.45 * size * size));
          const w = Math.min(0.5, (0.45 * size * size) / (ns * ns));
          this._bucket(r, false);
          r.x += (x - r.x) * w; r.y += (y - r.y) * w; r.z += (z - r.z) * w;
          r.size = ns;
          this._bucket(r, true);
          this._write(r);
        }
        if (r.alpha < 1) this._setAlpha(r, 1);
        return;
      }
    }
    const v = (Math.random() * this.chunks.length) | 0, list = this.chunks[v];
    let m = list.find((c) => c.userData.next < this.per);
    if (!m) { m = this._chunk(this.materials[v], v); list.push(m); }
    const i = m.userData.next++;
    m.count = Math.max(1, m.userData.next);
    this._p.set(x, y, z).addScaledVector(normal, 0.012);
    const r = { m, i, x: this._p.x, y: this._p.y, z: this._p.z, nx: normal.x, ny: normal.y, nz: normal.z, size, sx: 1, sz: 1, q: new THREE.Quaternion(), age: 0, alpha: 1, key: 0 };
    if (down) {
      // plane: +Y = surface normal, -Z = texture top (uphill along the surface)
      const up = _up.set(0, 1, 0).addScaledVector(normal, -normal.y).normalize();
      const zx = _zx.copy(up).negate(), xx = _xx.crossVectors(normal, zx);
      this._m.makeBasis(xx, normal, zx);
      r.q.setFromRotationMatrix(this._m);
      this._p.addScaledVector(up, -len / 2);
      r.x = this._p.x; r.y = this._p.y; r.z = this._p.z;
      r.sx = 1; r.sz = len / size;
      r.run = true;
    } else {
      r.q.setFromUnitVectors(UP, normal);
      this._q2.setFromAxisAngle(UP, Math.random() * Math.PI * 2);
      r.q.multiply(this._q2);
      r.sx = rand(0.85, 1.2); r.sz = rand(0.85, 1.2);
      if (this.maxSize > 0) this._bucket(r, true);
    }
    m.userData.recs[i] = r;
    this._write(r);
    this._setAlpha(r, 1);
    const b = rand(0.7, 1.15) * this.bright;
    if (this.bright > 1) m.setColorAt(i, this._c.setRGB(b * 1.25, b * 0.7, b * 0.72)); // stay red, not brown, when brightened
    else m.setColorAt(i, this._c.setRGB(b * 1.1, b * 0.92, b * 0.92));
    m.instanceColor.needsUpdate = true;
    this.count++;
  }
  _setAlpha(r, a) {
    this.dirty = true;
    r.alpha = a;
    const at = r.m.geometry.attributes.instAlpha;
    at.array[r.i] = a;
    at.needsUpdate = true;
  }
  // Free a splat's slot: the chunk's last splat moves into it.
  _remove(r) {
    const m = r.m, recs = m.userData.recs, last = m.userData.next - 1;
    if (!r.run && this.maxSize > 0) this._bucket(r, false);
    if (r.i !== last) {
      const o = recs[last];
      m.getMatrixAt(last, this._m); m.setMatrixAt(r.i, this._m);
      m.getColorAt(last, this._c); m.setColorAt(r.i, this._c);
      o.i = r.i; recs[r.i] = o;
      const at = m.geometry.attributes.instAlpha; at.array[r.i] = o.alpha; at.needsUpdate = true;
    }
    recs.length = last;
    m.userData.next = last;
    if (last === 0) m.setMatrixAt(0, this._m.makeTranslation(0, -500, 0));
    m.count = Math.max(1, last);
    m.instanceMatrix.needsUpdate = true;
    m.instanceColor.needsUpdate = true;
    this.count--;
    this.dirty = true;
  }
  // Age everything (a few times a second is plenty): old splats fade out and go.
  update(dt) {
    this._fadeT += dt;
    if (this._fadeT < 0.25) return;
    const step = this._fadeT;
    this._fadeT = 0;
    for (const list of this.chunks) for (const m of list) {
      const recs = m.userData.recs;
      for (let i = m.userData.next - 1; i >= 0; i--) {
        const r = recs[i];
        r.age += step;
        if (r.age <= SPLAT_HOLD) continue;
        const a = 1 - (r.age - SPLAT_HOLD) / SPLAT_FADE;
        if (a <= 0) this._remove(r);
        else this._setAlpha(r, a);
      }
    }
  }
  clear() {
    this.dirty = true;
    this.grid.clear();
    this.count = 0;
    for (const list of this.chunks) {
      for (const m of list.splice(1)) { m.removeFromParent(); m.geometry.dispose(); m.dispose(); }
      const m = list[0];
      m.setMatrixAt(0, this._m.makeTranslation(0, -500, 0));
      m.count = 1; m.userData.next = 0; m.userData.recs = [];
      m.instanceMatrix.needsUpdate = true;
    }
  }
}

const GRID = 2;
const WALL_BRIGHT = 3.2;
const _wc = new THREE.Vector3(), _wa = new THREE.Vector3(), _wd = new THREE.Vector3(), _wn = new THREE.Vector3(), _wm = new THREE.Matrix4(), _wm2 = new THREE.Matrix4();
const _wnm = new THREE.Matrix3(), _sn = new THREE.Vector3(), _sp = new THREE.Vector3(), _sp2 = new THREE.Vector3();
const _up = new THREE.Vector3(), _zx = new THREE.Vector3(), _xx = new THREE.Vector3();

// Ground blood as one field instead of separate decals, so stains that touch flow into each other (metaballs):
// every ground splat and pool is drawn, additively, as a soft density stamp into a top-down map of the ground
// around the player; the terrain shader paints blood wherever the summed density passes a threshold. Two drops side
// by side become one stain with a smooth outline, a soaked patch one big puddle. Fading splats lose density, so a
// stain shrinks back from its edges as it soaks in. Blood beyond the map's window isn't drawn (it follows the player).
const FIELD_RES = 4096, FIELD_SPAN = 64, FIELD_SHIFT = 8;
class BloodField {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.rt = new THREE.WebGLRenderTarget(FIELD_RES, FIELD_RES, {
      type: THREE.HalfFloatType, format: THREE.RedFormat, depthBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    });
    const h = FIELD_SPAN / 2;
    this.cam = new THREE.OrthographicCamera(-h, h, h, -h, 1, 3000);
    this.cam.rotation.set(-Math.PI / 2, 0, 0);   // looking straight down: screen up = world -Z
    this.cx = 0; this.cz = 0;
    this.uniforms = { bloodMap: { value: this.rt.texture }, bloodWin: { value: new THREE.Vector3(0, 0, FIELD_SPAN) } };
    this.dirty = true;
    this._cc = new THREE.Color();
    this.poolGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.poolGeo.setAttribute('instAlpha', new THREE.Float32BufferAttribute([1, 1, 1, 1], 1));
  }
  // additive density stamp (instanced splats or a single pool mesh); gain scales how thick it is
  stampMaterial(tex, gain = 1) {
    return new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, gain: { value: gain } },
      vertexShader: /* glsl */`
        attribute float instAlpha;
        varying vec2 vUv;
        varying float vA;
        void main() {
          vUv = uv;
          vA = instAlpha;
          #ifdef USE_INSTANCING_COLOR
          vA *= instanceColor.r;
          #endif
          vec4 p = vec4(position, 1.0);
          #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          #endif
          gl_Position = projectionMatrix * viewMatrix * modelMatrix * p;
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D map;
        uniform float gain;
        varying vec2 vUv;
        varying float vA;
        void main() { gl_FragColor = vec4(texture2D(map, vUv).r * 2.0 * vA * gain, 0.0, 0.0, 1.0); }`,
      transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
  }
  // Paint the field onto the terrain: dark red where it passes the threshold, darker and wetter where it's thick.
  attach(material) {
    const U = this.uniforms;
    material.onBeforeCompile = (sh) => {
      sh.uniforms.bloodMap = U.bloodMap; sh.uniforms.bloodWin = U.bloodWin;
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vBloodXZ;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          #ifdef USE_INSTANCING
          vBloodXZ = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xz;
          #else
          vBloodXZ = (modelMatrix * vec4(transformed, 1.0)).xz;
          #endif`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D bloodMap;\nuniform vec3 bloodWin;\nvarying vec2 vBloodXZ;\nfloat bloodA = 0.0, bloodCore = 0.0;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            vec2 bUv = vec2((vBloodXZ.x - bloodWin.x) / bloodWin.z + 0.5, 0.5 - (vBloodXZ.y - bloodWin.y) / bloodWin.z);
            float bD = texture2D(bloodMap, bUv).r;
            bD *= smoothstep(0.5, 0.43, max(abs(bUv.x - 0.5), abs(bUv.y - 0.5)));   // thins out toward the window edge
            float bW = max(fwidth(bD) * 0.7, 0.015);
            bloodA = smoothstep(0.5 - bW, 0.5 + bW, bD);
            bloodCore = smoothstep(0.8, 4.0, bD);
            vec3 bCol = mix(vec3(0.062, 0.0016, 0.0024), vec3(0.016, 0.0004, 0.0006), bloodCore);
            diffuseColor.rgb = mix(diffuseColor.rgb, bCol, bloodA * 0.97);
          }`)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, mix(0.6, 0.3, bloodCore), bloodA);')
        // wet, but don't mirror the sky: keep the sun's glint, damp the environment reflection
        .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#if defined( RE_IndirectSpecular )\nradiance *= mix(1.0, 0.3, bloodA);\n#endif');
    };
    material.customProgramCacheKey = () => 'terrainBloodField';
    material.needsUpdate = true;
  }
  // Re-draw the map if anything changed, or the player wandered far enough that the window has to follow.
  render(focus) {
    if (focus && Math.max(Math.abs(focus.x - this.cx), Math.abs(focus.z - this.cz)) > FIELD_SHIFT) {
      this.cx = Math.round(focus.x); this.cz = Math.round(focus.z);
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.cam.position.set(this.cx, 1500, this.cz);
    this.cam.updateMatrixWorld();
    this.uniforms.bloodWin.value.set(this.cx, this.cz, FIELD_SPAN);
    const r = this.renderer, prevRT = r.getRenderTarget(), prevAlpha = r.getClearAlpha();
    r.getClearColor(this._cc);
    const prevShadow = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    r.setRenderTarget(this.rt);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.render(this.scene, this.cam);
    r.setRenderTarget(prevRT);
    r.setClearColor(this._cc, prevAlpha);
    r.shadowMap.autoUpdate = prevShadow;
  }
}

// A blood pool that spreads as volume is added: a thick stamp in the blood field, so it runs together with the
// splats around it.
const POOL_R = 1.5;
const POOL_BODY = 0.69;   // the pool stamp's outline spans about this much of its quad
class Pool {
  constructor(gore, x, z, tex) {
    this.gore = gore;
    this.center = new THREE.Vector3(x, gore.world.heightAt(x, z), z);
    this.volume = 0; this.radius = 0.02; this.opacity = 1; this.age = 0; this.dead = false;
    this.mat = gore.field.stampMaterial(tex, 2.6);
    this.mesh = new THREE.Mesh(gore.field.poolGeo, this.mat);
    this.mesh.position.copy(this.center);
    this.mesh.rotation.y = Math.random() * Math.PI * 2;
    this.mesh.frustumCulled = false;
    gore.field.scene.add(this.mesh);
    this._apply();
  }
  add(litres) { if (!this.dead) { this.volume += litres; this.age = 0; this.opacity = 1; } }
  _apply() {
    this.mesh.scale.setScalar(Math.max(0.001, this.radius * 2 / POOL_BODY));
    this.mat.uniforms.gain.value = 2.6 * this.opacity;
    this.mesh.visible = this.radius > 0.025 && this.opacity > 0.01;
    this.gore.field.dirty = true;
  }
  update(dt) {
    const r0 = this.radius, o0 = this.opacity;
    // left alone long enough, it soaks in and fades away (see SPLAT_HOLD / SPLAT_FADE)
    this.age += dt;
    if (this.age > SPLAT_HOLD) this.opacity = Math.max(0, 1 - (this.age - SPLAT_HOLD) / SPLAT_FADE);
    // ~1.6 mm film thickness; a pool spreads slowly (viscous) and stops at POOL_R.
    const target = Math.min(POOL_R * 0.98, Math.sqrt((this.volume * 0.001) / (Math.PI * 0.0016))); // litres -> m^3
    if (target > this.radius) this.radius = Math.min(target, this.radius + dt * (0.03 + 0.12 * (target - this.radius)));
    if (this.radius !== r0 || this.opacity !== o0) this._apply();
  }
  dispose() {
    this.dead = true;
    this.mesh.removeFromParent();
    this.mat.dispose();
    this.gore.field.dirty = true;
  }
}

// ---------------------------------------------------------------------------------------------
// Gore system
// ---------------------------------------------------------------------------------------------
export class Gore {
  constructor(scene, world, audio) {
    this.scene = scene;
    this.world = world;
    this.audio = audio;
    this.droplets = new Droplets(scene, 3200);
    this.mist = new Mist(scene, 420);
    // blood on the terrain is one merged field; splats on raised flat tops (rocks, ruin floors) stay decals
    this.field = new BloodField(world.renderer);
    for (const m of world.groundMaterials ?? [world.terrain.material]) this.field.attach(m);
    this.splats = new Splats(this.field.scene, [0, 1, 2, 3, 4, 5].map(() => densityStamp()), 500, 1, 1.1,
      { makeMat: (t) => this.field.stampMaterial(t), reach: 0.3 });
    this.ledgeSplats = new Splats(scene, [0, 1, 2].map(groundSplatTexture), 150);
    this.pools = [];
    this.poolTex = densityStamp(true);
    // a zero-strength pool stamp kept in the field so its shader variant compiles now, not on the first death
    const warmPool = new THREE.Mesh(this.field.poolGeo, this.field.stampMaterial(this.poolTex, 0));
    warmPool.frustumCulled = false;
    this.field.scene.add(warmPool);
    this.lastDripSound = 0;
    this.time = 0;
    this._n = new THREE.Vector3();

    const slash = [slashTextures(), slashTextures()];
    const stab = punctureTextures(true), arrow = punctureTextures(false);
    const woundMat = (t, bumpScale = 2.5) => new THREE.MeshStandardMaterial({
      map: t.map, bumpMap: t.bump, bumpScale, transparent: true, depthWrite: false, alphaTest: 0.02,
      roughness: 0.3, metalness: 0, envMapIntensity: 1.3,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    this.materials = {
      slash: slash.map((t) => woundMat(t)),
      stab: woundMat(stab),
      arrow: woundMat(arrow),
      splatter: new THREE.MeshStandardMaterial({
        map: splatterTexture(), transparent: true, depthWrite: false, alphaTest: 0.02, roughness: 0.35, metalness: 0,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, opacity: 0.9,
      }),
      // bludgeon wounds: a matte swollen bruise under a wet burst split / a caved-in crater, and a ring of spatter
      bruise: [bruiseTextures(), bruiseTextures()].map((t) => new THREE.MeshStandardMaterial({
        map: t.map, bumpMap: t.bump, bumpScale: 4, transparent: true, depthWrite: false, alphaTest: 0.01,
        roughness: 0.7, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2.6, polygonOffsetUnits: -2.6,
      })),
      burst: [burstTextures(), burstTextures(), burstTextures()].map((t) => woundMat(t, 3)),
      crush: [crushTextures(), crushTextures()].map((t) => woundMat(t, 4)),
      spatterBurst: new THREE.MeshStandardMaterial({
        map: radialSplatterTexture(), transparent: true, depthWrite: false, alphaTest: 0.02, roughness: 0.35, metalness: 0,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, opacity: 0.9,
      }),
    };
    this.streakTextures = [streakTexture(), streakTexture(), streakTexture()];
    // blood running down trees / rocks / ruins (instanced like the ground splats; never removed)
    this.wallRuns = new Splats(scene, this.streakTextures, 200, WALL_BRIGHT, 0);
    this.wallSplats = new Splats(scene, [0, 1, 2].map(groundSplatTexture), 300, WALL_BRIGHT, 0.7);
    this._ray = new THREE.Raycaster();
    this._grid = null;           // world colliders bucketed for the droplet-vs-obstacle test (built on first use)
    this._rayBudget = 0;
    // droplets landing on a body (other people's blood on you); cloned per stain so each can dry on its own
    this.impactTextures = [impactSplatTexture(), impactSplatTexture(), impactSplatTexture()];
    this.impactMaterial = new THREE.MeshStandardMaterial({
      transparent: true, depthWrite: false, alphaTest: 0.03, roughness: 0.2, metalness: 0, envMapIntensity: 1.4,
      polygonOffset: true, polygonOffsetFactor: -3.2, polygonOffsetUnits: -3.2,
    });
    this.streakMaterial = new THREE.MeshStandardMaterial({
      transparent: true, depthWrite: false, alphaTest: 0.02, roughness: 0.22, metalness: 0, envMapIntensity: 1.3,
      polygonOffset: true, polygonOffsetFactor: -3.5, polygonOffsetUnits: -3.5,
    });
    this._warmup();
  }

  // Render every gore material once (hidden underground) so shaders compile at load, avoiding a hitch on the first hit.
  _warmup() {
    this.warmT = 2;
    this.droplets.warm = true;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 0, 0, 0.01], 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1], 2));
    this.warmGroup = new THREE.Group();
    this.warmGroup.position.set(0, -500, 0);
    const streak = this.makeStreakMaterial();
    this.warmMats = [streak];
    const impact = this.makeImpactMaterial();
    this.warmMats.push(impact);
    const M = this.materials;
    for (const m of [...M.slash, M.stab, M.arrow, M.splatter, ...M.bruise, ...M.burst, ...M.crush, M.spatterBurst, streak, impact]) {
      const mesh = new THREE.Mesh(geo, m);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.warmGroup.add(mesh);
    }
    this.warmGeo = geo;
    this.scene.add(this.warmGroup);
    this.mist.emit(0, -500, 0, 0, 0, 0, 0.01, 2.5, 0);
  }

  // Material for a growing streak (its own texture transform).
  makeStreakMaterial() {
    const tex = this.streakTextures[(Math.random() * this.streakTextures.length) | 0].clone();
    tex.needsUpdate = true;
    const mat = this.streakMaterial.clone();
    mat.map = tex;
    return mat;
  }
  // Material for one blood stain landed on a body (shares one of a few textures; its own colour/roughness for drying).
  makeImpactMaterial() {
    const mat = this.impactMaterial.clone();
    mat.map = this.impactTextures[(Math.random() * this.impactTextures.length) | 0];
    return mat;
  }
  get receivers() { return this.droplets.receivers; }
  static setStreakProgress(mat, p) {
    p = Math.max(0.02, Math.min(1, p));
    mat.map.repeat.set(1, 1 / p);
    mat.map.offset.set(0, 1 - 1 / p);
  }

  // Droplets thrown from origin, mainly along dir.
  spray(origin, dir, { count = 20, speed = 3, spread = 0.35, size = 0.008, upBias = 0.15 } = {}) {
    const d = this._n;
    count = Math.round(count * GORE.sprayCount); speed *= GORE.spraySpeed; size *= GORE.spraySize;
    for (let i = 0; i < count; i++) {
      d.set(dir.x + (Math.random() - 0.5) * 2 * spread, dir.y + upBias + (Math.random() - 0.5) * 2 * spread,
        dir.z + (Math.random() - 0.5) * 2 * spread).normalize();
      const sp = speed * rand(0.35, 1.25);
      const s = size * (0.18 + 0.7 * Math.random() * Math.random());
      this.droplets.emit(origin.x + rand(-0.01, 0.01), origin.y + rand(-0.01, 0.01), origin.z + rand(-0.01, 0.01),
        d.x * sp, d.y * sp, d.z * sp, s);
    }
  }
  drip(origin, size = 0.005) {
    this.droplets.emit(origin.x, origin.y - 0.01, origin.z, rand(-0.05, 0.05), rand(-0.3, 0), rand(-0.05, 0.05), size * rand(0.5, 0.8), 1);
  }
  puff(origin, dir, { count = 4, size = 0.12, speed = 1.2, alpha = 0.4, life = 0.9 } = {}) {
    count = Math.round(count * GORE.puffCount); size *= GORE.puffSize; alpha = Math.min(0.85, alpha * GORE.puffAlpha);
    for (let i = 0; i < count; i++) {
      const sp = speed * rand(0.3, 1);
      this.mist.emit(origin.x, origin.y, origin.z,
        (dir.x + rand(-0.5, 0.5)) * sp, (dir.y + rand(-0.3, 0.5)) * sp, (dir.z + rand(-0.5, 0.5)) * sp,
        size * rand(0.6, 1.3), life * rand(0.7, 1.3), alpha * rand(0.6, 1));
    }
  }
  groundNormal(x, z, out) {
    const h = this.world.heightAt, e = 0.3;
    return out.set(h(x - e, z) - h(x + e, z), 2 * e, h(x, z - e) - h(x, z + e)).normalize();
  }
  // A pool at (x, z): one already spreading right there is reused rather than stacking another on top.
  createPool(x, z) {
    for (const q of this.pools) if (Math.hypot(q.center.x - x, q.center.z - z) < 0.55) return q;
    const p = new Pool(this, x, z, this.poolTex);
    this.pools.push(p);
    // too many on the field: the oldest untouched ones start to fade now
    if (this.pools.length > MAX_POOLS) {
      const idle = this.pools.filter((q) => q.age > 4 && q.age < SPLAT_HOLD).sort((a, b) => b.age - a.age);
      for (const q of idle.slice(0, this.pools.length - MAX_POOLS)) q.age = SPLAT_HOLD;
    }
    return p;
  }
  // ---- blood on trees, rocks, ruins ----
  _buildGrid() {
    this._grid = new Map();
    for (const c of this.world.colliders ?? []) {
      const r = c.r + 0.2;
      for (let gx = Math.floor((c.x - r) / GRID); gx <= Math.floor((c.x + r) / GRID); gx++) {
        for (let gz = Math.floor((c.z - r) / GRID); gz <= Math.floor((c.z + r) / GRID); gz++) {
          const k = gx * 4096 + gz;
          if (!this._grid.has(k)) this._grid.set(k, []);
          this._grid.get(k).push(c);
        }
      }
    }
  }
  // A droplet's step from o to p: did it strike an obstacle? Leaves a splat (and a run down it if it was a big one).
  _dropletWorld(ox, oy, oz, x, y, z, size, speed) {
    const cell = this._grid.get(Math.floor(x / GRID) * 4096 + Math.floor(z / GRID));
    if (!cell) return false;
    let near = null;
    for (const c of cell) if ((x - c.x) ** 2 + (z - c.z) ** 2 < (c.r + 0.15) ** 2) { near = c; break; }
    if (!near) return false;
    const a = _wa.set(ox, oy, oz), d = _wd.set(x - ox, y - oy, z - oz);
    const len = d.length();
    if (len < 1e-5) return false;
    d.divideScalar(len);
    if (this._rayBudget <= 0) {
      // out of raycasts this frame: use the surface a recent drop found on this obstacle, if it's close by
      const f = near.blood;
      if (!f || f.p.distanceToSquared(a) > 0.5) return false;
      const da = _wc.subVectors(a, f.p).dot(f.n), db = da + d.dot(f.n) * len;
      if (da < 0 || db > 0) return false;
      const hp = _wc.copy(a).addScaledVector(d, len * da / (da - db));
      this._splatHit(hp, f.n, size, speed);
      return true;
    }
    this._rayBudget--;
    this._ray.set(a, d);
    this._ray.near = 0; this._ray.far = len + 0.03;
    const h = this._ray.intersectObjects(this.world.arrowTargets, false)[0];
    if (!h) return false;
    const n = this._hitNormal(h, d);
    near.blood ??= { p: new THREE.Vector3(), n: new THREE.Vector3() };
    near.blood.p.copy(h.point); near.blood.n.copy(n);
    this._splatHit(h.point, n, size, speed);
    return true;
  }
  _splatHit(p, n, size, speed) {
    this.splatSurface(p, n, Math.min(0.45, (size * 13 + speed * 0.006) * GORE.splatSize));
    if (size > 0.006 && Math.random() < 0.3) this.runDown(p, n, size * 3.2, rand(0.12, 0.4));
  }
  _hitNormal(h, d) {
    const n = _wn.set(0, 0, 0);
    if (h.face) {
      n.copy(h.face.normal);
      _wm.copy(h.object.matrixWorld);
      if (h.instanceId != null && h.object.isInstancedMesh) {
        h.object.getMatrixAt(h.instanceId, _wm2);
        _wm.multiply(_wm2);
      }
      n.applyMatrix3(_wnm.getNormalMatrix(_wm)).normalize();
    }
    if (n.lengthSq() < 0.5) n.copy(d).negate();
    if (n.dot(d) > 0) n.negate();
    return n;
  }
  // A stain on a solid surface (any orientation).
  splatSurface(p, n, size) {
    const S = n.y <= 0.8 ? this.wallSplats : Math.abs(p.y - this.world.heightAt(p.x, p.z)) < 0.15 ? this.splats : this.ledgeSplats;
    S.add(p.x, p.y, p.z, n, size);
  }
  // A run of blood hanging down a surface from p.
  runDown(p, n, width, len) {
    if (Math.abs(n.y) > 0.25) return; // only down something upright (on a slope a flat run would hang off it)
    len = Math.min(len, p.y - this.world.heightAt(p.x, p.z) - 0.03);
    if (len < 0.06) return;
    this.wallRuns.add(p.x, p.y, p.z, n, width, true, len);
  }
  // A body pinned to (or slammed against) something: the surface behind them is soaked. Each stain is cast onto
  // the real surface (pillars and trunks are round), so nothing hangs in the air.
  soak(point, normal, amount = 1) {
    const n = _sn.copy(normal);
    n.y *= 0.3; n.normalize();
    const side = _sp2.crossVectors(n, UP).normalize();
    const cast = (du, dv) => {
      const o = _sp.copy(point).addScaledVector(side, du).addScaledVector(UP, dv).addScaledVector(n, 0.5);
      this._ray.set(o, _wd.copy(n).negate());
      this._ray.near = 0; this._ray.far = 1.0;
      const h = this._ray.intersectObjects(this.world.arrowTargets, false)[0];
      return h ? { p: h.point, n: this._hitNormal(h, _wd).clone() } : null;
    };
    for (let i = 0; i < Math.round(3 + 4 * amount); i++) {
      const h = cast(rand(-0.22, 0.22), rand(-0.3, 0.2));
      if (h) this.splatSurface(h.p, h.n, rand(0.18, 0.45) * (0.6 + 0.4 * amount));
    }
    for (let i = 0; i < Math.round(2 + 3 * amount); i++) {
      const h = cast(rand(-0.15, 0.15), rand(-0.15, 0.1));
      if (h) this.runDown(h.p, h.n, rand(0.04, 0.09), rand(0.35, 1.0) * (0.6 + 0.4 * amount));
    }
  }

  // Wipe every trace of blood off the ground (and anything still in the air). Not used in play: scene blood
  // fades out on its own (SPLAT_HOLD / SPLAT_FADE).
  clearGround() {
    this.splats.clear();
    this.ledgeSplats.clear();
    this.wallRuns.clear();
    this.wallSplats.clear();
    for (const p of this.pools) p.dispose();
    this.pools = [];
    this.droplets.n = 0;
    this.mist.parts.length = 0;
  }
  removePool(p) {
    const i = this.pools.indexOf(p);
    if (i >= 0) this.pools.splice(i, 1);
    p.dispose();
  }

  update(dt, focus) {
    this.time += dt;
    if (this.warmGroup && (this.warmT -= dt) <= 0) {
      this.warmGroup.removeFromParent();
      this.warmGeo.dispose();
      for (const m of this.warmMats) { if (m.map && m.map !== this.poolTex && !this.impactTextures.includes(m.map)) m.map.dispose(); m.dispose(); }
      this.warmGroup = null;
      this.droplets.warm = false;
    }
    const n = new THREE.Vector3();
    if (!this._grid && this.world.colliders?.length) this._buildGrid();
    this._rayBudget = 28;
    const onWorld = this._grid ? this._dropletWorldFn ??= this._dropletWorld.bind(this) : null;
    this.droplets.update(dt, this.world.heightAt, (x, y, z, size, speed, isDrip) => {
      if (!isDrip && size < 0.0025 && Math.random() < 0.5) return;
      this.splats.add(x, y, z, this.groundNormal(x, z, n), Math.min(0.55, (size * (isDrip ? 11 : 13) + speed * 0.006) * (isDrip ? 1.2 : GORE.splatSize)));
      if (isDrip && this.audio && this.time - this.lastDripSound > 0.22 && Math.random() < 0.5) {
        this.lastDripSound = this.time;
        (this.audio.at ? this.audio.at(new THREE.Vector3(x, y, z)) : this.audio).bloodDrip?.();
      }
    }, onWorld);
    this.mist.update(dt);
    for (const p of this.pools) p.update(dt);
    for (let i = this.pools.length - 1; i >= 0; i--) if (this.pools[i].opacity <= 0) { this.pools[i].dispose(); this.pools.splice(i, 1); }
    this.splats.update(dt);
    this.ledgeSplats.update(dt);
    this.wallSplats.update(dt);
    if (this.splats.dirty) { this.splats.dirty = false; this.field.dirty = true; }
    this.field.render(focus);
    this.wallRuns.update(dt);
  }
}

// ---------------------------------------------------------------------------------------------
// Bloodstained weapons. Every weapon's materials carry a few stain capsules (in the weapon's own space); a hit
// paints one where the steel went into flesh. Stains are per pixel with a ragged noisy edge, darken and go matte.
// ---------------------------------------------------------------------------------------------
const STAINS = 10;
const STAINABLE = new Set();   // weapon groups that can take blood
const _ga = new THREE.Vector3(), _gb = new THREE.Vector3(), _gp = new THREE.Vector3(), _gc = new THREE.Vector3(), _gm = new THREE.Matrix4();

function stainShader(mat, st, meshToGroup) {
  mat.userData.stain = st;
  mat.customProgramCacheKey = () => 'bloodstain';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uStainA = st.a; sh.uniforms.uStainB = st.b; sh.uniforms.uStainM = { value: meshToGroup };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform mat4 uStainM; varying vec3 vStainP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvStainP = (uStainM * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec4 uStainA[${STAINS}]; uniform vec4 uStainB[${STAINS}]; varying vec3 vStainP;
        float stHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float stNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(stHash(i), stHash(i + vec3(1,0,0)), f.x), mix(stHash(i + vec3(0,1,0)), stHash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(stHash(i + vec3(0,0,1)), stHash(i + vec3(1,0,1)), f.x), mix(stHash(i + vec3(0,1,1)), stHash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float stBlood() {
          float n = stNoise(vStainP * 55.0) * 0.6 + stNoise(vStainP * 140.0) * 0.4;
          float b = 0.0;
          for (int i = 0; i < ${STAINS}; i++) {
            vec4 A = uStainA[i]; vec4 B = uStainB[i];
            if (A.w <= 0.0) continue;
            vec3 ab = B.xyz - A.xyz;
            float t = clamp(dot(vStainP - A.xyz, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
            float d = length(vStainP - (A.xyz + ab * t)) / A.w;
            b = max(b, B.w * (1.0 - smoothstep(0.35, 1.0, d + (n - 0.5) * 0.7)));
          }
          return b;
        }`)
      .replace('#include <color_fragment>', '#include <color_fragment>\nfloat stB = stBlood();\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.004, 0.008), stB * 0.92);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.42, stB);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.0, stB);');
  };
  mat.needsUpdate = true;
}

// Make a weapon group take blood. seg: [a, b] the part that goes into people (weapon space), reach: how far
// from that segment a hit point may be and still count as this weapon's.
export function makeStainable(g, seg, reach = 0.16) {
  const st = {
    a: { value: Array.from({ length: STAINS }, () => new THREE.Vector4(0, 0, 0, 0)) },
    b: { value: Array.from({ length: STAINS }, () => new THREE.Vector4(0, 0, 0, 0)) },
    next: 0,
  };
  g.userData.stain = st;
  g.userData.stainSeg = seg;
  g.userData.stainReach = reach;
  g.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(g.matrixWorld).invert();
  g.traverse((o) => {
    if (!o.isMesh || !o.material || Array.isArray(o.material)) return;
    if (!o.material.isMeshStandardMaterial) return;
    // shared (with another copy, or a module-wide fallback material): this one gets its own
    const own = [...(g.userData.allMats ?? []), ...(g.userData.steelMats ?? [])].includes(o.material);
    if (o.material.userData.stain || !own) o.material = o.material.clone();
    stainShader(o.material, st, new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
  });
  STAINABLE.add(g);
  return g;
}
export function forgetStainable(g) { STAINABLE.delete(g); }

function onStage(o) {
  for (let p = o; p; p = p.parent) { if (!p.visible) return false; if (p.isScene) return true; }
  return false;
}

// Blood on whatever steel made this wound. point: the entry (world); dir: the blow's direction; type: hit type.
export function stainWeaponsAt(point, dir, type, power = 1) {
  let best = null, bestD = Infinity;
  for (const g of STAINABLE) {
    if (!onStage(g)) continue;
    const [sa, sb] = g.userData.stainSeg;
    _gm.copy(g.matrixWorld);
    _ga.copy(sa).applyMatrix4(_gm); _gb.copy(sb).applyMatrix4(_gm);
    const ab = _gc.subVectors(_gb, _ga);
    const t = THREE.MathUtils.clamp(_gp.subVectors(point, _ga).dot(ab) / Math.max(ab.lengthSq(), 1e-8), 0, 1);
    const d = _gp.copy(_ga).addScaledVector(ab, t).distanceTo(point);
    if (d < g.userData.stainReach && d < bestD) { bestD = d; best = { g, t }; }
  }
  if (!best) return;
  const { g, t } = best, [sa, sb] = g.userData.stainSeg, st = g.userData.stain;
  const L = sa.distanceTo(sb);
  const at = (u) => new THREE.Vector3().lerpVectors(sa, sb, THREE.MathUtils.clamp(u, 0, 1));
  let a, b, r;
  if (type === 'stab' || type === 'arrow') {
    // in from the point: everything past the entry is wet, plus a smear just behind it
    a = at(t - 0.06 / L); b = at(1); r = 0.05;
  } else if (type === 'blunt') {
    a = at(t - 0.05 / L); b = at(t + 0.05 / L); r = 0.09;
  } else {
    a = at(t - (0.06 + 0.06 * power) / L); b = at(t + (0.06 + 0.06 * power) / L); r = 0.045;
  }
  // a fresh hit near an old stain soaks it further instead of using up a slot
  for (let i = 0; i < STAINS; i++) {
    const A = st.a.value[i], B = st.b.value[i];
    if (A.w > 0 && _ga.set(A.x, A.y, A.z).distanceTo(a) < 0.05 && _gb.set(B.x, B.y, B.z).distanceTo(b) < 0.05) {
      A.w = Math.min(r * 1.6, A.w * 1.12); B.w = Math.min(1, B.w + 0.15);
      return;
    }
  }
  const i = st.next; st.next = (st.next + 1) % STAINS;
  st.a.value[i].set(a.x, a.y, a.z, r);
  st.b.value[i].set(b.x, b.y, b.z, rand(0.75, 0.95));
}
