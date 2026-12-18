// Online rooms for the combat game: a relay, nothing more. Every player opens a WebSocket to the room (one Durable
// Object per room code); whatever one sends goes to everyone else in the room (or only to `to`), stamped with who
// sent it. The game itself still runs on the host's machine: the room only carries its messages, and it only exists
// while the host is connected. Hosting takes HOST_KEY (a secret), so only the person running the full game can open
// a room; anyone with the code can join one.
//
// Wire: client → room   [u16 header length][header JSON {to?}][payload]
//       room → client   [u16 header length][header JSON {from}][payload]       (payload passed on untouched)
//       room → client   text JSON control: {type:'welcome', id} | {type:'leave', id} | {type:'hostgone'}
//       'ping' → 'pong' (answered without waking the room)
// A refused connection gets a welcome-less close with the reason (code 4000 + text).

const MAX_PLAYERS = 16;
const MAX_FRAME = 256 * 1024;
const CODE_RE = /^[A-Z0-9]{4,8}$/;
const enc = new TextEncoder(), dec = new TextDecoder();

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/room\/([^/]+)$/);
    if (!m) return new Response('combat-game rooms', { status: url.pathname === '/' ? 200 : 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a websocket', { status: 426 });
    const code = m[1].toUpperCase();
    if (!CODE_RE.test(code)) return new Response('bad room code', { status: 400 });
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(req);
  },
};

export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  peers() { return this.ctx.getWebSockets().map((ws) => ({ ws, ...ws.deserializeAttachment() })).filter((p) => p.id); }

  async fetch(req) {
    const url = new URL(req.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'client';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const peers = this.peers();
    const refuse = (why) => {
      server.accept();
      server.close(4000, why);
      return new Response(null, { status: 101, webSocket: client });
    };
    if (role === 'host') {
      if (!this.env.HOST_KEY || url.searchParams.get('key') !== this.env.HOST_KEY) return refuse('this game can only be hosted by its owner');
      if (peers.some((p) => p.role === 'host')) return refuse('that room code is taken');
    } else {
      if (!peers.some((p) => p.role === 'host')) return refuse('no room with that code');
      if (peers.length >= MAX_PLAYERS) return refuse('the room is full');
    }
    const id = (role === 'host' ? 'h-' : 'p-') + crypto.randomUUID().slice(0, 8);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, role });
    server.send(JSON.stringify({ type: 'welcome', id }));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, data) {
    if (typeof data === 'string') return; // only 'ping' is text, and that's answered automatically
    if (data.byteLength > MAX_FRAME || data.byteLength < 2) return;
    const me = ws.deserializeAttachment();
    if (!me?.id) return;
    const bytes = new Uint8Array(data);
    const hlen = bytes[0] | (bytes[1] << 8);
    let to = null;
    try { to = JSON.parse(dec.decode(bytes.subarray(2, 2 + hlen))).to ?? null; } catch { return; }
    const head = enc.encode(JSON.stringify({ from: me.id }));
    const out = new Uint8Array(2 + head.length + bytes.length - 2 - hlen);
    out[0] = head.length & 255; out[1] = head.length >> 8;
    out.set(head, 2);
    out.set(bytes.subarray(2 + hlen), 2 + head.length);
    for (const p of this.peers()) {
      if (p.ws === ws || (to && p.id !== to)) continue;
      try { p.ws.send(out); } catch { /* gone: its close will tidy up */ }
    }
  }

  webSocketClose(ws) { this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }

  gone(ws) {
    const me = ws.deserializeAttachment();
    if (!me?.id) return;
    ws.serializeAttachment({});
    try { ws.close(1000, 'bye'); } catch { /* already closed */ }
    const rest = this.peers().filter((p) => p.ws !== ws);
    if (me.role === 'host') { // no host, no game: everyone out
      for (const p of rest) { try { p.ws.send(JSON.stringify({ type: 'hostgone' })); p.ws.close(1000, 'the host left'); } catch {} p.ws.serializeAttachment({}); }
    } else {
      const msg = JSON.stringify({ type: 'leave', id: me.id });
      for (const p of rest) { try { p.ws.send(msg); } catch {} }
    }
  }
}
