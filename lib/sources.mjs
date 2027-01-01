import { FLIX } from './places.mjs';
const UA = typeof document === 'undefined' ? { 'user-agent': 'trip-finder/1.0 (personal use)' } : {}; // browsers send their own
const cache = new Map();
const gates = new Map();
export const status = {}; // source -> last problem, empty when fine

function gate(host, max) { // at most `max` requests at once per site
  if (!gates.has(host)) gates.set(host, { n: 0, q: [] });
  const g = gates.get(host);
  return {
    enter: () => g.n < max ? (g.n++, Promise.resolve()) : new Promise(r => g.q.push(r)),
    leave: () => { const next = g.q.shift(); next ? next() : g.n--; },
  };
}
export async function getJSON(source, url, { ttl = 20, max = 5, init = {}, key = url, okMissing = false, parse = JSON.parse } = {}) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.p;
  const p = (async () => {
    const g = gate(new URL(url).host, max);
    await g.enter();
    try {
      for (let attempt = 0; ; attempt++) {
        let r;
        try {
          r = await fetch(url, { ...init, headers: { ...UA, accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(20000) });
        } catch (e) { if (attempt < 1) continue; throw new Error('no answer'); }
        if (okMissing && r.status === 404) return null;
        if (r.status >= 500 && attempt < 1) { await new Promise(s => setTimeout(s, 700)); continue; }
        if (!r.ok) throw new Error(r.status === 429 || r.status === 403 ? 'is refusing requests right now' : `error ${r.status}`);
        const j = parse(await r.text());
        delete status[source];
        return j;
      }
    } finally { g.leave(); }
  })();
  cache.set(key, { p, until: Date.now() + ttl * 60000 });
  p.catch(e => { cache.delete(key); status[source] = e.message; });
  if (cache.size > 6000) for (const [k, v] of cache) if (v.until < Date.now()) cache.delete(k);
  return p;
}
const RY = 'https://services-api.ryanair.com/farfnd/v4';
const cut = s => s.slice(0, 16);

