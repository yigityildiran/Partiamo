// What the app can do, shared by the local server (server.mjs) and the website version (browser.mjs).
// `store` holds history, watches and settings; `save(name)` keeps one of them.
import { CITIES, HOME_AIRPORTS } from './places.mjs';
import { search, ideas, resolveCity, buildTrip, loadRides, ridesNeeded, cleanSpec, arrivesRight } from './engine.mjs';
import { ryanairRoutes } from './sources.mjs';
import { parsePaste } from './paste.mjs';

const HOUR = 3600e3, day = () => new Date().toISOString().slice(0, 10);
export function createApp(store, save) {
  const { history, watches, settings } = store;
  let checking = false, places;
  function remember(spec, trips) { // best price per city and dates; returns what it was last time
    const best = {}, prev = {}, now = Date.now(), today = day();
    for (const t of trips) { const k = `${t.city}|${t.date}|${t.back}`; if (!best[k] || t.total < best[k]) best[k] = t.total; }
    const setup = ['v3', spec.home, spec.pax, spec.arrive, +spec.bag, +spec.mix, spec.airports.join('')].join();
    for (const [k, total] of Object.entries(best)) {
      const h = history[`${setup}|${k}`] ||= [], last = h.findLast(x => now - x[0] > HOUR / 2);
      if (last) prev[k] = { at: last[0], total: last[1] };
      if (!h.length || now - h.at(-1)[0] > HOUR / 6) h.push([now, total]); else h[h.length - 1] = [now, total];
      if (h.length > 60) h.shift();
    }
    for (const k in history) if (k.split('|')[2] < today) delete history[k];
    save('history');
    return prev;
  }
  async function checkWatches(force) {
    if (checking) return; checking = true;
    try {
      for (const w of [...watches]) {
        if (w.date < day() || (!force && w.v === 3 && Date.now() - (w.log.at(-1)?.[0] || 0) < 3 * HOUR)) continue;
        try {
          const t = await search(w.spec, { ignavKey: settings.ignavKey });
          if (t.length) { if (w.v !== 3) { w.log = []; w.v = 3; } /* older prices also counted rides into town */ w.log.push([Date.now(), Math.min(...t.map(x => x.total))]); if (w.log.length > 200) w.log.shift(); }
        } catch (e) { console.error('Tracked trip:', e.message); }
      }
      save('watches');
    } finally { checking = false; }
  }
  async function stream(spec, write) { // sends progress, first results, then final results
    let last = 0;
    const emit = e => {
      if (e.type === 'progress') { if (Date.now() - last < 80) return; last = Date.now(); }
      if (e.type === 'results' && e.final) e.prev = remember(e.spec, e.trips);
      write(JSON.stringify(e) + '\n');
    };
    try { await search(spec, { emit, ignavKey: settings.ignavKey }); } catch (e) { emit({ type: 'error', msg: e.message }); }
  }
  const routes = {
    'GET /api/places': async () => {
      if (places) return places;
      const known = new Set(Object.values(CITIES).flatMap(c => c.airports.map(a => a[0])).concat(Object.keys(HOME_AIRPORTS)));
      const list = Object.entries(CITIES).map(([id, c]) => ({ id, name: c.name, country: c.country, codes: c.airports.map(a => a[0]) }));
      const lists = await Promise.allSettled(['BGY', 'TRN', 'MXP'].map(ryanairRoutes));
      for (const r of lists.flatMap(l => l.value || [])) if (!known.has(r.code)) { known.add(r.code); list.push({ id: r.code, name: r.name, country: r.country, codes: [r.code] }); }
      list.sort((a, b) => a.name.localeCompare(b.name));
      if (lists.every(l => l.status === 'fulfilled')) places = list;
      return list;
    },
    'POST /api/ideas': b => ideas(b),
    'POST /api/paste': async ({ spec, city, date, back, text }) => {
      const s = cleanSpec(spec), c = await resolveCity(String(city));
      if (!c || !/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d{4}-\d\d-\d\d$/.test(back)) throw new Error('Pick the trip dates first.');
      const found = parsePaste(text, date, back), offers = found.filter(o => c.airports.some(a => a[0] === o.out.to) && c.airports.some(a => a[0] === o.in.from));
      if (!found.length) throw new Error('No flights found in that text. On the Skyscanner results page, select everything, copy it, and paste again.');
      if (!offers.length) throw new Error(`Those flights don't go to ${c.name}. Open Skyscanner with the buttons above and copy that page.`);
      const fit = offers.filter(o => arrivesRight(s, c, o.out));
      if (!fit.length) throw new Error(`Those flights all arrive ${s.arrive === 'day' ? 'at night' : 'by day'}. Change “Arrive” in the search bar to use them.`);
      const rides = new Map();
      await loadRides(fit.flatMap(o => [...ridesNeeded(s.home, o.out, 'out'), ...ridesNeeded(s.home, o.in, 'in')]), s.pax, rides);
      return fit.map(o => buildTrip(s, c, o.out, o.in, rides, o.price));
    },
    'GET /api/watches': async () => watches,
    'POST /api/watches': async ({ trip, spec }) => {
      const s = cleanSpec({ ...spec, from: trip.date, to: trip.back, nights: [trip.nights, trip.nights], dests: [trip.city] });
      const id = `${trip.city}-${trip.date}-${trip.back}-${s.pax}-${s.home}-${s.arrive}`;
      if (!watches.some(w => w.id === id)) watches.push({ id, v: 3, spec: s, cityName: String(trip.cityName), date: s.from, back: s.to, log: [[Date.now(), +trip.total]] });
      save('watches'); return watches;
    },
    'POST /api/watches/check': async () => { await checkWatches(true); return watches; },
    'POST /api/watches/remove': async ({ id }) => { const i = watches.findIndex(w => w.id === id); if (i >= 0) watches.splice(i, 1); save('watches'); return watches; },
    'GET /api/settings': async () => ({ hasKey: !!settings.ignavKey }),
    'POST /api/settings': async ({ ignavKey }) => { settings.ignavKey = String(ignavKey || '').trim() || undefined; save('settings'); return { hasKey: !!settings.ignavKey }; },
  };
  setTimeout(checkWatches, 5000); setInterval(checkWatches, HOUR / 2);
  return { routes, stream };
}
