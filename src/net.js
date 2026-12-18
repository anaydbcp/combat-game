// Online rooms through a small relay on Cloudflare (server/): every player holds one WebSocket to the room, and
// whatever one sends reaches everyone else (or only its `to`), stamped with who sent it. A WebSocket to Cloudflare
// gets through any home router, hotspot or school network, which direct browser-to-browser links often can't.
// The game itself still runs on the HOST's machine (the room only carries its messages), and hosting takes the key
// in .env.development.local: only the full game running on your own computer can open a room.
// Messages are plain objects: { t: type, from: senderId, to?: targetId, ... }; top-level binary fields (ArrayBuffer
// or typed arrays) travel as raw bytes beside the JSON.

const SERVER = (import.meta.env.VITE_SERVER_URL || '').replace(/^http/, 'ws').replace(/\/$/, '');
const HOST_KEY = import.meta.env.VITE_HOST_KEY || '';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const enc = new TextEncoder(), dec = new TextDecoder();

export function makeRoomCode() {
  let s = '';
  for (let i = 0; i < 5; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

// ---------- the payload: [u32 json length][json][u32 length + bytes per binary field] ----------
function pack(msg) {
  const bin = [], keys = [];
  const plain = {};
  for (const [k, v] of Object.entries(msg)) {
    if (v instanceof ArrayBuffer) { keys.push(k); bin.push(new Uint8Array(v)); }
    else if (ArrayBuffer.isView(v)) { keys.push(k); bin.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); }
    else plain[k] = v;
  }
  if (keys.length) plain.$bin = keys;
  const json = enc.encode(JSON.stringify(plain, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v)));
  let n = 4 + json.length;
  for (const b of bin) n += 4 + b.length;
  const out = new Uint8Array(n), dv = new DataView(out.buffer);
  dv.setUint32(0, json.length, true); out.set(json, 4);
  let o = 4 + json.length;
  for (const b of bin) { dv.setUint32(o, b.length, true); out.set(b, o + 4); o += 4 + b.length; }
  return out;
}
function unpack(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jl = dv.getUint32(0, true);
  const msg = JSON.parse(dec.decode(bytes.subarray(4, 4 + jl)));
  let o = 4 + jl;
  for (const k of msg.$bin ?? []) {
    const l = dv.getUint32(o, true);
    msg[k] = bytes.slice(o + 4, o + 4 + l).buffer; // a fresh ArrayBuffer of its own
    o += 4 + l;
  }
  delete msg.$bin;
  return msg;
}
// the frame the room reads: [u16 header length][header JSON][payload]
function frame(header, payload) {
  const h = enc.encode(JSON.stringify(header));
  const out = new Uint8Array(2 + h.length + payload.length);
  out[0] = h.length & 255; out[1] = h.length >> 8;
  out.set(h, 2); out.set(payload, 2 + h.length);
  return out;
}

export class Net {
  constructor() {
    this.ws = null;
    this.id = null;
    this.code = null;
    this.isHost = false;
    this.status = 'offline';  // offline | connecting | online | error
    this.error = '';
    this.onMessage = null;    // (msg) => void
    this.onPeerLeave = null;  // (id) => void ('*': everyone, the host is gone)
    this.onStatus = null;     // () => void
    this._ping = null;
  }

  get online() { return this.status === 'online'; }
  static get canHost() { return !!(SERVER && HOST_KEY); }

  _setStatus(s, err = '') { this.status = s; this.error = err; this.onStatus?.(); }

  host(code = makeRoomCode(), tries = 3) {
    this.leave();
    if (!SERVER) return this._setStatus('error', 'no game server set (VITE_SERVER_URL)');
    if (!HOST_KEY) return this._setStatus('error', 'no host key (VITE_HOST_KEY in .env.development.local)');
    this.isHost = true;
    this._open(code, 'host', (why) => (why === 'that room code is taken' && tries > 1 ? (this.host(makeRoomCode(), tries - 1), true) : false));
  }

  join(code) {
    this.leave();
    if (!SERVER) return this._setStatus('error', 'no game server set');
    this.isHost = false;
    this._open(code.trim(), 'client');
  }

  // retry(reason) → true when it took care of a refusal itself
  _open(code, role, retry) {
    this.code = code.toUpperCase();
    this._setStatus('connecting');
    const q = new URLSearchParams({ role });
    if (role === 'host') q.set('key', HOST_KEY);
    const ws = this.ws = new WebSocket(`${SERVER}/room/${encodeURIComponent(this.code)}?${q}`);
    ws.binaryType = 'arraybuffer';
    const mine = () => this.ws === ws;
    const timer = setTimeout(() => { if (mine() && this.status === 'connecting') { this._drop(); this._setStatus('error', "couldn't reach the game server"); } }, 12000);
    ws.onmessage = (e) => {
      if (!mine()) return;
      if (typeof e.data === 'string') {
        if (e.data === 'pong') return;
        let c; try { c = JSON.parse(e.data); } catch { return; }
        if (c.type === 'welcome') {
          clearTimeout(timer);
          this.id = c.id;
          this._ping = setInterval(() => { if (ws.readyState === 1) ws.send('ping'); }, 25000); // keeps the line open
          this._setStatus('online');
        } else if (c.type === 'leave') {
          if (this.isHost) this.onPeerLeave?.(c.id);
          else this.onMessage?.({ t: 'leave', from: c.id });
        } else if (c.type === 'hostgone') this._hostGone();
        return;
      }
      const bytes = new Uint8Array(e.data);
      const hl = bytes[0] | (bytes[1] << 8);
      let msg;
      try {
        const head = JSON.parse(dec.decode(bytes.subarray(2, 2 + hl)));
        msg = unpack(bytes.subarray(2 + hl));
        msg.from = head.from; // the room vouches for who sent it
      } catch (err) { console.warn('[net] bad message', err); return; }
      if (!msg || typeof msg !== 'object') return;
      if (!msg.to || msg.to === this.id) this.onMessage?.(msg);
    };
    ws.onclose = (e) => {
      clearTimeout(timer);
      if (!mine()) return;
      const was = this.status;
      this._drop();
      if (e.code === 4000) { if (!retry?.(e.reason)) this._setStatus('error', e.reason); }
      else if (was === 'online' && !this.isHost) this._hostGone();
      else this._setStatus('error', was === 'online' ? 'lost the connection to the game server' : "couldn't reach the game server");
    };
  }

  _hostGone() {
    this._drop();
    this.onPeerLeave?.('*');
    this._setStatus('error', 'the host left');
  }

  _drop() {
    clearInterval(this._ping); this._ping = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onmessage = ws.onclose = null; if (ws.readyState <= 1) ws.close(1000); }
  }

  send(msg) {
    if (!this.online || this.ws?.readyState !== 1) return;
    msg.from = this.id;
    this.ws.send(frame(msg.to ? { to: msg.to } : {}, pack(msg)));
  }

  leave() {
    this._drop();
    this.id = null;
    this.code = null;
    this.isHost = false;
    if (this.status !== 'offline') this._setStatus('offline');
  }
}