export async function ryanairRoutes(airport) {
  const j = await getJSON('Ryanair', `https://www.ryanair.com/api/views/locate/searchWidget/routes/en/airport/${airport}`, { ttl: 1440 });
  return j.map(x => ({ code: x.arrivalAirport.code, name: x.arrivalAirport.name, country: x.arrivalAirport.country.name, tz: x.arrivalAirport.timeZone }));
}
// Cheapest Ryanair flight for every day of a month.
export async function ryanairMonth(from, to, month) {
  const j = await getJSON('Ryanair', `${RY}/oneWayFares/${from}/${to}/cheapestPerDay?outboundMonthOfDate=${month}-01&currency=EUR`);
  return (j.outbound?.fares || []).filter(f => f.price && f.departureDate && !f.soldOut && !f.unavailable)
    .map(f => ({ from, to, dep: cut(f.departureDate), arr: cut(f.arrivalDate), price: f.price.value, airline: 'Ryanair', stops: 0, seats: 1 }));
}
// Cheapest Ryanair flight in one part of one day, priced for the whole group.
export async function ryanairWindow(from, to, date, [t0, t1], pax) {
  const q = new URLSearchParams({ departureAirportIataCode: from, arrivalAirportIataCode: to, outboundDepartureDateFrom: date, outboundDepartureDateTo: date, outboundDepartureTimeFrom: t0, outboundDepartureTimeTo: t1, currency: 'EUR', market: 'en-gb', adultPaxCount: pax });
  const j = await getJSON('Ryanair', `${RY}/oneWayFares?${q}`);
  return (j.fares || []).map(({ outbound: o }) => ({ from, to, dep: cut(o.departureDate), arr: cut(o.arrivalDate), price: o.price.value / pax, airline: 'Ryanair', stops: 0, seats: pax }));
}
const DAY = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
export async function ryanairAnywhere(from, s) {
  const q = new URLSearchParams({ departureAirportIataCode: from, outboundDepartureDateFrom: s.from, outboundDepartureDateTo: s.to, inboundDepartureDateFrom: s.from, inboundDepartureDateTo: s.to, durationFrom: s.nights[0], durationTo: s.nights[1], currency: 'EUR', market: 'en-gb', adultPaxCount: 1, outboundDepartureDaysOfWeek: s.outDays.map(d => DAY[d]).join(), inboundDepartureDaysOfWeek: s.inDays.map(d => DAY[d]).join() });
  const j = await getJSON('Ryanair', `${RY}/roundTripFares?${q}`);
  return (j.fares || []).map(f => ({ from, code: f.outbound.arrivalAirport.iataCode, name: f.outbound.arrivalAirport.city?.name || f.outbound.arrivalAirport.name, country: f.outbound.arrivalAirport.countryName, dep: cut(f.outbound.departureDate), back: cut(f.inbound.departureDate), price: f.summary.price.value }));
}
const vt = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}`;
export async function volotea(a, b) { // one public file per route, both directions
  const k = [a, b].sort().join('-');
  const j = await getJSON('Volotea', `https://json.volotea.com/dist/schedule/${k}_schedule.json`, { ttl: 60, okMissing: true });
  const out = [];
  for (const [route, list] of Object.entries(j || {})) {
    const [from, to] = route.split('-');
    for (const f of list) {
      const p = f.Prices?.find(x => x.FareType === 'R' && x.Currency === 'EUR');
      if (p && f.AvailableSeats > 0) out.push({ from, to, dep: vt(f.Departure), arr: vt(f.Arrival), price: p.PriceWithFee, airline: 'Volotea', stops: 0, seats: 1 });
    }
  }
  return out;
}
// Wizz Air, easyJet and the rest, through the public search service Kiwi.com offers for AI assistants (mcp.kiwi.com).
// It returns at most 15 direct flights per question, cheapest first, in whole euros. Ryanair and Volotea are left
// out because their own prices are lower. `dates` may span several days; `hours` can limit the time of day.
export const KIWI_MAX = 15;
export function readKiwi(text, pax) {
  const line = text.split('\n').find(l => l.startsWith('data:')), r = JSON.parse(line ? line.slice(5) : text).result;
  if (!r || r.isError) throw new Error('could not answer');
  const list = (r.structuredContent || JSON.parse(r.content[0].text)).itineraries;
  if (!Array.isArray(list)) throw new Error('could not answer');
  return list.filter(i => i.outbound?.segments?.length === 1 && i.price > 0).map(i => {
    const o = i.outbound, l = { from: o.from, to: o.to, dep: cut(o.departureTime), arr: cut(o.arrivalTime), price: Math.round(i.price / pax * 100) / 100, airline: airlineName(o.segments[0].carrierName), stops: 0, seats: pax, via: 'Kiwi.com', bagIn: (i.baggage?.cabinBag || 0) >= pax };
    if (/^https:\/\/(www\.)?kiwi\.com\//.test(i.bookingUrl)) l.url = i.bookingUrl;
    return l;
  });
}
export async function kiwi(from, to, dates, pax, hours = {}) {
  const day = d => d.split('-').reverse().join('/');
  const args = { flyFrom: from.join(','), flyTo: to.join(','), departureDate: day(dates[0]), adults: pax, currency: 'EUR', max_sector_stopovers: 0, exclude_airlines: 'FR,V7', ...hours };
  if (dates.length > 1) args.departureDateTo = day(dates.at(-1));
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search-flight', arguments: args } });
  return getJSON('Kiwi.com', 'https://mcp.kiwi.com/', { max: 12, key: 'kiwi|' + body, parse: t => readKiwi(t, pax), init: { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body } });
}
// Optional: ignav.com key adds other airlines. Written from their documentation.
export async function ignav(key, from, to, date) {
  const j = await getJSON('Ignav', 'https://ignav.com/api/fares/one-way', {
    ttl: 360, max: 4, key: `ignav|${from}|${to}|${date}`,
    init: { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify({ origin: from, destination: to, departure_date: date, adults: 1, max_stops: 1, market: 'IT', max_results: 20 }) },
  });
  return (j.itineraries || []).filter(i => i.price?.currency === 'EUR' && i.outbound?.segments?.length).map(i => {
    const s = i.outbound.segments, a = s[0], z = s.at(-1);
    return { from: a.departure_airport, to: z.arrival_airport, dep: cut(a.departure_time_local), arr: cut(z.arrival_time_local), price: +i.price.amount, airline: airlineName(a.marketing_carrier_name), stops: s.length - 1, seats: 1 };
  });
}
export const airlineName = n => /wizz/i.test(n) ? 'Wizz Air' : /easyjet/i.test(n) ? 'easyJet' : /ryanair|malta air|lauda/i.test(n) ? 'Ryanair' : /vueling/i.test(n) ? 'Vueling' : /volotea/i.test(n) ? 'Volotea' : /transavia/i.test(n) ? 'Transavia' : n;

const busBrand = n => /flibtravel|flibco/i.test(n) ? 'Flibco' : /flix/i.test(n) ? 'FlixBus' : n || 'Bus';
export async function buses(a, b, date, pax) {
  const q = new URLSearchParams({ from_city_id: FLIX[a], to_city_id: FLIX[b], departure_date: date.split('-').reverse().join('.'), products: JSON.stringify({ adult: pax }), currency: 'EUR', locale: 'en', search_by: 'cities', include_after_midnight_rides: 1 });
  const j = await getJSON('FlixBus', `https://global.api.flixbus.com/search/service/v4/search?${q}`, { ttl: 60, max: 4 });
  return (j.trips || []).flatMap(t => Object.values(t.results)).filter(r => r.status === 'available' && r.price?.total > 0).map(r => ({
    dep: cut(r.departure.date), arr: cut(r.arrival.date), price: (r.price.total_with_platform_fee ?? r.price.total) / pax,
    fromStop: j.stations?.[r.departure.station_id]?.name || '', toStop: j.stations?.[r.arrival.station_id]?.name || '',
    changes: (r.legs?.length || 1) - 1, by: busBrand(j.operators?.[r.legs?.[0]?.operator_id]?.label || ''),
  }));
}
