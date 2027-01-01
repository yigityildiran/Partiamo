import { CITIES, GROUND, FLIX, BAG } from './places.mjs';
import * as src from './sources.mjs';

const MIN = 60000, H = 60 * MIN, D = 24 * H;
export const ms = s => Date.parse(s.length === 10 ? s + 'T00:00Z' : s + 'Z'); // local wall-clock time, kept as if UTC
export const iso = t => new Date(t).toISOString().slice(0, 16);
export const addDays = (d, n) => iso(ms(d) + n * D).slice(0, 10);
const dow = d => new Date(ms(d)).getUTCDay();
const r2 = x => Math.round(x * 100) / 100;

const fmtCache = new Map();
function offset(t, tz) { // minutes ahead of UTC, near enough for scheduling
  if (!fmtCache.has(tz)) fmtCache.set(tz, new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  const p = Object.fromEntries(fmtCache.get(tz).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t) / MIN;
}
const flightMin = (l, tzA, tzB) => (ms(l.arr) - ms(l.dep)) / MIN + offset(ms(l.dep), tzA) - offset(ms(l.arr), tzB);

export function cleanSpec(s) {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const days = a => [...new Set((a || []).map(Number))].filter(d => d >= 0 && d <= 6).sort();
  if (!day.test(s.from) || !day.test(s.to) || isNaN(ms(s.from)) || isNaN(ms(s.to)) || s.to <= s.from) throw new Error('Pick a start date and a later end date.');
  if (ms(s.to) - ms(s.from) > 120 * D) throw new Error('Please search 4 months or less at a time.');
  const home = s.home === 'MI' ? 'MI' : 'TO';
  let [a, b] = (s.nights || [2, 2]).map(n => Math.min(30, Math.max(1, Math.round(+n) || 1)));
  if (b < a) [a, b] = [b, a];
  const o = {
    home, from: s.from, to: s.to, nights: [a, b], outDays: days(s.outDays), inDays: days(s.inDays),
    arrive: ['day', 'night'].includes(s.arrive) ? s.arrive : 'any', pax: Math.min(9, Math.max(1, Math.round(+s.pax) || 1)), bag: !!s.bag, mix: s.mix !== false,
    airports: (s.airports || []).filter(x => GROUND[home][x]), dests: [...new Set(s.dests || [])].slice(0, 12).map(String),
  };
  if (!o.airports.length) throw new Error('Pick at least one airport to fly from.');
  if (!o.outDays.length || !o.inDays.length) throw new Error('Pick at least one departure day and one return day.');
  return o;
}
export function datePairs(s) {
  const out = [];
  for (let d = s.from; d < s.to; d = addDays(d, 1)) {
    if (!s.outDays.includes(dow(d))) continue;
    for (let n = s.nights[0]; n <= s.nights[1]; n++) {
      const b = addDays(d, n);
      if (b <= s.to && s.inDays.includes(dow(b))) out.push([d, b]);
    }
  }
  return out;
}
// ---- arriving by day or at night --------------------------------------------
export const EVENING = 20, MORNING = 6; // "by day" means in the city centre from 06:00 to 20:00 on the day you leave
const toCentre = (c, code) => 30 + (c.airports.find(a => a[0] === code)?.[1] ?? 40); // minutes from landing to the centre
export const reachCity = (c, l) => ms(l.arr) + toCentre(c, l.to) * MIN;
export function arrivesRight(s, c, l) {
  if (s.arrive !== 'day' && s.arrive !== 'night') return true;
  const t = reachCity(c, l), day = ms(l.dep.slice(0, 10));
  return (t >= day + MORNING * H && t < day + EVENING * H) === (s.arrive === 'day');
}
export function rightHours(s, c, l) { // departure times to ask for when this flight arrives at the wrong time of day
  const day = ms(l.dep.slice(0, 10)), edge = ms(l.dep) + day + EVENING * H - reachCity(c, l); // leaving at `edge` means arriving at 20:00
  if (s.arrive === 'day') return edge - MIN > day ? ['00:00', iso(Math.min(edge - MIN, day + D - MIN)).slice(11)] : null;
  return edge < day + D ? [iso(Math.max(edge, day)).slice(11), '23:59'] : null;
}
// ---- home <-> airport -------------------------------------------------------
const rideKey = (g, dir, date) => { const [a, b] = dir === 'out' ? g.bus : [g.bus[1], g.bus[0]]; return `${a}|${b}|${date}`; };
export function ridesNeeded(home, leg, dir) {
  const g = GROUND[home][dir === 'out' ? leg.from : leg.to];
  if (!g.bus) return [];
  const t = dir === 'out' ? leg.dep : leg.arr, date = t.slice(0, 10), h = +t.slice(11, 13);
  const keys = [rideKey(g, dir, date)];
  if (dir === 'out' && h < 7) keys.push(rideKey(g, dir, addDays(date, -1)));
  if (dir === 'in' && h >= 20) keys.push(rideKey(g, dir, addDays(date, 1)));
  return keys;
}
export function groundLeg(home, leg, dir, rides) {
  const g = GROUND[home][dir === 'out' ? leg.from : leg.to], r = findRide(home, leg, dir, rides);
  return g.local ? { ...r, price: 0, local: true, warn: r.warn.filter(w => !w.includes('not on sale yet')).map(w => w.replace(' The bus price is only an estimate', '')) } : r;
}
function findRide(home, leg, dir, rides) {
  const code = dir === 'out' ? leg.from : leg.to, g = GROUND[home][code], warn = [];
  const flight = ms(dir === 'out' ? leg.dep : leg.arr);
  if (!g.bus) {
    const start = dir === 'out' ? flight - (90 + g.min) * MIN : flight + 30 * MIN, end = start + g.min * MIN;
    const m = new Date(start).getUTCHours() * 60 + new Date(start).getUTCMinutes();
    const closed = m < g.first || m > g.last;
    if (closed) warn.push(`The ${g.name} probably isn't running at ${iso(start).slice(11)}, so plan a lift or taxi (not in the price)`);
    return { name: g.name, price: g.fixed, start: iso(start), end: iso(end), live: false, fixed: true, closed, warn };
  }
  const extra = g.extra || 0, xm = (g.extraMin || 0) * MIN;
  const [a, b] = dir === 'out' ? g.bus : [g.bus[1], g.bus[0]];
  const link = `https://shop.flixbus.it/search?departureCity=${FLIX[a]}&arrivalCity=${FLIX[b]}&rideDate=`;
  const keys = ridesNeeded(home, leg, dir), known = keys.filter(k => rides.has(k));
  let best = null;
  for (const k of known) for (const r of rides.get(k)) {
    const wait = dir === 'out' ? flight - (ms(r.arr) + xm) : ms(r.dep) - xm - flight;
    if (wait < (dir === 'out' ? 90 : 35) * MIN || wait > 9 * H) continue;
    const cost = r.price + 3 * wait / H + (ms(r.arr) - ms(r.dep)) / H + r.changes * 4; // cheap, but not at the price of hours of waiting
    if (!best || cost < best.cost) best = { ...r, wait, cost };
  }
  if (best) {
    if (best.wait > 4 * H) warn.push(`${Math.round(best.wait / H)} h wait at the airport between bus and flight`);
    return { name: g.name, price: r2(best.price + extra), start: dir === 'out' ? best.dep : iso(ms(best.dep) - xm), end: dir === 'out' ? iso(ms(best.arr) + xm) : best.arr, busDep: best.dep, busArr: best.arr, fromStop: best.fromStop, toStop: best.toStop, by: best.by, tip: g.tip, wait: Math.round(best.wait / MIN), live: true, warn, link: link + best.dep.slice(0, 10).split('-').reverse().join('.') };
  }
  const total = (g.min + (g.extraMin || 0)) * MIN;
  const start = dir === 'out' ? flight - 100 * MIN - total : flight + 45 * MIN;
  const missing = known.length === keys.length;
  const unpublished = missing && known.every(k => !rides.get(k).length);
  if (unpublished) warn.push(`Buses ${dir === 'out' ? 'to' : 'from'} the airport are not on sale yet for ${dir === 'out' ? 'the way there' : 'the way home'}, so that price is an estimate`);
  else if (missing) warn.push(`No bus fits the flight ${dir === 'out' ? 'there' : 'home'}, so plan another way. The bus price is only an estimate`);
  return { name: g.name, tip: g.tip, price: r2(g.est + extra), start: iso(start), end: iso(start + total), live: false, missing, warn, link: link + iso(start).slice(0, 10).split('-').reverse().join('.') };
}
// ---- one complete trip ------------------------------------------------------
function awakeHours(a, b) { // hours between 08:00 and 24:00
  let h = 0;
  for (let d = Math.floor(a / D) * D; d < b; d += D) h += Math.max(0, Math.min(b, d + 24 * H) - Math.max(a, d + 8 * H));
  return h / H;
}
const hm = t => iso(t).slice(11);
export function buildTrip(s, city, out, inn, rides, fixedPrice) {
  const c = city, A = c.airports.find(x => x[0] === out.to), B = c.airports.find(x => x[0] === inn.from);
  const g1 = groundLeg(s.home, out, 'out', rides), g2 = groundLeg(s.home, inn, 'in', rides);
  const flights = r2(fixedPrice ?? out.price + inn.price), bus = r2(g1.price + g2.price);
  const bagOf = l => l.bagIn ? 0 : BAG[l.airline] ?? (l.via ? BAG.other : 0), bag = s.bag ? bagOf(out) + bagOf(inn) : 0;
  const inCity = reachCity(c, out), leaveCity = ms(inn.dep) - (100 + (B[1] ?? 40)) * MIN;
  const leaveHome = ms(g1.start) - 15 * MIN, backHome = ms(g2.end) + 15 * MIN;
  const fly1 = flightMin(out, 'Europe/Rome', c.tz), fly2 = flightMin(inn, c.tz, 'Europe/Rome');
  const door1 = Math.round((ms(out.dep) - leaveHome) / MIN + fly1 + (inCity - ms(out.arr)) / MIN);
  const door2 = Math.round((ms(inn.dep) - leaveCity) / MIN + fly2 + (backHome - ms(inn.arr)) / MIN);
  const there = Math.round(awakeHours(inCity, leaveCity) * 10) / 10;
  const nights = Math.round((ms(inn.dep.slice(0, 10)) - ms(out.dep.slice(0, 10))) / D);
  // Comfort starts at 100 and loses points for concrete reasons, which the app shows.
  const why = [], lose = (p, t) => { p = Math.round(p); if (p > 2) why.push([p, t]); };
  const night = t => { const h = new Date(t).getUTCHours() + new Date(t).getUTCMinutes() / 60; return h; };
  const lh = night(leaveHome), bh = night(backHome), ic = night(inCity), lc = night(leaveCity);
  if (lh < 4.5) lose(20, `leave home at ${hm(leaveHome)}`); else if (lh < 6) lose(10, `leave home at ${hm(leaveHome)}`);
  if (bh >= 1.5 && bh < 6) lose(20, `back home at ${hm(backHome)}`); else if (bh < 1.5) lose(10, `back home at ${hm(backHome)}`);
  if (ic >= 0.5 && ic < 6) lose(15, `reach the city at ${hm(inCity)}`); else if (ic < 0.5 || ic >= 23) lose(7, `reach the city at ${hm(inCity)}`);
  if (lc < 5) lose(18, `leave the city at ${hm(leaveCity)}`); else if (lc < 6.5) lose(9, `leave the city at ${hm(leaveCity)}`);
  lose(Math.min(25, Math.max(0, (door1 + door2) / 60 - 8) * 3), `${Math.round((door1 + door2) / 60)} h of travel in total`);
  lose((out.stops + inn.stops) * 10, 'flight with a change');
  lose(Math.min(25, Math.max(0, nights * 16 - there)), `only ${Math.round(there)} waking hours there`);
  const warn = [...g1.warn, ...g2.warn];
  if (warn.length === 2 && warn.every(w => w.includes('not on sale yet'))) warn.splice(0, 2, 'Airport buses are not on sale yet for these dates, so their prices are estimates');
  if (g1.closed || g2.closed) lose(10, 'no public transport at one end');
  if (lc < 5) warn.push(`You leave the city at about ${hm(leaveCity)}, so you may need a night bus or taxi`);
  if (out.to !== inn.from) warn.push(`You land at ${out.to} but fly home from ${inn.from}`);
  if (inCity >= ms(out.dep.slice(0, 10)) + 23 * H) warn.push(`You reach the city at about ${hm(inCity)}, so you pay for that night but the day is gone`);
  const far = [...new Map([A, B].filter(a => a[1] >= 60)).entries()];
  if (far.length) warn.push(`${far.map(([k, m]) => `${k} is about ${m} min from the city`).join(' and ')}, and that ride can cost more than usual`);
  const comfort = Math.max(5, 100 - why.reduce((n, w) => n + w[0], 0));
  const total = r2(flights + bus + bag);
  return {
    id: [c.id, out.dep, out.from, out.to, out.airline, inn.dep, inn.from, inn.to, inn.airline, fixedPrice != null ? 'p' : ''].join('_'),
    city: c.id, cityName: c.name, date: out.dep.slice(0, 10), back: inn.dep.slice(0, 10), nights,
    out: { ...out, min: Math.round(fly1) }, in: { ...inn, min: Math.round(fly2) }, g1, g2,
    flights, bus, ride1: A[1] ?? null, ride2: B[1] ?? null, bag, total, comfort, why: why.sort((a, b) => b[0] - a[0]), warn, there,
    leaveHome: iso(leaveHome), inCity: iso(inCity), leaveCity: iso(leaveCity), backHome: iso(backHome), door1, door2,
    balance: r2(total + (100 - comfort) * 0.6), // one comfort point is worth 60 cents
    pasted: fixedPrice != null, forGroup: s.pax === 1 || (out.seats >= s.pax && inn.seats >= s.pax),
  };
}
// ---- search -----------------------------------------------------------------
export async function resolveCity(id) {
  if (CITIES[id]) return { id, ...CITIES[id] };
  if (!/^[A-Z]{3}$/.test(id)) return null;
  for (const [cid, c] of Object.entries(CITIES)) if (c.airports.some(a => a[0] === id)) return { id: cid, ...c };
  for (const h of ['BGY', 'TRN', 'MXP']) {
    const r = (await src.ryanairRoutes(h).catch(() => [])).find(x => x.code === id);
    if (r) return { id, name: r.name, country: r.country, tz: r.tz, airports: [[id, null]] };
  }
  return null;
}
export async function loadRides(keys, pax, rides, tick = () => {}) {
  await Promise.all([...new Set(keys)].filter(k => !rides.has(k)).map(async k => {
    const [a, b, d] = k.split('|');
    try { rides.set(k, await src.buses(a, b, d, pax)); } catch { /* falls back to an estimate */ }
    tick();
  }));
}
const WINDOWS = [['00:00', '10:59'], ['11:00', '16:59'], ['17:00', '23:59']];
export async function search(raw, { emit = () => {}, ignavKey } = {}) {
  const s = cleanSpec(raw);
  if (!s.dests.length) throw new Error('Add at least one destination, or press "Give me ideas".');
  const pairs = datePairs(s);
  if (!pairs.length) throw new Error('No dates fit. Check that the days and the number of nights match, e.g. Friday to Sunday is 2 nights.');
  const cities = (await Promise.all(s.dests.map(resolveCity))).filter(Boolean).filter((c, i, a) => a.findIndex(x => x.id === c.id) === i);
  const outSet = new Set(pairs.map(p => p[0])), inSet = new Set(pairs.map(p => p[1]));
  const months = [...new Set([...outSet, ...inSet].map(d => d.slice(0, 7)))];
  let done = 0, total = 0; const say = msg => emit({ type: 'progress', msg, done, total });
  const legs = new Map(); // city|dir|date -> flights
  const wrong = new Map(), missed = new Set(); // flights that arrive at the wrong time of day
  const put = (c, l) => {
    const dir = s.airports.includes(l.from) && c.airports.some(a => a[0] === l.to) ? 'out' : s.airports.includes(l.to) && c.airports.some(a => a[0] === l.from) ? 'in' : null;
    const d = l.dep.slice(0, 10);
    if (!dir || !(dir === 'out' ? outSet : inSet).has(d)) return;
    if (dir === 'out' && !arrivesRight(s, c, l)) { missed.add(c.id); if (l.airline === 'Ryanair') wrong.set(`${c.id}|${l.from}|${l.to}|${d}`, [c, l]); return; }
    const k = `${c.id}|${dir}|${d}`, list = legs.get(k) || legs.set(k, []).get(k);
    const same = list.findIndex(x => x.from === l.from && x.to === l.to && x.dep === l.dep && x.airline === l.airline);
    if (same < 0) list.push(l); else if (l.seats >= list[same].seats) list[same] = l; // a price for the whole group beats a 1-seat price
  };
  // 1. every date, every airport
  const jobs = [];
  await Promise.all(s.airports.map(async h => {
    const routes = new Set((h === 'LIN' ? [] : await src.ryanairRoutes(h).catch(() => [])).map(r => r.code));
    for (const c of cities) for (const [d] of c.airports) {
      if (routes.has(d)) for (const m of months) { jobs.push([c, () => src.ryanairMonth(h, d, m)], [c, () => src.ryanairMonth(d, h, m)]); }
      jobs.push([c, () => src.volotea(h, d)]);
    }
  }));
  // other airlines: one question per city, direction and day, or per few days when there are many.
  // They answer more slowly, so Ryanair and Volotea are shown first.
  const slow = [];
  const asks = cities.length * (outSet.size + inSet.size), step = Math.ceil(asks / 120);
  for (const c of cities) for (const [dir, set] of [['out', outSet], ['in', inSet]]) {
    const days = [...set].sort(), there = c.airports.map(a => a[0]);
    for (let i = 0; i < days.length; i += step) {
      const d = days.slice(i, i + step), [a, b] = dir === 'out' ? [s.airports, there] : [there, s.airports];
      slow.push([c, async () => {
        const all = await src.kiwi(a, b, d, s.pax);
        if (dir === 'in' || s.arrive === 'any' || all.length < src.KIWI_MAX) return all;
        return all.concat(await src.kiwi(a, b, d, s.pax, s.arrive === 'day' ? { atime_to: EVENING - 1 } : { dtime_from: 16 }).catch(() => [])); // a full list may hide the right ones
      }]);
    }
  }
  if (ignavKey) {
    const metro = [...new Set(s.airports.map(a => a === 'TRN' ? 'TRN' : 'MIL'))], extra = [];
    for (const c of cities) for (const h of metro) {
      for (const d of outSet) extra.push([c, () => src.ignav(ignavKey, h, c.airports[0][0], d)]);
      for (const d of inSet) extra.push([c, () => src.ignav(ignavKey, c.airports[0][0], h, d)]);
    }
    jobs.push(...extra.slice(0, 80)); // protects the free quota
    if (extra.length > 80) emit({ type: 'note', msg: `Other airlines were checked for the first 80 of ${extra.length} date and airport combinations, to protect your free quota.` });
  }
  let answered = 0, waiting = false; const tell = () => { if (waiting) { done = answered; total = slow.length; say('Asking Wizz Air, easyJet and others'); } };
  const later = Promise.all(slow.map(async ([c, f]) => { try { (await f()).forEach(l => put(c, l)); } catch {} answered++; tell(); }));
  total = jobs.length; say(`Checking flights on ${pairs.length} date combinations`);
  await Promise.all(jobs.map(async ([c, f]) => { try { (await f()).forEach(l => put(c, l)); } catch {} done++; say(`Checking flights on ${pairs.length} date combinations`); }));

  // Ryanair's calendar only shows the cheapest flight of each day. Where that one arrives at the wrong
  // time of day, ask for the cheapest one that arrives at the right time.
  const again = [...wrong.values()].sort((a, b) => a[1].price - b[1].price).map(([c, l]) => [c, l, rightHours(s, c, l)]).filter(x => x[2]);
  if (again.length > 240) emit({ type: 'note', msg: 'That is a lot of dates, so some flights at the right time of day may be missing. Try fewer cities or a shorter period.' });
  const msg = `Looking for flights that arrive ${s.arrive === 'day' ? 'by day' : 'at night'}`;
  if (again.length) { done = 0; total = Math.min(240, again.length); say(msg); }
  await Promise.all(again.slice(0, 240).map(async ([c, l, w]) => { try { (await src.ryanairWindow(l.from, l.to, l.dep.slice(0, 10), w, s.pax)).forEach(x => put(c, x)); } catch {} done++; say(msg); }));

  const rides = new Map();
  const combos = (c, [d, b]) => {
    const res = [];
    for (const o of legs.get(`${c.id}|out|${d}`) || []) for (const i of legs.get(`${c.id}|in|${b}`) || []) {
      if (!s.mix && o.from !== i.to) continue;
      if (ms(i.dep) > ms(o.arr)) res.push(buildTrip(s, c, o, i, rides));
    }
    return res;
  };
  const allTrips = () => cities.map(c => pairs.flatMap(p => {
    const t = combos(c, p), keep = new Map();
    const add = x => x && keep.set(x.id, x), low = (l, k) => l.reduce((m, x) => !m || x[k] < m[k] || (x[k] === m[k] && x.balance < m.balance) ? x : m, null);
    add(low(t, 'total')); add(low(t, 'balance'));
    add(t.reduce((m, x) => !m || x.comfort > m.comfort || (x.comfort === m.comfort && x.total < m.total) ? x : m, null));
    const routes = new Map(); for (const x of t) { const k = x.out.from + x.in.to; (routes.get(k) || routes.set(k, []).get(k)).push(x); }
    for (const l of routes.values()) add(low(l, 'total'));
    return [...keep.values()].sort((a, b) => a.total - b.total);
  }));
  const need = trips => trips.flatMap(t => [...ridesNeeded(s.home, t.out, 'out'), ...ridesNeeded(s.home, t.in, 'in')]);
  const result = final => {
    const flat = trips.flat();
    emit({ type: 'results', final, trips: flat, cities: cities.map(({ id, name, country, note, airports }) => ({ id, name, country, note, airports: airports.map(a => a[0]), missed: missed.has(id) })), pairs, spec: s, problems: { ...src.status }, at: Date.now() });
    return flat;
  };
  let trips = allTrips();
  if (answered < slow.length) {
    waiting = true; tell();
    const firsts = trips.filter(t => t.length).flatMap(t => t.slice(0, 2)); // a quick look: buses for the two cheapest per city
    await loadRides([...new Set(need(firsts))].slice(0, 12), s.pax, rides);
    if (answered < slow.length) { trips = allTrips(); result(false); }
    await later; waiting = false;
  }
  // 2. real buses for the promising trips
  trips = allTrips();
  const keys = [...new Set(need(trips.flat().sort((a, b) => a.total - b.total)))].slice(0, 150);
  done = 0; total = keys.length; say('Matching buses to flights');
  await loadRides(keys, s.pax, rides, () => { done++; say('Matching buses to flights'); });
  trips = allTrips();
  result(false);
  // 3. look closer at the best dates: other times of day, and prices for the whole group
  const focus = new Map();
  const order = trips.map(t => ({ t, best: Math.min(...t.map(x => x.balance)) })).filter(x => x.t.length).sort((a, b) => a.best - b.best);
  const perCity = Math.max(1, Math.ceil(6 / Math.max(1, order.length)));
  for (const { t } of order) {
    const seen = new Set();
    for (const x of [...t].sort((a, b) => a.balance - b.balance)) {
      const k = x.date + x.back; if (!seen.has(k) && seen.size >= perCity) continue; seen.add(k);
      for (const l of [x.out, x.in]) if (l.airline === 'Ryanair') focus.set(`${x.city}|${l.from}|${l.to}|${l.dep.slice(0, 10)}`, cities.find(c => c.id === x.city));
    }
  }
  const deep = [...focus].slice(0, 40).flatMap(([k, c]) => { const [, f, t, d] = k.split('|'); return WINDOWS.map(w => [c, f, t, d, w]); });
  done = 0; total = deep.length; say('Looking closer at the best dates');
  await Promise.all(deep.map(async ([c, f, t, d, w]) => { try { (await src.ryanairWindow(f, t, d, w, s.pax)).forEach(l => put(c, l)); } catch {} done++; say('Looking closer at the best dates'); }));
  // 4. make sure the winners really have this price for everyone (new winners can appear, so repeat a few times)
  const asked = new Set();
  for (let round = 0; round < 5; round++) {
    trips = allTrips();
    await loadRides([...new Set(need(trips.flat().sort((a, b) => a.balance - b.balance).slice(0, 120)))].slice(0, 80), s.pax, rides);
    trips = allTrips();
    if (s.pax === 1) break;
    const todo = [];
    for (const t of trips.filter(x => x.length)) for (const k of ['total', 'balance', 'comfort']) {
      const w = [...t].sort((a, b) => k === 'comfort' ? b[k] - a[k] || a.total - b.total : a[k] - b[k])[0], c = cities.find(x => x.id === w.city);
      for (const l of [w.out, w.in]) {
        const id = `${l.from}${l.to}${l.dep}`;
        if (l.airline !== 'Ryanair' || l.seats >= s.pax || asked.has(id)) continue;
        asked.add(id);
        const at = l.dep.slice(11); // ask for exactly this departure time
        todo.push(src.ryanairWindow(l.from, l.to, l.dep.slice(0, 10), [at, at], s.pax).then(f => f.forEach(x => put(c, x))).catch(() => {}));
      }
    }
    if (!todo.length) break;
    say('Checking prices for the whole group'); await Promise.all(todo);
  }
  return result(true);
}
export async function ideas(raw) {
  const s = cleanSpec(raw), best = new Map();
  if (!datePairs(s).length) throw new Error('No dates fit. Check that the days and the number of nights match.');
  const lists = await Promise.all(s.airports.filter(a => a !== 'LIN').map(a => src.ryanairAnywhere(a, s)));
  for (const x of lists.flat()) {
    const id = Object.keys(CITIES).find(k => CITIES[k].airports.some(a => a[0] === x.code)) || x.code, c = CITIES[id];
    const g = GROUND[s.home][x.from];
    const total = r2(x.price + 2 * (g.fixed ?? g.est + (g.extra || 0)));
    if (!best.has(id) || best.get(id).total > total) best.set(id, { ...x, id, name: c?.name || x.name, total });
  }
  return [...best.values()].sort((a, b) => a.total - b.total).slice(0, 40);
}
