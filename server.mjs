import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { randomInt } from 'node:crypto';
import { CITIES, HOME_AIRPORTS } from './lib/places.mjs';
import { search, ideas, resolveCity, buildTrip, loadRides, ridesNeeded, cleanSpec } from './lib/engine.mjs';
import { ryanairRoutes } from './lib/sources.mjs';
import { parsePaste } from './lib/paste.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url)), DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = +process.env.PORT || 4173, HOUR = 3600e3;
await mkdir(DATA, { recursive: true });
const load = async (f, d) => { try { return JSON.parse(await readFile(path.join(DATA, f), 'utf8')); } catch { return d; } };
const queue = {};
const save = (f, v) => queue[f] = (queue[f] || Promise.resolve()).then(async () => { // write then swap, so a crash can't leave half a file
  const p = path.join(DATA, f); await writeFile(p + '.tmp', JSON.stringify(v), { mode: 0o600 }); await rename(p + '.tmp', p);
}).catch(e => console.error('Could not save', f, e.message));
const history = await load('history.json', {}), watches = await load('watches.json', []), settings = await load('settings.json', {});

function remember(spec, trips) { // best price per city and dates; returns what it was last time
  const best = {}, prev = {}, now = Date.now();
  for (const t of trips) { const k = `${t.city}|${t.date}|${t.back}`; if (!best[k] || t.total < best[k]) best[k] = t.total; }
  const setup = ['v2', spec.home, spec.pax, +spec.bag, +spec.mix, spec.airports.join('')].join();
  for (const [k, total] of Object.entries(best)) {
    const h = history[`${setup}|${k}`] ||= [], last = h.findLast(x => now - x[0] > HOUR / 2);
    if (last) prev[k] = { at: last[0], total: last[1] };
    if (!h.length || now - h.at(-1)[0] > HOUR / 6) h.push([now, total]); else h[h.length - 1] = [now, total];
    if (h.length > 60) h.shift();
  }
  const today = new Date().toISOString().slice(0, 10);
  for (const k in history) if (k.split('|')[2] < today) delete history[k];
  save('history.json', history);
  return prev;
}
let checking = false;
async function checkWatches(force) {
  if (checking) return; checking = true;
  try {
    const today = new Date().toISOString().slice(0, 10);
    for (const w of [...watches]) {
      if (w.date < today || (!force && Date.now() - (w.log.at(-1)?.[0] || 0) < 3 * HOUR)) continue;
      try {
        const t = await search(w.spec, { ignavKey: settings.ignavKey });
        if (t.length) { w.log.push([Date.now(), Math.min(...t.map(x => x.total))]); if (w.log.length > 200) w.log.shift(); }
      } catch (e) { console.error('Tracked trip:', e.message); }
    }
    save('watches.json', watches);
  } finally { checking = false; }
}
setInterval(checkWatches, HOUR / 2); setTimeout(checkWatches, 5000);

