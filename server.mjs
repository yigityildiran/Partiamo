import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { randomInt } from 'node:crypto';
import { createApp } from './lib/app.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url)), DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = +process.env.PORT || 4173;
await mkdir(DATA, { recursive: true });
const load = async (f, d) => { try { return JSON.parse(await readFile(path.join(DATA, f), 'utf8')); } catch { return d; } };
const queue = {};
const save = (f, v) => queue[f] = (queue[f] || Promise.resolve()).then(async () => { // write then swap, so a crash can't leave half a file
  const p = path.join(DATA, f); await writeFile(p + '.tmp', JSON.stringify(v), { mode: 0o600 }); await rename(p + '.tmp', p);
}).catch(e => console.error('Could not save', f, e.message));
const history = await load('history.json', {}), watches = await load('watches.json', []), settings = await load('settings.json', {});

const store = { history, watches, settings };
const { routes, stream } = createApp(store, k => save(k + '.json', store[k]));

const body = req => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 2e6) { no(new Error('Too much text')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { no(new Error('Bad request')); } }); });
const json = (res, v, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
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
    if (h) return json(res, await h(req.method === 'POST' ? await body(req) : undefined));
    if (req.method === 'POST' && p === '/api/search') {
      const spec = await body(req);
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
      await stream(spec, x => res.write(x)); return res.end();
    }
    if (req.method === 'GET' && p === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); /* data-server tells the page to use this server */ return res.end((await readFile(path.join(ROOT, 'index.html'), 'utf8')).replace('<html', '<html data-server')); }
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
