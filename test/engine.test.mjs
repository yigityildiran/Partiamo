import test from 'node:test';
import assert from 'node:assert/strict';
import { datePairs, cleanSpec, groundLeg, buildTrip, arrivesRight, rightHours, ms } from '../lib/engine.mjs';
import { CITIES } from '../lib/places.mjs';
import { readKiwi } from '../lib/sources.mjs';
import { parsePaste } from '../lib/paste.mjs';

const base = { home: 'TO', from: '2027-02-25', to: '2027-03-31', nights: [2, 3], outDays: [4, 5], inDays: [0], pax: 1, airports: ['TRN', 'MXP', 'BGY'], dests: ['barcelona'] };
const F = (from, to, dep, arr, price, airline = 'Ryanair') => ({ from, to, dep, arr, price, airline, stops: 0, seats: 1 });
const bcn = { id: 'barcelona', ...CITIES.barcelona };

test('date pairs respect weekdays, nights and the window', () => {
  const p = datePairs(cleanSpec(base));
  assert.equal(p.length, 10);
  assert.deepEqual(p.slice(0, 2), [['2027-02-25', '2027-02-28'], ['2027-02-26', '2027-02-28']]);
  assert.ok(p.every(([, b]) => b <= '2027-03-31'));
});
test('pairs survive the clock change on 28 March', () => {
  const p = datePairs(cleanSpec({ ...base, from: '2027-03-26', to: '2027-03-29', inDays: [0, 1] }));
  assert.deepEqual(p, [['2027-03-26', '2027-03-28'], ['2027-03-26', '2027-03-29']]);
});
test('bad input is refused', () => {
  assert.throws(() => cleanSpec({ ...base, to: '2027-01-01' }));
  assert.throws(() => cleanSpec({ ...base, airports: ['JFK'] }));
});
test('bus must reach the airport 90 minutes before the flight', () => {
  const f = F('MXP', 'BCN', '2027-03-05T12:00', '2027-03-05T13:40', 20);
  const bus = (dep, arr, price) => ({ dep: '2027-03-05T' + dep, arr: '2027-03-05T' + arr, price, fromStop: '', toStop: '', changes: 0 });
  const g = groundLeg('TO', f, 'out', new Map([['TO|MXP|2027-03-05', [bus('09:00', '11:00', 5), bus('08:00', '10:00', 15)]]]));
  assert.equal(g.busDep, '2027-03-05T08:00');
  assert.equal(g.price, 15);
});
test('a late landing can use a bus after midnight', () => {
  const f = F('BCN', 'MXP', '2027-03-07T21:50', '2027-03-07T23:30', 20);
  const r = [{ dep: '2027-03-08T01:30', arr: '2027-03-08T03:20', price: 25, fromStop: '', toStop: '', changes: 0 }];
  assert.equal(groundLeg('TO', f, 'in', new Map([['MXP|TO|2027-03-07', r], ['MXP|TO|2027-03-08', []]])).price, 25);
});
test('no fitting bus gives a flagged estimate, never a silent zero', () => {
  const f = F('MXP', 'BCN', '2027-03-05T12:00', '2027-03-05T13:40', 20);
  const g = groundLeg('TO', f, 'out', new Map([['TO|MXP|2027-03-05', []]]));
  assert.ok(g.price > 0 && !g.live && g.missing && g.warn.length);
});
test('total is the sum of its parts, and time zones are handled', () => {
  const s = cleanSpec({ ...base, bag: true, dests: ['london'] }), lon = { id: 'london', ...CITIES.london };
  const t = buildTrip(s, lon, F('TRN', 'STN', '2027-03-05T10:00', '2027-03-05T11:00', 20), F('STN', 'TRN', '2027-03-07T18:00', '2027-03-07T21:00', 30), new Map());
  assert.equal(t.total, 50 + 48); // city rides are never in the price
  assert.equal(t.out.min, 120); assert.equal(t.in.min, 120);
});
test('awful hours score lower than good hours', () => {
  const s = cleanSpec(base);
  const good = buildTrip(s, bcn, F('TRN', 'BCN', '2027-03-05T10:00', '2027-03-05T11:30', 20), F('BCN', 'TRN', '2027-03-07T18:00', '2027-03-07T19:30', 20), new Map());
  const bad = buildTrip(s, bcn, F('TRN', 'BCN', '2027-03-05T22:45', '2027-03-06T00:15', 20), F('BCN', 'TRN', '2027-03-07T06:00', '2027-03-07T07:30', 20), new Map());
  assert.ok(good.comfort - bad.comfort > 30);
});
const page = `Vueling Airlines e Wizz Air Malta
Opzione di volo 3: € 40 per passeggero. Costo totale: € 79.
Volo di andata effettuato da Vueling Airlines.
Partenza da Milano Malpensa alle ore 13:10, arrivo a Barcellona alle ore 14:55.
Volo di ritorno effettuato da Wizz Air Malta.
13:10
MXP
1h 45
Diretto

14:55
BCN

13:10
BCN
1h 45
Diretto

14:55
MXP
-9% CO₂e
12 offerte da
€ 40
€ 79 totale
Ryanair
Opzione di volo 4: € 1.051 per passeggero. Costo totale: € 2.102.
22:45
BGY
1h 45
Diretto

00:30
+1
BCN

6:00
BCN
4h 45
1 scalo
FCO

10:45
BGY
€ 1.051
€ 2.102 totale`;
test('a copied Skyscanner page is read correctly', () => {
  const r = parsePaste(page, '2027-03-05', '2027-03-07');
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].price, r[0].out.airline, r[0].in.airline, r[0].out.dep, r[0].in.arr], [40, 'Vueling', 'Wizz Air', '2027-03-05T13:10', '2027-03-07T14:55']);
  assert.deepEqual([r[1].price, r[1].out.arr, r[1].in.stops, r[1].in.dep, r[1].out.airline], [1051, '2027-03-06T00:30', 1, '2027-03-07T06:00', 'Ryanair']);
});
test('an English page with AM/PM works too', () => {
  const r = parsePaste('easyJet\n7:05 PM\nMXP\n1h 40\nDirect\n8:45 PM\nBCN\n9:10 AM\nBCN\n1h 35\n1 stop\nMAD\n12:45 PM\nLIN\n3 deals from\n€61\n€122 total', '2027-03-05', '2027-03-07');
  assert.deepEqual([r[0].price, r[0].out.dep, r[0].in.dep, r[0].in.arr, r[0].in.stops, r[0].out.airline], [61, '2027-03-05T19:05', '2027-03-07T09:10', '2027-03-07T12:45', 1, 'easyJet']);
});
test('unrelated text gives no flights', () => assert.deepEqual(parsePaste('hello 12:30 TRN nothing here', '2027-03-05', '2027-03-07'), []));
test('by day means in the centre before 20:00 on the day you leave', () => {
  const cph = { id: 'copenhagen', ...CITIES.copenhagen }, day = cleanSpec({ ...base, arrive: 'day' }), night = cleanSpec({ ...base, arrive: 'night' });
  const late = F('BGY', 'CPH', '2027-03-04T21:55', '2027-03-05T00:05', 18), fine = F('BGY', 'CPH', '2027-03-04T14:00', '2027-03-04T16:10', 30), edge = F('BGY', 'CPH', '2027-03-04T17:05', '2027-03-04T19:15', 30);
  assert.deepEqual([late, fine, edge].map(l => arrivesRight(day, cph, l)), [false, true, false]); // 19:15 + 45 min is exactly 20:00
  assert.deepEqual([late, fine, edge].map(l => arrivesRight(night, cph, l)), [true, false, true]);
  assert.ok(arrivesRight(cleanSpec(base), cph, late) && cleanSpec({ ...base, arrive: 'x' }).arrive === 'any');
  assert.deepEqual(rightHours(day, cph, late), ['00:00', '17:04']);
  assert.deepEqual(rightHours(night, cph, fine), ['17:05', '23:59']);
});
test('a Kiwi.com answer is read per person, and bad answers are reported', () => {
  const it = (price, n, url) => ({ price, bookingUrl: url, baggage: { cabinBag: 0 }, outbound: { from: 'BGY', to: 'BEG', departureTime: '2027-03-04T12:05:00', arrivalTime: '2027-03-04T13:40:00', segments: Array(n).fill({ carrierName: 'Wizz Air Malta' }) } });
  const sse = r => 'event: message\ndata: ' + JSON.stringify({ result: r }) + '\n\n';
  const r = readKiwi(sse({ structuredContent: { itineraries: [it(128, 1, 'https://kiwi.com/u/abc'), it(50, 2), it(60, 1, 'javascript:alert(1)')] } }), 4);
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].price, r[0].airline, r[0].dep, r[0].seats, r[0].bagIn, r[0].url], [32, 'Wizz Air', '2027-03-04T12:05', 4, false, 'https://kiwi.com/u/abc']);
  assert.equal(r[1].url, undefined);
  assert.throws(() => readKiwi(sse({ isError: true, content: [{ text: 'busy' }] }), 1));
});
test('only the way there is judged by arrival time', () => {
  const s = cleanSpec({ ...base, arrive: 'day' });
  const t = buildTrip(s, bcn, F('BGY', 'BCN', '2027-03-05T10:00', '2027-03-05T11:30', 20), F('BCN', 'BGY', '2027-03-07T22:30', '2027-03-08T00:10', 20), new Map());
  assert.ok(arrivesRight(s, bcn, t.out)); assert.equal(t.total, 40 + 17 * 2);
});
test('buses that are not on sale yet are explained once', () => {
  const s = cleanSpec(base), rides = new Map([['TO|BGY|2027-03-05', []], ['BGY|TO|2027-03-07', []]]);
  const t = buildTrip(s, bcn, F('BGY', 'BCN', '2027-03-05T10:00', '2027-03-05T11:30', 20), F('BCN', 'BGY', '2027-03-07T18:00', '2027-03-07T19:30', 20), rides);
  assert.equal(t.warn.length, 1); assert.match(t.warn[0], /not on sale yet/);
});