const body = req => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) { no(new Error('Too much text')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { no(new Error('Bad request')); } }); });
const json = (res, v, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
let places;
const routes = {
  'GET /api/places': async (_, res) => {
    if (!places) {
      const known = new Set(Object.values(CITIES).flatMap(c => c.airports.map(a => a[0])).concat(Object.keys(HOME_AIRPORTS)));
      const list = Object.entries(CITIES).map(([id, c]) => ({ id, name: c.name, country: c.country, codes: c.airports.map(a => a[0]) }));
      const lists = await Promise.allSettled(['BGY', 'TRN', 'MXP'].map(ryanairRoutes));
      for (const r of lists.flatMap(l => l.value || [])) if (!known.has(r.code)) { known.add(r.code); list.push({ id: r.code, name: r.name, country: r.country, codes: [r.code] }); }
      list.sort((a, b) => a.name.localeCompare(b.name));
      if (lists.every(l => l.status === 'fulfilled')) places = list; else return json(res, list);
    }
    json(res, places);
  },
  'POST /api/search': async (req, res) => {
    const spec = await body(req);
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
    let last = 0;
    const emit = e => {
      if (e.type === 'progress') { if (Date.now() - last < 80) return; last = Date.now(); }
      if (e.type === 'results' && e.final) e.prev = remember(e.spec, e.trips);
      res.write(JSON.stringify(e) + '\n');
    };
    try { await search(spec, { emit, ignavKey: settings.ignavKey }); } catch (e) { emit({ type: 'error', msg: e.message }); }
    res.end();
  },
  'POST /api/ideas': async (req, res) => json(res, await ideas(await body(req))),
  'POST /api/paste': async (req, res) => {
    const { spec, city, date, back, text } = await body(req);
    const s = cleanSpec(spec), c = await resolveCity(String(city));
    if (!c || !/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d{4}-\d\d-\d\d$/.test(back)) throw new Error('Pick the trip dates first.');
    const found = parsePaste(text, date, back), offers = found.filter(o => c.airports.some(a => a[0] === o.out.to) && c.airports.some(a => a[0] === o.in.from));
    if (!found.length) throw new Error('No flights found in that text. On the Skyscanner results page, press ⌘A, then ⌘C, and paste again.');
    if (!offers.length) throw new Error(`Those flights don't go to ${c.name}. Open Skyscanner with the buttons above and copy that page.`);
    const rides = new Map();
    await loadRides(offers.flatMap(o => [...ridesNeeded(s.home, o.out, 'out'), ...ridesNeeded(s.home, o.in, 'in')]), s.pax, rides);
    json(res, offers.map(o => buildTrip(s, c, o.out, o.in, rides, o.price)));
  },
  'GET /api/watches': async (_, res) => json(res, watches),
  'POST /api/watches': async (req, res) => {
    const { trip, spec } = await body(req), s = cleanSpec({ ...spec, from: trip.date, to: trip.back, nights: [trip.nights, trip.nights], dests: [trip.city] });
    const id = `${trip.city}-${trip.date}-${trip.back}-${s.pax}-${s.home}`;
    if (!watches.some(w => w.id === id)) watches.push({ id, spec: s, cityName: String(trip.cityName), date: s.from, back: s.to, log: [[Date.now(), +trip.total]] });
    save('watches.json', watches); json(res, watches);
  },
  'POST /api/watches/check': async (_, res) => { await checkWatches(true); json(res, watches); },
  'POST /api/watches/remove': async (req, res) => { const { id } = await body(req), i = watches.findIndex(w => w.id === id); if (i >= 0) watches.splice(i, 1); save('watches.json', watches); json(res, watches); },
  'GET /api/settings': async (_, res) => json(res, { hasKey: !!settings.ignavKey }),
  'POST /api/settings': async (req, res) => { settings.ignavKey = String((await body(req)).ignavKey || '').trim() || undefined; save('settings.json', settings); json(res, { hasKey: !!settings.ignavKey }); },
};
const LAN = process.env.PHONE === '1'; // also answer other devices on the same network, if they have the code
if (LAN && !settings.code) { settings.code = Array.from({ length: 10 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join(''); await save('settings.json', settings); }
const lanIPs = () => Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address)).map(a => a.address);
const isLocal = req => /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress || '');
const okHosts = req => (isLocal(req) ? ['localhost', '127.0.0.1'] : LAN ? lanIPs() : []).map(h => `${h}:${PORT}`);
const server = http.createServer(async (req, res) => {
  // This computer may use the app freely. Another device needs the code, and no other website may call the API.
  const origin = req.headers.origin, hosts = okHosts(req);
  if (!hosts.includes(req.headers.host) || (origin && !hosts.includes(origin.replace(/^http:\/\//, '')))) { res.writeHead(403); return res.end(); }
  if (!isLocal(req)) {
    if (req.method === 'GET' && req.url === `/${settings.code}`) { res.writeHead(302, { location: '/', 'set-cookie': `partiamo=${settings.code}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000` }); return res.end(); }
    if (!(req.headers.cookie || '').split(/; */).includes(`partiamo=${settings.code}`)) { res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Open the full address shown on your computer, including the code at the end.'); }
  }
  const p = req.url.split('?')[0], h = routes[`${req.method} ${p}`];
  try {
    if (h) return await h(req, res);
    if (req.method === 'GET' && p === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(await readFile(path.join(ROOT, 'index.html'))); }
    if (req.method === 'GET' && /^\/fonts\/(latin|latin-ext)\.woff2$/.test(p)) { res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=604800' }); return res.end(await readFile(path.join(ROOT, p))); }
    res.writeHead(404); res.end();
  } catch (e) { if (!res.headersSent) json(res, { error: e.message }, 400); else res.end(); }
});
const url = `http://localhost:${PORT}`, open = () => process.env.NO_OPEN || execFile('open', [url], () => {});
server.on('error', e => {
  if (e.code !== 'EADDRINUSE') throw e;
  if (LAN) { console.log('Partiamo is already running in another window. Close that window, then start this one again.'); process.exit(1); }
  console.log('Partiamo is already running. Opening it.'); open(); setTimeout(() => process.exit(), 500);
});
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`Partiamo is running at ${url}\nKeep this window open while you use it.`);
  if (LAN) { const ips = lanIPs(); console.log(ips.length ? `\nOn your phone, connected to the same Wi-Fi, open:\n${ips.map(ip => `\n   http://${ip}:${PORT}/${settings.code}\n`).join('')}\nAnyone on this Wi-Fi with that full address can use Partiamo, so use it at home, not on public Wi-Fi.` : '\nNo Wi-Fi address found. Connect this computer to Wi-Fi and start again.'); }
  open();
});
