// The mixtape (/fiddle/mixtape): which 100 tunes are on it, and which recording to play him next for each one.
// Pure functions, so they can be tested and shared with the worker.

export const SIDES = ["oldtime", "scottish", "quebec", "other"];
export const SIDE_NAME = { oldtime:"Old-time", scottish:"Scottish", quebec:"Qu\u00e9b\u00e9cois", other:"Everything else" };
export const PER_SIDE = 25;
export const MAX_KEEPS = 3;

const SIDE = { "Old-time":"oldtime", "Scottish":"scottish", "Shetland":"scottish", "Cape Breton":"scottish", "Orkney":"scottish",
  "Qu\u00e9b\u00e9cois":"quebec", "Gasp\u00e9":"quebec" };
export const sideOf = t => SIDE[t.genre] || "other";

// 25 tunes a side. A tune with a kept recording always has its place; the rest are filled in the order of the tune
// book's popularity sort (high interest first, then popularity). out: tunes he took off. side: tunes he moved.
// rows: [{ tune_id, state: "out"|"in"|"", side }]; picks: [{ tune_id, src, verdict }]
export function theHundred(tunes, { popularity = {}, rows = [], picks = [] } = {}){
  const own = new Map(rows.map(r => [r.tune_id, r])), kept = new Set(picks.filter(p => p.verdict === "keep").map(p => p.tune_id));
  const pop = t => (popularity[t.id] || {}).score || 0;
  const firm = t => kept.has(t.id) || (own.get(t.id) || {}).state === "in" ? 0 : 1;
  const on = {}, bench = {};
  for (const s of SIDES){
    const all = tunes.filter(t => ((own.get(t.id) || {}).side || sideOf(t)) === s && (own.get(t.id) || {}).state !== "out")
      .sort((a, b) => firm(a) - firm(b) || (b.high_interest ? 1 : 0) - (a.high_interest ? 1 : 0) || pop(b) - pop(a) || a.name.localeCompare(b.name));
    const room = Math.max(PER_SIDE, all.filter(t => !firm(t)).length);
    on[s] = all.slice(0, room); bench[s] = all.slice(room);
  }
  return { on, bench };
}

// ---------------------------------------------------------------- recordings

