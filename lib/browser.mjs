// The website version: the same app, running inside the visitor's browser. Their data stays in that browser.
import { createApp } from './app.mjs';
const load = (k, d) => { try { return JSON.parse(localStorage['partiamo-' + k]) ?? d; } catch { return d; } };
const store = { history: load('history', {}), watches: load('watches', []), settings: {} };
const { routes, stream } = createApp(store, k => { try { localStorage['partiamo-' + k] = JSON.stringify(store[k]); } catch { /* private browsing or full */ } });
const json = (v, status = 200) => new Response(JSON.stringify(v), { status });
export async function handle(path, body) { // answers like server.mjs does
  if (path === '/api/search') {
    const enc = new TextEncoder();
    return new Response(new ReadableStream({ async start(c) { await stream(body, x => c.enqueue(enc.encode(x))); c.close(); } }));
  }
  try { return json(await routes[`${body ? 'POST' : 'GET'} ${path}`](body)); } catch (e) { return json({ error: e.message }, 400); }
}
