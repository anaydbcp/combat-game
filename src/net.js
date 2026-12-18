// Peer-to-peer rooms over WebRTC (PeerJS). No game server: the page can be hosted anywhere static (GitHub Pages).
// The host's peer id is derived from a short room code; everyone else connects to the host, and the host relays
// every message to the rest (a star). Messages are plain objects: { t: type, from: senderId, to?: targetId, ... }.
import { Peer } from 'peerjs';

const PREFIX = 'cg-duel-7f3a-'; // namespaces our room codes on the public PeerJS broker
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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
    const peer = this.peer = new Peer(PREFIX + this.code);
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
    const peer = this.peer = new Peer();
    peer.on('open', (id) => {
      this.id = id;
      const c = peer.connect(PREFIX + this.code, { reliable: true });
      this._wire(c);
      setTimeout(() => { if (this.peer === peer && this.status === 'connecting') this._setStatus('error', 'no room with that code'); }, 9000);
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
