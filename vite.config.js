import { defineConfig, loadEnv } from 'vite';

// Cloudflare TURN relay for hosting from this machine. The key lives in .env.local (git-ignored) and never reaches
// the browser: the dev server swaps it for credentials that expire in a day and serves those at /__ice.
//   CF_TURN_KEY_ID=...         (Cloudflare dashboard → Realtime → TURN Server → your key's ID)
//   CF_TURN_KEY_API_TOKEN=...  (shown once when the key is created)
function cloudflareTurn(env) {
  let cached = null, cachedAt = 0;
  return {
    name: 'cloudflare-turn',
    configureServer(server) {
      server.middlewares.use('/__ice', async (_req, res) => {
        const send = (body) => { res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)); };
        const id = env.CF_TURN_KEY_ID, token = env.CF_TURN_KEY_API_TOKEN;
        if (!id || !token) return send({ iceServers: [], error: 'CF_TURN_KEY_ID / CF_TURN_KEY_API_TOKEN not set in .env.local' });
        if (cached && Date.now() - cachedAt < 12 * 3600e3) return send(cached);
        try {
          const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }),
          });
          if (!r.ok) return send({ iceServers: [], error: `Cloudflare said ${r.status}: ${(await r.text()).slice(0, 200)}` });
          const d = await r.json();
          // browsers stall on port 53, so drop those urls (Cloudflare's own advice)
          const servers = [].concat(d.iceServers ?? []).map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) })).filter((s) => s.urls.length);
          cached = { iceServers: servers }; cachedAt = Date.now();
          send(cached);
        } catch (e) { send({ iceServers: [], error: String(e) }); }
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: './', // relative: works at a GitHub Pages sub-path (/combat-game/) as well as at the root
  build: { target: 'esnext' },
  server: { port: 5173, host: 'localhost' },
  plugins: [cloudflareTurn(loadEnv(mode, process.cwd(), 'CF_'))],
}));