export const youtubeId = u => (String(u).match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/) || [])[1];
export function youtubeStart(u){
  const m = String(u).match(/[?&](?:t|start)=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?(?:&|$)/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

const has = (list, s) => list.some(x => s.includes(x));
const plain = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").toLowerCase();
// After his own recordings: the three players he named, then players of the same circle, then his reference channels.
const FIRST = ["alasdair fraser", "hayden stern", "gilvry allen"];
const CIRCLE = ["natalie haas", "hanneke cassel", "galen fraser", "ryan mckasson", "jeremy kittel", "brittany haas", "laura cortese",
  "katie mcnally", "duncan chisholm", "aly bain", "elke baker", "raphaella", "calum mackinnon", "elias alexander", "john taylor", "paul machlis"];
const CHANNELS = ["stewart hardy", "fiddle channel", "devon leger", "liz faiella", "michael burnyeat", "nerea", "tim chaisson", "fergal scahill"];
const LESSON = /\b(lesson|tutorial|learn|how to play|slow(ly)?|play[- ]?along|backing track|practice|core melody|phrases?|walk ?through|taught|teach(es|ing)?|\d{2,3} ?bpm|half speed|beginner|by ear)\b/;
const MEDLEY = /\b(medley|set|suite|into)\b|\s[/|+>]\s|\/|;|→/;

// What can be told from the words alone. These are hints about what to check, never facts about the sound.
export function flagsOf(title, category){
  const s = plain(title);
  return { lesson: LESSON.test(s) || category === "teaching", medley: MEDLEY.test(s) };
}

// Every recording of a tune, best bet first. data is what GET /fiddle/api/data returns.
// Each: { src: "m:<media id>" | "r:<ref id>", label, who, kind: "drive"|"youtube"|"link", lesson, medley, score, ... }
export function candidates(t, data){
  const media = new Map((data.media || []).map(m => [m.id, m])), out = [], seen = new Set();
  const mine = (data.links || []).filter(l => l[1] === t.id).map(l => media.get(l[0])).filter(m => m && !m.ignored);
  const copies = new Set(mine.map(m => m.audio_id).filter(Boolean));
  for (const m of mine){
    if (m.kind === "pdf" || copies.has(m.id)) continue;
    const a = m.kind === "video" ? media.get(m.audio_id) : m;
    if (!a || a.ignored || a.kind !== "audio" || seen.has(a.name + a.size)) continue;
    seen.add(a.name + a.size);
    const label = m.name.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/\s*\(audio\)$/i, ""), f = flagsOf(label.replace(/_/g, " "), "");
    out.push({ src: "m:" + a.id, kind: "drive", label, who: "Your recording", media: a, ...f,
      score: 100 + (t.top_media === m.id || t.top_media === a.id ? 15 : 0) - (f.lesson ? 45 : 0) - (f.medley ? 30 : 0) });
  }
  for (const r of data.refs || []){
    if (r.tune_id !== t.id || r.kind !== "recording") continue;
    const yt = youtubeId(r.url), key = yt || r.url;
    if (seen.has(key)) continue;
    seen.add(key);
    const who = plain(`${r.performer} ${r.title}`), f = flagsOf(r.title, r.category);
    const tier = has(FIRST, who) ? 85 : r.origin === "mine" ? 78 : has(CIRCLE, who) ? 70 : has(CHANNELS, who) ? 62
      : ({ source: 48, style: 50, band: 34, teaching: 30 })[r.category] ?? 32;
    out.push({ src: "r:" + r.id, kind: yt ? "youtube" : "link", yt, at: yt ? youtubeStart(r.url) : 0, url: r.url, label: r.title || r.url,
      who: r.performer || "", ...f, score: tier + (t.top_media === "ref:" + r.id ? 12 : 0) - (f.lesson ? 22 : 0) - (f.medley ? 28 : 0) - (yt ? 0 : 20) });
  }
  return out.sort((a, b) => b.score - a.score || a.src.localeCompare(b.src));
}

// Where a tune stands: its kept recordings in the order he kept them, and the next one to play him (null: he's heard them all).
export function standing(t, data, picks){
  const mine = picks.filter(p => p.tune_id === t.id), by = new Map(mine.map(p => [p.src, p])), all = candidates(t, data);
  const keeps = mine.filter(p => p.verdict === "keep").sort((a, b) => a.ord - b.ord).map(p => ({ ...p, rec: all.find(c => c.src === p.src) || null }));
  return { all, keeps, next: all.find(c => !by.has(c.src)) || null, left: all.filter(c => !by.has(c.src)).length };
}

// The tunes for one sitting: n undecided ones, taking turns between the four sides so no stretch is all reels in D.
// skip: tunes passed over in this sitting. only: one side, if he chose one. dug: tunes waiting on Claude to look for more.
export function dealSet(hundred, decided, { n = 5, skip = new Set(), only = "", start = 0 } = {}){
  const piles = (only ? [only] : SIDES.map((_, i) => SIDES[(i + start) % SIDES.length]))
    .map(s => hundred.on[s].filter(t => !decided.has(t.id) && !skip.has(t.id)));
  const out = [];
  while (out.length < n && piles.some(p => p.length)) for (const p of piles) if (p.length && out.length < n) out.push(p.shift());
  return out;
}

// ---------------------------------------------------------------- the finished files

const FRENCH = /\b(la|le|les|l'|d'|du|des|de|reel du|reel de|valse|gigue|grande|marche|brandy|quadrille|hommage|bastringue)\b|[\u00e0\u00e2\u00e7\u00e8\u00e9\u00ea\u00eb\u00ee\u00ef\u00f4\u00fb]/i;
// Say the title in French? Only for tunes on the Québécois side whose title is French ("St. Anne's Reel" isn't).
export const isFrench = (t, side) => (side || sideOf(t)) === "quebec" && FRENCH.test(t.name);

export const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// A safe file name, the same on Windows, a phone and Drive.
export const fileName = (name, n = 1) => `${String(name).replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().replace(/\.+$/, "")}${n > 1 ? ` (${n})` : ""}.m4a`;
