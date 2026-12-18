// Peer-to-peer rooms over WebRTC (PeerJS). No game server: the page can be hosted anywhere static (GitHub Pages).
// The host's peer id is derived from a short room code; everyone else connects to the host, and the host relays
// every message to the rest (a star). Messages are plain objects: { t: type, from: senderId, to?: targetId, ... }.
import { Peer } from 'peerjs';

const PREFIX = 'cg-duel-7f3a-'; // namespaces our room codes on the public PeerJS broker
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// How two browsers find a way to each other. STUN finds a direct route; that fails across many home routers, phone
// hotspots and school networks, and then only a TURN relay gets through. PeerJS's own relays are gone, so a relay
// comes from VITE_ICE_SERVERS (.env.local, a JSON array of RTCIceServer, e.g. from metered.ca's free tier).
// Only the HOST needs one: a friend reaches the host's relay address from any network.
function iceServers() {
  const servers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  try {
    const extra = JSON.parse(import.meta.env.VITE_ICE_SERVERS || '[]');
    if (Array.isArray(extra)) servers.push(...extra);
  } catch { console.warn('VITE_ICE_SERVERS is not valid JSON: no relay'); }
  return servers;
}
const PEER_OPTS = { config: { iceServers: iceServers() } };
export const HAS_RELAY = PEER_OPTS.config.iceServers.some((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u)));

export function makeRoomCode() {
  let s = '';
  for (let i = 0; i < 5; i++) s += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return s;
}

export class Net {
  constructor() {
    this.peer = null;
    this.id = null;
    this.code = null;
    this.isHost = false;
    this.conns = new Map();   // host: every client; client: just the host
    this.status = 'offline';  // offline | connecting | online | error
    this.error = '';
    this.onMessage = null;    // (msg) => void
    this.onPeerLeave = null;  // (id) => void
    this.onStatus = null;     // () => void
  }

  get online() { return this.status === 'online'; }

  _setStatus(s, err = '') { this.status = s; this.error = err; this.onStatus?.(); }

  host(code = makeRoomCode()) {
    this.leave();
    this.code = code.toUpperCase();
    this.isHost = true;
    this._setStatus('connecting');
    const peer = this.peer = new Peer(PREFIX + this.code, PEER_OPTS);
    peer.on('open', (id) => { this.id = id; this._setStatus('online'); });
    peer.on('connection', (c) => this._wire(c));
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id') this._setStatus('error', 'that room code is taken — try again');
      else this._setStatus('error', e.message || String(e.type));
    });
    peer.on('disconnected', () => { if (this.peer === peer && !peer.destroyed) peer.reconnect(); });
  }

  join(code) {
    this.leave();
    this.code = code.trim().toUpperCase();
    this.isHost = false;
    this._setStatus('connecting');
    const peer = this.peer = new Peer(PEER_OPTS);
    peer.on('open', (id) => {
      this.id = id;
      const c = peer.connect(PREFIX + this.code, { reliable: true });
      this._wire(c);
      // the room exists (no 'peer-unavailable') but no route opened: a network in between is in the way
      setTimeout(() => { if (this.peer === peer && this.status === 'connecting') this._setStatus('error', "found the room but couldn't reach the host: ask them to set up a relay"); }, 15000);
    });
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable') this._setStatus('error', 'no room with that code');
      else this._setStatus('error', e.message || String(e.type));
    });
  }

  _wire(c) {
    c.on('open', () => {
      this.conns.set(c.peer, c);
      if (!this.isHost) this._setStatus('online');
    });
    c.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (this.isHost) {
        msg.from = c.peer; // the host vouches for who sent it
        this._relay(msg, c.peer);
      }
      if (!msg.to || msg.to === this.id) this.onMessage?.(msg);
    });
    const gone = () => {
      if (!this.conns.has(c.peer)) return;
      this.conns.delete(c.peer);
      if (this.isHost) { this.onPeerLeave?.(c.peer); this._relay({ t: 'leave', from: c.peer }, c.peer); }
      else { this.onPeerLeave?.('*'); this._setStatus('error', 'the host left'); }
    };
    c.on('close', gone);
    c.on('error', gone);
  }

  // host only: pass a message on to everyone but its sender (or only to its target)
  _relay(msg, except) {
    for (const [id, c] of this.conns) {
      if (id === except || !c.open) continue;
      if (msg.to && msg.to !== id) continue;
      c.send(msg);
    }
  }

  send(msg) {
    if (!this.online) return;
    msg.from = this.id;
    if (this.isHost) this._relay(msg, null);
    else for (const c of this.conns.values()) if (c.open) c.send(msg);
  }

  leave() {
    for (const c of this.conns.values()) c.close();
    this.conns.clear();
    this.peer?.destroy();
    this.peer = null;
    this.id = null;
    this.code = null;
    this.isHost = false;
    if (this.status !== 'offline') this._setStatus('offline');
  }
}
