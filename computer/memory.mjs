// ULTRON'S MEMORY: notes and reminders the owner gives him by phone ("remember that...", "remind me in two hours
// to...", "what do you remember?", "forget the note about..."). Kept in the engine state, so they survive restarts.
// Notes are the owner's own words; Ultron never acts on them, he only repeats them. A reminder is a note with a due
// time: the server pushes it to the phone when it is due, and Ultron reads any due reminder at the start of the next
// call. Times are understood in the owner's time zone ("tomorrow at 9", "tonight", "at 5 pm", "in 20 minutes").
const MAX_NOTES = 200, MAX_TEXT = 300;
const NUM = {a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15,
  twenty: 20, 'twenty five': 25, thirty: 30, forty: 40, 'forty five': 45, fifty: 50, sixty: 60, ninety: 90};
const UNIT = {minute: 60e3, min: 60e3, mins: 60e3, hour: 3600e3, hr: 3600e3, hrs: 3600e3, day: 86400e3, week: 7 * 86400e3};
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** The owner's local calendar parts at ms, in a time zone. */
export function localParts(ms, tz = 'UTC') {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23'})
      .formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
    return {y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute};
  } catch { const d = new Date(ms); return {y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes()}; }
}
/** The instant (ms) of a local wall-clock time in a time zone (handles daylight saving by re-checking the offset). */
export function fromLocal({y, mo, d, h = 0, mi = 0}, tz = 'UTC') {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) { const p = localParts(t, tz), seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi); t += want - seen; }
  return t;
}
const addDays = ({y, mo, d}, n) => { const x = new Date(Date.UTC(y, mo - 1, d + n)); return {y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate()}; };

/**
 * A due time in the owner's words -> {dueAt, rest} (rest = the words with the time phrase taken out), or {dueAt: null}.
 * "in 20 minutes", "in half an hour", "in two hours", "tomorrow", "tomorrow at 9 am", "tomorrow evening", "tonight",
 * "at 5 pm", "at 17:30", "this afternoon".
 */
export function parseWhen(text, now = Date.now(), tz = 'UTC') {
  const orig = ` ${clean(text)} `, x = orig.toLowerCase(); // match on lower case, cut from the owner's own words (names keep their capitals)
  const cut = (m) => clean((orig.slice(0, m.index) + ' ' + orig.slice(m.index + m[0].length)).replace(/\s+(to|about|that)\s*$/i, ''));
  let m = x.match(/\bin (half an? hour|an? hour and a half)\b/);
  if (m) return {dueAt: now + (/half an? hour/.test(m[1]) ? 30 : 90) * 60e3, rest: cut(m)};
  m = x.match(/\bin (\d+(?:\.\d+)?|twenty five|forty five|[a-z]+) (minutes?|mins?|hours?|hrs?|days?|weeks?)\b/);
  if (m) {
    const n = /^\d/.test(m[1]) ? Number(m[1]) : NUM[m[1]];
    const u = UNIT[m[2].replace(/s$/, '')] || UNIT[m[2]];
    if (n > 0 && u) return {dueAt: now + n * u, rest: cut(m)};
  }
  const today = localParts(now, tz);
  const at = (day, h, mi = 0) => fromLocal({...day, h, mi}, tz);
  const clock = (s) => { // "9", "9:30", "9 am", "5 pm", "17:30" -> [h, mi, hasMeridiem]
    const c = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/); if (!c) return null;
    let h = Number(c[1]); const mi = Number(c[2] || 0), mer = c[3] ? c[3][0] : null;
    if (h > 23 || mi > 59) return null;
    if (mer === 'p' && h < 12) h += 12; if (mer === 'a' && h === 12) h = 0;
    return [h, mi, !!mer];
  };
  const PART = {morning: 9, afternoon: 14, evening: 19, night: 20};
  m = x.match(/\btomorrow(?: (morning|afternoon|evening|night))?(?: at (\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?))?/);
  if (m) {
    const tm = addDays(today, 1); let h = m[1] ? PART[m[1]] : 9, mi = 0;
    if (m[2]) { const c = clock(m[2].trim()); if (c) { [h, mi] = c; if (!c[2] && m[1] && ['afternoon', 'evening', 'night'].includes(m[1]) && h < 12) h += 12; } }
    return {dueAt: at(tm, h, mi), rest: cut(m)};
  }
  m = x.match(/\b(tonight|this (morning|afternoon|evening))\b/);
  if (m) {
    const h = m[1] === 'tonight' ? 20 : PART[m[2]];
    let t = at(today, h); if (t <= now) t = at(addDays(today, 1), h);
    return {dueAt: t, rest: cut(m)};
  }
  m = x.match(/\bat (\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?)(?=[\s.,!?]|$)/);
  if (m) {
    const c = clock(m[1].trim());
    if (c) {
      let [h, mi, mer] = c, t = at(today, h, mi);
      if (t <= now && !mer && h < 12) { const pm = at(today, h + 12, mi); if (pm > now) t = pm; }
      if (t <= now) t = at(addDays(today, 1), h, mi);
      return {dueAt: t, rest: cut(m)};
    }
  }
  return {dueAt: null, rest: clean(text)};
}

