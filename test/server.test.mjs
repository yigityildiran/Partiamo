import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';

const ip = Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a.address))?.address;
const get = (host, port, p, headers = {}) => new Promise((ok, no) => http.get({ host, port, path: p, headers }, r => { r.resume(); ok({ status: r.statusCode, cookie: r.headers['set-cookie']?.[0] }); }).on('error', no));
async function start(t, port, env) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'partiamo-'));
  const p = spawn(process.execPath, ['server.mjs'], { cwd: path.join(import.meta.dirname, '..'), env: { ...process.env, NO_OPEN: '1', DATA_DIR: dir, PORT: port, ...env } });
  t.after(async () => { p.kill(); await rm(dir, { recursive: true, force: true }); });
  await new Promise(r => p.stdout.once('data', r));
  return dir;
}
test('normally only this computer can connect', { skip: !ip }, async t => {
  await start(t, 4181, { PHONE: '' });
  assert.equal((await get('127.0.0.1', 4181, '/')).status, 200);
  await assert.rejects(get(ip, 4181, '/'));
});
test('phone mode needs the code, and a faked host name does not help', { skip: !ip }, async t => {
  const dir = await start(t, 4182, { PHONE: '1' }), { code } = JSON.parse(await readFile(path.join(dir, 'settings.json'), 'utf8'));
  assert.equal((await get('127.0.0.1', 4182, '/')).status, 200);
  assert.equal((await get(ip, 4182, '/')).status, 403);
  assert.equal((await get(ip, 4182, '/api/watches')).status, 403);
  assert.equal((await get(ip, 4182, '/', { host: 'localhost:4182' })).status, 403);
  assert.equal((await get(ip, 4182, '/wrongcode')).status, 403);
  const r = await get(ip, 4182, '/' + code);
  assert.equal(r.status, 302);
  const cookie = r.cookie.split(';')[0];
  assert.equal((await get(ip, 4182, '/', { cookie })).status, 200);
  assert.equal((await get(ip, 4182, '/api/watches', { cookie, origin: 'http://evil.example' })).status, 403);
});
