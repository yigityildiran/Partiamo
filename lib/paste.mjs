import { airlineName } from './sources.mjs';
import { HOME_AIRPORTS } from './places.mjs';
import { addDays } from './engine.mjs';
// Reads flights out of text copied from a Skyscanner results page (any language).
const LEG = /(\d{1,2}:\d{2})\s*([AP]M)?\s+([A-Z]{3})\b([\s\S]{1,140}?)(\d{1,2}:\d{2})\s*([AP]M)?\s*(?:\(?\+\s?(\d)\)?)?\s+([A-Z]{3})\b/gi;
const AIR = /ryanair|wizz air(?: malta| uk)?|easyjet|vueling|volotea|transavia|ita airways|lufthansa|air france|klm|iberia(?: express)?|air europa|tap air portugal|tap portugal|british airways|swiss|austrian|brussels airlines|eurowings|aegean|turkish airlines|pegasus|ajet|sunexpress|lot|air dolomiti|norwegian|sas|finnair|airbaltic|aer lingus|air serbia|tarom|royal air maroc|air arabia|neos|aeroitalia|air malta|km malta airlines|croatia airlines|sky express|play|condor/gi;
const num = x => +x.replace(/[\s\u00a0]/g, '').replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.');
const t24 = (t, ap) => { let [h, m] = t.split(':').map(Number); if (/pm/i.test(ap || '') && h < 12) h += 12; if (/am/i.test(ap || '') && h === 12) h = 0; return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; };
export function parsePaste(text, date, back, homeAirports = Object.keys(HOME_AIRPORTS)) {
  text = String(text).slice(0, 400000).replace(/\u00a0|\u202f/g, ' ');
  const legs = [...text.matchAll(LEG)].filter(m => m[3] === m[3].toUpperCase() && m[8] === m[8].toUpperCase()).map(m => {
    const dep = t24(m[1], m[2]), arr = t24(m[5], m[6]);
    const stop = m[4].match(/(\d)\s*(?:scal|stop|aktarma|escala|Stopp|przesiad)/i);
    return { from: m[3], to: m[8], dep, arr, plus: m[7] ? +m[7] : arr < dep && +dep.slice(0, 2) - +arr.slice(0, 2) > 6 ? 1 : 0, stops: stop ? +stop[1] : 0, at: m.index, end: m.index + m[0].length };
  });
  const out = []; let prevEnd = 0;
  for (let i = 0; i + 1 < legs.length; i++) {
    const a = legs[i], b = legs[i + 1];
    if (!homeAirports.includes(a.from) || !homeAirports.includes(b.to) || homeAirports.includes(a.to)) continue;
    const tail = text.slice(b.end, legs[i + 2]?.at ?? b.end + 600);
    const p = tail.match(/(?:€|EUR)\s*(\d[\d.,]*)|(\d[\d.,]*)\s*(?:€|EUR)/);
    const names = [...new Set([...text.slice(prevEnd, a.at).matchAll(AIR)].map(m => airlineName(m[0])))].slice(-2);
    prevEnd = b.end; i++;
    if (!p) continue;
    const leg = (l, d, name) => ({ from: l.from, to: l.to, dep: `${d}T${l.dep}`, arr: `${addDays(d, l.plus)}T${l.arr}`, stops: l.stops, airline: name || 'Other airline', seats: 9, price: 0 });
    out.push({ price: num(p[1] || p[2]), out: leg(a, date, names[0]), in: leg(b, back, names[1] || names[0]) });
  }
  const seen = new Map(); // the same flights can appear twice (adverts): keep the cheaper
  for (const o of out) { const k = JSON.stringify([o.out.from, o.out.dep, o.in.dep, o.in.to]); if (o.price > 0 && (!seen.has(k) || seen.get(k).price > o.price)) seen.set(k, o); }
  return [...seen.values()];
}