/** How a due time sounds: "in 20 minutes", "at 9:00 AM tomorrow", "at 5:30 PM today". */
export function whenWords(dueAt, now = Date.now(), tz = 'UTC') {
  if (!Number.isFinite(dueAt)) return '';
  const mins = Math.round((dueAt - now) / 60e3);
  if (mins >= 0 && mins < 90) return mins <= 1 ? 'in a minute' : `in ${mins} minutes`;
  let clock; try { clock = new Intl.DateTimeFormat('en-US', {timeZone: tz, hour: 'numeric', minute: '2-digit'}).format(new Date(dueAt)); } catch { clock = new Date(dueAt).toISOString().slice(11, 16); }
  const a = localParts(now, tz), b = localParts(dueAt, tz), days = Math.round((Date.UTC(b.y, b.mo - 1, b.d) - Date.UTC(a.y, a.mo - 1, a.d)) / 86400e3);
  return `at ${clock} ${days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : `in ${days} days`}`;
}

/**
 * What the owner wants from Ultron's memory, from his words, or null:
 * {kind: 'add', text, dueAt} | {kind: 'list'} | {kind: 'forget', match} | {kind: 'forget-all'}.
 */
export function memoryIntent(text, now = Date.now(), tz = 'UTC') {
  const x = clean(text).replace(/[.!?]+$/, ''), l = x.toLowerCase();
  if (!l) return null;
  if (/\b(what do you remember|what did i (tell|ask) you( to remember)?|read (me )?my (notes|reminders)|(any|my|list my|what are my) (notes|reminders)|do you remember anything)\b/.test(l)) return {kind: 'list'};
  if (/^(please )?(forget|delete|erase|clear) (everything|all (of )?(my |the |your )?(notes|reminders)|all notes|all reminders)$/.test(l)) return {kind: 'forget-all'};
  let m = l.match(/^(?:please )?(?:forget|delete|remove|cancel|erase)(?: the| my)? (?:note|reminder)s?(?: about| that| to)? (.+)$/) || l.match(/^(?:please )?forget (?:about |that )(.{3,})$/);
  if (m && !/^(it|that|this)$/.test(m[1].trim())) return {kind: 'forget', match: m[1].trim()};
  m = x.match(/^(?:please )?remind me (.+)$/i);
  if (m) {
    const w = parseWhen(m[1], now, tz);
    const body = clean(w.rest.replace(/^(to|about|that)\s+/i, ''));
    return body ? {kind: 'add', text: body.slice(0, MAX_TEXT), dueAt: w.dueAt} : null;
  }
  m = x.match(/^(?:please )?(?:remember|note|make a note|take a note|write down|save a note)(?: that| this| to| of)?[:,]?\s+(.{3,})$/i);
  if (m && !/^(me|this|that|it)$/i.test(m[1].trim())) {
    const w = parseWhen(m[1], now, tz);
    return {kind: 'add', text: clean(w.dueAt ? w.rest : m[1]).slice(0, MAX_TEXT), dueAt: w.dueAt};
  }
  return null;
}

const words = (s) => new Set(clean(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(' ').filter((w) => w.length > 2));

/** The store. load() -> saved notes (array); save(notes) persists them. */
export function createMemory({load = () => [], save = () => {}, now = () => Date.now()} = {}) {
  let notes = Array.isArray(load()) ? load().filter((n) => n && n.text) : [];
  let seq = notes.reduce((a, n) => Math.max(a, Number(n.id) || 0), 0);
  const persist = () => { try { save(notes); } catch { /* best effort */ } };
  return {
    add(text, {dueAt = null} = {}) {
      const t = clean(text).slice(0, MAX_TEXT); if (!t) return null;
      const n = {id: ++seq, text: t, at: now(), dueAt: Number.isFinite(dueAt) ? dueAt : null, delivered: false};
      notes.push(n); if (notes.length > MAX_NOTES) notes = notes.slice(-MAX_NOTES); persist(); return n;
    },
    /** Newest first; query = words to look for. */
    list({query = '', limit = 20} = {}) {
      const q = words(query);
      const all = [...notes].reverse().filter((n) => !q.size || [...q].some((w) => words(n.text).has(w)));
      return all.slice(0, limit);
    },
    /** Removes the note that best matches the words (most shared words, newest on a tie). */
    forget(match) {
      const q = words(match); if (!q.size) return null;
      let best = null, score = 0;
      for (const n of [...notes].reverse()) { const s = [...q].filter((w) => words(n.text).has(w)).length; if (s > score) { best = n; score = s; } }
      if (!best) return null;
      notes = notes.filter((n) => n !== best); persist(); return best;
    },
    clear() { const k = notes.length; notes = []; persist(); return k; },
    /** Reminders whose time has come and that the owner has not heard yet. */
    due(at = now()) { return notes.filter((n) => n.dueAt && n.dueAt <= at && !n.delivered); },
    markDelivered(ids) { const s = new Set([].concat(ids)); let k = 0; for (const n of notes) if (s.has(n.id) && !n.delivered) { n.delivered = true; k++; } if (k) persist(); return k; },
    upcoming(at = now()) { return notes.filter((n) => n.dueAt && n.dueAt > at && !n.delivered).sort((a, b) => a.dueAt - b.dueAt); },
    size: () => notes.length,
  };
}
